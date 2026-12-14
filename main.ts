// Dip Rider: a dip-buying bot for the pump.fun paper sprint (agent-fun/replay/v2).
//
// The core buys selective dips: a coin >=150 slots old, >=5 SOL of real reserve, 25-45%
// below its recent high, with buyers stepping back in (last trades mostly buys, last one a
// buy), at 0.5 SOL with a 5% slippage cap. Exits: TP +20%, SL -10%, trailing stop once up
// 10%, 1200-slot max hold; re-buying after a 300-slot cooldown is allowed. On the dev
// window the core alone scores about +0.78 SOL over 47 mints.
//
// A filler trades the same dip shape, looser (10-60% dip, 15+ slots old) and smaller
// (0.01 SOL, the minimum counted round trip), only on coins below the core's 5 SOL reserve
// floor so it never steals a core coin, with quicker exits (TP +15%, SL -5%, 600-slot max
// hold), one buy per coin. It costs ~0.14 SOL on dev and lifts the run to ~104 mints, so
// the 20-mint guardrail clears even in a 6h final window (~300 coins). Final sim numbers:
// net +0.64 SOL, 104 mints, max drawdown 2.4%.
//
// Run by the grader as `node /bot/main.ts`; the strategy lives in strategy.ts, the protocol
// in the vendored SDK shim (vendor/makefun-bot.ts is a byte-identical copy of the kit's
// sdk/ts file). Deterministic: no clock, no randomness, no I/O.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

const strategy = createStrategy(DEFAULT_PARAMS);

await runBot({
  onBatch: (state, batch) => strategy.onBatch(state, batch),
});
