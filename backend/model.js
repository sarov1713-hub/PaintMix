'use strict';

class ValidationError extends Error {}

function number(value, name, min, max = Number.MAX_VALUE) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new ValidationError(`${name}: требуется конечное число от ${min} до ${max}.`);
  }
  return value;
}

function mixingParameters(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new ValidationError('Ожидается объект параметров.');
  return {
    volume: number(input.volume, 'Объём, л', 0.001, 1000000),
    n: number(input.n, 'Скорость, об/мин', 100, 500),
    t: number(input.t, 'Время, мин', 1, 20),
    k: number(input.k, 'Коэффициент k', 1e-12, 1),
    target: number(input.target, 'Целевая однородность, %', 0, 100)
  };
}

function homogeneity(n, t, k) { return -100 * Math.expm1(-k * n * t); }
function energy(n, t) { return 0.0001 * n * n * t; }
function requiredTime(n, k, target) {
  if (target === 100) return null; // 100% — асимптота, JSON не поддерживает Infinity.
  return -Math.log1p(-target / 100) / (k * n);
}
function reachesTarget(n, t, k, target) {
  const needed = requiredTime(n, k, target);
  return needed !== null && t + 1e-12 >= needed;
}
function result(p) {
  return { ...p, homogeneity: homogeneity(p.n, p.t, p.k), energy: energy(p.n, p.t),
    requiredTime: requiredTime(p.n, p.k, p.target), reached: reachesTarget(p.n, p.t, p.k, p.target) };
}
function calculate(input) {
  const p = mixingParameters(input);
  return { ...result(p), timeSeries: Array.from({ length: 101 }, (_, i) => ({ x: i / 5, y: homogeneity(p.n, i / 5, p.k) })),
    speedSeries: Array.from({ length: 81 }, (_, i) => ({ x: 100 + i * 5, y: homogeneity(100 + i * 5, p.t, p.k) })) };
}

function concentration(input) {
  if (!input || typeof input !== 'object') throw new ValidationError('Ожидаются параметры концентрации.');
  const G1 = number(input.G1, 'Расход G1, л/мин', 0, 1000000);
  const G2 = number(input.G2, 'Расход G2, л/мин', 0, 1000000);
  if (G1 + G2 === 0) throw new ValidationError('Суммарный расход должен быть положительным.');
  const C1 = number(input.C1, 'Концентрация C1, %', 0, 100);
  const C2 = number(input.C2, 'Концентрация C2, %', 0, 100);
  const V = number(input.V, 'Объём V, л', 0.001, 1000000);
  const C0 = number(input.C0, 'Начальная концентрация C0, %', 0, 100);
  const T = V / (G1 + G2);
  const P = (G1 * C1 + G2 * C2) / (G1 + G2);
  const series = Array.from({ length: 101 }, (_, i) => {
    const x = i * T / 20;
    return { x, y: C0 + (P - C0) * -Math.expm1(-x / T) };
  });
  return { G1, G2, C1, C2, V, C0, G: G1 + G2, T, P, series };
}

// Исключение Гаусса с выбором ведущего элемента и масштабированием строк.
function gaussianSolve(matrix, rhs) {
  const a = matrix.map((row, i) => {
    const scale = Math.max(...row.map(Math.abs));
    if (!scale) throw new ValidationError('Вырожденная система: недостаточно независимых данных.');
    return [...row.map(v => v / scale), rhs[i] / scale];
  });
  const size = a.length;
  for (let col = 0; col < size; col++) {
    let pivot = col;
    for (let row = col + 1; row < size; row++) if (Math.abs(a[row][col]) > Math.abs(a[pivot][col])) pivot = row;
    if (Math.abs(a[pivot][col]) < 1e-12) throw new ValidationError('Вырожденная система: измените экспериментальные данные.');
    [a[col], a[pivot]] = [a[pivot], a[col]];
    for (let row = col + 1; row < size; row++) {
      const factor = a[row][col] / a[col][col];
      for (let j = col; j <= size; j++) a[row][j] -= factor * a[col][j];
    }
  }
  const solution = Array(size).fill(0);
  for (let row = size - 1; row >= 0; row--) {
    let value = a[row][size];
    for (let j = row + 1; j < size; j++) value -= a[row][j] * solution[j];
    solution[row] = value / a[row][row];
  }
  if (solution.some(v => !Number.isFinite(v))) throw new ValidationError('Численно неустойчивая система.');
  return { solution, triangular: a };
}

function identify(input) {
  const rows = input?.rows;
  if (!Array.isArray(rows) || rows.length < 3 || rows.length > 500) throw new ValidationError('Нужно от 3 до 500 строк измерений t, C, Pi.');
  rows.forEach((r, i) => {
    number(r?.t, `Время в строке ${i + 1}`, 0, 1000000);
    number(r?.C, `Концентрация в строке ${i + 1}`, 0, 100);
    number(r?.Pi, `Воздействие Pi в строке ${i + 1}`, 0, 1000000);
    if (i && r.t <= rows[i - 1].t) throw new ValidationError('Время измерений должно строго возрастать.');
  });
  // Производная квадратичного интерполянта по трём соседним точкам;
  // поддерживает неравномерную сетку и односторонние формулы на концах.
  const derived = rows.map((r, i) => {
    const start = Math.max(0, Math.min(i - 1, rows.length - 3));
    const points = rows.slice(start, start + 3);
    let derivative = 0;
    for (let j = 0; j < 3; j++) {
      const others = [0, 1, 2].filter(q => q !== j);
      const [b, c] = others.map(q => points[q].t);
      derivative += points[j].C * (2 * r.t - b - c) / ((points[j].t - b) * (points[j].t - c));
    }
    if (!Number.isFinite(derivative)) throw new ValidationError('Слишком близкие моменты измерения.');
    return { ...r, derivative };
  });
  const sum = fn => derived.reduce((acc, row) => acc + fn(row), 0);
  const matrix = [[sum(r => r.derivative ** 2), sum(r => r.derivative * r.C)],
    [sum(r => r.derivative * r.C), sum(r => r.C ** 2)]];
  const rhs = [sum(r => r.derivative * r.Pi), sum(r => r.C * r.Pi)];
  const solved = gaussianSolve(matrix, rhs);
  const [A1, A2] = solved.solution;
  const residuals = derived.map(r => A1 * r.derivative + A2 * r.C - r.Pi);
  return { A1, A2, rows: derived, normalMatrix: matrix, rhs, triangular: solved.triangular,
    residuals, rmse: Math.sqrt(residuals.reduce((s, v) => s + v * v, 0) / rows.length) };
}

module.exports = { ValidationError, number, mixingParameters, homogeneity, energy, requiredTime, reachesTarget, result, calculate, concentration, gaussianSolve, identify };
