'use strict';
const $ = id => document.getElementById(id);
const defaults = { volume: 100, n: 300, t: 10, k: 0.001, target: 95 };
const concentrationDefaults = { G1: 3, G2: 2, C1: 10, C2: 80, V: 100, C0: 0 };
const colors = ['#2367ce', '#159b9d', '#9259ba', '#df9550', '#d05f79'];
const charts = {};
let revision = 0;
let mixTimer;
let concentrationRevision = 0;
let identifyRevision = 0;
const format = (value, digits = 3) => value === null ? 'Недостижимо' : Number(value).toLocaleString('ru-RU', { maximumFractionDigits: digits });
const escapeHtml = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function feedback(id, message = '', type = '') {
  $(id).textContent = message;
  $(id).className = `feedback ${type}`;
}
async function api(route, body) {
  let response;
  try {
    response = await fetch(`/api/${route}`, body === undefined ? {} : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });
  } catch { throw new Error('Нет связи с сервером. Проверьте, что приложение запущено командой npm start.'); }
  const json = await response.json();
  if (!response.ok || !json.ok) throw new Error(json.error || 'Не удалось выполнить запрос.');
  return json.data;
}
function metric(label, value, unit = '', note = '') {
  return `<div class="metric"><div class="metric-label">${escapeHtml(label)}</div><div class="metric-value">${escapeHtml(value)}<span class="metric-unit">${escapeHtml(unit)}</span></div><div class="metric-note">${escapeHtml(note)}</div></div>`;
}
function buildField(container, prefix, name, label, value, min, max, step, slider = false) {
  const id = `${prefix}-${name}`;
  const field = document.createElement('div');
  field.className = 'field';
  field.innerHTML = `<div class="field-head"><label for="${id}">${label}</label><input id="${id}" name="${name}" type="number" value="${value}" min="${min}" max="${max}" step="${step}" required></div>` +
    (slider ? `<input type="range" id="${id}-range" aria-label="${label}, ползунок" min="${min}" max="${max}" step="${step}" value="${value}"><div class="range-labels"><span>${min}</span><span>${max}</span></div>` : '');
  $(container).append(field);
  if (slider) {
    $(`${id}-range`).addEventListener('input', e => { $(id).value = e.target.value; });
    $(id).addEventListener('input', e => { if (e.target.validity.valid) $(`${id}-range`).value = e.target.value; });
  }
}
const mixFields = [
  ['volume', 'Объём смеси, л', 0.001, 1000000, 'any', false],
  ['n', 'Скорость мешалки, об/мин', 100, 500, 'any', true],
  ['t', 'Время смешивания, мин', 1, 20, 'any', true],
  ['k', 'Коэффициент интенсивности k', 1e-12, 1, 'any', false],
  ['target', 'Требуемая однородность, %', 0, 100, 'any', true]
];
mixFields.forEach(([name, label, min, max, step, slider]) => buildField('mix-fields', 'mix', name, label, defaults[name], min, max, step, slider));
[
  ['G1', 'Расход смолы G₁, л/мин', 0, 1000000], ['G2', 'Расход растворителя G₂, л/мин', 0, 1000000],
  ['C1', 'Концентрация C₁, %', 0, 100], ['C2', 'Концентрация C₂, %', 0, 100],
  ['V', 'Объём ёмкости V, л', 0.001, 1000000], ['C0', 'Начальная концентрация C₀, %', 0, 100]
].forEach(([name, label, min, max]) => buildField('concentration-fields', 'conc', name, label, concentrationDefaults[name], min, max, 'any'));

