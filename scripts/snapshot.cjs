// Freeze the current state into a static copy of the site (docs/) that can be
// hosted for free on GitHub Pages, so judges can open it even when your PC is off.
//   node scripts/snapshot.cjs [https://your-tunnel.trycloudflare.com]
// With a URL, the page talks to the live agent and falls back to this snapshot
// when the agent is offline. Rerun with the new URL whenever the tunnel changes.
const fs = require("fs");
const path = require("path");
const config = require("../lib/config.cjs");
const { brier } = require("../lib/model.cjs");

const liveUrl = (process.argv[2] || "").replace(/\/$/, "") || null;
if (liveUrl && !/^https:\/\//.test(liveUrl)) throw new Error("live URL must start with https://");
const src = path.join(__dirname, "..", "web", "dist");
// GitHub Pages serves a repo from /docs on the main branch.
const out = path.join(__dirname, "..", "docs");
if (!fs.existsSync(src)) throw new Error("run `npm run build:web` first");
fs.rmSync(out, { recursive: true, force: true });
fs.cpSync(src, out, { recursive: true });
fs.mkdirSync(path.join(out, "api"), { recursive: true });

const data = JSON.parse(fs.readFileSync(config.STATE_FILE, "utf8"));
const ms = data.markets;
const resolved = ms.filter((m) => m.status === "resolved");
const rows = (key) => resolved.map((m) => ({ p: key(m), outcome: m.outcome === "yes" ? 1 : 0 }));
const stats = {
  cluster: `${config.MARKET_CLUSTER} · snapshot ${new Date().toISOString().slice(0, 16)}Z`,
  markets: ms.length,
  open: ms.filter((m) => m.status === "open").length,
  resolved: resolved.length,
  yes: resolved.filter((m) => m.outcome === "yes").length,
  needsReview: ms.filter((m) => m.status === "needs_review").length,
  liquidityDeployedUsdc: ms.reduce((a, m) => a + (m.liquidityUsdc || 0), 0),
  brierAgentSeed: brier(rows((m) => m.seedBps / 10_000)),
  brierCrowdClose: brier(rows((m) => m.closingPrice)),
  tracker: { mode: "snapshot" },
};
const feed = {
  updatedAt: Math.floor(Date.now() / 1000),
  feed: ms.filter((m) => m.status === "open").map((m) => ({ question: m.name, mint: m.mint, endTs: m.endTs, probability: m.seedBps / 1e4, marketPda: m.marketPda })),
};
fs.writeFileSync(path.join(out, "api", "markets"), JSON.stringify(ms));
fs.writeFileSync(path.join(out, "api", "stats"), JSON.stringify(stats));
fs.writeFileSync(path.join(out, "api", "feed"), JSON.stringify(feed));
fs.writeFileSync(
  path.join(out, "config.js"),
  `window.BOND=${JSON.stringify({
    cluster: config.MARKET_CLUSTER, usdcMint: config.USDC_MINT.toBase58(), rpc: config.WEB_RPC, mainnetRpc: config.WEB_MAINNET_RPC,
    ...(liveUrl ? { api: liveUrl, fallback: "." } : { api: "." }),
  })};`,
);
// GitHub Pages serves from a sub-path: make asset links relative.
const idx = path.join(out, "index.html");
fs.writeFileSync(idx, fs.readFileSync(idx, "utf8").replace(/(href|src)="\//g, '$1="./'));
fs.writeFileSync(path.join(out, ".nojekyll"), "");
console.log(`static site written to ${out} (${ms.length} markets)${liveUrl ? ` · live agent: ${liveUrl}` : ""}`);
