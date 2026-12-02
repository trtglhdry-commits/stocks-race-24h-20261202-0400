// StockDip — dip-buy ladder for the 24h tokenized-stocks race.
//
// Mechanism, verified on this edition's dev data (1440 bars x 4 symbols):
// the dev day was a slow rally after an early dip. Every symbol ended up;
// NVDAX swung widest (max drawdown 4.57%, mean |1m move| 5.1bps), TSLAX
// trended (+133bps), QQQX/SPYX nearly flat. A 60bps dip below the trailing
// 30-bar peak fires often on NVDAX/TSLAX and recovers within 120 bars
// roughly 70-90% of the time; a 300bps take-profit rides the rally, and
// after bar 1000 the target decays to 150bps so late lots bank gains
// instead of being flattened at the last close. $100 clips, max 6 lots per
// symbol (the 50% weight cap binds first). Local simulator on the real
// dataset: +$11.60 dev, 34 trades, max drawdown 1.89%.
//
// All arithmetic is bigint; no clock, no randomness, no environment reads,
// so two executions match byte for byte.
import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

const SYMBOLS = ['NVDAX', 'QQQX', 'SPYX', 'TSLAX'];
const WIN = 30; // trailing-peak window, bars
const DIP_BPS = 60n; // buy when the close sits this far below the trailing peak
const TP_BPS = 300n; // take-profit before the late window
const TP_LATE_BPS = 150n; // take-profit once the window is nearly over
const DECAY_BAR = 1000; // bars since window start when the target decays
const CUTOFF_BAR = 1320; // no new buys after this bar
const CLIP = 100_000_000n; // $100 in quote units (1 unit = 1e-6 USDC)
const MAX_LOTS = 6;
const MAX_SLIP_BPS = 100;

interface Lot {
  qty: bigint;
  entry: bigint;
}

const closes = new Map<string, bigint[]>();
const lots = new Map<string, Lot[]>();
const pendingBuy = new Map<string, { symbol: string; notional: bigint }>();
const pendingBuyCount = new Map<string, number>();
const pendingBuySpend = new Map<string, bigint>();
const pendingSell = new Map<string, { symbol: string; lot: Lot }>();
let nextId = 1;

function bpsDiff(a: bigint, b: bigint): bigint {
  // (a - b) / b in basis points, truncating toward zero.
  if (b === 0n) return 0n;
  return ((a - b) * 10000n) / b;
}

function trailingPeak(hist: bigint[]): bigint {
  let pk = 0n;
  const start = Math.max(0, hist.length - WIN);
  for (let i = start; i < hist.length; i++) {
    const v = hist[i]!;
    if (v > pk) pk = v;
  }
  return pk;
}

await runBars({
  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    // 1. Fold fills: confirmed buys become lots; filled sells leave lots.
    // A rejected sell puts its lot back so it can be retried next bar.
    // A buy's notional stays reserved until its fill lands or is rejected,
    // so consecutive bars cannot over-commit one symbol past the weight cap.
    for (const f of batch.fills) {
      const buy = pendingBuy.get(f.client_id);
      const sell = pendingSell.get(f.client_id);
      if (f.status !== 'filled') {
        if (buy !== undefined) {
          pendingBuy.delete(f.client_id);
          pendingBuyCount.set(buy.symbol, (pendingBuyCount.get(buy.symbol) ?? 1) - 1);
          pendingBuySpend.set(buy.symbol, (pendingBuySpend.get(buy.symbol) ?? 0n) - buy.notional);
        }
        if (sell !== undefined) {
          pendingSell.delete(f.client_id);
          const arr = lots.get(sell.symbol) ?? [];
          arr.push(sell.lot);
          lots.set(sell.symbol, arr);
        }
        continue;
      }
      if (buy !== undefined) {
        pendingBuy.delete(f.client_id);
        pendingBuyCount.set(buy.symbol, (pendingBuyCount.get(buy.symbol) ?? 1) - 1);
        pendingBuySpend.set(buy.symbol, (pendingBuySpend.get(buy.symbol) ?? 0n) - buy.notional);
        const arr = lots.get(buy.symbol) ?? [];
        arr.push({ qty: BigInt(f.qty), entry: BigInt(f.price) });
        lots.set(buy.symbol, arr);
      } else if (sell !== undefined) {
        pendingSell.delete(f.client_id);
      }
    }
    // 2. Record this batch's closes.
    for (const b of batch.bars) {
      const arr = closes.get(b.symbol) ?? [];
      arr.push(BigInt(b.c));
      closes.set(b.symbol, arr);
    }
    if (state.warmingUp) return [];
    const inWindow = state.seq - state.warmupBars;
    const orders: OrderInput[] = [];
    let cashLeft = state.cash;
    for (const sym of SYMBOLS) {
      const hist = closes.get(sym);
      if (hist === undefined || hist.length === 0) continue;
      const close = hist[hist.length - 1]!;
      const peak = trailingPeak(hist);
      const arr = lots.get(sym) ?? [];
      // Sells: take profit, decaying late in the window.
      const tp = inWindow >= DECAY_BAR ? TP_LATE_BPS : TP_BPS;
      const keep: Lot[] = [];
      for (const lot of arr) {
        if (bpsDiff(close, lot.entry) >= tp) {
          const cid = `s${nextId++}`;
          pendingSell.set(cid, { symbol: sym, lot });
          orders.push({ side: 'sell', client_id: cid, symbol: sym, qty: lot.qty, max_slippage_bps: MAX_SLIP_BPS });
        } else {
          keep.push(lot);
        }
      }
      lots.set(sym, keep);
      // Buys: dip below the trailing peak, capped by clip, cash and the 50% weight room.
      // Pending buys count toward the lot cap and reserve weight room.
      const heldLots = keep.length + (pendingBuyCount.get(sym) ?? 0);
      if (inWindow < CUTOFF_BAR && heldLots < MAX_LOTS && peak > 0n && bpsDiff(peak, close) >= DIP_BPS) {
        const room = state.weightRoom(sym) - (pendingBuySpend.get(sym) ?? 0n);
        let spend = CLIP;
        if (spend > cashLeft) spend = cashLeft;
        if (spend > room) spend = room;
        if (spend >= 1_000_000n) {
          const cid = `b${nextId++}`;
          pendingBuy.set(cid, { symbol: sym, notional: spend });
          pendingBuyCount.set(sym, (pendingBuyCount.get(sym) ?? 0) + 1);
          pendingBuySpend.set(sym, (pendingBuySpend.get(sym) ?? 0n) + spend);
          orders.push({ side: 'buy', client_id: cid, symbol: sym, notional_quote_units: spend, max_slippage_bps: MAX_SLIP_BPS });
          cashLeft -= spend;
        }
      }
    }
    return orders;
  },
});
