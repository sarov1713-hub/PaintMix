'use strict';
const { spawn } = require('node:child_process');
const { existsSync } = require('node:fs');
const path = require('node:path');
const { number, ValidationError } = require('./model');
const limits = require('../ml/limits.json');
const forecastLimits = { temperature: [0, 100], speed: [0, 10000], time: [0, 1000], concentration: [0, 100] };

const ml = path.join(__dirname, '../ml');
const developmentPython = path.join(ml, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const featureLabels = {
  temperature: 'Температура, °C', speed: 'Скорость мешалки, об/мин',
  time: 'Время смешивания, мин', concentration: 'Доля компонентов, %'
};
const diagnostics = {
  missing_python: 'Python не найден. Создайте виртуальное окружение ml/.venv или укажите PAINTMIX_PYTHON.',
  missing_dependencies: 'Не установлены зависимости Python. Установите пакеты из ml/requirements.txt.',
  missing_model: 'Обученная модель отсутствует. Запустите ml/generate_data.py и ml/train_model.py.',
  model_error: 'Ошибка Python или файла модели. Проверьте журнал сервера, версии зависимостей и переобучите модель.',
  busy: 'Вычисления СРС №3 заняты. Повторите запрос через несколько секунд.',
  timeout: 'Превышено время ожидания расчёта Python. Повторите запрос.'
};
class ModelError extends Error {
  constructor(code) {
    super(diagnostics[code] || diagnostics.model_error);
    this.code = code;
  }
}

let activeWorkers = 0;
async function runPython(action, input = {}) {
  if (activeWorkers >= 3) throw new ModelError('busy');
  const python = process.env.PAINTMIX_PYTHON || (existsSync(developmentPython) ? developmentPython :
    process.platform === 'win32' ? 'python' : 'python3');
  const signal = AbortSignal.timeout(30_000);
  activeWorkers++;
  try {
    return await new Promise((resolve, reject) => {
      const worker = spawn(python, ['-X', 'utf8', path.join(ml, 'predict.py')], {
        cwd: ml, windowsHide: true, signal, stdio: ['pipe', 'pipe', 'pipe']
      });
      let output = '';
      let stderr = '';
      let processError;
      worker.stdout.setEncoding('utf8').on('data', chunk => {
        output += chunk;
        if (output.length > 4_000_000) worker.kill();
      });
      worker.stderr.setEncoding('utf8').on('data', chunk => { stderr = (stderr + chunk).slice(-4000); });
      worker.on('error', error => { processError = error; });
      worker.stdin.on('error', () => { /* close supplies the worker diagnosis */ });
      worker.on('close', code => {
        if (stderr) console.error('[PaintMix Python]', stderr.trim());
        if (signal.aborted) return reject(new ModelError('timeout'));
        if (processError?.code === 'ENOENT') return reject(new ModelError('missing_python'));
        if (code !== 0 || processError) return reject(new ModelError('model_error'));
        try {
          const response = JSON.parse(output);
          if (response.ok === true && response.data) return resolve(response.data);
          return reject(new ModelError(response.code || 'model_error'));
        } catch {
          return reject(new ModelError('model_error'));
        }
      });
      worker.stdin.end(JSON.stringify({ action, ...input }));
    });
  } finally {
    activeWorkers--;
  }
}

function parameters(input, action) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new ValidationError('Ожидается объект параметров.');
  const state = Object.fromEntries(Object.entries(limits).map(([key, range]) => [
    key, number(input[key], featureLabels[key], ...(action === 'predict' ? forecastLimits[key] : range))
  ]));
  const { minViscosity = 700, maxViscosity = 900, targetTemperature = 30 } = input;
  const goal = {
    minViscosity: number(minViscosity, 'Минимальная вязкость, мПа·с', 1, 10000),
    maxViscosity: number(maxViscosity, 'Максимальная вязкость, мПа·с', 1, 10000)
  };
  if (goal.maxViscosity < goal.minViscosity) throw new ValidationError('Максимальная вязкость должна быть не меньше минимальной.');
  if (action !== 'predict') {
    goal.targetTemperature = number(targetTemperature, 'Целевая температура, °C', ...limits.temperature);
  }
  return { state, goal };
}

async function status() {
  try {
    return { ...await runPython('status'), limits };
  } catch (error) {
    if (!(error instanceof ModelError) || error.code === 'busy') throw error;
    return { ready: false, code: error.code, message: error.message, limits };
  }
}

const metrics = () => runPython('metrics');
const predict = input => runPython('predict', parameters(input, 'predict'));
const simulate = input => runPython('simulate', parameters(input, 'simulate'));
const compare = input => runPython('compare', parameters(input, 'compare'));

module.exports = { ModelError, status, metrics, predict, simulate, compare };
