'use strict';
(() => {
  const featureFields = [
    ['temperature', 'Температура смеси, °C', 27, 20, 60, 0, 100],
    ['speed', 'Скорость мешалки, об/мин', 270, 100, 500, 0, 10000],
    ['time', 'Время смешивания, мин', 4, 1, 20, 0, 1000],
    ['concentration', 'Доля твёрдых компонентов, %', 45, 25, 65, 0, 100]
  ];
  const goalFields = [
    ['minViscosity', 'Минимальная вязкость, мПа·с', 700, 1, 10000],
    ['maxViscosity', 'Максимальная вязкость, мПа·с', 900, 1, 10000],
    ['targetTemperature', 'Целевая температура, °C', 30, 20, 60]
  ];
  const labels = Object.fromEntries(featureFields.map(([key, label]) => [key, label]));
  const cols = [...featureFields, ['viscosity', 'Вязкость, мПа·с']];
  const form = $('srs-form');
  const num = value => format(value, 2);
  const delta = value => (value > 0 ? '+' : '') + num(value);
  let revision = 0;
  let pending = false;
  let modelCheck;
  let loadedMetrics = false;
  let comparison = null;

  for (const slot of document.querySelectorAll('[data-process-diagram]')) {
    slot.append($('srs-process-diagram').content.cloneNode(true));
    const buttons = [...slot.querySelectorAll('.srs-flow button')];
    const description = slot.querySelector('.srs-stage-detail');
    function select(button) {
      buttons.forEach(item => item.setAttribute('aria-pressed', item === button));
      description.textContent = button.dataset.detail;
    }
    buttons.forEach((button, index) => {
      button.addEventListener('click', () => select(button));
      if (index < buttons.length - 1) {
        button.insertAdjacentHTML('afterend', '<svg class="srs-arrow" aria-hidden="true"><use href="#srs-arrow"></use></svg>');
      }
    });
    slot.querySelectorAll('.srs-signal').forEach(signal => {
      signal.innerHTML = '<svg class="srs-arrow" aria-hidden="true"><use href="#srs-feedback-arrow"></use></svg>';
    });
    select(buttons[0]);
  }
  for (const slot of document.querySelectorAll('[data-process-model]')) {
    slot.append($('srs-process-model').content.cloneNode(true));
  }
  for (const [name, label, value, min, max, numericalMin, numericalMax] of featureFields) {
    buildField('srs-fields', 'srs', name, label, value, min, max, 'any', true);
    const field = $(`srs-${name}`);
    field.min = numericalMin;
    field.max = numericalMax;
  }
  for (const [name, label, value, min, max] of goalFields) {
    buildField('srs-fields', 'srs', name, label, value, min, max, 'any', name === 'targetTemperature');
  }

  function input() {
    return Object.fromEntries([...featureFields, ...goalFields].map(([key]) => [key, $(`srs-${key}`).valueAsNumber]));
  }

  function qualityMetrics(data) {
    return metric('MAE', num(data.mae), 'мПа·с') + metric('RMSE', num(data.rmse), 'мПа·с') +
      metric('R²', format(data.r2, 4), '', `Тестовых наблюдений: ${format(data.testRows)}`);
  }

  function table(caption, headers, rows) {
    return `<div class="table-scroll"><table><caption>${escapeHtml(caption)}</caption><thead><tr>${headers.map(
      header => `<th scope="col">${escapeHtml(header)}</th>`).join('')}</tr></thead><tbody>${rows.map(
      ([title, ...cells]) => `<tr><th scope="row">${escapeHtml(title)}</th>${cells.map(cell => `<td>${escapeHtml(cell)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
  }

  function renderMetrics(data) {
    $('srs-metrics').innerHTML = `<div class="metrics">${qualityMetrics(data)}${metric('Разбиение данных',
      format(data.rows), 'строк', `${format(data.trainRows)} обучение · ${format(data.testRows)} тест`)}</div>` +
      table('Сводная статистика CSV', ['Параметр', 'Минимум', 'Среднее', 'Максимум', 'Ст. отклонение'],
        cols.map(([key, label]) => [label, ...['min', 'mean', 'max', 'std'].map(stat => num(data.analysis[key][stat]))]));
    $('srs-test-charts').hidden = false;
    const points = data.testResults;
    const min = Math.min(...points.map(p => Math.min(p.actual, p.predicted)));
    const max = Math.max(...points.map(p => Math.max(p.actual, p.predicted)));
    drawChart('srs-fit', [
      { label: 'Тестовые наблюдения', data: points.map(p => ({ x: p.actual, y: p.predicted })), showLine: false, pointRadius: 2 },
      { label: 'Идеальное совпадение', data: [{ x: min, y: min }, { x: max, y: max }], borderDash: [5, 5] }
    ], 'Фактическая вязкость, мПа·с', 'Прогноз, мПа·с');
    drawChart('srs-errors', [
      { label: 'Прогноз минус факт', data: points.map(p => ({ x: p.actual, y: p.error })), showLine: false, pointRadius: 2 },
      { label: 'Нулевая ошибка', data: [{ x: min, y: 0 }, { x: max, y: 0 }], borderDash: [5, 5] }
    ], 'Фактическая вязкость, мПа·с', 'Остаток, мПа·с', undefined, null);
    $('srs-report-fit-conclusion').textContent = `На ${format(data.testRows)} отложенных синтетических наблюдениях средняя абсолютная ошибка составила ${num(data.mae)} мПа·с, RMSE — ${num(data.rmse)} мПа·с, R² — ${format(data.r2, 4)}.`;
  }

  function renderPrediction(data) {
    $('srs-result').innerHTML = `<div class="metrics">${metric('Прогноз вязкости', num(data.viscosity), 'мПа·с')}
      ${metric('Допустимый диапазон', data.range.map(num).join('–'), 'мПа·с', data.inRange ? 'Соответствует требованиям' : 'Вне допустимого диапазона')}
      ${qualityMetrics(data.metrics)}</div>` + (data.outOfTrainingRange.length
      ? `<p class="model-warning">За диапазоном обучающих данных: ${data.outOfTrainingRange.map(({ feature, value, range }) =>
        escapeHtml(`${labels[feature]} — ${num(value)} (обучение ${range.map(v => format(v, 4)).join('–')})`)).join(', ')}. Прогноз для таких параметров менее надёжен.</p>`
      : '');
  }

  function describe(state, goal) {
    return `Исходные параметры: ${num(state.temperature)} °C · ${num(state.speed)} об/мин · ${num(state.time)} мин · доля ${num(state.concentration)}%. Цель: ${num(goal.minViscosity)}–${num(goal.maxViscosity)} мПа·с и ${num(goal.targetTemperature)} ± ${num(goal.temperatureTolerance)} °C.`;
  }

  function renderSimulation({ initial, intelligent: run, goal, candidateCount, predictedFeasible, sensorCorrection }) {
    $('srs-result').innerHTML = `<p>${describe(initial, goal)}</p>
      <p>Виртуальный датчик вязкости показывает ${num(initial.viscosity)} мПа·с. Прогноз для текущего состояния — ${num(initial.predicted)} мПа·с.</p>
      <p>Поправка прогноза по текущему показанию датчика — ×${format(sensorCorrection, 3)}.</p>
      <h3>Рекомендуемые действия</h3>
      <ul><li>Скорость ${num(run.final.speed)} об/мин (изменение ${delta(run.final.speed - initial.speed)} об/мин).</li>
      <li>Уставка температуры ${num(run.setpoint)} °C. Ожидаемая температура смеси ${num(run.final.temperature)} °C.</li>
      <li>Окончание на ${num(run.final.time)} мин. Осталось ${num(run.final.time - initial.time)} мин.</li></ul>
      <p>${predictedFeasible ? 'Прогноз попадает в оба целевых диапазона.' : 'Среди проверенных режимов выбран ближайший к двум целям.'} Проверено вариантов: ${format(candidateCount)}.</p>
      <div class="metrics">${metric('Прогноз вязкости к окончанию', num(run.predicted), 'мПа·с')}
      ${metric('Вязкость виртуального датчика', num(run.viscosity), 'мПа·с', run.success ? 'В диапазоне качества' : 'Вне диапазона качества')}
      ${metric('Условные энергозатраты', format(run.energy, 4), 'усл. ед.')}
      ${metric('Время до выполнения обеих целей', num(run.minutesToGoal), run.minutesToGoal === null ? '' : 'мин')}</div>`;
  }

  function renderComparison(data, id) {
    const { traditional, intelligent } = data.summary;
    const base = data.cases[0];
    const labels = ['Традиционное', 'Интеллектуальное'];
    const energy = value => format(value, 4);
    const temperatureChart = `${id}-temperature`;
    const viscosityChart = `${id}-viscosity`;
    const runs = [traditional, intelligent];
    const metrics = [
      ['Средняя абсолютная ошибка прогноза, мПа·с', 'predictionError', num],
      ['Среднее отклонение конечной температуры, °C', 'temperatureError', num],
      ['Среднее время до выполнения обеих целей, мин', 'minutesToGoal', num],
      ['Сценарии с достижением обеих целей', 'reachedCount', value => `${value} из ${data.cases.length}`],
      ['Средние условные энергозатраты', 'energy', energy],
      ['Доля партий с конечной вязкостью в диапазоне, %', 'successRate', num]
    ];
    $(id).innerHTML = `<p>${describe(base.initial, base.goal)}</p>` +
      table(`Сводка по ${data.cases.length} парным сценариям`, ['Показатель', ...labels],
        metrics.map(([label, key, display]) => [label, ...runs.map(run => display(run[key]))])) +
      '<p class="muted">Время измеряется от начала корректировки до первого попадания температуры и вязкости в допуски на расчётной сетке. Среднее рассчитано по достигнутым случаям. Успех партии оценивается по конечной вязкости. Условные энергозатраты учитывают работу мешалки, нагрев и охлаждение после начала сравнения. Эффективность реального привода и холодильника здесь не задана.</p>' +
      `<div class="two-grid block"><div><h3>Температура в исходном сценарии</h3><div class="chart-container"><canvas id="${temperatureChart}" role="img" aria-label="Температура для обоих способов управления"></canvas></div></div>
      <div><h3>Вязкость в исходном сценарии</h3><div class="chart-container"><canvas id="${viscosityChart}" role="img" aria-label="Вязкость для обоих способов управления"></canvas></div></div></div>` +
      table('Результаты отдельных сценариев', ['Сценарий (начальные T и C)', 'Вязкость традиц., мПа·с', 'Вязкость интелл., мПа·с', 'Затраты традиц.', 'Затраты интелл.'],
        data.cases.map(({ initial, traditional, intelligent }) => [
          `${num(initial.temperature)} °C · ${num(initial.concentration)}%`,
          num(traditional.viscosity), num(intelligent.viscosity), energy(traditional.energy), energy(intelligent.energy)
        ]));

    function series(key) {
      return [base.traditional, base.intelligent].map((run, index) => ({
        label: labels[index], tension: 0, pointRadius: run.trace.length === 1 ? 4 : 0,
        data: run.trace.map(p => ({ x: p.time - base.initial.time, y: p[key] }))
      }));
    }
    function line(label, y, borderColor) {
      const end = Math.max(base.traditional.final.time, base.intelligent.final.time) - base.initial.time;
      return { label, data: [{ x: 0, y }, { x: end, y }], borderDash: [5, 5], borderColor, borderWidth: 1 };
    }
    drawChart(temperatureChart, [...series('temperature'), line('Целевая температура', base.goal.targetTemperature, '#687e90')],
      'Время после начала сравнения, мин', 'Температура, °C', undefined, null);
    drawChart(viscosityChart, [...series('viscosity'), line('Нижняя граница', base.goal.minViscosity, '#687e90'),
      line('Верхняя граница', base.goal.maxViscosity, '#687e90')], 'Время после начала сравнения, мин', 'Вязкость, мПа·с', undefined, null);
  }

  function clearComparison() {
    comparison = null;
    $('srs-experiment').hidden = true;
    for (const id of ['srs-comparison', 'srs-report-comparison']) {
      for (const axis of ['temperature', 'viscosity']) {
        charts[`${id}-${axis}`]?.destroy();
        delete charts[`${id}-${axis}`];
      }
      $(id).replaceChildren();
    }
    $('srs-report-conclusion').textContent = 'Вывод о режимах появится после расчёта парного эксперимента.';
  }

  async function calculateSrs(action, message) {
    if (pending) return;
    pending = true;
    const current = revision;
    const buttons = form.querySelectorAll('button');
    buttons.forEach(b => { b.disabled = true; });
    feedback(message, 'Выполняется расчёт…');
    try {
      const route = action === 'predict' ? 'ml/predict' : `intelligence/${action}`;
      const data = await api(route, input());
      if (current !== revision) return;
      if (action === 'predict') renderPrediction(data);
      if (action === 'simulate') renderSimulation(data);
      if (action === 'compare') {
        clearComparison();
        $('srs-experiment').hidden = false;
        renderComparison(data, 'srs-comparison');
        renderComparison(data, 'srs-report-comparison');
        comparison = data;
        const { traditional, intelligent } = data.summary;
        $('srs-report-conclusion').textContent = `В ${data.cases.length} парных сценариях доля партий в допуске по вязкости составила ${num(traditional.successRate)}% для традиционного управления и ${num(intelligent.successRate)}% для интеллектуального. Средние условные затраты составили ${format(traditional.energy, 4)} и ${format(intelligent.energy, 4)} соответственно. Эти результаты относятся к заданным сценариям и допускам.`;
        if (message === 'srs-message') feedback('srs-report-message');
      }
      feedback(message, action === 'compare' && message === 'srs-message' ? 'Сравнение рассчитано. Таблица и графики находятся под формой.' : 'Расчёт завершён.', 'success');
    } catch (error) {
      if (current === revision) feedback(message, error.message, 'error');
    } finally {
      pending = false;
      buttons.forEach(b => { b.disabled = false; });
    }
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    $('srs-result').replaceChildren();
    calculateSrs(event.submitter?.value || 'predict', 'srs-message');
  });
  form.addEventListener('input', () => {
    revision++;
    clearComparison();
    $('srs-result').replaceChildren();
    feedback('srs-message', 'Параметры изменились. Выполните расчёт.');
    feedback('srs-report-message');
  });

  async function refresh(force = false) {
    const checks = document.querySelectorAll('[data-check-model]');
    if (!modelCheck) {
      checks.forEach(b => { b.disabled = true; });
      modelCheck = api('ml/status').finally(() => {
        modelCheck = null;
        checks.forEach(b => { b.disabled = false; });
      });
    }
    try {
      const state = await modelCheck;
      $('srs-model-status').textContent = state.ready ? 'Модель обучена и готова к прогнозу.' : state.message;
      if (location.hash !== '#srs3-report') return;
      if (!state.ready) throw new Error(state.message);
      if (!loadedMetrics || force) {
        feedback('srs-metrics-message', 'Загружаем тестовую выборку…');
        renderMetrics(await api('ml/metrics'));
        loadedMetrics = true;
        feedback('srs-metrics-message');
      }
      if (!comparison && form.checkValidity()) await calculateSrs('compare', 'srs-report-message');
    } catch (error) {
      if (location.hash === '#srs3-report') {
        if (force || !loadedMetrics) {
          $('srs-metrics').replaceChildren();
          $('srs-test-charts').hidden = true;
          $('srs-report-fit-conclusion').textContent = 'Показатели появятся после загрузки оценки модели.';
          loadedMetrics = false;
        }
        feedback('srs-metrics-message', error.message, 'error');
      } else {
        $('srs-model-status').textContent = error.message;
      }
    }
  }

  function enter() {
    if (['#srs3', '#srs3-report'].includes(location.hash)) refresh();
  }
  document.querySelectorAll('[data-check-model]').forEach(button => button.addEventListener('click', () => refresh(true)));
  window.addEventListener('hashchange', enter);
  enter();
})();
