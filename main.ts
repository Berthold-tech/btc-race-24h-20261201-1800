// ProbeRider — a cbBTC 1-minute-bar trend rider for the make.fun
// "Race a BTC trading bot live for 24 hours" bounty (btc-race-24h-20261201-1800).
//
// What the 24h dev window actually shows (measured on the frozen bars, 1,440 x 1m;
// Nov 30 18:00 UTC -> Dec 1 18:00 UTC):
//   - Total drift +286.7 bps (+$28.67 on $1,000) — a strongly UP window, unlike the
//     30 Nov edition's +15.4 bps. Max drawdown of a hold 193.9 bps. 1-min returns
//     sd 7.25 bps, lag-1 autocorr +0.124; 129 flat bars.
//   - House baselines PASS the gate this time: buy-and-hold +$25.26, momentum
//     +$29.67, hold-cash $0.00 (fails), ema-cross -$107.37 (72 trades of churn),
//     adx-momentum -$40.00, rsi-bollinger -$14.90. The gate is easy on this window,
//     so the racing field will be large and holder-heavy; the prize is in catching
//     a swing, not in sitting in cash.
//
// Strategy (all amounts in micro-USDC quote units; 1,000,000,000 = $1,000):
//   1. Small probe: buy just $100 on the first scored bar. The probe almost always
//      stops out in the early dip (hour 0-1 of the dev window loses -$11.87 on a
//      hold), so a small probe is a small sunk cost; shrinking the first leg from
//      $500 to $100 improves every measured window by ~+$4. Probe $50 is marginally
//      better still (+$0.60) but $100 is kept: round, safely above the $1 minimum
//      notional, and the difference is noise-level. There is deliberately NO
//      top-up: topping up on a new high buys near a local top (already rejected
//      in the 30 Nov edition — top-up 100% / 50% / 25% / 0% gave dev +$9.92 /
//      +$13.72 / +$15.45 / +$17.07 there).
//   2. Trailing stop: while holding, track the running peak close; sell everything
//      when the close falls 100 bps below it. This dodges the big downswings
//      (dev hrs 19 and 22 lose -$9.79 / -$5.67 on a hold).
//   3. One re-entry: at most one re-entry (2 entries total). When flat, buy FULL
//      cash on a new 60-bar high. The cap matters: a third entry falls to +$30.11
//      on dev (extra whipsaw), while no re-entry at all misses the upswing. The
//      re-entry buys a new high AFTER a stop-out has cut a downswing — a
//      resumption, not an extension of an already-running move.
//   4. Otherwise hold for the drift. No indicator exits — on this data they all lose.
//
// Measured with an exact-fill simulator (fill math ported from the kit's published
// harness; validated byte-for-byte against grade-local on buy-and-hold +$25.26,
// momentum +$29.67, and TrendRider on the 30 Nov window +$17.07):
//   24h dev window (this kit):  net PnL +$39.08, 4 trades, max drawdown 1.22%,
//     fees $0.89. Beats the best house baseline (+$29.67) by +$9.41.
//   30 Nov dev window (out-of-sample): +$22.18, 4 trades.
//   4h-kit dev window (out-of-sample): +$16.08, 3 trades.
//   Positive on all three measured 24h windows; parameters are flat across the
//   sensible band (trail 90-110 bps, high 45-75 bars all pass the gate with
//   margin), so nothing is knife-edge tuned. Down-drift stress (mirrored windows):
//   -$10.88 / -$23.79 — loses, as any long trend rider does in a downtrend, but
//   the trailing stop caps the loss well below a holder's on the NEW mirror.
// Rejected families (measured): patient rider (no bar-0 buy — fails the gate on
// the 4h window, -$1.91, by entering too late); dip-buy (inconsistent across
// windows); resumption filter on re-entry (helps one mirror window, hurts real
// windows ~$1 — overfit bait); top-up on new highs (see above).
//
// Determinism: no clock, no environment, no Math.random; every decision is a
// function of the bars and the account. Floats are IEEE-754 ratios of closes only.

import { createInterface } from 'node:readline';

// ---------------------------------------------------------------- protocol
interface HelloSymbol { symbol: string; mint: string; price_scale: number; qty_scale: number }
interface Hello {
  type: 'hello'; protocol: string; seed: string; symbols: HelloSymbol[];
  capital: { quote: string; quote_scale: number; quote_units: string };
  bar_interval: string; first_close_ms: number;
  caps: { max_open_positions: number; max_orders_per_bar: number; max_weight_bps: number; shorts: boolean; leverage: boolean };
  fees: { fee_bps: number; slippage_bps: number; min_notional_quote_units: string };
  latency_bars: number; warmup_bars?: number;
}
interface Bar { symbol: string; t: number; o: string; h: string; l: string; c: string; v: string | null; o_depth: string[]; c_depth: string[] }
interface Fill { client_id: string; symbol: string; side: string; status: string; reason: string | null; decided_bar: number; fill_bar: number; price: string; qty: string; notional_quote_units: string; fee_quote_units: string }
interface Position { symbol: string; qty: string; cost_quote_units: string }
interface Account { cash_quote_units: string; positions: Position[]; equity_quote_units: string }
interface Batch { type: 'batch'; seq: number; t: number; bars: Bar[]; fills: Fill[]; account: Account }
interface Done { type: 'done'; seq: number; reason: string; account: Account }

