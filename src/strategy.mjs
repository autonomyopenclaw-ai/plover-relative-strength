// The strategy as pure functions. The backtest and the live bot both call targetWeights, so they cannot drift apart.
export const DEFAULTS = {
  relDays: [7, 14, 28, 56], // horizons of the relative-strength sleeve (each coin against the group)
  trendDays: [14, 28, 56], // horizons of the outright trend sleeve
  relShare: 1, // share of the score that is relative strength; the rest is trend (off: it added risk, not return)
  clip: 1.5, // a single horizon's score is held to +/- this many sigmas
  volBars: 180, // 4-hour bars in the covariance estimate (30 days)
  halfLife: 60, // its half-life in bars
  volTarget: 0.5, // annualized volatility the book is sized to
  maxCoin: 0.9, // one coin's cap, times equity
  maxGross: 2.5, // the book's cap, times equity (the venue allows 5)
};
export const BARS_PER_DAY = 6;
export const BARS_PER_YEAR = 365 * BARS_PER_DAY;
/** Closes a coin needs before it can be traded: the longest horizon and one more. */
export const barsNeeded = (p = DEFAULTS) => Math.max(p.volBars, ...[...p.relDays, ...p.trendDays].map((d) => d * BARS_PER_DAY)) + 1;

const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;

/** Exponentially weighted covariance of the coins' returns over the last `volBars` bars, per bar, about zero. */
export function covariance(closes, coins, { volBars, halfLife }) {
  const rets = coins.map((c) => {
    const xs = closes[c].slice(-volBars - 1);
    return xs.slice(1).map((x, i) => x / xs[i] - 1);
  });
  const T = rets[0].length;
  const w = Array.from({ length: T }, (_, t) => 0.5 ** ((T - 1 - t) / halfLife));
  const total = w.reduce((a, b) => a + b, 0);
  return rets.map((a) => rets.map((b) => a.reduce((s, x, t) => s + w[t] * x * b[t], 0) / total));
}

/**
 * Target weights (signed fractions of equity) from {coin: [4-hour closes, oldest first]}.
 * Every horizon scores a coin by its return over that horizon in units of its own volatility. The relative sleeve takes
 * the group's mean score off, so it is long the strong and short the weak; the trend sleeve keeps the sign. The blend is
 * divided by volatility, then the whole book is scaled to `volTarget` with the full covariance, then capped.
 */
export function targetWeights(closes, params = {}) {
  const p = { ...DEFAULTS, ...params };
  const need = barsNeeded(p);
  const coins = Object.keys(closes).filter((c) => closes[c].length >= need).sort();
  if (coins.length < 3) return {}; // no group to rank against
  const cov = covariance(closes, coins, p);
  const vol = coins.map((_, i) => Math.sqrt(cov[i][i]));
  if (vol.some((v) => !(v > 0))) throw new Error('a coin has no volatility: bad price data');

  const score = (days) => coins.map((c, i) => {
    const xs = closes[c];
    const n = days * BARS_PER_DAY;
    const z = (xs.at(-1) / xs.at(-1 - n) - 1) / (vol[i] * Math.sqrt(n));
    return Math.max(-p.clip, Math.min(p.clip, z));
  });
  const rel = p.relDays.map((d) => {
    const s = score(d);
    const m = mean(s);
    return s.map((x) => x - m);
  });
  const trend = p.trendDays.map(score);
  const raw = coins.map((_, i) => (p.relShare * mean(rel.map((s) => s[i])) + (1 - p.relShare) * mean(trend.map((s) => s[i]))) / vol[i]);

  const variance = raw.reduce((a, x, i) => a + raw.reduce((b, y, j) => b + x * y * cov[i][j], 0), 0);
  if (!(variance > 0)) return Object.fromEntries(coins.map((c) => [c, 0]));
  const scale = p.volTarget / Math.sqrt(variance * BARS_PER_YEAR);
  const capped = raw.map((x) => Math.max(-p.maxCoin, Math.min(p.maxCoin, x * scale)));
  const gross = capped.reduce((a, x) => a + Math.abs(x), 0);
  const shrink = Math.min(1, p.maxGross / gross);
  return Object.fromEntries(coins.map((c, i) => [c, Math.round(capped[i] * shrink * 1e4) / 1e4]));
}

/** The bounty's score: annualized manipulation-proof performance measure of daily simple returns. */
export function mppm(returns, rf = 0.0000041, gamma = 10) {
  if (returns.some((r) => 1 + r <= 0)) return -100;
  const g = mean(returns.map((r) => ((1 + r) / (1 + rf)) ** (1 - gamma)));
  return Math.max(-100, (365 / (1 - gamma)) * Math.log(g));
}
