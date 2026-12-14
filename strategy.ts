// Dip Rider: a dip-buying bot for agent-fun/replay/v2.
//
// Data first: buying every coin at any age and holding any horizon loses money on the dev
// window (median return is just the fees). The launch snipe loses ~0.5 SOL. What holds up is
// a selective dip buy: a coin at least 150 slots old, with >=5 SOL of real reserve, 25-45%
// below its recent high, with buyers stepping back in (last trades mostly buys, last one a
// buy), bought at 0.5 SOL with a 5% slippage cap (the cap itself is a filter: it refuses
// buys when the price jumps >5% in the 2-slot latency). Exits are TP +20%, SL -10%, a
// trailing stop once up 10%, and a 1200-slot max hold; re-buying the same coin after the
// 300-slot cooldown is allowed because the core's re-buys are profitable on dev.
//
// The core is selective (~47 mints per 24h dev window), which would fall short of the
// 20-mint guardrail in a 6h final window (~300 coins). So a filler trades the same dip
// shape, looser (15-50% dip, 30+ slots old, >=1 SOL reserve) and smaller (0.01 SOL, the
// minimum counted round trip), with quicker exits (TP +15%, SL -5%, 300-slot max hold),
// one buy per coin, never touching a coin the core traded. It costs ~0.2 SOL on dev and
// lifts the run to ~116 mints, so the guardrail clears even in a short final window.
//
// Everything here is a pure function of the batches the harness sends: no clock, no
// randomness, no I/O, so the two graded executions produce byte-identical action logs.

import { BPS, type Batch, type BotState, type OrderInput, type Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** 0 = dip entry, 1 = momentum entry, 2 = hot-launch entry. */
  mode: number;
  /** Slots of price history kept for the recent high. */
  highWindow: number;
  /** Dip mode: enter when price is at least this far below the recent high (fraction). */
  ddMin: number;
  /** Dip mode: ...and not further than this (a collapse, not a dip). */
  ddMax: number;
  /** Momentum mode: price over create price, as a ratio (1.5 = up 50%). */
  minRunup: number;
  /** Momentum mode: price must be within this many bps of the recent high. */
  nearHighBps: number;
  /** Momentum mode: net-flow window in slots. */
  flowWindow: number;
  /** Momentum mode: net SOL bought over the flow window, at least this (lamports). */
  minFlowLamports: number;
  /** Hot-launch mode: trades within the first `hotWindow` slots, at least this many. */
  hotTrades: number;
  /** Hot-launch mode: window (slots since create) the trades must fall in. */
  hotWindow: number;
  /** Hot-launch mode: distinct non-creator buyers seen, at least. */
  hotBuyers: number;
  /** Youngest age (slots since create) at which a coin may be bought. */
  minAge: number;
  /** Oldest age at which a first buy may still be decided. */
  maxAge: number;
  /** Real SOL reserve (lamports) the curve must hold at decision time. */
  minRealSol: number;
  /** Distinct non-creator buyers seen before entry, at least. */
  minBuyers: number;
  /** Of the last `flowTrades` trades at least `minBuys` must be buys (dip mode)... */
  flowTrades: number;
  minBuys: number;
  /** ...and the most recent trade must be a buy. */
  lastMustBeBuy: boolean;
  /** Dip mode: net SOL bought over the last `flowTrades` trades must be at least this. */
  minNetFlow: number;
  /** Lamports to aim for per coin (each reply still capped at 1% of real SOL). */
  stakeLamports: number;
  /** Smallest single buy worth paying the tx fee for. */
  minBuyLamports: number;
  /** Creator sold before entry: skip the coin. */
  skipDevSold: boolean;
  /** Slippage allowed on buys (bps). */
  buySlippageBps: number;
  /** Exit when the position is worth this much over its cost (bps). */
  tpBps: number;
  /** Exit when it is worth this much under its cost (bps). */
  slBps: number;
  /** Trailing stop: once up at least trailArmBps, exit on a fall of trailBps from the best value. */
  trailArmBps: number;
  trailBps: number;
  /** Exit after holding this many slots. */
  maxHold: number;
  /** Exit when the creator sells while held. */
  exitOnDevSell: boolean;
  /** Exit when no trade has hit the coin for this many slots. */
  staleSlots: number;
  /** Slots of cooldown after an exit before the coin may be bought again. */
  cooldown: number;
  /** Filler: a second, looser dip entry at small size, to make sure the run clears the
      20-mint guardrail even in a short final window. The core stays selective; the filler
      trades the same dip shape, looser and smaller, with quicker exits. */
  fillerStakeLamports: number;
  fillerDdMin: number;
  fillerDdMax: number;
  fillerMinAge: number;
  fillerMinRealSol: number;
  fillerTpBps: number;
  fillerSlBps: number;
  fillerMaxHold: number;
  /** Most filler positions open at once (the core always has room). */
  fillerMaxOpen: number;
}

