// Bond Oracle — an autonomous agent that runs pm-AMM prediction markets on
// pump.fun graduations: it watches mainnet, picks questions, seeds odds, opens
// markets, resolves them from on-chain proof, and publishes a probability feed.
//
//   node agent.cjs            (MARKET_CLUSTER=devnet by default)
const { Connection, PublicKey } = require("@solana/web3.js");
const config = require("./lib/config.cjs");
const pump = require("./lib/pump.cjs");
const { Tracker } = require("./lib/tracker.cjs");
const { Store } = require("./lib/store.cjs");
const { pickCandidates, brier } = require("./lib/model.cjs");
const { decide } = require("./lib/resolver.cjs");
const { makeClient, marketState, topUpDevnet, chainClockOffset } = require("./lib/pmamm.cjs");
const { startServer } = require("./lib/server.cjs");

const now = () => Math.floor(Date.now() / 1000);
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

function marketName(symbol, endTs) {
  const hhmm = new Date(endTs * 1000).toISOString().slice(11, 16);
  let sym = (symbol || "TOKEN").replace(/[^\x20-\x7E]/g, "").trim().slice(0, 12) || "TOKEN";
  let name = `Will $${sym} graduate on pump.fun by ${hhmm} UTC?`;
  while (Buffer.byteLength(name) > 64) name = name.slice(0, -1);
  return name;
}

