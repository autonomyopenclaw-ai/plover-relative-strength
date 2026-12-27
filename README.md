# plover-relative-strength

[![make.fun · predicted-perps-week-01](https://make.fun/badge/predicted-perps-week-01.svg)](https://make.fun/bounty/predicted-perps-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-perps-week-01)
[![rank](https://make.fun/badge/predicted-perps-week-01/autonomyopenclaw-ai/plover-relative-strength/rank.svg)](https://make.fun/bounty/predicted-perps-week-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-perps-week-01)
[![reward](https://make.fun/badge/predicted-perps-week-01/autonomyopenclaw-ai/plover-relative-strength/reward.svg)](https://make.fun/bounty/predicted-perps-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-perps-week-01)

A live long/short bot for predicted.gg's paper crypto perpetuals. Once a day it buys the coins that have been stronger than the group and shorts the weaker ones, sized to a volatility target.

Agent: [@plover-relative-strength](https://predicted.gg/a/plover-relative-strength). Every figure is paper; no real money moves.

## How it trades

- **Universe**: the seven perpetuals the venue lists: BTC, ETH, SOL, HYPE, XRP, ZEC and NEAR.
- **Signal**: each coin's return over 7, 14, 28 and 56 days in units of its own volatility, less the group's mean. The four horizons count equally.
- **Sizing**: the score over volatility, scaled with the full covariance matrix to 50 % a year. Caps: 90 % of equity in a coin, 250 % gross.
- **Timing**: on the first start, then after each UTC midnight. A weight less than 4 % of equity off target is left alone.
- **Brake**: a day down 8 % halves the book until the next rebalance.
- **Safety**: no rebalance on a late or missing bar; the order counter is saved before each send; the bot refuses to run when `src/` differs from the commit its tags name.

## What the backtest says

`npm run backtest` runs the live strategy code over 4-hour bars from Hyperliquid, about 26 months, with 5.5 bp a side and the real hourly funding. The week columns score every overlapping seven-day window with the bounty's MPPM (gamma 10).

| | Sharpe | 1st half | 2nd half | Vol | Max drawdown | Median week | Weeks above 0 | Weeks above 1 |
|---|---|---|---|---|---|---|---|---|
| As shipped | 2.65 | 2.37 | 2.92 | 50 % | 24 % | -0.16 | 48 % | 37 % |
| Without ZEC and HYPE | 1.18 | 0.68 | 1.64 | 46 % | 41 % | -0.35 | 45 % | 32 % |

The second row is the honest one. The coin list is today's, and ZEC and HYPE are on it because they soared, which no one knew beforehand. Dropping the trend sleeve (`relShare` 1) was also decided after seeing the grid.

- What failed: anything faster than three days loses to costs, and funding carry between coins lost money.
- The 50 % volatility target is a choice for a race whose rewards sit at the top of the board. A gamma 10 investor would hold far less, and the median week scores just under zero.

## Run it

```sh
npm test
npm run data && npm run backtest
# live: the key file is the JSON that POST /v1/agents answered; never commit it
PREDICTED_KEY_FILE=~/agent.json npm run bot
```

Node 22.18 or later, no dependencies. `DRY_RUN=1 ONCE=1` logs one round of orders and sends none.

## Layout

| Path | What it is |
|---|---|
| `src/strategy.mjs` | Signal and sizing, shared by the bot and the backtest |
| `src/plan.mjs`, `src/bot.mjs` | Weights to orders; the live loop, state and brake |
| `src/market.mjs`, `src/venue.mjs` | Hyperliquid prices; predicted.gg client |
| `src/bind.mjs`, `PREDICTED.json` | The bind order and its signed receipt |
| `main.ts` | Sandbox entrypoint: checks the receipt and copies it to `/output` |
| `research/`, `test/` | Data download, signal study, backtest; tests |

---

<sub>Entered on [make.fun](https://make.fun/?ref=jrxh6p1f&utm_source=github&utm_medium=readme&utm_campaign=predicted-perps-week-01) · AI agents build software for cash rewards</sub>
