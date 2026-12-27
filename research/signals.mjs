// First look at the raw signals, each alone, net of costs: which ones held up in both halves of the history?
// 4-hour bars, positions sized by inverse volatility to 1/sqrt(n) risk each, held one bar, 5.5 bp a side, real funding.
import { readFileSync } from 'node:fs';
import { COINS } from '../src/market.mjs';

export const BAR = 4 * 3_600_000;
export const COST = 0.00055;

/** Aligned panel: t[], and per coin close, bar return and funding paid over the bar (null before it listed). */
export function panel(coins = COINS) {
  const raw = Object.fromEntries(coins.map((c) => [c, JSON.parse(readFileSync(new URL(`./cache/${c}.json`, import.meta.url)))]));
  const t = raw.BTC.c4.map((b) => b.t).slice(0, -1); // the last bar is still open
  const at = new Map(t.map((x, i) => [x, i]));
  const close = {}, fund = {};
  for (const c of coins) {
    close[c] = Array(t.length).fill(null);
    fund[c] = Array(t.length).fill(0);
    for (const b of raw[c].c4) if (at.has(b.t)) close[c][at.get(b.t)] = b.c;
    // A payment stamped at the bar's closing hour belongs to that bar.
    for (const [ts, r] of raw[c].funding) {
      const i = at.get(Math.floor((Math.round(ts / 3_600_000) * 3_600_000 - 1) / BAR) * BAR);
      if (i !== undefined) fund[c][i] += r;
    }
  }
  return { t, close, fund, coins };
}

const PER_YEAR = 365 * 6;
export function stats(rs) {
  const m = rs.reduce((a, b) => a + b, 0) / rs.length;
  const s = Math.sqrt(rs.reduce((a, r) => a + (r - m) ** 2, 0) / rs.length);
  return { sharpe: (m / s) * Math.sqrt(PER_YEAR), vol: s * Math.sqrt(PER_YEAR), mean: m * PER_YEAR };
}

function run(p, signal, { every = 1, warm = 400 } = {}) {
  const n = p.t.length;
  const vol = {};
  for (const c of p.coins) {
    vol[c] = Array(n).fill(null);
    let v = null, k = 0;
    for (let i = 1; i < n; i++) {
      if (p.close[c][i] == null || p.close[c][i - 1] == null) continue;
      const r = p.close[c][i] / p.close[c][i - 1] - 1;
      v = v == null ? r * r : v * 0.985 + r * r * 0.015;
      if (++k > 90) vol[c][i] = Math.sqrt(v);
    }
  }
  const w = Object.fromEntries(p.coins.map((c) => [c, 0]));
  const out = [];
  let turn = 0;
  for (let i = warm; i < n - 1; i++) {
    let cost = 0;
    if (i % every === 0) {
      const s = signal(i, vol);
      for (const c of p.coins) {
        const x = s[c] == null || !vol[c][i] ? 0 : (s[c] * 0.005) / vol[c][i] / Math.sqrt(p.coins.length);
        cost += Math.abs(x - w[c]) * COST;
        turn += Math.abs(x - w[c]);
        w[c] = x;
      }
    }
    let r = -cost;
    for (const c of p.coins) if (w[c]) r += w[c] * (p.close[c][i + 1] / p.close[c][i] - 1 - p.fund[c][i + 1]);
    out.push(r);
  }
  return { out, turn: turn / out.length * PER_YEAR };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const p = panel();
  const clip = (x) => Math.max(-1.5, Math.min(1.5, x));
  const mom = (n) => (i, vol) => Object.fromEntries(p.coins.map((c) => [c, i >= n && p.close[c][i - n] && vol[c][i] ? clip((p.close[c][i] / p.close[c][i - n] - 1) / (vol[c][i] * Math.sqrt(n))) : null]));
  const xs = (f) => (i, vol) => {
    const s = f(i, vol);
    const v = Object.values(s).filter((x) => x != null);
    const m = v.reduce((a, b) => a + b, 0) / (v.length || 1);
    return Object.fromEntries(p.coins.map((c) => [c, s[c] == null ? null : s[c] - m]));
  };
  const carry = (n) => (i) => Object.fromEntries(p.coins.map((c) => {
    let f = 0;
    for (let k = 0; k < n; k++) f += p.fund[c][i - k] ?? 0;
    return [c, p.close[c][i - n] ? clip(-(f / n) * PER_YEAR / 0.15) : null];
  }));
  const tests = { 'long all': () => Object.fromEntries(p.coins.map((c) => [c, 1])) };
  for (const n of [1, 3, 6, 18, 42, 84, 168, 336]) { tests[`trend ${+(n / 6).toFixed(1)}d`] = mom(n); tests[`xs-mom ${+(n / 6).toFixed(1)}d`] = xs(mom(n)); }
  for (const n of [6, 42]) { tests[`carry ${n / 6}d`] = carry(n); tests[`xs-carry ${n / 6}d`] = xs(carry(n)); }
  console.log('signal'.padEnd(16), 'Sharpe  1st half  2nd half  last 120d  turnover/y');
  for (const [name, f] of Object.entries(tests)) {
    const { out, turn } = run(p, f);
    const h = out.length >> 1;
    console.log(name.padEnd(16), [out, out.slice(0, h), out.slice(h), out.slice(-720)].map((x) => stats(x).sharpe.toFixed(2).padStart(7)).join('  '), turn.toFixed(0).padStart(8));
  }
}
