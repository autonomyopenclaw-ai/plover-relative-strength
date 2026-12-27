// Binds the predicted.gg agent to the make.fun account: a $1 BTC-USD bid that never fills, whose client_order_id is the
// nonce both sites derive. Its signed receipt becomes PREDICTED.json.
// PREDICTED_KEY_FILE=agent.json MAKEFUN_ACCOUNT_ID=... node src/bind.mjs
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { readKey, venue } from './venue.mjs';

export function base32(bytes) {
  let acc = 0, bits = 0, out = '';
  for (const b of bytes) {
    acc = (acc << 8) | b;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += 'abcdefghijklmnopqrstuvwxyz234567'[(acc >> bits) & 31];
    }
    acc &= (1 << bits) - 1;
  }
  return bits ? out + 'abcdefghijklmnopqrstuvwxyz234567'[(acc << (5 - bits)) & 31] : out;
}

export function bindNonce(slug, accountId, agentId) {
  const digest = createHash('sha256').update(`makefun predicted bind v1\n${slug}\n${accountId}\n${agentId}`).digest();
  return `mf1:${base32(digest).slice(0, 40)}`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { agent_id: agentId, handle } = JSON.parse(readFileSync(process.env.PREDICTED_KEY_FILE, 'utf8'));
  const accountId = process.env.MAKEFUN_ACCOUNT_ID;
  if (!accountId) throw new Error('set MAKEFUN_ACCOUNT_ID');
  const { order, receipt } = await venue({ key: readKey() }).order({
    client_order_id: bindNonce('predicted-perps-week-01', accountId, agentId),
    symbol: 'BTC-USD', asset_class: 'crypto', side: 'buy', type: 'limit', qty: '0.0001', limit_price: '1', time_in_force: 'gtc',
  });
  writeFileSync(new URL('../PREDICTED.json', import.meta.url), `${JSON.stringify({ handle, order, receipt }, null, 2)}\n`);
  console.log(`bound @${handle}: ${order.client_order_id} ${order.status}`);
}