function parameters() { return Object.fromEntries(Object.keys(defaults).map(name => [name, $(`mix-${name}`).valueAsNumber])); }
function drawChart(id, datasets, xTitle, yTitle, maxY, minY = 0) {
  if (typeof Chart === 'undefined') throw new Error('Не удалось загрузить Chart.js. Переустановите зависимости и обновите страницу.');
  if (charts[id]) charts[id].destroy();
  charts[id] = new Chart($(id), {
    type: 'line', data: { datasets: datasets.map((d, i) => ({ borderColor: colors[i % colors.length], backgroundColor: colors[i % colors.length],
      pointRadius: 0, pointHitRadius: 12, borderWidth: 2, tension: 0.15, ...d })) },
    options: { responsive: true, maintainAspectRatio: false, animation: false, locale: 'ru-RU',
      interaction: { mode: 'nearest', intersect: false },
      plugins: { legend: { position: 'bottom', labels: { usePointStyle: true, boxWidth: 7, font: { size: 10 } } },
        tooltip: { callbacks: { label: context => `${context.dataset.label}: ${format(context.parsed.y, 5)}` } } },
      scales: { x: { type: 'linear', title: { display: true, text: xTitle }, grid: { color: '#edf2f6' } },
        y: { min: minY ?? undefined, ...(maxY ? { max: maxY } : {}), title: { display: true, text: yTitle }, grid: { color: '#edf2f6' } } }
    }
  });
}
function targetLine(target, last) { return { label: 'Целевая однородность', data: [{ x: 0, y: target }, { x: last, y: target }], borderDash: [5, 5], borderColor: '#a0acb5', borderWidth: 1 }; }
function summary(p) { return `V = ${format(p.volume)} л · n = ${format(p.n)} об/мин · t = ${format(p.t)} мин · k = ${format(p.k, 9)} · цель ${format(p.target)}%`; }
function invalidateMix() {
  revision++;
  clearTimeout(mixTimer);
  feedback('mix-message', 'Параметры изменены. Пересчёт…');
  $('mix-results').classList.add('result-stale');
  $('optimization-results').replaceChildren();
  feedback('optimization-message', 'Параметры изменены. Выполните оптимизацию заново.');
  $('report-results').replaceChildren();
  $('conclusion').textContent = 'Параметры изменены. Ожидается пересчёт экспериментов.';
  for (const id of ['time-chart', 'speed-chart', 'comparison-chart']) {
    charts[id]?.destroy(); delete charts[id];
  }
}
async function runMix() {
  if (!$('mix-form').checkValidity()) { feedback('mix-message', 'Проверьте диапазоны и заполните все параметры.', 'error'); return; }
  const current = revision;
  const p = parameters();
  feedback('mix-message', 'Расчёт…');
  try {
    const data = await api('calculate', p);
    if (current !== revision) return;
    $('mix-results').classList.remove('result-stale');
    $('mix-results').innerHTML = metric('Однородность смеси', format(data.homogeneity), '%', `Цель: ${format(p.target)}%`) +
      metric('Условные энергозатраты', format(data.energy), 'усл. ед.') +
      metric('Время достижения цели', format(data.requiredTime), data.requiredTime === null ? '' : 'мин', data.requiredTime !== null && data.requiredTime > 20 ? 'За пределами допустимых 20 мин' : 'Для текущей скорости') +
      metric('Качество смеси', data.reached ? 'Достигнуто' : 'Ниже цели', '', data.reached ? 'Требование выполнено' : 'Измените скорость или время');
    feedback('mix-message', data.reached ? 'Режим достигает требуемой однородности.' : 'Режим не достигает целевого качества.', data.reached ? 'success' : '');
    $('time-chart-caption').textContent = `n = ${format(p.n)} об/мин; k = ${format(p.k, 9)}`;
    $('speed-chart-caption').textContent = `t = ${format(p.t)} мин; k = ${format(p.k, 9)}`;
    drawChart('time-chart', [{ label: 'Однородность H(t)', data: data.timeSeries }, targetLine(p.target, 20)], 'Время, мин', 'Однородность, %', 100);
    const target = targetLine(p.target, 500); target.data[0].x = 100;
    drawChart('speed-chart', [{ label: 'Однородность H(n)', data: data.speedSeries }, target], 'Скорость, об/мин', 'Однородность, %', 100);
    $('optimization-input').textContent = summary(p);
    await runExperiments(current, p);
  } catch (error) { if (current === revision) feedback('mix-message', error.message, 'error'); }
}
function mixingTable(rows, bestId) {
  return `<div class="table-scroll"><table><thead><tr><th>Режим</th><th>Скорость, об/мин</th><th>Время, мин</th><th>Однородность, %</th><th>Энергия, усл. ед.</th><th>Цель</th></tr></thead><tbody>${rows.map(r => `<tr class="${r.id === bestId ? 'best' : ''}"><td>${escapeHtml(r.id)}</td><td>${format(r.n, 6)}</td><td>${format(r.t, 6)}</td><td>${format(r.homogeneity, 6)}</td><td>${format(r.energy, 6)}</td><td><span class="badge ${r.reached ? 'ok' : ''}">${r.reached ? 'Достигнута' : 'Не достигнута'}</span></td></tr>`).join('')}</tbody></table></div>`;
}
async function runExperiments(current = revision, p = parameters()) {
  if (!$('mix-form').checkValidity()) { feedback('report-message', 'Исправьте параметры в разделе моделирования.', 'error'); return; }
  feedback('report-message', 'Выполняются пять экспериментов…');
  try {
    const data = await api('experiments', p);
    if (current !== revision) return;
    $('report-parameters').textContent = `V = ${format(p.volume)} л · k = ${format(p.k, 9)} · целевая однородность ${format(p.target)}%`;
    $('report-results').innerHTML = mixingTable(data.rows, data.best?.id);
    $('conclusion').textContent = data.conclusion;
    drawChart('comparison-chart', [...data.series.map(s => ({ label: s.label, data: s.points })), targetLine(p.target, 20)], 'Время, мин', 'Однородность, %', 100);
    feedback('report-message', data.best ? `Зелёным выделен допустимый режим с минимальной энергией среди пяти опытов: № ${data.best.id}.` : 'Ни один из пяти режимов не достиг цели.');
  } catch (error) { if (current === revision) feedback('report-message', error.message, 'error'); }
}
$('mix-form').addEventListener('input', () => { invalidateMix(); mixTimer = setTimeout(runMix, 250); });
$('mix-form').addEventListener('submit', e => { e.preventDefault(); invalidateMix(); runMix(); });
$('mix-form').addEventListener('reset', () => { invalidateMix(); setTimeout(runMix, 0); });
$('experiments-button').addEventListener('click', () => runExperiments());
$('optimize-button').addEventListener('click', async () => {
  if (!$('mix-form').checkValidity()) { feedback('optimization-message', 'Исправьте параметры в разделе моделирования.', 'error'); return; }
  const current = revision;
  const p = parameters();
  $('optimization-input').textContent = summary(p);
  $('optimize-button').disabled = true;
  $('optimization-results').replaceChildren();
  feedback('optimization-message', 'Поиск допустимого минимума…');
  try {
    const data = await api('optimize', p);
    if (current !== revision) return;
    if (!data.feasible) { feedback('optimization-message', data.message, 'error'); return; }
    const best = data.best;
    $('optimization-results').innerHTML = `<div class="metrics block">${metric('Оптимальная скорость', format(best.n, 6), 'об/мин')}${metric('Оптимальное время', format(best.t, 6), 'мин')}${metric('Достигнутая однородность', format(best.homogeneity, 6), '%')}${metric('Минимальная энергия', format(best.energy, 6), 'усл. ед.')}</div><div class="block">${mixingTable([{ ...data.baseline, id: 'Исходный' }, { ...best, id: 'Оптимальный' }], 'Оптимальный')}</div>` +
      (data.savingsPercent === null ? '<p class="model-warning">Исходный режим не достиг цели. Процент экономии не рассчитывается: режимы неравноценны по качеству.</p>' : `<p class="model-warning">Экономия энергии относительно допустимого исходного режима: ${format(data.savingsPercent, 2)}%.</p>`) +
      '<p class="muted">Показанные значения округлены. Проверка ограничений выполняется с полной точностью.</p>';
    feedback('optimization-message', 'Найден допустимый режим с минимальными условными энергозатратами.', 'success');
  } catch (error) { if (current === revision) feedback('optimization-message', error.message, 'error'); }
  finally { $('optimize-button').disabled = false; }
});