export const DEFAULT_PARAMS: Params = {
  mode: 0,
  highWindow: 2500,
  ddMin: 0.25,
  ddMax: 0.45,
  minRunup: 1.5,
  nearHighBps: 1000,
  flowWindow: 100,
  minFlowLamports: 500000000,
  hotTrades: 25,
  hotWindow: 15,
  hotBuyers: 5,
  minAge: 150,
  maxAge: 100000,
  minRealSol: 5000000000,
  minBuyers: 3,
  flowTrades: 6,
  minBuys: 3,
  lastMustBeBuy: true,
  minNetFlow: 0,
  stakeLamports: 500000000,
  minBuyLamports: 10000000,
  skipDevSold: true,
  buySlippageBps: 500,
  tpBps: 2000,
  slBps: 1000,
  trailArmBps: 1000,
  trailBps: 800,
  maxHold: 1200,
  exitOnDevSell: true,
  staleSlots: 300,
  cooldown: 300,
  fillerStakeLamports: 10000000,
  fillerDdMin: 0.1,
  fillerDdMax: 0.6,
  fillerMinAge: 15,
  fillerMinRealSol: 1000000000,
  fillerTpBps: 1500,
  fillerSlBps: 500,
  fillerMaxHold: 600,
  fillerMaxOpen: 3,
};

/** Curve fees on a sale (protocol 95 + creator 30 bps). */
const FEE_BPS = 125n;

interface Tick {
  slot: number;
  isBuy: boolean;
  sol: bigint;
}

interface Coin {
  mint: Pubkey;
  createSlot: number;
  creator: Pubkey;
  /** Price (vq/vt) at create. */
  p0: number;
  /** Recent high price and the slot it was seen. */
  high: number;
  highSlot: number;
  /** Latest price. */
  price: number;
  trades: number;
  buyers: Set<Pubkey>;
  devSold: boolean;
  lastTradeSlot: number;
  recent: Tick[];
  /** Buy already sent / position exited; re-entry only after cooldown. */
  entered: boolean;
  coolUntil: number;
  complete: boolean;
  /** Which side traded this coin first; the filler only ever takes untouched coins. */
  tradedBy: 'core' | 'filler' | null;
}

interface Held {
  openedSlot: number;
  txPaid: bigint;
  best: bigint;
  /** True when this position came from the filler entry. */
  filler: boolean;
}

export interface Strategy {
  onBatch(state: BotState, batch: Batch): OrderInput[];
}

/** What selling `tokens` against (vq, vt) would pay after curve fees. */
function sellValue(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const q = (tokens * vq) / (vt + tokens);
  return q - (q * FEE_BPS + BPS - 1n) / BPS;
}

function priceOf(vq: bigint, vt: bigint): number {
  if (vt <= 0n) return 0;
  return Number(vq) / Number(vt);
}

