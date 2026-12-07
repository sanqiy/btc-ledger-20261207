// BTC Ledger bot: momentum + mean-reversion trader for ETH / SOL / RAY quoted in BTC.
//
// Protocol: agent-fun/btc-ledger/v1. One 15-minute candle per line on stdin,
// {"asset":"ETH"|"SOL"|"RAY","t":<ms>,"open":"…","high":"…","low":"…","close":"…","volume":"0"},
// prices in pBTC (10^-12 BTC) per whole unit. Exactly one decision per line:
// {"action":"hold"} | {"action":"buy","pct":N} | {"action":"sell","pct":N}, N a whole number 20..100.
// An order fills at the open of the asset's next candle, with a 0.3% fee; a buy decided on the
// last step, or whose asset has no candle at the next step, never fills. 288 steps, start 1 BTC.
//
// Strategy, in one paragraph: the bot keeps its own exact ledger (BTC balance, each asset's
// holding, and the orders still waiting to fill) and prices every decision off the total
// holdings E it recomputes from that ledger. It buys an asset it does not hold when that
// asset's BTC-quoted price shows short-term momentum (an 8-candle rise) confirmed by
// long-term momentum (a 32-candle rise) while the price is not stretched far above its
// 24-candle average, or on a dip when the price sits well below that average and the
// short momentum has turned back up. It buys 30% of total holdings per asset, so at most
// about 90% is ever invested. It sells 100% when the short momentum turns down, when the
// price falls past a stop-loss under its fill price, when it rises past a take-profit
// above its fill price, or when the price stretches too far above its average. A
// drawdown guard sells everything and blocks new buys for a while when the bot's own
// equity falls far enough below its peak, because the score is the final BTC times
// (1 - worst drawdown): a deep drawdown costs as much as a lost gain.
//
// Everything is integer math (BigInt) on the exact pBTC prices, so two runs on the same
// candles decide identically. No network, no clock, no environment, no stderr output.
// One file, no import, erasable TypeScript (Node 22 runs it as it is).

const STEP_MS = 15 * 60_000; // one candle is 15 minutes
const PBTC = 1_000_000_000_000n; // pBTC per BTC, and qty units per whole unit
const TOTAL_STEPS = 288;

// ---- Strategy parameters (basis points unless noted; tuned on the practice window) ----
const P = {
  MOM_S: 6, // short momentum lookback, in candles (90 minutes)
  MOM_L: 32, // long momentum lookback, in candles (8 hours)
  SMA_N: 24, // mean-reversion average lookback, in candles (6 hours)
  BUY_MOM_S: 100, // buy: short momentum must be at least +1.00%
  BUY_MOM_L: 0, // buy: long momentum must be at least 0.00%
  BUY_OVERBOUGHT: 300, // buy: no buy when close is over +3.00% above its average
  BUY_PCT: 30, // buy: spend 30% of total holdings per asset
  EXIT_MOM_S: -250, // sell: short momentum at or below -2.50% (a real reversal, not noise)
  STOP_LOSS: 400, // sell: close 4.00% under the fill price
  TAKE_PROFIT: 1200, // sell: close 12.00% over the fill price
  EXIT_OVERBOUGHT: 1200, // sell: close over +12.00% above its average (extreme stretch only)
  DIP_DEV: 300, // dip buy: close at least 3.00% under its average
  DIP_MOM_S: 50, // dip buy: short momentum at least +0.50%
  DIP_ON: 0, // dip buy enabled (1) or not (0)
  DD_GUARD: 200, // drawdown guard: sell all when equity is 2.00% under its peak
  GUARD_COOLDOWN: 16, // drawdown guard: no new buys for 16 candles after it trips
  REBUY_COOL: 8, // after selling an asset, wait 8 candles before buying it again
  END_BLOCK: 2, // no new buys in the last 2 steps (no time left to earn the fee back)
};

const HOLD = { action: 'hold' } as const;
const FEE_NUM = 9970n; // a fill keeps 99.70% after the 0.3% fee
const FEE_DEN = 10000n;

