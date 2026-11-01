'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { calculate, homogeneity, energy, requiredTime, concentration, identify, ValidationError } = require('../model');
const { optimize, experiments } = require('../optimizer');
const defaults = { volume: 100, n: 300, t: 10, k: 0.001, target: 95 };
const close = (a, b, tolerance = 1e-9) => assert.ok(Math.abs(a - b) <= tolerance, `${a} ≈ ${b}`);

test('Формулы однородности, энергии и обратного времени', () => {
  close(homogeneity(300, 10, 0.001), 95.0212931632136);
  close(energy(300, 10), 90);
  const t = requiredTime(300, 0.001, 95);
  close(homogeneity(300, t, 0.001), 95);
  assert.equal(requiredTime(100, 0.001, 100), null);
  close(requiredTime(100, 0.001, 0), 0);
  close(homogeneity(100, 0, 0.001), 0);
});
test('100% никогда не считается достигнутым, даже при округлении экспоненты', () => {
  const r = calculate({ ...defaults, k: 1, target: 100 });
  assert.equal(r.reached, false);
  assert.equal(r.requiredTime, null);
});
test('Результаты и обе серии изменяются вместе с параметрами', () => {
  const a = calculate(defaults);
  const b = calculate({ ...defaults, n: 100, t: 1 });
  assert.ok(a.homogeneity > b.homogeneity);
  assert.ok(a.energy > b.energy);
  assert.equal(a.timeSeries.length, 101);
  assert.equal(a.speedSeries.length, 81);
  close(a.timeSeries.at(-1).y, homogeneity(300, 20, 0.001));
  close(a.speedSeries.at(-1).y, homogeneity(500, 10, 0.001));
  assert.equal(calculate({ ...defaults, volume: 200 }).energy, a.energy);
});
test('Проверяются типы, пропущенные и недопустимые параметры', () => {
  for (const bad of [null, [], {}, { ...defaults, n: '300' }, { ...defaults, k: 0 }, { ...defaults, k: -1 },
    { ...defaults, volume: 0 }, { ...defaults, n: 501 }, { ...defaults, t: 0 }, { ...defaults, t: 21 },
    { ...defaults, target: 101 }, { ...defaults, n: NaN }, { ...defaults, k: Infinity }]) {
    assert.throws(() => calculate(bad), ValidationError);
  }
});
test('Оптимум по умолчанию и корректная экономия', () => {
  const r = optimize(defaults);
  assert.equal(r.feasible, true);
  close(r.best.n, 149.7866136776995);
  close(r.best.t, 20);
  close(r.best.homogeneity, 95);
  assert.ok(r.best.reached);
  close(r.best.energy, 44.8720592740648);
  assert.ok(r.savingsPercent > 50 && r.savingsPercent < 51);
});
test('Глобальный оптимум совпадает с независимо вычисленной границей для разных k и целей', () => {
  for (const k of [0.00001, 0.0003, 0.001, 0.003, 0.1, 1]) {
    for (const target of [0, 20, 80, 95, 99.99]) {
      const a = -Math.log1p(-target / 100) / k;
      const n = Math.max(100, a / 20);
      const r = optimize({ ...defaults, k, target });
      if (n > 500) { assert.equal(r.feasible, false); continue; }
      assert.equal(r.feasible, true);
      close(r.best.n, n);
      close(r.best.t, Math.max(1, a / n));
      assert.ok(r.best.reached);
      for (let speed = 100; speed <= 500; speed += 0.5) {
        const t = Math.max(1, a / speed);
        if (t <= 20) assert.ok(r.best.energy <= energy(speed, t) + 1e-8);
      }
    }
  }
});
test('Нет решения, граничное решение и сравнение неравноценных режимов', () => {
  assert.equal(optimize({ ...defaults, target: 100 }).feasible, false);
  assert.equal(optimize({ ...defaults, k: 1e-12 }).feasible, false);
  const boundaryK = -Math.log1p(-0.95) / 10000;
  const boundary = optimize({ ...defaults, k: boundaryK });
  assert.ok(boundary.feasible);
  close(boundary.best.n, 500);
  close(boundary.best.t, 20);
  assert.equal(optimize({ ...defaults, n: 100, t: 1 }).savingsPercent, null);
  const zero = optimize({ ...defaults, target: 0 });
  close(zero.best.n, 100); close(zero.best.t, 1); close(zero.best.energy, 1);
});
test('Пять экспериментов рассчитываются и заключение зависит от условий', () => {
  const a = experiments(defaults);
  const b = experiments({ ...defaults, k: 1e-12 });
  assert.equal(a.rows.length, 5);
  assert.equal(a.series.length, 5);
  for (const row of a.rows) close(row.homogeneity, homogeneity(row.n, row.t, row.k));
  assert.ok(a.best.reached);
  assert.equal(b.best, null);
  assert.notEqual(a.conclusion, b.conclusion);
});
test('Материальный баланс: C(0), C(T), C(5T), убывание и равновесие', () => {
  const p = { G1: 3, G2: 2, C1: 10, C2: 80, V: 100, C0: 0 };
  const r = concentration(p);
  close(r.P, 38); close(r.T, 20); close(r.G, 5);
  close(r.series[0].y, 0);
  close(r.series[20].x, 20); close(r.series[20].y, 38 * (1 - Math.exp(-1)));
  close(r.series.at(-1).y, 38 * (1 - Math.exp(-5)));
  const decreasing = concentration({ ...p, C0: 90 });
  assert.ok(decreasing.series[1].y < 90 && decreasing.series.at(-1).y > 38);
  const steady = concentration({ ...p, C0: 38 });
  steady.series.forEach(point => close(point.y, 38));
  assert.throws(() => concentration({ ...p, G1: 0, G2: 0 }), ValidationError);
  assert.throws(() => concentration({ ...p, V: 0 }), ValidationError);
  assert.throws(() => concentration({ ...p, C1: -1 }), ValidationError);
});
test('МНК и Гаусс восстанавливают коэффициенты, включая неравномерную сетку', () => {
  for (const times of [[0, 1, 2, 3, 4], [0, 0.2, 0.7, 1.8, 4]]) {
    const rows = times.map(t => ({ t, C: t * t, Pi: 4 * t + 3 * t * t }));
    const r = identify({ rows });
    close(r.A1, 2); close(r.A2, 3); close(r.rmse, 0);
    r.rows.forEach(row => close(row.derivative, 2 * row.t));
    assert.equal(r.normalMatrix.length, 2);
    assert.equal(r.triangular[1][0], 0);
  }
});
test('МНК отвергает вырожденные, короткие и неупорядоченные данные', () => {
  assert.throws(() => identify({ rows: [] }), ValidationError);
  assert.throws(() => identify({ rows: [0, 1, 2].map(t => ({ t, C: 5, Pi: 5 })) }), ValidationError);
  assert.throws(() => identify({ rows: [0, 1, 1].map(t => ({ t, C: t, Pi: 5 })) }), ValidationError);
});
