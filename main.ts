// Pump.fun Paper Sprint — entrypoint.
//
// Run by the grader as `node /bot/main.ts` (Node 22 strips the types, no
// build step, no dependencies). The SDK shim in vendor/ owns the wire
// protocol (agent-fun/replay/v2); the strategy in strategy.ts decides the
// orders. All strategy parameters live in strategy.ts; this file only wires
// the two together and logs a one-line summary to stderr when done.
//
// Strategy in one line: 0.01 SOL into a coin the first time its real SOL
// reserve crosses 1 SOL; out at +22%, at -40%, or after 10 slots;
// at most 5 coins at once, one entry per mint.

import { runBot, LAMPORTS_PER_SOL } from './vendor/makefun-bot.ts';
import { Scalper } from './strategy.ts';

const scalper = new Scalper();
let buys = 0;
let sells = 0;

await runBot({
  onBatch(state, batch) {
    const orders = scalper.decide(state, batch);
    for (const order of orders) {
      if (order.side === 'buy') buys += 1;
      else sells += 1;
    }
    return orders;
  },
  onDone(state) {
    const start = BigInt(state.hello.capital.lamports);
    const end = state.cash;
    const pnlSol = Number(end - start) / Number(LAMPORTS_PER_SOL);
    console.error(
      `[paper-sprint] done: cash=${end} pnl_sol=${pnlSol.toFixed(6)} ` +
        `buys=${buys} sells=${sells} ` +
        `positions=${state.positions.size}`,
    );
  },
});