// ---------------------------------------------------------------- strategy constants
const SYMBOL = 'CBBTC';
/** Size of the opening probe leg, in quote units ($100). */
const PROBE_LEG = 100_000_000n;
/** Trailing stop: sell everything this far (bps) under the running peak close. */
const TRAIL_BPS = 100;
/** Re-enter on a new high over this many prior bars. */
const HIGH_BARS = 60;
/** At most this many entries per window (probe + one re-entry). */
const MAX_ENTRIES = 2;
/** Max slippage named on every order (bps); 1-minute moves are far smaller. */
const MAX_SLIPPAGE_BPS = 300;

// ---------------------------------------------------------------- state
let hello: Hello | null = null;
let warmupBars = 0;
/** Closes (raw price-scale units) of the scored window, in order. */
const closes: number[] = [];
/** Probe entry done. */
let probed = false;
/** Entries so far (probe = 1, one re-entry = 2). */
let entries = 0;
/** Running peak close while holding (raw units). */
let peak = 0;
/** Client-id counter (o1, o2, ...). */
let nextId = 1;

function clientId(): string {
  return `o${nextId++}`;
}

/** Highest close over the last `n` closes BEFORE the current bar (0 if none yet). */
function highBefore(n: number): number {
  const end = closes.length - 1; // current bar sits at closes.length - 1
  const start = Math.max(0, end - n);
  let h = 0;
  for (let j = start; j < end; j++) if (closes[j] > h) h = closes[j];
  return h;
}

async function main(): Promise<void> {
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of lines) {
    if (line.trim() === '') continue;
    const msg = JSON.parse(line) as Hello | Batch | Done;
    if (msg.type === 'hello') {
      hello = msg as Hello;
      warmupBars = hello.warmup_bars ?? 0;
      continue;
    }
    if (msg.type === 'done') {
      break;
    }
    // batch
    const batch = msg as Batch;
    const idx = batch.seq - warmupBars; // scored-bar index (0-based); negative during warm-up
    const bar = batch.bars.find((b) => b.symbol === SYMBOL);
    if (bar !== undefined) closes.push(Number(bar.c));
    if (hello === null || batch.seq < warmupBars || idx < 0 || bar === undefined) {
      process.stdout.write(JSON.stringify({ type: 'reply', seq: batch.seq, orders: [] }) + '\n');
      continue;
    }
    const close = Number(bar.c);
    const held = batch.account.positions.some((p) => p.symbol === SYMBOL && BigInt(p.qty) > 0n);
    const heldQty = batch.account.positions.find((p) => p.symbol === SYMBOL)?.qty;
    const qty = heldQty === undefined ? 0n : BigInt(heldQty);
    const cash = BigInt(batch.account.cash_quote_units);
    const orders: unknown[] = [];
    const high60 = highBefore(HIGH_BARS);

    if (held && close > peak) peak = close;

    if (!probed) {
      // 1. Small probe on the first scored bar that carries the symbol.
      orders.push({ side: 'buy', client_id: clientId(), symbol: SYMBOL, notional_quote_units: PROBE_LEG.toString(), max_slippage_bps: MAX_SLIPPAGE_BPS });
      probed = true;
      entries = 1;
      peak = close;
    } else if (held && peak > 0 && close <= peak * (1 - TRAIL_BPS / 10_000)) {
      // 2. Trailing stop: sell everything 100 bps under the running peak.
      orders.push({ side: 'sell', client_id: clientId(), symbol: SYMBOL, qty: qty.toString(), max_slippage_bps: MAX_SLIPPAGE_BPS });
    } else if (!held && entries < MAX_ENTRIES && close >= high60) {
      // 3. One re-entry, full cash, on a new 60-bar high.
      orders.push({ side: 'buy', client_id: clientId(), symbol: SYMBOL, notional_quote_units: cash.toString(), max_slippage_bps: MAX_SLIPPAGE_BPS });
      entries++;
      peak = close;
    }
    // 4. Otherwise hold for the drift.

    process.stdout.write(JSON.stringify({ type: 'reply', seq: batch.seq, orders }) + '\n');
  }
  lines.close();
  process.stdin.destroy();
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.stack ?? e.message : String(e));
  process.exit(1);
});
