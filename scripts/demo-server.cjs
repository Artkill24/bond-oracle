// UI preview with sample data — no chain, no keys. For designing/recording only:
// the numbers below are FAKE and the page says so.
//   node scripts/demo-server.cjs   →  http://localhost:8787
process.env.STATE_FILE = process.env.STATE_FILE || "./data/demo-state.json";
const fs = require("fs");
const config = require("../lib/config.cjs");
const { Store } = require("../lib/store.cjs");
const { startServer } = require("../lib/server.cjs");

fs.rmSync(config.STATE_FILE, { force: true });
const store = new Store(config.STATE_FILE);
const t = Math.floor(Date.now() / 1000);
const fakeMint = (i) => `DEMO${String(i).padStart(2, "0")}`.padEnd(44, "x");
const mk = (i, o) => ({
  marketId: 900 + i, marketPda: `DemoMarket${i}`.padEnd(44, "1"), cluster: "devnet", mint: fakeMint(i),
  curvePda: `DemoCurve${i}`.padEnd(44, "1"), createdAt: t - 3600 * i, liquidityUsdc: 50, appUrl: "#",
  features: { progress: 0.42 + i * 0.05, buyers: 20 + i * 7, trades: 80, netSol: 6.5 + i, grossSol: 22 }, ...o,
});
store.data.markets = [
  mk(1, { name: "Will $DEMOCAT graduate on pump.fun by 21:40 UTC?", symbol: "DEMOCAT", endTs: t + 5400, seedBps: 4700, status: "open" }),
  mk(2, { name: "Will $SAMPLE graduate on pump.fun by 23:10 UTC?", symbol: "SAMPLE", endTs: t + 14400, seedBps: 3100, status: "open" }),
  mk(3, {
    name: "Will $TESTDOG graduate on pump.fun by 18:00 UTC?", symbol: "TESTDOG", endTs: t - 600, seedBps: 5600, status: "resolved", outcome: "yes", closingPrice: 0.91,
    resolution: { sig: "DemoResolveSig".padEnd(88, "1"), reason: "demo", evidence: { finalizedSlot: 123456789, slotBlockTime: t - 590, curvePda: "DemoCurve3".padEnd(44, "1"), complete: true, graduation: { ts: t - 2400, source: "demo data" } } },
  }),
  mk(4, {
    name: "Will $FAKEFROG graduate on pump.fun by 15:30 UTC?", symbol: "FAKEFROG", endTs: t - 9000, seedBps: 3900, status: "resolved", outcome: "no", closingPrice: 0.12,
    resolution: { sig: "DemoResolveSig4".padEnd(88, "1"), reason: "demo", evidence: { finalizedSlot: 123400000, slotBlockTime: t - 8990, curvePda: "DemoCurve4".padEnd(44, "1"), complete: false } },
  }),
];
store.save();

const prices = { [store.data.markets[0].marketPda]: 0.53, [store.data.markets[1].marketPda]: 0.27 };
startServer({
  store,
  stats: () => ({ cluster: "devnet (DEMO DATA)", markets: 4, open: 2, resolved: 2, yes: 1, needsReview: 0, liquidityDeployedUsdc: 200, brierAgentSeed: 0.172, brierCrowdClose: 0.0154, tracker: { mode: "demo" } }),
  livePrices: async () => prices,
  client: null,
  log: console.log,
});