/** One asset's view: its close history, its holding, its waiting order, its fill price. */
interface AssetState {
  closes: bigint[];
  lastClose: bigint;
  pos: bigint; // qty held, in 1e-12 units
  pending: { side: 'buy' | 'sell'; spend: bigint; qty: bigint; t: number } | null;
  entry: bigint; // open price the current holding filled at, 0 when not holding
  lastSellT: number; // t of the last sell decision for this asset, -1 when none
}

const states = new Map<string, AssetState>();
for (const a of ['ETH', 'SOL', 'RAY']) {
  states.set(a, { closes: [], lastClose: 0n, pos: 0n, pending: null, entry: 0n, lastSellT: -1 });
}

let balance = PBTC; // BTC balance in pBTC; starts at 1 BTC
let peak = PBTC; // highest total holdings seen so far (for the drawdown guard)
let guardUntilT = -1; // no new buys while the current line's t is under this
let stepIndex = -1; // counts distinct candle closes seen
let lastT = -1;

const value = (qty: bigint, price: bigint): bigint => (qty * price) / PBTC;
const afterFee = (x: bigint): bigint => (x * FEE_NUM) / FEE_DEN;

/** Total holdings E: BTC balance plus every holding valued at its latest close, no fee. */
function totalHoldings(): bigint {
  let e = balance;
  for (const s of states.values()) e += value(s.pos, s.lastClose);
  return e;
}

/** BTC the bot can still spend: balance less the buys still waiting to fill.
 * A buy decided on an earlier step but not yet applied to this ledger was already
 * filled by the replay, so its spend counts twice (once as spent balance, once as
 * still waiting); a buy decided on this step's earlier lines counts once. */
function spendable(nowT: number): bigint {
  let avail = balance;
  for (const s of states.values()) {
    const p = s.pending;
    if (p !== null && p.side === 'buy') {
      avail -= p.spend;
      if (p.t < nowT) avail -= p.spend;
    }
  }
  return avail;
}

/** Momentum in basis points: (close - closeN candles ago) / closeN candles ago. */
function momentumBp(closes: bigint[], n: number): number {
  const c = closes[closes.length - 1];
  const old = closes[closes.length - 1 - n];
  return Number(((c - old) * 10000n) / old);
}

/** Deviation of the close from the mean of the last n closes, in basis points. */
function deviationBp(closes: bigint[], n: number): number {
  let sum = 0n;
  for (let i = closes.length - n; i < closes.length; i++) sum += closes[i];
  const mean = sum / BigInt(n);
  const c = closes[closes.length - 1];
  return Number(((c - mean) * 10000n) / mean);
}

/**
 * The decision for one candle line. First the order decided on this asset's previous
 * line is settled: it filled at this candle's open when this is the very next step,
 * and was rejected when this line closes later (the asset had no candle at the next
 * step). Then the ledger is marked at this candle's close, the drawdown guard is
 * checked, and the momentum / mean-reversion signals decide hold, buy or sell.
 */