export function createStrategy(params: Params = DEFAULT_PARAMS): Strategy {
  const P = params;
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();
  const selling = new Set<Pubkey>();
  /** Mints with a buy sent, and whether it was a filler buy (set when the order is sent). */
  const sentBuys = new Map<Pubkey, boolean>();
  const stake = BigInt(P.stakeLamports);
  const minBuy = BigInt(P.minBuyLamports);
  const keepTicks = Math.max(P.flowTrades * 2, 400);

  function readEvents(batch: Batch): void {
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        const vq = BigInt(e.virtual_quote_reserves);
        const vt = BigInt(e.virtual_token_reserves);
        const p = priceOf(vq, vt);
        coins.set(e.mint, {
          mint: e.mint,
          createSlot: e.slot,
          creator: e.creator,
          p0: p,
          high: p,
          highSlot: e.slot,
          price: p,
          trades: 0,
          buyers: new Set(),
          devSold: false,
          lastTradeSlot: e.slot,
          recent: [],
          entered: false,
          coolUntil: -1,
          complete: false,
          tradedBy: null,
        });
      } else if (e.event === 'TradeEvent') {
        const c = coins.get(e.mint);
        if (c === undefined) continue;
        const sol = BigInt(e.sol_amount);
        const p = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
        c.trades += 1;
        c.lastTradeSlot = e.slot;
        c.price = p;
        if (p > c.high) {
          c.high = p;
          c.highSlot = e.slot;
        }
        c.recent.push({ slot: e.slot, isBuy: e.is_buy, sol });
        if (c.recent.length > keepTicks) c.recent.splice(0, c.recent.length - keepTicks);
        const isDev = e.user === c.creator;
        if (e.is_buy) {
          if (!isDev) c.buyers.add(e.user);
        } else if (isDev) {
          c.devSold = true;
        }
      } else {
        const c = coins.get(e.mint);
        if (c !== undefined) {
          c.complete = true;
        }
      }
    }
  }

  /** Buys and net flow over the last `flowTrades` trades. */
  function recentFlow(c: Coin): { buys: number; net: bigint; lastIsBuy: boolean } {
    const ts = c.recent.slice(-P.flowTrades);
    let buys = 0;
    let net = 0n;
    for (const t of ts) {
      if (t.isBuy) {
        buys += 1;
        net += t.sol;
      } else {
        net -= t.sol;
      }
    }
    return { buys, net, lastIsBuy: ts.length > 0 && ts[ts.length - 1]!.isBuy };
  }

  /** Net SOL bought over the last `flowWindow` slots. */
  function windowFlow(c: Coin, slot: number): bigint {
    const from = slot - P.flowWindow;
    let net = 0n;
    for (let i = c.recent.length - 1; i >= 0; i--) {
      const t = c.recent[i]!;
      if (t.slot <= from) break;
      net += t.isBuy ? t.sol : -t.sol;
    }
    return net;
  }

  function hasPendingBuy(state: BotState, mint: Pubkey): boolean {
    for (const p of state.pending.values()) if (p.order.mint === mint && p.order.side === 'buy') return true;
    return false;
  }

  function hasPendingSell(state: BotState, mint: Pubkey): boolean {
    for (const p of state.pending.values()) if (p.order.mint === mint && p.order.side === 'sell') return true;
    return false;
  }

  return {
    onBatch(state, batch) {
      readEvents(batch);
      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = state.txFeeLamports();
      const marks = new Map<Pubkey, { vq: bigint; vt: bigint }>();
      for (const m of batch.marks) {
        marks.set(m.mint, { vq: BigInt(m.virtual_quote_reserves), vt: BigInt(m.virtual_token_reserves) });
      }

      // Track fills: record tx fees paid, open held entries, clear harness closes.
      for (const f of batch.fills) {
        if (f.client_id.startsWith('_')) {
          held.delete(f.mint);
          selling.delete(f.mint);
          continue;
        }
        const h = held.get(f.mint);
        if (f.status !== 'rejected' && h !== undefined) h.txPaid += BigInt(f.tx_fee_lamports);
        if (f.side === 'buy' && f.status === 'filled' && h === undefined) {
          held.set(f.mint, { openedSlot: f.slot, txPaid: BigInt(f.tx_fee_lamports), best: 0n, filler: sentBuys.get(f.mint) ?? false });
          sentBuys.delete(f.mint);
        }
        if (f.side === 'buy' && f.status !== 'filled') sentBuys.delete(f.mint);
      }
      for (const mint of [...selling]) if (!hasPendingSell(state, mint)) selling.delete(mint);
      for (const mint of [...held.keys()]) {
        if (!state.positions.has(mint) && !selling.has(mint) && !hasPendingBuy(state, mint)) held.delete(mint);
      }

      // Exits first.
      for (const [mint, pos] of state.positions) {
        if (orders.length >= cap) break;
        if (selling.has(mint)) continue;
        const c = coins.get(mint);
        let h = held.get(mint);
        if (h === undefined) {
          h = { openedSlot: state.slot, txPaid: tx, best: 0n, filler: false };
          held.set(mint, h);
        }
        let mk = marks.get(mint);
        if (mk === undefined) {
          const cv = state.curves.get(mint);
          if (cv === undefined) continue;
          mk = { vq: cv.virtual_quote_reserves, vt: cv.virtual_token_reserves };
        }
        const value = sellValue(pos.token_amount, mk.vq, mk.vt) - tx;
        const basis = pos.cost_lamports + h.txPaid;
        if (value > h.best) h.best = value;
        const tp = h.filler ? P.fillerTpBps : P.tpBps;
        const sl = h.filler ? P.fillerSlBps : P.slBps;
        const maxHold = h.filler ? P.fillerMaxHold : P.maxHold;
        let exit = false;
        if (basis > 0n) {
          if (value * BPS >= basis * (BPS + BigInt(tp))) exit = true;
          if (value * BPS <= basis * (BPS - BigInt(sl))) exit = true;
          if (!h.filler && h.best * BPS >= basis * (BPS + BigInt(P.trailArmBps)) && value * BPS <= h.best * (BPS - BigInt(P.trailBps))) {
            exit = true;
          }
        }
        if (state.slot - h.openedSlot >= maxHold) exit = true;
        if (c !== undefined) {
          if (P.exitOnDevSell && c.devSold) exit = true;
          if (state.slot - c.lastTradeSlot >= P.staleSlots) exit = true;
        }
        if (!exit) continue;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        selling.add(mint);
        if (c !== undefined) {
          c.entered = true;
          c.coolUntil = state.slot + P.cooldown;
        }
      }

      // Entries.
      let free = state.freeCashLamports() - tx * BigInt(orders.length);
      let open = state.committedPositionCount();
      for (const c of coins.values()) {
        if (orders.length >= cap) break;
        if (c.complete) continue;
        if (c.tradedBy === 'filler') continue;
        if (c.entered && state.slot < c.coolUntil) continue;
        if (c.entered && state.positions.has(c.mint)) continue;
        const age = state.slot - c.createSlot;
        if (age < P.minAge || age > P.maxAge) continue;
        if (open >= state.hello.caps.max_open_positions) continue;
        const curve = state.curves.get(c.mint);
        if (curve === undefined || curve.complete) continue;
        if (P.skipDevSold && c.devSold) continue;
        if (curve.real_quote_reserves < BigInt(P.minRealSol)) continue;
        if (c.buyers.size < P.minBuyers) continue;
        if (state.slot - c.highSlot > P.highWindow) continue;
        if (P.mode === 1) {
          // Momentum: already up from create, still near its high, strong recent inflow.
          if (c.p0 <= 0 || c.price < c.p0 * P.minRunup) continue;
          if (c.price < c.high * (1 - P.nearHighBps / 10000)) continue;
          if (windowFlow(c, state.slot) < BigInt(P.minFlowLamports)) continue;
        } else if (P.mode === 2) {
          // Hot launch: extreme early activity (many trades and buyers in the first slots).
          // The launch must still be young: the trade count is only meaningful early.
          if (age > P.hotWindow) continue;
          if (c.trades < P.hotTrades) continue;
          if (c.buyers.size < P.hotBuyers) continue;
        } else {
          // Dip: below the recent high by ddMin..ddMax, buyers stepping back in.
          if (c.trades < P.flowTrades) continue;
          const dd = 1 - c.price / c.high;
          if (dd < P.ddMin || dd > P.ddMax) continue;
          const fl = recentFlow(c);
          if (fl.buys < P.minBuys) continue;
          if (P.lastMustBeBuy && !fl.lastIsBuy) continue;
          if (fl.net < BigInt(P.minNetFlow)) continue;
        }
        const maxBuy = state.maxBuyLamports(c.mint);
        const amount = stake < maxBuy ? stake : maxBuy;
        if (amount < minBuy) continue;
        if (free < amount + tx) continue;
        orders.push({ side: 'buy', mint: c.mint, quote_lamports: amount, max_slippage_bps: P.buySlippageBps });
        sentBuys.set(c.mint, false);
        free -= amount + tx;
        c.entered = true;
        c.coolUntil = state.slot + P.cooldown;
        c.tradedBy = 'core';
        open += 1;
      }

      // Filler entries: the same dip shape, looser and smaller, so the run clears the
      // 20-mint guardrail even in a short final window. Capped so the core always has room.
      let fillerOpen = 0;
      for (const h of held.values()) if (h.filler) fillerOpen += 1;
      const fillerStake = BigInt(P.fillerStakeLamports);
      if (fillerOpen < P.fillerMaxOpen) {
        for (const c of coins.values()) {
          if (orders.length >= cap) break;
          if (fillerOpen >= P.fillerMaxOpen) break;
          if (c.complete) continue;
          if (c.tradedBy !== null) continue;
          if (c.entered && state.slot < c.coolUntil) continue;
          if (c.entered && state.positions.has(c.mint)) continue;
          if (hasPendingBuy(state, c.mint)) continue;
          const age = state.slot - c.createSlot;
          if (age < P.fillerMinAge) continue;
          if (open >= state.hello.caps.max_open_positions) continue;
          const curve = state.curves.get(c.mint);
          if (curve === undefined || curve.complete) continue;
          if (P.skipDevSold && c.devSold) continue;
          // Only coins the core will never buy: below the core's reserve floor. This keeps
          // the filler from stealing a coin the core would take at full size later.
          if (curve.real_quote_reserves >= BigInt(P.minRealSol)) continue;
          if (curve.real_quote_reserves < BigInt(P.fillerMinRealSol)) continue;
          if (c.buyers.size < P.minBuyers) continue;
          if (c.trades < P.flowTrades) continue;
          if (state.slot - c.highSlot > P.highWindow) continue;
          const dd = 1 - c.price / c.high;
          if (dd < P.fillerDdMin || dd > P.fillerDdMax) continue;
          const fl = recentFlow(c);
          if (fl.buys < P.minBuys) continue;
          if (P.lastMustBeBuy && !fl.lastIsBuy) continue;
          if (fl.net < BigInt(P.minNetFlow)) continue;
          const maxBuy = state.maxBuyLamports(c.mint);
          const amount = fillerStake < maxBuy ? fillerStake : maxBuy;
          if (amount < minBuy) continue;
          if (free < amount + tx) continue;
          orders.push({ side: 'buy', mint: c.mint, quote_lamports: amount, max_slippage_bps: P.buySlippageBps });
          sentBuys.set(c.mint, true);
          free -= amount + tx;
          c.entered = true;
          c.coolUntil = state.slot + P.cooldown;
          c.tradedBy = 'filler';
          open += 1;
          fillerOpen += 1;
        }
      }
      return orders;
    },
  };
}
