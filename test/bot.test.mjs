import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { base32, bindNonce } from '../src/bind.mjs';
import { closedBars, makeBot } from '../src/bot.mjs';
import { COINS, HOUR, symbolOf } from '../src/market.mjs';
import { floorQty, planOrders } from '../src/plan.mjs';
import { DEFAULTS, barsNeeded, mppm, targetWeights } from '../src/strategy.mjs';
import { Refused, venue } from '../src/venue.mjs';

// Repeatable random walks, each coin with its own drift per bar.
function walks(drifts, n = barsNeeded(), sigma = 0.01) {
  let s = 7;
  const rnd = () => (s = (s * 48271) % 2147483647) / 2147483647 - 0.5;
  return Object.fromEntries(Object.entries(drifts).map(([c, d]) => {
    const xs = [100];
    while (xs.length < n) xs.push(xs.at(-1) * (1 + d + sigma * rnd()));
    return [c, xs];
  }));
}
const gross = (w) => Object.values(w).reduce((a, x) => a + Math.abs(x), 0);

test('the strong are bought, the weak sold, inside every cap', () => {
  const w = targetWeights(walks({ A: 0.002, B: 0.0005, C: 0, D: -0.002 }));
  assert.ok(w.A > 0 && w.D < 0, JSON.stringify(w));
  assert.ok(gross(w) <= DEFAULTS.maxGross + 1e-3);
  assert.ok(Object.values(w).every((x) => Math.abs(x) <= DEFAULTS.maxCoin));
});

test('a coin that rose but lagged the group is sold, not bought', () => {
  const c = walks({ A: 0.0003, B: 0.0003, C: 0.0003, D: 0.00005 }, barsNeeded(), 0.004);
  assert.ok(c.D.at(-1) > c.D[0], 'the laggard rose');
  const w = targetWeights(c);
  assert.ok(w.D < 0, JSON.stringify(w));
});

test('weights do not depend on price level or key order, and short histories stay out', () => {
  const c = walks({ A: 0.002, B: 0, C: -0.001, D: -0.002 });
  const scaled = { D: c.D.map((x) => x * 1000), C: c.C, B: c.B, A: c.A };
  assert.deepEqual(targetWeights(scaled), targetWeights(c));
  assert.equal('E' in targetWeights({ ...c, E: [1, 2, 3] }), false);
  assert.deepEqual(targetWeights({ A: c.A, B: c.B }), {});
});

test('mppm: cash scores zero, swings cost, ruin is the floor', () => {
  assert.ok(Math.abs(mppm(Array(8).fill(0), 0)) < 1e-12);
  assert.ok(Math.abs(mppm(Array(8).fill(0.001), 0) - 365 * Math.log(1.001)) < 1e-9);
  assert.ok(mppm([0.05, -0.05, 0.05, -0.05], 0) < 0);
  assert.equal(mppm([0.01, -1]), -100);
});

test('quantities round down to the increment', () => {
  assert.equal(floorQty(0.123456, '0.00001'), '0.12345');
  assert.equal(floorQty(1234.9, '1'), '1234');
  assert.equal(floorQty(0.3, '0.1'), '0.3');
});

const specs = Object.fromEntries(['X', 'Y', 'Z'].map((s) => [s, { qty_increment: '0.01', min_qty: '0.01' }]));
const plan = (held, weights) => planOrders({ equity: 1000, held, weights, prices: { X: 10, Y: 10, Z: 10 }, specs });

test('orders: reductions first, flips in two steps, pieces under the size cap', () => {
  const orders = plan({ X: '50.001', Y: '-20', Z: '30' }, { X: -0.5, Y: -0.6, Z: 0.1 });
  assert.deepEqual(orders.slice(0, 2), [{ symbol: 'X', side: 'sell', qty: '50.001' }, { symbol: 'Z', side: 'sell', qty: '20.00' }]);
  const adds = orders.slice(2);
  assert.ok(adds.every((o) => o.side === 'sell' && Number(o.qty) * 10 <= 250));
  const sum = (s) => adds.filter((o) => o.symbol === s).reduce((a, o) => a + Number(o.qty), 0);
  assert.ok(Math.abs(sum('X') - 50) < 0.05 && Math.abs(sum('Y') - 40) < 0.05);
});

test('orders: small gaps are left, a zero target closes the exact quantity', () => {
  assert.deepEqual(plan({ X: '20' }, { X: 0.23 }), []);
  assert.deepEqual(plan({ X: '-1.2345' }, {}), [{ symbol: 'X', side: 'buy', qty: '1.2345' }]);
  assert.deepEqual(plan({ X: '1' }, { X: -0.01 }), []);
  assert.throws(() => planOrders({ equity: 1000, held: {}, weights: { Q: 1 }, prices: {}, specs }), /Q/);
});

