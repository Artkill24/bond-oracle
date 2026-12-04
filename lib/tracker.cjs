// Live pump.fun activity tracker. Two feeds, same output:
//  - "logs":   logsSubscribe on the pump program, decode TradeEvent/CompleteEvent
//  - "curves": programSubscribe on BondingCurve accounts (fallback if pump stops
//              logging events) — trades counted as curve updates, mint resolved lazily.
// The agent starts in "logs" and switches to "curves" automatically if no events decode.
const bs58mod = require("bs58");
const bs58 = bs58mod.default || bs58mod;
const { Connection } = require("@solana/web3.js");
const pump = require("./pump.cjs");

class Tracker {
  constructor({ wsUrl, rpcUrl, windowSecs, initialReal, log = console.log }) {
    this.conn = new Connection(rpcUrl, { wsEndpoint: wsUrl, commitment: "confirmed" });
    this.windowSecs = windowSecs;
    this.initialReal = initialReal;
    this.log = log;
    this.byCurve = new Map(); // curvePda -> state
    this.mintToCurve = new Map();
    this.names = new Map(); // mint -> {name, symbol} from CreateEvent
    this.completions = new Map(); // curvePda -> {ts, slot, source}
    this.mode = null;
    this.subId = null;
    this.stats = { notifications: 0, decoded: 0 };
  }

  now() {
    return Math.floor(Date.now() / 1000);
  }

  curveFor(mint) {
    let c = this.mintToCurve.get(mint);
    if (!c) {
      c = pump.bondingCurvePda(mint).toBase58();
      this.mintToCurve.set(mint, c);
    }
    return c;
  }

  state(curve) {
    let s = this.byCurve.get(curve);
    if (!s) {
      s = { curve, mint: null, trades: [], progress: 0, lastSeen: 0 };
      this.byCurve.set(curve, s);
    }
    return s;
  }

  onTrade({ curve, mint, ts, sol, isBuy, user, progress }) {
    const s = this.state(curve);
    if (mint) s.mint = mint;
    s.trades.push({ ts, sol, isBuy, user });
    s.progress = progress;
    s.lastSeen = ts;
  }

  onComplete({ curve, mint, ts, slot, source }) {
    if (!this.completions.has(curve)) {
      this.completions.set(curve, { ts, slot: slot ?? null, source });
      this.log(`[tracker] graduation ${mint || curve} (${source})`);
    }
    const s = this.state(curve);
    if (mint) s.mint = mint;
    s.progress = 1;
  }

  async start(mode = "logs") {
    await this.stop();
    this.mode = mode;
    this.stats = { notifications: 0, decoded: 0 };
    if (mode === "logs") {
      this.subId = this.conn.onLogs(pump.PUMP_PROGRAM_ID, (n) => this.handleLogs(n), "confirmed");
    } else {
      this.subId = this.conn.onProgramAccountChange(
        pump.PUMP_PROGRAM_ID,
        (acc, ctx) => this.handleCurve(acc, ctx),
        { commitment: "confirmed", filters: [{ memcmp: { offset: 0, bytes: bs58.encode(pump.DISC.BondingCurve) } }] },
      );
    }
    this.log(`[tracker] streaming pump.fun in "${mode}" mode`);
  }

  async stop() {
    if (this.subId === null) return;
    try {
      if (this.mode === "logs") await this.conn.removeOnLogsListener(this.subId);
      else await this.conn.removeProgramAccountChangeListener(this.subId);
    } catch {}
    this.subId = null;
  }