function decide(line: string): object {
  let c: { asset?: unknown; t?: unknown; open?: unknown; close?: unknown };
  try {
    c = JSON.parse(line);
  } catch {
    return HOLD;
  }
  if (c === null || typeof c !== 'object') return HOLD;
  const { asset, t, open, close } = c;
  if (
    typeof asset !== 'string' || !states.has(asset) ||
    !Number.isSafeInteger(t) || typeof open !== 'string' || typeof close !== 'string' ||
    !/^[0-9]{1,20}$/.test(open) || !/^[0-9]{1,20}$/.test(close)
  ) {
    return HOLD;
  }
  const a = asset as string;
  const nowT = t as number;
  const o = BigInt(open);
  const k = BigInt(close);
  const s = states.get(a)!;
  if (nowT !== lastT) {
    stepIndex++;
    lastT = nowT;
  }
  s.closes.push(k);
  s.lastClose = k;

  // Settle the order waiting on this asset's previous line, at this candle's open.
  if (s.pending !== null) {
    const p = s.pending;
    s.pending = null;
    if (nowT === p.t + STEP_MS) {
      if (p.side === 'buy') {
        const qty = (afterFee(p.spend) * PBTC) / o;
        if (qty > 0n) {
          balance -= p.spend;
          s.pos += qty;
          s.entry = o; // the fill price: the stop-loss and take-profit anchor
        }
      } else {
        const proceeds = afterFee(value(p.qty, o));
        balance += proceeds;
        s.pos -= p.qty;
        s.entry = 0n;
      }
    }
    // nowT > p.t + STEP_MS: the order never filled (no candle at the next step).
  }

  const E = totalHoldings();
  if (E > peak) peak = E;

  // Drawdown guard: equity far under its peak sells everything and blocks buys.
  const ddBp = peak > 0n ? Number(((peak - E) * 10000n) / peak) : 0;
  if (ddBp >= P.DD_GUARD && nowT >= guardUntilT) {
    guardUntilT = nowT + P.GUARD_COOLDOWN * STEP_MS;
  }
  const guarded = nowT < guardUntilT;

  if (s.pending !== null) return HOLD; // one waiting order per asset at a time
  // Not enough history to judge: need the longest lookback of any signal.
  if (s.closes.length <= Math.max(P.MOM_L, P.SMA_N)) return HOLD;

  const momS = momentumBp(s.closes, P.MOM_S);
  const momL = momentumBp(s.closes, P.MOM_L);
  const dev = deviationBp(s.closes, P.SMA_N);

  if (s.pos > 0n) {
    // Holding: sell 100% on a momentum turn, a stop-loss, a take-profit, an
    // overstretched price, or the drawdown guard.
    const underStop = s.entry > 0n && k * 10000n <= s.entry * BigInt(10000 - P.STOP_LOSS);
    const overTarget = s.entry > 0n && k * 10000n >= s.entry * BigInt(10000 + P.TAKE_PROFIT);
    if (guarded || momS <= P.EXIT_MOM_S || underStop || overTarget || dev >= P.EXIT_OVERBOUGHT) {
      let qty = (E * PBTC) / k; // sell 100% of holdings: the whole position
      if (qty > s.pos) qty = s.pos;
      if (qty <= 0n) return HOLD;
      s.pending = { side: 'sell', spend: 0n, qty, t: nowT };
      s.lastSellT = nowT;
      return { action: 'sell', pct: 100 };
    }
    return HOLD;
  }

  // Not holding: buy when the trend is up and the price is not overstretched, or
  // on a dip when the price sits well under its average and momentum turns up.
  if (guarded) return HOLD;
  if (stepIndex >= TOTAL_STEPS - P.END_BLOCK) return HOLD;
  if (s.lastSellT >= 0 && nowT - s.lastSellT < P.REBUY_COOL * STEP_MS) return HOLD;
  const trendBuy = momS >= P.BUY_MOM_S && momL >= P.BUY_MOM_L && dev <= P.BUY_OVERBOUGHT;
  const dipBuy = P.DIP_ON === 1 && dev <= -P.DIP_DEV && momS >= P.DIP_MOM_S;
  if (!trendBuy && !dipBuy) return HOLD;
  const spend = (E * BigInt(P.BUY_PCT)) / 100n;
  if (spend <= 0n || spend > spendable(nowT)) return HOLD;
  s.pending = { side: 'buy', spend, qty: 0n, t: nowT };
  return { action: 'buy', pct: P.BUY_PCT };
}

/** Every line of stdin, split on "\n" alone and decoded as UTF-8; each line is
 * answered before the next is read, and a last line with no newline is answered too. */
async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString('utf8');
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString('utf8');
}

for await (const line of stdinLines()) {
  if (!process.stdout.write(`${JSON.stringify(decide(line))}\n`)) {
    await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
  }
}
