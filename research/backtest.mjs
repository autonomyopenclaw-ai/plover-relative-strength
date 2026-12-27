// Walks the live strategy code over the cached history and scores every overlapping seven-day race with the bounty's MPPM.
// node research/backtest.mjs          the shipped settings, by volatility target
// node research/backtest.mjs --grid   how much the other choices matter
import { DEFAULTS, barsNeeded, mppm, targetWeights } from '../src/strategy.mjs';
import { COST, panel, stats } from './signals.mjs';

const all = panel();

export function walk(params = {}, { rebalance = 6, band = 0.04, stop = 0.08, offset = 0, without = [] } = {}) {
  const p = { ...all, coins: all.coins.filter((c) => !without.includes(c)) };
  const need = barsNeeded({ ...DEFAULTS, ...params });
  const start = 1000; // the same first bar for every setting
  const hist = Object.fromEntries(p.coins.map((c) => [c, p.close[c].findIndex((x) => x != null)]));
  const w = Object.fromEntries(p.coins.map((c) => [c, 0]));
  let equity = 1, dayOpen = 1, stopped = false, fills = 0, turnover = 0;
  const bars = [], days = [];
  for (let i = start; i < p.t.length - 1; i++) {
    const newDay = new Date(p.t[i] + 4 * 3_600_000).getUTCHours() === 0;
    if (newDay) { if (i > start) days.push(equity / dayOpen - 1); dayOpen = equity; }
    let cost = 0;
    const act = (target) => {
      for (const c of p.coins) {
        const d = (target[c] ?? 0) - w[c];
        if (Math.abs(d) < band && target[c] !== 0) continue;
        if (d === 0) continue;
        cost += Math.abs(d) * COST; turnover += Math.abs(d); fills++;
        w[c] += d;
      }
    };
    if ((i + offset) % rebalance === 0) {
      const closes = {};
      for (const c of p.coins) if (hist[c] >= 0 && i - hist[c] + 1 >= need) closes[c] = p.close[c].slice(i - need + 1, i + 1);
      act(targetWeights(closes, params));
      stopped = false;
    } else if (stop && !stopped && equity / dayOpen - 1 < -stop) {
      act(Object.fromEntries(p.coins.map((c) => [c, w[c] / 2])));
      stopped = true;
    }
    let r = -cost;
    for (const c of p.coins) if (w[c]) r += w[c] * (p.close[c][i + 1] / p.close[c][i] - 1 - p.fund[c][i + 1]);
    equity *= 1 + r;
    for (const c of p.coins) if (w[c]) w[c] *= (p.close[c][i + 1] / p.close[c][i]) / (1 + r);
    bars.push(r);
  }
  const weeks = days.slice(6).map((_, k) => mppm(days.slice(k, k + 7)));
  return { bars, days, weeks, fillsPerWeek: fills / days.length * 7, turnover: turnover / days.length * 365 };
}

const q = (xs, f) => [...xs].sort((a, b) => a - b)[Math.floor(f * (xs.length - 1))];
const maxDd = (rs) => { let e = 1, top = 1, dd = 0; for (const r of rs) { e *= 1 + r; top = Math.max(top, e); dd = Math.max(dd, 1 - e / top); } return dd; };
const pct = (x) => `${(100 * x).toFixed(0)}%`;
export const HEAD = `${'setting'.padEnd(24)}Sharpe  1st   2nd  last120d  vol  maxDD  worstDay  week p10   p50   p75   p90  >0   >1   fills/wk`;
export function line(name, r) {
  const h = r.bars.length >> 1, s = stats(r.bars);
  return [name.padEnd(23), s.sharpe.toFixed(2).padStart(6), stats(r.bars.slice(0, h)).sharpe.toFixed(2), stats(r.bars.slice(h)).sharpe.toFixed(2),
    stats(r.bars.slice(-720)).sharpe.toFixed(2).padStart(6), pct(s.vol).padStart(6), pct(maxDd(r.bars)).padStart(5), pct(Math.min(...r.days)).padStart(7),
    ...[0.1, 0.5, 0.75, 0.9].map((f) => q(r.weeks, f).toFixed(2).padStart(6)), pct(r.weeks.filter((x) => x > 0).length / r.weeks.length).padStart(5),
    pct(r.weeks.filter((x) => x > 1).length / r.weeks.length), r.fillsPerWeek.toFixed(0).padStart(5)].join(' ');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  console.log(HEAD);
  for (const v of [0.15, 0.3, 0.4, 0.5, 0.6, 0.8]) console.log(line(`vol target ${v}`, walk({ volTarget: v })));
  if (process.argv.includes('--grid')) {
    // The coin list is today's, so its past winners are hindsight: what is left without them?
    for (const c of all.coins) console.log(line(`without ${c}`, walk({}, { without: [c] })));
    console.log(line('without ZEC and HYPE', walk({}, { without: ['ZEC', 'HYPE'] })));
    for (const s of [0, 0.35, 0.65, 0.8]) console.log(line(`relative share ${s}`, walk({ relShare: s })));
    for (const d of [[3, 7, 14], [7, 14, 28], [14, 28, 56], [28, 56]]) console.log(line(`rel days ${d}`, walk({ relDays: d })));
    for (const r of [1, 2, 3, 12]) console.log(line(`rebalance ${r * 4}h`, walk({}, { rebalance: r })));
    for (const o of [1, 2, 3, 4, 5]) console.log(line(`daily, shifted ${o * 4}h`, walk({}, { offset: o })));
    for (const s of [0.03, 0.05, 9]) console.log(line(s > 1 ? 'no brake' : `halve at day -${s}`, walk({}, { stop: s })));
  }
}
