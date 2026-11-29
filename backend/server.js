'use strict';
const express = require('express');
const path = require('node:path');
const { ValidationError, calculate, concentration, identify } = require('./model');
const { optimize, experiments } = require('./optimizer');
const { ModelError, status, metrics, predict, simulate, compare } = require('./intelligence');
const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '128kb' }));
app.get('/api/health', (req, res) => res.json({ ok: true, data: { status: 'ok', application: 'PaintMix Lab' } }));
for (const [route, handler] of Object.entries({ calculate, optimize, experiments, concentration, identify })) {
  app.post(`/api/${route}`, (req, res, next) => {
    try { res.json({ ok: true, data: handler(req.body) }); } catch (err) { next(err); }
  });
}
for (const [method, route, handler] of [
  ['get', 'ml/status', status], ['get', 'ml/metrics', metrics], ['post', 'ml/predict', predict],
  ['post', 'intelligence/simulate', simulate], ['post', 'intelligence/compare', compare]
]) {
  app[method](`/api/${route}`, async (req, res) => res.json({ ok: true, data: await handler(req.body) }));
}
app.use('/api', (req, res) => res.status(404).json({ ok: false, error: 'Маршрут API не найден.' }));
app.get('/vendor/chart.umd.js', (req, res) => res.sendFile(path.join(__dirname, 'node_modules/chart.js/dist/chart.umd.js')));
app.use(express.static(path.join(__dirname, '../frontend')));
app.use((req, res) => res.status(404).send('Страница не найдена.'));
app.use((err, req, res, next) => {
  if (err instanceof ValidationError) return res.status(400).json({ ok: false, error: err.message });
  if (err instanceof ModelError) return res.status(503).json({ ok: false, error: err.message });
  if (err.type === 'entity.parse.failed') return res.status(400).json({ ok: false, error: 'Некорректный JSON.' });
  if (err.type === 'entity.too.large') return res.status(413).json({ ok: false, error: 'Превышен размер запроса.' });
  console.error(err);
  res.status(500).json({ ok: false, error: 'Внутренняя ошибка сервера.' });
});
if (require.main === module) {
  const port = process.env.PORT || 3000;
  app.listen(port, () => console.log(`PaintMix Lab: http://localhost:${port}`));
}
module.exports = app;
