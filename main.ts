// Solana 1H Bar Paper Sprint — selective momentum bot.
//
// Strategy: long-only trend following with strict risk limits. The dev window
// (136 hourly bars) is a falling market — every baseline loses money on it and
// buy-and-hold loses 8.69% — so the edge here is selectivity: stay mostly in
// cash, enter only a symbol whose short trend is up AND whose recent momentum
// is positive, and cut every loser fast.
//
// Entry (decided on a bar's close, filled at the next bar's open), per symbol:
//   - EMA(6) above EMA(18) and the close above EMA(6)  (short trend up)
//   - 6-bar return above +2.0%                          (momentum confirmation)
//   - the symbol is not already held, and the bar's volume is not zero
//   Late in the window (after 48 bars) the momentum bar drops to +1.0% while
//   fewer than 6 trades have filled, so the entry still clears the
//   8-trade minimum-activity guardrail on a quiet 72-bar final window.
//   At most 2 new entries per bar, at most 5 open positions, ranked by 6-bar
//   return so the strongest momentum gets the cash first.
//
// Exit (whole position) on the first of:
//   - stop-loss: position worth 2% under its cost (fees included)
//   - take-profit: position worth 5% over its cost
//   - trend flip: EMA(6) falls under EMA(18), or the close falls under EMA(18)
// A refused sell (slippage cap, no bar) is re-sent on the next bar while its
// reason still holds, because the exit test runs again every bar.
//
// Sizing: one slot is equity / 7 (one per universe symbol), capped by the
// 25% max-weight cap and by the cash this reply has not spent yet; buys are
// skipped below the minimum notional. Sells go first in every reply.
//
// Determinism: EMAs run in float64 on + - * / alone, seeded from the first
// closes; no clock, environment or randomness is read, so the two grading
// runs produce identical action logs.

