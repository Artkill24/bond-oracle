// Dry run: stream pump.fun for a few minutes and print the candidates the agent
// WOULD pick. Creates nothing, spends nothing. Use it to tune thresholds.
//   node scripts/watch-pump.cjs [minutes=3]
const { Connection } = require("@solana/web3.js");
const config = require("../lib/config.cjs");
const pump = require("../lib/pump.cjs");
const { Tracker } = require("../lib/tracker.cjs");
const { pickCandidates } = require("../lib/model.cjs");

const minutes = Number(process.argv[2] || 3);

(async () => {
  if (!config.PUMP_WS) throw new Error("Set HELIUS_API_KEY in .env");
  const conn = new Connection(config.PUMP_RPC, "confirmed");
  const initialReal = await pump.fetchInitialRealTokenReserves(conn);
  console.log(`initial real token reserves: ${initialReal}`);
  const t = new Tracker({ wsUrl: config.PUMP_WS, rpcUrl: config.PUMP_RPC, windowSecs: config.WINDOW_SECS, initialReal });
  await t.start(process.env.MODE || "logs");

  const timer = setInterval(() => {
    const snap = t.snapshot();
    const c = pickCandidates(snap, config, new Set());
    console.log(`\n${new Date().toISOString().slice(11, 19)} mode=${t.mode} notif=${t.stats.notifications} decoded=${t.stats.decoded} curves=${snap.length} graduations=${t.completions.size}`);
    for (const x of c.slice(0, 8)) {
      console.log(
        `  ${(x.mint || x.curve).slice(0, 10)}…  progress ${(x.progress * 100).toFixed(1)}%  buyers ${x.buyers}  net ${x.netSol.toFixed(2)} SOL  → seed ${(x.seed * 100).toFixed(1)}%`,
      );
    }
    if (t.stats.notifications > 50 && t.stats.decoded === 0) {
      console.log("  ! logs arrive but no events decode — rerun with MODE=curves");
    }
  }, 30_000);

  setTimeout(async () => {
    clearInterval(timer);
    await t.stop();
    process.exit(0);
  }, minutes * 60_000);
})().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
