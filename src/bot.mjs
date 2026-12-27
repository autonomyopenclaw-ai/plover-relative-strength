// The live bot. On its first tick, and then after every UTC midnight, it recomputes target weights and trades to them;
// in between it only finishes partial fills and watches the day's loss.
// Env: PREDICTED_KEY_FILE or CT_API_KEY; STATE_DIR; DRY_RUN=1 (logs orders, sends none); ONCE=1 (one tick).
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { COINS, HOUR, candles, mids, symbolOf } from './market.mjs';
import { planOrders } from './plan.mjs';
import { barsNeeded, targetWeights } from './strategy.mjs';
import { readKey, venue } from './venue.mjs';

export const RACE_END = Date.parse('2027-01-02T23:48:00Z');
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const BAR = 4 * HOUR;
const TICK_MS = 60_000;
const BRAKE = -0.08; // the day's return at which the book is halved until the next rebalance
const PASSES = 5; // attempts to reach a target before settling for what filled
const log = (...a) => console.log(new Date().toISOString(), ...a);

/** Completed 4-hour closes per coin. A coin whose last bar is missing or late stops the rebalance. */
export async function closedBars(now, fetchCandles = candles) {
  const lastOpen = Math.floor(now / BAR) * BAR - BAR;
  const from = lastOpen - (barsNeeded() + 5) * BAR;
  const out = {};
  for (const c of COINS) {
    const bars = (await fetchCandles(c, '4h', from, now)).filter((b) => b.t <= lastOpen);
    if (bars.at(-1)?.t !== lastOpen) throw new Error(`${c}: the bar of ${new Date(lastOpen).toISOString()} is not in yet`);
    if (bars.length < barsNeeded()) throw new Error(`${c}: only ${bars.length} bars`);
    out[c] = bars.map((b) => b.c);
  }
  return out;
}

export function makeBot({ api, commit8, file, now = Date.now, market = { closedBars, mids }, dryRun = false }) {
  let state;
  try {
    state = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') throw e; // a damaged state file must not restart the counter
    state = { seq: 0, day: null, dayEquity: null, plannedDay: null, weights: {}, passes: 0, braked: false };
  }
  const save = () => {
    writeFileSync(`${file}.tmp`, JSON.stringify(state, null, 1));
    renameSync(`${file}.tmp`, file);
  };
  let specs;

  async function send(o) {
    state.seq += 1;
    save(); // on disk before it leaves: a crash can skip a number, never reuse one
    const order = { client_order_id: `mf1.${commit8}.${state.seq}`, asset_class: 'crypto', type: 'market', time_in_force: 'gtc', ...o };
    if (dryRun) return log('dry', JSON.stringify(order));
    try {
      const { order: got } = await api.order(order);
      log('order', got.client_order_id, got.side, got.qty, got.symbol, got.status);
    } catch (e) {
      if (!e.status) throw e;
      log('refused', order.client_order_id, o.side, o.qty, o.symbol, e.message);
    }
  }

  async function tick() {
    const today = new Date(now()).toISOString().slice(0, 10);
    const equity = Number((await api.account()).equity);
    if (!(equity > 0)) throw new Error('no equity figure');
    if (state.day !== today) Object.assign(state, { day: today, dayEquity: equity });
    const dayReturn = equity / state.dayEquity - 1;

    let did = 'hold';
    if (state.plannedDay !== today) {
      const w = targetWeights(await market.closedBars(now()));
      state.weights = Object.fromEntries(Object.entries(w).map(([c, x]) => [symbolOf(c), x]));
      Object.assign(state, { plannedDay: today, passes: PASSES, braked: false });
      log('targets', JSON.stringify(w), 'equity', equity.toFixed(2));
      did = 'rebalance';
    } else if (dayReturn <= BRAKE && !state.braked) {
      state.weights = Object.fromEntries(Object.entries(state.weights).map(([s, x]) => [s, x / 2]));
      Object.assign(state, { braked: true, passes: PASSES });
      log('brake: day at', `${(100 * dayReturn).toFixed(2)}%`, 'book halved');
      did = 'brake';
    }
    save();
    if (state.passes === 0) return did;
    if ((await api.openOrders()).some((o) => o.symbol.includes('-PERP.'))) return 'working';

    specs ??= Object.fromEntries((await api.perps()).map((i) => [i.symbol, i]));
    const px = await market.mids();
    const held = Object.fromEntries((await api.positions()).filter((p) => p.instrument_type === 'perp' || p.symbol.includes('-PERP.')).map((p) => [p.symbol, p.qty]));
    const orders = planOrders({ equity, held, weights: state.weights, prices: Object.fromEntries(COINS.map((c) => [symbolOf(c), px[c]])), specs });
    state.passes = orders.length ? state.passes - 1 : 0;
    save();
    for (const o of orders) await send(o);
    if (!orders.length) log('on target, equity', equity.toFixed(2));
    return did === 'hold' && orders.length ? 'finish fills' : did;
  }
  return { tick, state };
}

/** The commit this checkout runs. Edited source is refused, so a tag always names the code that sent the order. */
function runningCommit() {
  const git = (...a) => execFileSync('git', ['-C', ROOT, ...a], { encoding: 'utf8' }).trim();
  const dirty = git('status', '--porcelain', '--', 'src');
  if (dirty) throw new Error(`src/ differs from the commit:\n${dirty}`);
  return git('rev-parse', 'HEAD').slice(0, 8);
}

async function main() {
  const dir = process.env.STATE_DIR ?? join(ROOT, 'state');
  mkdirSync(dir, { recursive: true });
  const dryRun = process.env.DRY_RUN === '1';
  const commit8 = dryRun ? '00000000' : runningCommit();
  const bot = makeBot({ api: venue({ key: readKey() }), commit8, file: join(dir, dryRun ? 'dry.json' : 'state.json'), dryRun });
  log(`up, tagging mf1.${commit8}.*, last order ${bot.state.seq}`);
  let last;
  while (Date.now() < RACE_END) {
    try {
      const did = await bot.tick();
      if (did !== last) log(did);
      last = did;
    } catch (e) {
      log('tick failed:', e.message);
    }
    if (process.env.ONCE === '1') return;
    await new Promise((r) => setTimeout(r, TICK_MS));
  }
  log('race over');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
