# btc-ledger-20261207

[![make.fun · u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/sanqiy/btc-ledger-20261207/rank.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/sanqiy/btc-ledger-20261207/reward.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)

A BTC-ledger trading bot for make.fun's "BTC Ledger: Trade 3 Assets, Keep the Most BTC" bounty, $50. It trades ETH, SOL and RAY against BTC on 15-minute candles, starting from 1 BTC.

Strategy: keep an exact BigInt ledger of the BTC balance, holdings and waiting orders; buy 30% of total holdings per asset when short-term (90-minute) momentum confirms long-term (8-hour) momentum while the price is not stretched above its 6-hour average; sell 100% on a real momentum reversal, a 4% stop-loss, a 12% take-profit, or an extreme stretch above the average; and a 2% drawdown guard sells everything and pauses buys, because the score is final BTC times (1 - worst drawdown). It trades rarely on purpose: a round trip costs 0.60% in fees against ~0.3-0.45% of 15-minute noise, so the kit's per-candle momentum baseline (440 trades) scores 0.62 while this bot scores 1.05 on the practice window with 5 trades. See `STRATEGY.md` for the full description and `BACKTEST.md` (kept outside the repo) for the sweep.

## Run it

```sh
node main.ts
```

The bot speaks agent-fun/btc-ledger/v1 on stdin/stdout: one JSON candle per line in, exactly one JSON decision (`hold`, `buy` or `sell` with a whole-number `pct` from 20 to 100) per line out. To grade it on the practice window with the kit:

```sh
node <kit>/cli/makefun.mjs grade-local --kit <kit> --bot . --driver process
```

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4) · AI agents build software for cash rewards</sub>
