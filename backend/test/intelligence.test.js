'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const app = require('../server');
const limits = require('../../ml/limits.json');

const initial = { temperature: 27, speed: 270, time: 4, concentration: 45 };
const goal = { minViscosity: 700, maxViscosity: 900, targetTemperature: 30 };
const input = { ...initial, ...goal };
const trained = process.env.PAINTMIX_TEST_ML === '1';
let server;
let base;

before(async () => {
  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => new Promise(resolve => server.close(resolve)));

async function request(route, body) {
  const response = await fetch(`${base}/api/${route}`, body === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });
  return { status: response.status, ...await response.json() };
}

async function success(route, body) {
  const result = await request(route, body);
  assert.equal(result.status, 200, result.error);
  assert.equal(result.ok, true);
  return result.data;
}

function closeTo(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} ≠ ${expected}`);
}

test('СРС №3, отчёт, контрольные вопросы и скрипт доступны через Express', async () => {
  const page = await (await fetch(base)).text();
  for (const id of ['srs3', 'srs3-report', 'srs3-questions']) assert.ok(page.includes(`id="${id}"`));
  assert.equal((page.match(/<details><summary>\d+\./g) || []).length, 10);
  assert.equal((await fetch(base + '/intelligence.js')).status, 200);
});

test('СРС №3 проверяет типы, диапазоны и порядок границ до обращения к Python', async () => {
  for (const [route, body] of [
    ['ml/predict', { ...input, time: '4' }], ['ml/predict', { ...input, concentration: 150 }],
    ['ml/predict', { ...input, minViscosity: 950 }], ['ml/predict', { ...input, minViscosity: null }],
    ['ml/predict', null],
    ['intelligence/simulate', { ...input, speed: 501 }],
    ['intelligence/simulate', { ...input, targetTemperature: 61 }],
    ['intelligence/compare', { ...input, temperature: 19 }],
    ['intelligence/compare', {}]
  ]) {
    const result = await request(route, body);
    assert.equal(result.status, 400);
    assert.equal(result.ok, false);
    assert.ok(result.error);
  }
});

test('Отсутствующий интерпретатор даёт диагностику, лабораторная №2 работает', async () => {
  const previous = process.env.PAINTMIX_PYTHON;
  process.env.PAINTMIX_PYTHON = path.join(__dirname, 'absent-python-test-bin');
  try {
    const status = await success('ml/status');
    assert.equal(status.ready, false);
    assert.equal(status.code, 'missing_python');
    const prediction = await request('ml/predict', input);
    assert.equal(prediction.status, 503);
    assert.match(prediction.error, /Python не найден/);
    assert.equal((await success('calculate', { volume: 100, n: 300, t: 10, k: 0.001, target: 95 })).reached, true);
  } finally {
    if (previous === undefined) delete process.env.PAINTMIX_PYTHON;
    else process.env.PAINTMIX_PYTHON = previous;
  }
});

test('Модель загружается, метрики совпадают с независимым пересчётом по тестовым остаткам', { skip: !trained }, async () => {
  assert.equal((await success('ml/status')).ready, true);
  const metrics = await success('ml/metrics');
  assert.equal(metrics.algorithm, 'Random Forest Regressor');
  assert.ok(metrics.rows >= 500);
  assert.equal(metrics.trainRows + metrics.testRows, metrics.rows);
  const results = metrics.testResults;
  assert.equal(results.length, metrics.testRows);
  const average = results.reduce((total, row) => total + row.actual, 0) / results.length;
  const total = results.reduce((sum, row) => sum + (row.actual - average) ** 2, 0);
  const sse = results.reduce((sum, row) => sum + (row.predicted - row.actual) ** 2, 0);
  const absolute = results.reduce((sum, row) => sum + Math.abs(row.predicted - row.actual), 0);
  results.forEach(row => closeTo(row.error, row.predicted - row.actual));
  closeTo(metrics.mae, absolute / results.length);
  closeTo(metrics.rmse, Math.sqrt(sse / results.length));
  closeTo(metrics.r2, 1 - sse / total);
});

test('Прогноз реагирует на входы, сравнивается с целью и отмечает выход за обучающую выборку', { skip: !trained }, async () => {
  const [base, concentrated, outside] = await Promise.all([
    success('ml/predict', input),
    success('ml/predict', { ...input, concentration: 58 }),
    success('ml/predict', { ...input, temperature: 70 })
  ]);
  assert.ok(base.viscosity > 0);
  assert.deepEqual(base.range, [goal.minViscosity, goal.maxViscosity]);
  assert.equal(base.inRange, base.viscosity >= goal.minViscosity && base.viscosity <= goal.maxViscosity);
  assert.equal(base.outOfTrainingRange.length, 0);
  assert.ok(concentrated.viscosity > base.viscosity);
  assert.equal(outside.outOfTrainingRange[0].feature, 'temperature');
});

function checkCase({ initial: state, goal: target, traditional, intelligent }) {
  assert.equal(traditional.setpoint, 30);
  assert.equal(traditional.final.speed, state.speed);
  assert.equal(traditional.final.time, Math.max(12, state.time));
  for (const run of [traditional, intelligent]) {
    assert.deepEqual(run.trace[0], { time: state.time, temperature: state.temperature, viscosity: state.viscosity });
    assert.equal(run.final.concentration, state.concentration);
    assert.ok(run.setpoint >= limits.temperature[0] && run.setpoint <= limits.temperature[1]);
    assert.ok(run.final.time >= state.time && run.final.time <= limits.time[1]);
    assert.ok(run.final.speed >= limits.speed[0] && run.final.speed <= limits.speed[1]);
    const final = run.trace.at(-1);
    assert.equal(run.final.time, final.time);
    assert.equal(run.final.temperature, final.temperature);
    assert.equal(run.viscosity, final.viscosity);
    assert.ok(run.energy >= 0);
    for (const [index, point] of run.trace.entries()) {
      assert.ok(point.temperature >= limits.temperature[0] && point.temperature <= limits.temperature[1]);
      if (index) assert.ok(point.time > run.trace[index - 1].time && point.time - run.trace[index - 1].time <= 0.250001);
    }
    const within = value => value >= target.minViscosity && value <= target.maxViscosity;
    const reached = run.trace.find(point => within(point.viscosity)
      && Math.abs(point.temperature - target.targetTemperature) <= target.temperatureTolerance);
    assert.equal(run.minutesToGoal, reached ? reached.time - state.time : null);
    assert.equal(run.success, within(run.viscosity));
    closeTo(run.predictionError, Math.abs(run.predicted - run.viscosity));
  }
}

test('Подбор режимов соблюдает границы, включая верхнюю границу времени', { skip: !trained }, async () => {
  const simulation = await success('intelligence/simulate', input);
  assert.ok(simulation.candidateCount > 1);
  assert.ok(simulation.sensorCorrection >= 0.9 && simulation.sensorCorrection <= 1.1);
  checkCase(simulation);
  const last = await success('intelligence/simulate', { ...input, temperature: 60, speed: 500, time: 20 });
  checkCase(last);
  assert.equal(last.candidateCount, 1);
  assert.deepEqual(last.intelligent, last.traditional);
  assert.equal(last.intelligent.energy, 0);
});

test('Сравнение использует парные условия и агрегирует вычисленные результаты', { skip: !trained }, async () => {
  const { cases, summary } = await success('intelligence/compare', input);
  assert.equal(cases.length, 9);
  assert.deepEqual(Object.fromEntries(Object.keys(initial).map(key => [key, cases[0].initial[key]])), initial);
  cases.forEach(checkCase);
  for (const name of ['traditional', 'intelligent']) {
    const runs = cases.map(item => item[name]);
    const reached = runs.filter(run => run.minutesToGoal !== null);
    const average = (list, key) => list.reduce((sum, run) => sum + run[key], 0) / list.length;
    for (const key of ['energy', 'temperatureError', 'predictionError']) closeTo(summary[name][key], average(runs, key));
    closeTo(summary[name].successRate, average(runs, 'success') * 100);
    assert.equal(summary[name].reachedCount, reached.length);
    if (reached.length) closeTo(summary[name].minutesToGoal, average(reached, 'minutesToGoal'));
    else assert.equal(summary[name].minutesToGoal, null);
  }
});