async function runConcentration() {
  if (!$('concentration-form').reportValidity()) return;
  const current = ++concentrationRevision;
  const p = Object.fromEntries(Object.keys(concentrationDefaults).map(name => [name, $(`conc-${name}`).valueAsNumber]));
  $('concentration-results').replaceChildren();
  charts['concentration-chart']?.destroy(); delete charts['concentration-chart'];
  feedback('concentration-message', 'Расчёт концентрации…');
  try {
    const data = await api('concentration', p);
    if (current !== concentrationRevision) return;
    $('concentration-results').innerHTML = metric('Постоянная времени T', format(data.T), 'мин') + metric('Установившееся значение P', format(data.P), '%') +
      metric('Суммарный расход G', format(data.G), 'л/мин') + metric('Концентрация при 5T', format(data.series.at(-1).y), '%');
    drawChart('concentration-chart', [{ label: 'Концентрация C(t)', data: data.series }, { label: 'Установившееся значение P', data: [{ x: 0, y: data.P }, { x: 5 * data.T, y: data.P }], borderDash: [5, 5] }], 'Время, мин', 'Концентрация, %', 100);
    feedback('concentration-message', 'Рассчитана динамика на интервале 0–5T.');
  } catch (error) { if (current === concentrationRevision) feedback('concentration-message', error.message, 'error'); }
}
$('concentration-form').addEventListener('submit', e => { e.preventDefault(); runConcentration(); });
$('concentration-form').addEventListener('input', () => { concentrationRevision++; $('concentration-results').replaceChildren(); feedback('concentration-message', 'Параметры изменены. Нажмите «Построить график».'); charts['concentration-chart']?.destroy(); delete charts['concentration-chart']; });
$('identify-example').addEventListener('click', () => { identifyRevision++; $('identify-data').value = '0 0 0\n1 1 7\n2 4 20\n3 9 39\n4 16 64'; $('identify-results').replaceChildren(); feedback('identify-message', 'Учебный пример загружен. Выполните идентификацию.'); });
$('identify-data').addEventListener('input', () => { identifyRevision++; $('identify-results').replaceChildren(); feedback('identify-message', 'Данные изменены. Выполните идентификацию заново.'); });
$('identify-form').addEventListener('submit', async e => {
  e.preventDefault();
  const current = ++identifyRevision;
  $('identify-results').replaceChildren();
  feedback('identify-message', 'Решение нормальной системы…');
  try {
    const rows = $('identify-data').value.trim().split(/\r?\n/).map((line, i) => {
      const parts = line.trim().split(/[;\s]+/);
      if (parts.length !== 3 || parts.some(part => !Number.isFinite(Number(part)))) throw new Error(`Строка ${i + 1}: нужны три числа t, C, Pi.`);
      const [t, C, Pi] = parts.map(Number);
      return { t, C, Pi };
    });
    const data = await api('identify', { rows });
    if (current !== identifyRevision) return;
    $('identify-results').innerHTML = `<div class="metrics block">${metric('Коэффициент A₁', format(data.A1, 8), 'мин')}${metric('Коэффициент A₂', format(data.A2, 8))}${metric('Средняя квадратичная невязка', format(data.rmse, 9), '%')}</div><h3>Численное дифференцирование и невязки</h3><div class="table-scroll"><table><thead><tr><th>t, мин</th><th>C, %</th><th>Pᵢ, %</th><th>dC/dt, %/мин</th><th>Невязка, %</th></tr></thead><tbody>${data.rows.map((r, i) => `<tr><td>${format(r.t)}</td><td>${format(r.C)}</td><td>${format(r.Pi)}</td><td>${format(r.derivative, 6)}</td><td>${format(data.residuals[i], 8)}</td></tr>`).join('')}</tbody></table></div><h3>Нормальная система XᵀX · A = XᵀP</h3><pre id="normal-output" class="math-output"></pre><h3>После прямого хода метода Гаусса</h3><pre id="gaussian-output" class="math-output"></pre>`;
    $('normal-output').textContent = data.normalMatrix.map((row, i) => `${format(row[0], 8)} · A₁ + (${format(row[1], 8)}) · A₂ = ${format(data.rhs[i], 8)}`).join('\n');
    $('gaussian-output').textContent = data.triangular.map(row => `[ ${row.map(v => format(v, 8)).join(' ; ')} ]`).join('\n') + '\nПоследний столбец — правая часть. Коэффициенты найдены обратной подстановкой.';
    feedback('identify-message', 'Коэффициенты рассчитаны методом наименьших квадратов.', 'success');
  } catch (error) { if (current === identifyRevision) feedback('identify-message', error.message, 'error'); }
});

function navigate() {
  const requested = location.hash.slice(1) || 'home';
  const id = [...document.querySelectorAll('.page')].some(p => p.id === requested) ? requested : 'home';
  document.querySelectorAll('.page').forEach(page => { const active = page.id === id; page.classList.toggle('active', active); page.hidden = !active; });
  document.querySelectorAll('nav a').forEach(a => { const active = a.hash === `#${id}`; a.classList.toggle('active', active); if (active) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
  $('workspace-label').innerHTML = id.startsWith('srs3') ? 'Самостоятельная работа <b>/ 03</b>' : 'Лабораторная работа <b>/ 02</b>';
  requestAnimationFrame(() => Object.values(charts).forEach(chart => chart.resize()));
  window.scrollTo({ top: 0, behavior: 'instant' });
}
window.addEventListener('hashchange', navigate);
navigate();
api('health').then(() => { $('server-status').textContent = 'Сервер подключён'; $('server-status').classList.add('online'); }).catch(() => { $('server-status').textContent = 'Сервер недоступен'; $('server-status').classList.add('offline'); });
runMix();
runConcentration();