async function main() {
  if (!config.PUMP_WS || !config.PUMP_RPC) throw new Error("Set HELIUS_API_KEY (or PUMP_RPC + PUMP_WS) in .env");
  const store = new Store(config.STATE_FILE);
  const { client, kp, conn: marketConn } = makeClient({ createWallet: true });
  const pumpConn = new Connection(config.PUMP_RPC, "confirmed");
  const initialReal = await pump.fetchInitialRealTokenReserves(pumpConn);

  log(`Bond Oracle · markets on ${config.MARKET_CLUSTER} · authority ${kp.publicKey.toBase58()}`);
  log(`policy: ${config.DURATION_SECS / 3600}h markets, ${config.LIQUIDITY_USDC} USDC liquidity, max ${config.MAX_OPEN_MARKETS} open / ${config.MAX_MARKETS_PER_DAY} per day`);

  const tracker = new Tracker({
    wsUrl: config.PUMP_WS,
    rpcUrl: config.PUMP_RPC,
    windowSecs: config.WINDOW_SECS,
    initialReal,
    log,
  });
  await tracker.start("logs");

  // Watchdog: if pump.fun no longer logs events, switch to account streaming.
  setTimeout(async () => {
    const { notifications, decoded } = tracker.stats;
    log(`[watchdog] ${notifications} notifications, ${decoded} decoded events`);
    if (notifications > 50 && decoded === 0) {
      log("[watchdog] no events in logs → switching to bonding-curve account stream");
      await tracker.start("curves");
    }
  }, 60_000);

  // ---- create markets -------------------------------------------------------
  let creating = false;
  async function scan() {
    if (creating) return;
    creating = true;
    try {
      const open = store.open().length;
      const today = store.createdSince(now() - 86_400);
      const snap = tracker.snapshot();
      const cands = pickCandidates(snap, config, store.usedMints());
      log(`[scan] ${snap.length} active curves, ${cands.length} candidates, ${open} open, ${today} today`);
      store.logCandidates(
        cands.slice(0, 10).map((c) => ({ ts: now(), ...c, netSol: +c.netSol.toFixed(3), grossSol: +c.grossSol.toFixed(3) })),
      );
      if (!cands.length || open >= config.MAX_OPEN_MARKETS || today >= config.MAX_MARKETS_PER_DAY) return store.save();

      const c = cands[0];
      const mint = c.mint || (await tracker.resolveMint(c.curve));
      if (!mint) return log("[scan] could not resolve mint for", c.curve);
      const meta = tracker.names.get(mint) || (await pump.fetchTokenMeta(config.PUMP_RPC, mint));

      await topUpDevnet(marketConn, kp.publicKey, config.LIQUIDITY_USDC + 5);
      const sol = (await marketConn.getBalance(kp.publicKey)) / 1e9;
      if (sol < 0.06) {
        store.event(`low SOL (${sol.toFixed(3)}) — top up ${kp.publicKey.toBase58()}`);
        return log(`[scan] low SOL ${sol.toFixed(3)}: send SOL to ${kp.publicKey.toBase58()} (faucet.solana.com on devnet)`);
      }
      const endTs = now() + config.DURATION_SECS;
      const name = marketName(meta.symbol, endTs);
      const seedBps = Math.round(c.seed * 10_000);
      const skew = Math.max(0, await chainClockOffset(marketConn));
      const res = await client.send.createMarket({
        name,
        durationSecs: config.DURATION_SECS + skew,
        initialPriceBps: seedBps,
        depositUsdc: config.LIQUIDITY_USDC,
      });
      const m = await client.fetchMarket(new PublicKey(res.marketPda));
      const rec = {
        marketId: res.marketId,
        marketPda: res.marketPda,
        cluster: config.MARKET_CLUSTER,
        name,
        mint,
        symbol: meta.symbol,
        tokenName: meta.name,
        curvePda: c.curve,
        createdAt: now(),
        endTs: Number(m.endTs.toString()),
        seedBps,
        liquidityUsdc: config.LIQUIDITY_USDC,
        features: { progress: +c.progress.toFixed(4), buyers: c.buyers, trades: c.trades, netSol: +c.netSol.toFixed(3), grossSol: +c.grossSol.toFixed(3) },
        createSig: res.signature,
        appUrl: `${config.APP_URL}/market/${res.marketId}`,
        status: "open",
      };
      store.addMarket(rec);
      store.event(`opened #${rec.marketId} ${name} seed ${seedBps / 100}%`);
      log(`[open] #${rec.marketId} "${name}" seed ${(seedBps / 100).toFixed(1)}% progress ${(c.progress * 100).toFixed(1)}% → ${rec.appUrl}`);
    } catch (e) {
      log("[scan] error:", e.message);
    } finally {
      store.save();
      creating = false;
    }
  }

  // ---- resolve markets ------------------------------------------------------
  let resolving = false;
  async function resolveDue() {
    if (resolving) return;
    resolving = true;
    try {
      for (const rec of store.open()) {
        if (now() < rec.endTs + 5) continue;
        const d = await decide(pumpConn, rec, tracker);
        if (!d.side) {
          if (now() > rec.endTs + 3600) {
            store.updateMarket(rec.marketPda, { status: "needs_review", review: d });
            log(`[resolve] #${rec.marketId} needs review: ${d.reason}`);
          }
          continue;
        }
        const market = new PublicKey(rec.marketPda);
        const before = await client.fetchMarket(market);
        const closingPrice = marketState(before).price;
        const sig = await client.send.resolveMarket(market, d.side);
        store.updateMarket(rec.marketPda, {
          status: "resolved",
          outcome: d.side,
          closingPrice: +closingPrice.toFixed(4),
          resolution: { ...d, sig, at: now() },
        });
        store.event(`resolved #${rec.marketId} ${d.side.toUpperCase()} (${d.reason})`);
        log(`[resolve] #${rec.marketId} → ${d.side.toUpperCase()} (${d.reason}) tx ${sig}`);
        // LP exit for the agent's own liquidity: residuals → winnings. Best effort.
        try {
          await client.send.claimLpResiduals(market);
          await client.send.claimWinnings(market);
          store.updateMarket(rec.marketPda, { lpExited: true });
        } catch (e) {
          log(`[resolve] LP exit #${rec.marketId} later: ${e.message}`);
        }
      }
    } catch (e) {
      log("[resolve] error:", e.message);
    } finally {
      resolving = false;
    }
  }

  setTimeout(scan, Math.min(config.WINDOW_SECS, 300) * 1000);
  setInterval(scan, config.SCAN_EVERY_SECS * 1000);
  setInterval(resolveDue, 20_000);

  // ---- public feed API ------------------------------------------------------
  let priceCache = { at: 0, data: {} };
  async function livePrices() {
    if (now() - priceCache.at < 10) return priceCache.data;
    const data = {};
    for (const rec of store.open()) {
      try {
        const m = await client.fetchMarket(new PublicKey(rec.marketPda));
        if (m) data[rec.marketPda] = +marketState(m).price.toFixed(4);
      } catch {}
    }
    priceCache = { at: now(), data };
    return data;
  }

  function stats() {
    const ms = store.data.markets;
    const resolved = ms.filter((m) => m.status === "resolved");
    const rows = (key) => resolved.map((m) => ({ p: key(m), outcome: m.outcome === "yes" ? 1 : 0 }));
    return {
      cluster: config.MARKET_CLUSTER,
      markets: ms.length,
      open: store.open().length,
      resolved: resolved.length,
      yes: resolved.filter((m) => m.outcome === "yes").length,
      needsReview: ms.filter((m) => m.status === "needs_review").length,
      liquidityDeployedUsdc: ms.reduce((a, m) => a + (m.liquidityUsdc || 0), 0),
      brierAgentSeed: brier(rows((m) => m.seedBps / 10_000)),
      brierCrowdClose: brier(rows((m) => m.closingPrice)),
      tracker: { mode: tracker.mode, ...tracker.stats },
    };
  }

  startServer({ store, stats, livePrices, client, log, kp, conn: marketConn });

  process.on("SIGINT", () => {
    store.save();
    process.exit(0);
  });
}

main().catch((e) => {
  console.error("FATAL:", e.message);
  process.exit(1);
});
