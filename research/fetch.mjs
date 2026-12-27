// Downloads the backtest's data into research/cache: 4-hour and 1-hour candles and hourly funding.
import { mkdirSync, writeFileSync } from 'node:fs';
import { COINS, HOUR, candles, info } from '../src/market.mjs';

const dir = new URL('./cache/', import.meta.url);
mkdirSync(dir, { recursive: true });
const now = Date.now();
for (const coin of COINS) {
  const c4 = await candles(coin, '4h', now - 5000 * 4 * HOUR, now);
  const c1 = await candles(coin, '1h', now - 5000 * HOUR, now);
  const funding = [];
  let from = c4[0].t;
  while (from < now) {
    const page = await info({ type: 'fundingHistory', coin, startTime: from });
    if (!page.length) break;
    funding.push(...page.map((f) => [f.time, Number(f.fundingRate)]));
    from = page.at(-1).time + 1;
    await new Promise((r) => setTimeout(r, 350));
  }
  writeFileSync(new URL(`${coin}.json`, dir), JSON.stringify({ c4, c1, funding }));
  console.log(coin, '4h', c4.length, new Date(c4[0].t).toISOString(), '1h', c1.length, 'funding', funding.length);
}
