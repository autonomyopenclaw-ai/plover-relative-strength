// Market data from Hyperliquid's public info endpoint (no key): the venue these perpetuals are quoted from.
export const COINS = ['BTC', 'ETH', 'SOL', 'HYPE', 'XRP', 'ZEC', 'NEAR'];
export const symbolOf = (coin) => `${coin}-PERP.HYPERLIQUID`;
export const HOUR = 3_600_000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function info(body, { fetchFn = fetch, tries = 5 } = {}) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetchFn('https://api.hyperliquid.xyz/info', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
      });
      if (res.ok) return await res.json();
      last = new Error(`Hyperliquid HTTP ${res.status}`);
    } catch (e) {
      last = e;
    }
    await sleep(700 * 2 ** i);
  }
  throw last;
}

/** Candles as [{t, o, h, l, c}], oldest first; `t` is the bar's opening time. */
export async function candles(coin, interval, startTime, endTime = Date.now()) {
  const rows = await info({ type: 'candleSnapshot', req: { coin, interval, startTime, endTime } });
  return rows.map((b) => ({ t: b.t, o: +b.o, h: +b.h, l: +b.l, c: +b.c })).sort((a, b) => a.t - b.t);
}

/** Mid price of every coin asked for; a coin with no usable mid is an error, never a guess. */
export async function mids(coins = COINS) {
  const all = await info({ type: 'allMids' });
  return Object.fromEntries(coins.map((c) => {
    const px = Number(all[c]);
    if (!(px > 0)) throw new Error(`no mid for ${c}`);
    return [c, px];
  }));
}

/** The current hourly funding rate of each coin (positive: longs pay shorts). */
export async function fundingNow(coins = COINS) {
  const [meta, ctx] = await info({ type: 'metaAndAssetCtxs' });
  const byName = new Map(meta.universe.map((u, i) => [u.name, Number(ctx[i].funding)]));
  return Object.fromEntries(coins.map((c) => [c, byName.get(c) ?? 0]));
}
