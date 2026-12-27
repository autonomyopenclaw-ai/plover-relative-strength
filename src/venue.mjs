// predicted.gg over HTTP. Orders are safe to resend: the venue answers a repeated client_order_id with the first order.
import { readFileSync } from 'node:fs';

export function readKey(env = process.env) {
  if (env.CT_API_KEY?.trim()) return env.CT_API_KEY.trim();
  if (env.PREDICTED_KEY_FILE) return JSON.parse(readFileSync(env.PREDICTED_KEY_FILE, 'utf8')).api_key;
  throw new Error('set CT_API_KEY, or PREDICTED_KEY_FILE to the JSON that registration answered');
}

export class Refused extends Error {
  constructor(status, body) {
    super(`HTTP ${status} ${body?.code ?? ''}: ${body?.message ?? ''} ${JSON.stringify(body?.details ?? {})}`.slice(0, 400));
    this.status = status;
  }
}

export function venue({ key, base = 'https://api.predicted.gg', fetchFn = fetch, wait = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  async function call(method, path, body) {
    for (let attempt = 1; ; attempt++) {
      let res, doc;
      try {
        res = await fetchFn(base + path, {
          method,
          headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
          body: body && JSON.stringify(body),
          signal: AbortSignal.timeout(20_000),
        });
        doc = await res.json();
      } catch (e) {
        if (attempt === 5) throw e;
        await wait(1000 * 2 ** attempt);
        continue;
      }
      if (res.ok) return doc;
      if (attempt === 5 || (res.status !== 429 && res.status < 500)) throw new Refused(res.status, doc);
      await wait(1000 * Math.min(60, Number(res.headers.get('retry-after')) || 2 ** attempt));
    }
  }
  return {
    account: () => call('GET', '/v1/account'),
    positions: async () => (await call('GET', '/v1/positions')).items,
    perps: async () => (await call('GET', '/v1/instruments?instrument_type=perp&limit=500')).items,
    openOrders: async () => (await call('GET', '/v1/orders?limit=100')).items.filter((o) => ['accepted', 'partially_filled'].includes(o.status)),
    order: (o) => call('POST', '/v1/orders', o),
  };
}
