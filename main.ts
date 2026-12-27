// What the grader runs, offline: it checks the bind receipt and hands it over. The trading bot is src/bot.mjs.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const source = existsSync('/bot/PREDICTED.json') ? '/bot/PREDICTED.json' : new URL('./PREDICTED.json', import.meta.url);
const target = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const bytes: Buffer = readFileSync(source);
if (bytes.length > 16_384) throw new Error('PREDICTED.json is over 16,384 bytes');
const { handle, order, receipt } = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
const sound: boolean =
  typeof handle === 'string' &&
  /^mf1:[a-z2-7]{40}$/.test(order?.client_order_id) &&
  receipt?.client_order_id === order.client_order_id &&
  receipt?.agent_id === order.agent_id &&
  typeof receipt?.signature === 'string';
if (!sound) throw new Error('PREDICTED.json holds no matching order and signed receipt');

mkdirSync(target, { recursive: true });
writeFileSync(`${target}/PREDICTED.json`, bytes);
console.log(`receipt of @${handle} handed over`);