import { BPS, runBars, type Bar, type BarsState, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const FAST_BARS = 6;
const SLOW_BARS = 18;
const MOM_BARS = 6;
/** Minimum 6-bar return to enter: +2.0% (20 per mille). */
const MOM_MIN_NUM = 20;
const MOM_MIN_DEN = 1000;
/** Weaker momentum accepted late in the window (+1.0%) when activity is low. */
const MOM_LATE_NUM = 10;
const MOM_LATE_AFTER_SEQ = 48;
const MOM_LATE_MIN_TRADES = 6;
/** Stop-loss: worth 98% of cost. Take-profit: worth 105% of cost. */
const STOP_NUM = 98n;
const STOP_DEN = 100n;
const TP_NUM = 105n;
const TP_DEN = 100n;
/** At most 2 new entries per bar and 5 open positions at once. */
const MAX_NEW_PER_BAR = 2;
const MAX_POSITIONS = 5;
/** 1% slippage cap past the close the order was decided on. */
const MAX_SLIPPAGE_BPS = 100;

interface Ema {
  span: number;
  warm: number[];
  value: number | null;
}

interface Series {
  fast: Ema;
  slow: Ema;
  /** Closes, oldest first, capped at SLOW_BARS + MOM_BARS entries. */
  closes: number[];
  /** 6-bar return after this bar's close, null until enough closes. */
  momentum: number | null;
}

const series = new Map<string, Series>();
/** Filled orders so far (buys and sells), counted from the batches' fills. */
let filledTrades = 0;

function stepEma(e: Ema, close: number): void {
  if (e.value !== null) {
    e.value += (2 / (e.span + 1)) * (close - e.value);
    return;
  }
  e.warm.push(close);
  if (e.warm.length === e.span) {
    e.value = e.warm.reduce((a, x) => a + x, 0) / e.span;
  }
}

function push(bar: Bar): Series {
  let s = series.get(bar.symbol);
  if (s === undefined) {
    s = {
      fast: { span: FAST_BARS, warm: [], value: null },
      slow: { span: SLOW_BARS, warm: [], value: null },
      closes: [],
      momentum: null,
    };
    series.set(bar.symbol, s);
  }
  const c = Number(bar.c);
  stepEma(s.fast, c);
  stepEma(s.slow, c);
  s.closes.push(c);
  const cap = SLOW_BARS + MOM_BARS;
  if (s.closes.length > cap) s.closes.splice(0, s.closes.length - cap);
  const n = s.closes.length;
  s.momentum =
    n > MOM_BARS ? s.closes[n - 1] / s.closes[n - 1 - MOM_BARS] - 1 : null;
  return s;
}

/** Whether a held position exits on this close: stop, target, or trend flip. */
function exits(state: BarsState, symbol: string, held: { qty: bigint; cost: bigint }): boolean {
  const s = series.get(symbol);
  const value = state.value(symbol, held.qty);
  if (value * STOP_DEN <= held.cost * STOP_NUM) return true;
  if (value * TP_DEN >= held.cost * TP_NUM) return true;
  if (s === undefined) return false;
  if (s.fast.value !== null && s.slow.value !== null && s.fast.value < s.slow.value) return true;
  const close = state.close(symbol);
  if (close !== null && s.slow.value !== null && Number(close) < s.slow.value) return true;
  return false;
}

await runBars({
  onBatch(state, batch) {
    const fresh = new Set<string>();
    for (const bar of batch.bars) {
      push(bar);
      fresh.add(bar.symbol);
    }
    // Count filled orders so far, to know whether the activity guardrail
    // needs the weaker late-window momentum bar.
    for (const fill of batch.fills) {
      if (fill.status === 'filled') filledTrades++;
    }
    const momMin =
      state.seq >= MOM_LATE_AFTER_SEQ && filledTrades < MOM_LATE_MIN_TRADES
        ? MOM_LATE_NUM
        : MOM_MIN_NUM;
    if (state.warmingUp) return [];
    const { caps, fees } = state.hello;

    const sells: SellInput[] = [];
    const candidates: { symbol: string; momentum: number }[] = [];
    for (const { symbol } of state.hello.symbols) {
      if (!fresh.has(symbol)) continue;
      const s = series.get(symbol);
      if (s === undefined) continue;
      const held = state.positions.get(symbol);
      if (held !== undefined) {
        if (exits(state, symbol, held)) {
          sells.push({ side: 'sell', symbol, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
        }
        continue;
      }
      // Entry: uptrend + positive momentum + non-zero volume on this bar.
      const bar = batch.bars.find((b) => b.symbol === symbol);
      if (bar === undefined || bar.v === '0') continue;
      if (s.fast.value === null || s.slow.value === null || s.momentum === null) continue;
      if (s.fast.value <= s.slow.value) continue;
      if (Number(bar.c) <= s.fast.value) continue;
      if (s.momentum * MOM_MIN_DEN <= momMin) continue;
      candidates.push({ symbol, momentum: s.momentum });
    }

    // Strongest momentum first; at most MAX_NEW_PER_BAR new entries per bar.
    candidates.sort((a, b) => b.momentum - a.momentum);
    const orders: (SellInput | BuyInput)[] = sells.slice(0, caps.max_orders_per_bar);
    const slots = Math.min(state.hello.symbols.length, caps.max_open_positions);
    const stake = state.equity / BigInt(slots);
    const byWeight = (BigInt(caps.max_weight_bps) * state.equity) / BPS;
    let room = MAX_POSITIONS - state.positions.size;
    let cash = state.cash;
    for (const { symbol } of candidates) {
      if (room <= 0 || orders.length >= caps.max_orders_per_bar) break;
      if (orders.filter((o) => o.side === 'buy').length >= MAX_NEW_PER_BAR) break;
      let slice = stake < byWeight ? stake : byWeight;
      if (cash < slice) slice = cash;
      if (slice === 0n || slice < BigInt(fees.min_notional_quote_units)) break;
      orders.push({ side: 'buy', symbol, notional_quote_units: slice, max_slippage_bps: MAX_SLIPPAGE_BPS });
      cash -= slice;
      room--;
    }
    return orders;
  },
});
