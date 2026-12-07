# Strategy: trend momentum with a drawdown guard

## What the bot trades

ETH, SOL and RAY, each quoted in BTC (pBTC per whole unit), on 15-minute candles.
It starts with 1 BTC of paper money and may hold any mix of the three assets plus BTC.

## The ledger

The bot keeps its own exact ledger in BigInt, and never trusts a number it did not
compute itself:

- the BTC balance,
- each asset's holding (quantity in 10^-12 units),
- the orders still waiting to fill, and each holding's fill price (the open of the
  candle it filled at).

An order decided on a candle fills at the open of that asset's next candle, with a
0.3% fee, so when a line arrives the bot first settles the order waiting on that
asset's previous line at this candle's open: a buy spends `floor(spend * 9970 / 10000)`
and buys `floor(that * 10^12 / open)` units; a sell receives
`floor(floor(qty * open / 10^12) * 9970 / 10000)`. If the line closes later than the
next step, the waiting order never filled and is dropped. Total holdings E is the
BTC balance plus every holding valued at its latest close, recomputed from the ledger
on every line, and every decision is priced off that E. A buy is only sent when its
spend fits in the BTC the bot can still spend (balance less the buys still waiting,
counting a buy decided on an earlier step twice, because the replay has already
filled it while this ledger has not applied it yet).

## Signals

All signals are integer basis-point math on the BTC-quoted closes, so two runs on the
same candles decide identically:

- **Short momentum**: the close against the close 6 candles (90 minutes) ago.
- **Long momentum**: the close against the close 32 candles (8 hours) ago.
- **Deviation**: the close against the mean of the last 24 closes (6 hours).

## Buy

The bot buys an asset it does not hold when the trend is up and the price is not
stretched: short momentum at least +1.00%, long momentum at least 0.00%, and the
close no more than +3.00% above its 24-candle average. It buys 30% of total
holdings per asset, so at most about 90% is ever invested and 10% stays in BTC.
A dip-buy rule (close at least 3.00% under its average with short momentum turning
up) is implemented but switched off: it fired never on the practice window and adds
falling-knife risk, so the trend rule is the only live entry.

A buy is skipped while the drawdown guard is active, for 8 candles after the bot
sold that asset, and in the last 2 steps of the window (no time left to earn the
0.3% fee back).

## Sell

The bot sells 100% of a holding when any of these is true:

- short momentum falls to -2.50% or worse (a real reversal, not 15-minute noise);
- the close falls 4.00% under the fill price (stop-loss);
- the close rises 12.00% over the fill price (take-profit);
- the close stretches 12.00% above its 24-candle average (extreme overextension);
- the drawdown guard trips (below).

## Drawdown guard

The score is the final BTC times (1 - worst drawdown), so a deep drawdown costs as
much as a lost gain. The bot tracks its own equity peak; when equity falls 2.00%
under its peak it sells every holding and blocks new buys for 16 candles (4 hours).
A 2.00% guard was chosen over 1.50% (which fires on ordinary pullbacks and sells
near the bottom) and 5.00% (which lets chop bleed the score) after testing both on
the practice window and on synthetic downtrend, chop, crash and late-rally windows.

## Why so few trades

A round trip costs 0.60% in fees and 15-minute noise is about 0.3-0.45% per candle,
so trading every candle (like the kit's momentum baseline, 440 trades, score 0.62)
bleeds to death. This bot trades only on confirmed multi-hour trends and holds
through noise: 5 filled trades on the practice window.

## Practice result

Practice window 2026-12-01 to 2026-12-04: score 1,052,162,223,594 pBTC, final BTC
1.071207, worst drawdown 1.778%, 5 filled trades.
