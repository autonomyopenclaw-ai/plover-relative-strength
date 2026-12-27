// Turns target weights into orders the venue will take.

/** A quantity rounded down to the instrument's increment, as the decimal string an order carries. */
export function floorQty(qty, increment) {
  const step = Number(increment);
  const decimals = (String(increment).split('.')[1] ?? '').length;
  return (Math.floor(qty / step + 1e-9) * step).toFixed(decimals);
}

/**
 * Orders that take the book from `held` ({symbol: signed qty string}) to `weights` ({symbol: signed fraction of equity}).
 * Reductions come first, so they free margin for the rest. A flip is a full close and then an opening. Anything that
 * opens or adds is cut into pieces under the venue's 25 % size cap. Differences under `band` of equity are left alone,
 * except a close.
 */
export function planOrders({ equity, held, weights, prices, specs, band = 0.04, piece = 0.2 }) {
  const cuts = [], adds = [];
  for (const symbol of [...new Set([...Object.keys(held), ...Object.keys(weights)])].sort()) {
    const px = prices[symbol], spec = specs[symbol];
    if (!(px > 0) || !spec) throw new Error(`no price or spec for ${symbol}`);
    const qtyText = String(held[symbol] ?? '0');
    const now = (Number(qtyText) * px) / equity;
    const target = weights[symbol] ?? 0;
    const order = (side, qty) => ({ symbol, side, qty });
    const away = now > 0 ? 'sell' : 'buy';
    let from = now;
    if (now !== 0 && (target === 0 || (now * target < 0 && Math.abs(target - now) >= band))) {
      cuts.push(order(away, qtyText.replace('-', ''))); // the exact string held, so nothing is left over
      from = 0;
    }
    const gap = target - from;
    if (target === 0 || Math.abs(gap) < band) continue;
    if (from !== 0 && Math.abs(target) < Math.abs(from)) {
      cuts.push(order(away, floorQty((Math.abs(gap) * equity) / px, spec.qty_increment)));
      continue;
    }
    const pieces = Math.ceil(Math.abs(gap) / piece);
    const qty = floorQty((Math.abs(gap) * equity) / px / pieces, spec.qty_increment);
    if (Number(qty) < Number(spec.min_qty)) continue;
    for (let i = 0; i < pieces; i++) adds.push(order(gap > 0 ? 'buy' : 'sell', qty));
  }
  return [...cuts, ...adds];
}
