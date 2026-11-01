'use strict';
const { mixingParameters, requiredTime, result } = require('./model');

function optimize(input) {
  const p = mixingParameters(input);
  const baseline = result(p);
  if (p.target === 100) return { feasible: false, message: 'Однородность 100% достигается только асимптотически.', baseline };
  const candidates = [];
  // Перебор целых скоростей плюс точная граница допустимости для
  // непрерывной скорости. Это исключает потерю оптимума между целыми n.
  const boundary = -Math.log1p(-p.target / 100) / (p.k * 20);
  const speeds = [...Array.from({ length: 401 }, (_, i) => 100 + i)];
  if (boundary >= 100 && boundary <= 500) speeds.push(boundary);
  let best = null;
  for (const n of speeds) {
    const needed = requiredTime(n, p.k, p.target);
    if (needed > 20 + 1e-12) continue;
    const t = Math.min(20, Math.max(1, needed));
    const candidate = result({ ...p, n, t });
    if (!candidate.reached) continue;
    candidates.push({ x: n, y: candidate.energy });
    if (!best || candidate.energy < best.energy) best = candidate;
  }
  if (!best) return { feasible: false, message: 'Нет допустимого режима: целевая однородность недостижима при n ≤ 500 и t ≤ 20. Уменьшите цель или увеличьте k.', baseline };
  return { feasible: true, best, baseline, candidates: candidates.sort((a, b) => a.x - b.x),
    savingsPercent: baseline.reached ? 100 * (baseline.energy - best.energy) / baseline.energy : null,
    method: 'Перебор n с шагом 1 об/мин и точной границей допустимости; время непрерывное. E растёт с n на обеих частях допустимой границы.' };
}

function experiments(input) {
  const p = mixingParameters(input);
  const modes = [{ n: 100, t: 5 }, { n: 200, t: 5 }, { n: 200, t: 10 }, { n: 350, t: 10 }, { n: 500, t: 20 }];
  const rows = modes.map((mode, i) => ({ id: i + 1, ...result({ ...p, ...mode }) }));
  const feasible = rows.filter(r => r.reached).sort((a, b) => a.energy - b.energy);
  const best = feasible[0] || null;
  const fmt = v => v.toLocaleString('ru-RU', { maximumFractionDigits: 3 });
  return { rows, best,
    series: rows.map(r => ({ label: `${r.n} об/мин · ${r.t} мин`, points: Array.from({ length: 101 }, (_, i) => {
      const t = i * r.t / 100;
      return { x: t, y: result({ ...r, t }).homogeneity };
    }) })),
    conclusion: `При k = ${fmt(p.k)} целевой однородности ${fmt(p.target)}% достигли ${feasible.length} из ${rows.length} режимов. ` +
      (best ? `Среди исследованных допустимых режимов наименьшая энергия ${fmt(best.energy)} усл. ед. получена при ${best.n} об/мин и ${best.t} мин. ` : 'Среди исследованных режимов допустимых нет. ') +
      `При увеличении скорости со 100 до 200 об/мин за 5 мин однородность меняется с ${fmt(rows[0].homogeneity)}% до ${fmt(rows[1].homogeneity)}%, энергия — с ${fmt(rows[0].energy)} до ${fmt(rows[1].energy)}. ` +
      `Увеличение времени при 200 об/мин с 5 до 10 мин повышает однородность до ${fmt(rows[2].homogeneity)}%, а энергию — до ${fmt(rows[2].energy)} усл. ед. Минимум среди пяти опытов не обязательно совпадает с глобальным оптимумом.` };
}
module.exports = { optimize, experiments };
