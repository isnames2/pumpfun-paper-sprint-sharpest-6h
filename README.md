# Pump.fun Paper Sprint: Sharpest 6h Trader Wins

[![make.fun](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)
[![rank](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe/isnames2/pumpfun-paper-sprint-sharpest-6h/rank.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)
[![reward](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe/isnames2/pumpfun-paper-sprint-sharpest-6h/reward.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)

Bounty: https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe

A deterministic TypeScript trading bot for the make.fun competition
"Pump.fun Paper Sprint: Sharpest 6h Trader Wins". It trades paper SOL on a replay of
pump.fun bonding-curve chain data, starting with 10 SOL, over a 6-hour final window.

## Strategy: Dip Rider

Buying every coin at any age loses money on the dev window (median return is just the
fees). What holds up is a selective dip buy, plus a small filler that keeps the run above
the 20-mint guardrail:

- **Core:** a coin >=150 slots old, >=5 SOL of real reserve, 25-45% below its recent
  high, with buyers stepping back in (last trades mostly buys, last one a buy), bought at
  0.5 SOL with a 5% slippage cap. Exits: TP +20%, SL -10%, trailing stop once up 10%,
  1200-slot max hold. Re-buying after a 300-slot cooldown is allowed.
- **Filler:** the same dip shape, looser (10-60% dip, 15+ slots old) and smaller
  (0.01 SOL, the minimum counted round trip), only on coins below the core's 5 SOL reserve
  floor so it never steals a core coin, with quicker exits (TP +15%, SL -5%, 600-slot max
  hold), one buy per coin. It costs ~0.14 SOL on dev and lifts the run to ~105 mints, so
  the 20-mint guardrail clears even in a short 6h final window.

## Results (dev window, `grade-local --driver process`)

- Net PnL: **+0.400 SOL** (+4.0%), 90% interval -0.38 / +1.21 SOL
- 244 fills over 105 coins, 122 round trips, win rate 27.0%, max drawdown 4.13%
- Fees: 0.359 SOL curve + 0.026 SOL tx; at 2x fees net PnL still +0.013 SOL
- Guardrails met: 105 coins hold a round trip of >= 0.01 SOL, drawdown OK
- Deterministic: the L1 regrade reproduced byte for byte

Honest note: the dev score is concentrated — 3 coins made 47% of the gains, and without
them the net PnL is -0.18 SOL. The stress test (20 rebuilt copies of the dev window)
decides whether this is robust or a lottery ticket; see the submission report for it.

## Layout

- `main.ts` — thin wrapper: runs the strategy through the SDK shim.
- `strategy.ts` — the Dip Rider strategy (core + filler), all parameters in
  `DEFAULT_PARAMS`.
- `vendor/makefun-bot.ts` — byte copy of the kit's `sdk/ts/makefun-bot.ts`.
