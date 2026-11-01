'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const app = require('../server');
let server;
let base;
before(async () => {
  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => new Promise(resolve => server.close(resolve)));
const p = { volume: 100, n: 300, t: 10, k: 0.001, target: 95 };
async function post(route, body) { return fetch(`${base}/api/${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); }
test('Сервер отдаёт главную страницу, frontend и локальную Chart.js', async () => {
  for (const file of ['/', '/style.css', '/script.js', '/vendor/chart.umd.js']) {
    const response = await fetch(base + file);
    assert.equal(response.status, 200);
    assert.ok((await response.text()).length > 100);
  }
  const health = await (await fetch(base + '/api/health')).json();
  assert.equal(health.ok, true); assert.equal(health.data.status, 'ok');
});
test('Все пять POST API возвращают единый формат и рассчитанные данные', async () => {
  const bodies = { calculate: p, optimize: p, experiments: p,
    concentration: { G1: 3, G2: 2, C1: 10, C2: 80, V: 100, C0: 0 },
    identify: { rows: [0, 1, 2, 3].map(t => ({ t, C: t * t, Pi: 4 * t + 3 * t * t })) } };
  for (const [route, body] of Object.entries(bodies)) {
    const response = await post(route, body);
    assert.equal(response.status, 200);
    const json = await response.json();
    assert.equal(json.ok, true); assert.ok(json.data);
  }
});
test('Некорректные данные, JSON и неизвестный API имеют правильные статусы', async () => {
  for (const route of ['calculate', 'optimize', 'experiments', 'concentration', 'identify']) {
    const response = await post(route, {});
    assert.equal(response.status, 400);
    assert.equal((await response.json()).ok, false);
  }
  const malformed = await fetch(base + '/api/calculate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{broken' });
  assert.equal(malformed.status, 400);
  assert.equal((await malformed.json()).error, 'Некорректный JSON.');
  assert.equal((await post('unknown', p)).status, 404);
  const huge = await post('calculate', { payload: 'x'.repeat(140000) });
  assert.equal(huge.status, 413);
});