  handleLogs(n) {
    this.stats.notifications++;
    if (n.err) return;
    for (const ev of pump.eventsFromLogs(n.logs)) {
      this.stats.decoded++;
      if (ev.type === "create") {
        this.names.set(ev.mint, { name: ev.name, symbol: ev.symbol });
      } else if (ev.type === "trade") {
        this.onTrade({
          curve: this.curveFor(ev.mint),
          mint: ev.mint,
          ts: ev.timestamp || this.now(),
          sol: Number(ev.solAmount) / 1e9,
          isBuy: ev.isBuy,
          user: ev.user,
          progress: pump.progressOf(ev.realTokenReserves, this.initialReal),
        });
      } else if (ev.type === "complete") {
        this.onComplete({ curve: ev.bondingCurve, mint: ev.mint, ts: ev.timestamp, source: `CompleteEvent ${n.signature}` });
      }
    }
  }

  handleCurve(acc, ctx) {
    this.stats.notifications++;
    const c = pump.decodeBondingCurve(acc.accountInfo.data);
    if (!c) return;
    this.stats.decoded++;
    const curve = acc.accountId.toBase58();
    const s = this.state(curve);
    const progress = pump.progressOf(c.realTokenReserves, this.initialReal);
    // No per-trade detail here: approximate a trade from the reserve delta.
    const prevSol = s._realQuote ?? null;
    const realQuote = Number(c.realQuoteReserves) / 1e9;
    const delta = prevSol === null ? 0 : realQuote - prevSol;
    s._realQuote = realQuote;
    this.onTrade({ curve, mint: s.mint, ts: this.now(), sol: Math.abs(delta), isBuy: delta >= 0, user: null, progress });
    if (c.complete) this.onComplete({ curve, mint: s.mint, ts: this.now(), slot: ctx.slot, source: `curve update slot ${ctx.slot}` });
  }

  /** Drop old trades and idle curves to keep memory flat. */
  prune() {
    const cutoff = this.now() - this.windowSecs;
    for (const [k, s] of this.byCurve) {
      s.trades = s.trades.filter((t) => t.ts >= cutoff);
      if (s.lastSeen < this.now() - 3600) this.byCurve.delete(k);
    }
    if (this.mintToCurve.size > 200_000) this.mintToCurve.clear();
    if (this.names.size > 50_000) this.names.clear();
  }

  /** Window features for every active curve. */
  snapshot() {
    this.prune();
    const out = [];
    for (const s of this.byCurve.values()) {
      if (!s.trades.length) continue;
      const buys = s.trades.filter((t) => t.isBuy);
      const buyers = this.mode === "logs" ? new Set(buys.map((t) => t.user)).size : buys.length;
      const netSol = s.trades.reduce((a, t) => a + (t.isBuy ? t.sol : -t.sol), 0);
      const grossSol = s.trades.reduce((a, t) => a + t.sol, 0);
      out.push({
        curve: s.curve,
        mint: s.mint,
        progress: s.progress,
        buyers,
        trades: s.trades.length,
        netSol,
        grossSol,
        graduated: this.completions.has(s.curve),
      });
    }
    return out;
  }

  /** Resolve mint for a curve seen only in "curves" mode (newest tx touching it). */
  async resolveMint(curve) {
    const s = this.byCurve.get(curve);
    if (s?.mint) return s.mint;
    const sigs = await this.conn.getSignaturesForAddress(new (require("@solana/web3.js").PublicKey)(curve), { limit: 3 });
    for (const { signature } of sigs) {
      const tx = await this.conn.getParsedTransaction(signature, { maxSupportedTransactionVersion: 0 });
      const ixs = [
        ...(tx?.transaction?.message?.instructions || []),
        ...((tx?.meta?.innerInstructions || []).flatMap((i) => i.instructions)),
      ];
      for (const ix of ixs) {
        if (!ix.programId?.equals?.(pump.PUMP_PROGRAM_ID) || !ix.accounts || ix.accounts.length < 4) continue;
        // buy/sell: [global, fee_recipient, mint, bonding_curve, ...]
        if (ix.accounts[3].toBase58() === curve) {
          const mint = ix.accounts[2].toBase58();
          if (s) s.mint = mint;
          this.mintToCurve.set(mint, curve);
          return mint;
        }
      }
    }
    return null;
  }
}

module.exports = { Tracker };
