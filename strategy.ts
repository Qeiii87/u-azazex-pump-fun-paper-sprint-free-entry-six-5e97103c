// Pump.fun Paper Sprint — small-stake fast-exit scalper.
//
// Idea: new pump.fun coins either run hard in their first minutes or die.
// We buy a tiny fixed stake (0.01 SOL) the first time a coin's real SOL
// reserve crosses 1 SOL — proof real buyers have arrived — and we get out
// fast: take profit at +22%, stop out at -40%, or flatten after 10 slots
// no matter what. At most 5 coins at once, one entry per mint, ever.
//
// Everything is deterministic: no clock, no environment, no randomness.
// Prices come only from the curve reserves the harness reports.
//
// Entry sizing vs the harness caps: buys on one mint in one reply may spend
// at most 1% of that mint's real SOL reserve, and the guardrail needs a
// round trip of at least 0.01 SOL on each of at least 20 coins. At the
// 1 SOL crossing the cap is ~0.01 SOL, so the 0.01 SOL stake sits exactly
// at the cap and satisfies the minimum round trip at the same time.

import type { Batch, BotState, OrderInput } from './vendor/makefun-bot.ts';

/** Fixed stake per coin: 0.01 SOL = 10,000,000 lamports. */
export const STAKE_LAMPORTS = 10_000_000n;
/** Enter when a coin's real SOL reserve first reaches 1 SOL. */
export const ENTRY_REAL_SOL = 1_000_000_000n;
/** Sell when the marked value reaches +22% of the cost basis. */
export const TAKE_PROFIT_BPS = 12_200n;
/** Sell when the marked value falls to -40% of the cost basis. */
export const STOP_LOSS_BPS = 6_000n;
/** Flatten a position this many slots after the buy was decided. */
export const MAX_HOLD_SLOTS = 10;
/** Never hold (or have pending buys on) more than this many coins. */
export const MAX_POSITIONS = 5;
/** Reject a fill worse than the decision-time reserves by more than this. */
export const SLIPPAGE_BPS = 500;

const BPS = 10_000n;

/** Mark value of a holding in lamports, from the curve's virtual reserves. */
export function markValueLamports(
  tokenAmount: bigint,
  virtualQuoteReserves: bigint,
  virtualTokenReserves: bigint,
): bigint {
  if (virtualTokenReserves === 0n) return 0n;
  return (tokenAmount * virtualQuoteReserves) / virtualTokenReserves;
}

export class Scalper {
  /** Last real SOL reserve seen per mint, to spot the 1 SOL crossing. */
  private prevReal = new Map<string, bigint>();
  /** Mints we have ever bought: one entry per mint, no re-entries. */
  private entered = new Set<string>();
  /** Slot each current buy was decided on, for the forced-exit clock. */
  private entrySlot = new Map<string, number>();

  decide(state: BotState, batch: Batch): OrderInput[] {
    const orders: OrderInput[] = [];

    // Exits first: take profit, stop loss, or the forced exit clock.
    for (const [mint, pos] of state.positions) {
      const curve = state.curves.get(mint);
      if (curve === undefined) continue;
      const value = markValueLamports(
        pos.token_amount,
        curve.virtual_quote_reserves,
        curve.virtual_token_reserves,
      );
      const cost = pos.cost_lamports;
      const boughtAt = this.entrySlot.get(mint);
      const agedOut =
        boughtAt !== undefined && state.slot - boughtAt >= MAX_HOLD_SLOTS;
      const takeProfit = value * BPS >= cost * TAKE_PROFIT_BPS;
      const stopLoss = value * BPS <= cost * STOP_LOSS_BPS;
      if (takeProfit || stopLoss || agedOut) {
        orders.push({
          side: 'sell',
          mint,
          token_amount: pos.token_amount,
          max_slippage_bps: SLIPPAGE_BPS,
        });
        this.entrySlot.delete(mint);
      }
    }

    // Entries: a buy trade that pushes a coin's real SOL reserve across
    // 1 SOL for the first time, while we still have a free slot.
    for (const event of batch.events) {
      if (event.event !== 'TradeEvent' || !event.is_buy) continue;
      const real = BigInt(event.real_quote_reserves);
      const prev = this.prevReal.get(event.mint) ?? 0n;
      this.prevReal.set(event.mint, real);
      if (prev >= ENTRY_REAL_SOL) continue;
      if (real < ENTRY_REAL_SOL) continue;
      if (this.entered.has(event.mint)) continue;
      if (state.positions.has(event.mint)) continue;
      const curve = state.curves.get(event.mint);
      if (curve === undefined || curve.complete) continue;
      if (state.maxBuyLamports(event.mint) < STAKE_LAMPORTS) continue;
      const buysPlaced = orders.filter((o) => o.side === 'buy').length;
      if (state.committedPositionCount() + buysPlaced >= MAX_POSITIONS) continue;
      if (state.freeCashLamports() < STAKE_LAMPORTS + state.txFeeLamports()) continue;
      orders.push({
        side: 'buy',
        mint: event.mint,
        quote_lamports: STAKE_LAMPORTS,
        max_slippage_bps: SLIPPAGE_BPS,
      });
      this.entered.add(event.mint);
      this.entrySlot.set(event.mint, state.slot);
    }

    return orders;
  }
}
