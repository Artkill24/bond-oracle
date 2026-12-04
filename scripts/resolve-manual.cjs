// Resolve a market the agent flagged as needs_review, after checking the proof yourself.
//   node scripts/resolve-manual.cjs <marketPda> yes|no "why"
const { PublicKey } = require("@solana/web3.js");
const config = require("../lib/config.cjs");
const { Store } = require("../lib/store.cjs");
const { makeClient, marketState } = require("../lib/pmamm.cjs");

(async () => {
  const [pda, side, ...why] = process.argv.slice(2);
  if (!pda || !["yes", "no"].includes(side) || !why.length) throw new Error('usage: resolve-manual.cjs <marketPda> yes|no "reason"');
  const store = new Store(config.STATE_FILE);
  const rec = store.data.markets.find((m) => m.marketPda === pda);
  if (!rec) throw new Error("market not in state file");
  const { client } = makeClient();
  const market = new PublicKey(pda);
  const closingPrice = marketState(await client.fetchMarket(market)).price;
  const sig = await client.send.resolveMarket(market, side);
  store.updateMarket(pda, {
    status: "resolved",
    outcome: side,
    closingPrice: +closingPrice.toFixed(4),
    resolution: { ...(rec.review || {}), side, manual: true, reason: why.join(" "), sig, at: Math.floor(Date.now() / 1000) },
  });
  store.event(`MANUAL resolve #${rec.marketId} ${side.toUpperCase()}: ${why.join(" ")}`);
  try {
    await client.send.claimLpResiduals(market);
    await client.send.claimWinnings(market);
  } catch {}
  console.log(`resolved ${side.toUpperCase()} tx ${sig}`);
})().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