/** A venue that fills every order at once, at fixed prices. */
function fakeVenue({ fillShare = 1 } = {}) {
  const v = { equity: 100_000, pos: {}, sent: [], share: fillShare };
  v.api = {
    account: async () => ({ equity: String(v.equity) }),
    positions: async () => Object.entries(v.pos).filter(([, q]) => q).map(([symbol, q]) => ({ symbol, qty: q.toFixed(5), instrument_type: 'perp' })),
    perps: async () => COINS.map((c) => ({ symbol: symbolOf(c), qty_increment: '0.00001', min_qty: '0.00001' })),
    openOrders: async () => [{ symbol: 'BTC-USD' }], // the bind order rests for good
    order: async (o) => {
      v.sent.push(o);
      v.pos[o.symbol] = (v.pos[o.symbol] ?? 0) + (o.side === 'buy' ? 1 : -1) * Number(o.qty) * v.share;
      return { order: { ...o, status: 'accepted' } };
    },
  };
  return v;
}
const market = {
  closedBars: async () => walks(Object.fromEntries(COINS.map((c, i) => [c, 0.002 - i * 0.0006]))),
  mids: async () => Object.fromEntries(COINS.map((c) => [c, 100])),
};

test('bot: enters once, holds, rebalances next day, brakes, and survives a restart', async () => {
  const v = fakeVenue();
  const file = join(mkdtempSync(join(tmpdir(), 'bot-')), 'state.json');
  let clock = Date.parse('2026-12-27T03:00:00Z');
  const start = () => makeBot({ api: v.api, commit8: 'abcdef12', file, now: () => clock, market });
  let bot = start();
  assert.equal(await bot.tick(), 'rebalance');
  const entry = v.sent.length;
  assert.ok(entry >= 7);
  assert.equal(await bot.tick(), 'hold');
  bot = start();
  assert.equal(await bot.tick(), 'hold');
  assert.equal(v.sent.length, entry, 'a restart sends nothing again');

  const before = Object.values(v.pos).reduce((a, q) => a + Math.abs(q), 0);
  v.equity = 91_000;
  assert.equal(await bot.tick(), 'brake');
  await bot.tick();
  const after = Object.values(v.pos).reduce((a, q) => a + Math.abs(q), 0);
  assert.ok(after < before * 0.6, `${before} -> ${after}`);
  const n = v.sent.length;
  await bot.tick();
  assert.equal(v.sent.length, n, 'one brake a day');

  clock += 24 * HOUR;
  assert.equal(await bot.tick(), 'rebalance');
  assert.ok(v.sent.length > n);
  assert.ok(v.sent.every((o, i) => o.client_order_id === `mf1.abcdef12.${i + 1}` && o.symbol.endsWith('-PERP.HYPERLIQUID') && o.asset_class === 'crypto'));
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).seq, v.sent.length);
});

test('bot: partial fills are finished, but not for ever', async () => {
  const v = fakeVenue({ fillShare: 0 });
  const bot = makeBot({ api: v.api, commit8: 'abcdef12', file: join(mkdtempSync(join(tmpdir(), 'bot-')), 's.json'), now: () => Date.parse('2026-12-27T03:00:00Z'), market });
  for (let i = 0; i < 9; i++) await bot.tick();
  const n = v.sent.length;
  await bot.tick();
  assert.equal(v.sent.length, n);
});

test('bot: bad data stops the rebalance, and the next tick tries again', async () => {
  const v = fakeVenue();
  let ok = false;
  const flaky = { ...market, closedBars: async () => { if (!ok) throw new Error('late bar'); return market.closedBars(); } };
  const bot = makeBot({ api: v.api, commit8: 'abcdef12', file: join(mkdtempSync(join(tmpdir(), 'bot-')), 's.json'), now: () => Date.parse('2026-12-27T00:00:30Z'), market: flaky });
  await assert.rejects(bot.tick(), /late bar/);
  assert.equal(v.sent.length, 0);
  ok = true;
  assert.equal(await bot.tick(), 'rebalance');
});

test('closed bars: the open bar is dropped and a missing one is an error', async () => {
  const now = Date.parse('2026-12-27T01:00:00Z');
  const feed = (skip) => async (c, i, from, to) => {
    const out = [];
    for (let t = Math.ceil(from / (4 * HOUR)) * 4 * HOUR; t <= to - skip; t += 4 * HOUR) out.push({ t, c: t });
    return out;
  };
  const bars = await closedBars(now, feed(0));
  assert.equal(bars.BTC.at(-1), Date.parse('2026-12-26T20:00:00Z'));
  await assert.rejects(closedBars(now, feed(8 * HOUR)), /not in yet/);
});

test('venue: retries what can pass, not a refusal', async () => {
  const replies = [[503, {}], [200, { equity: '1' }]];
  let calls = 0;
  const fetchFn = async () => { const [status, body] = replies[calls++]; return new Response(JSON.stringify(body), { status }); };
  assert.equal((await venue({ key: 'k', fetchFn, wait: async () => {} }).account()).equity, '1');
  let refused = 0;
  const no = async () => { refused++; return new Response('{"code":"order_refused"}', { status: 422 }); };
  await assert.rejects(venue({ key: 'k', fetchFn: no, wait: async () => {} }).order({}), Refused);
  assert.equal(refused, 1);
});

test('bind nonce: RFC 4648 vectors and shape', () => {
  assert.equal(base32(Buffer.from('foobar')), 'mzxw6ytboi');
  assert.equal(base32(Buffer.from('f')), 'my');
  assert.match(bindNonce('s', 'a', 'b'), /^mf1:[a-z2-7]{40}$/);
});
