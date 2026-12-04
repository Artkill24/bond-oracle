// Real on-chain traction for the submission: unique traders, trades, USDC volume
// and fees, counted from every transaction that touched the agent's markets.
//   node scripts/traction.cjs        (uses MARKET_CLUSTER / STATE_FILE from .env)
const fs = require("fs");
const { Connection, PublicKey } = require("@solana/web3.js");
const config = require("../lib/config.cjs");
const { loadKeypair } = require("../lib/pmamm.cjs");

(async () => {
  const conn = new Connection(config.MARKET_RPC, "confirmed");
  const agent = loadKeypair(config.WALLET).publicKey.toBase58();
  const state = JSON.parse(fs.readFileSync(config.STATE_FILE, "utf8"));
  const usdc = config.USDC_MINT.toBase58();
  const traders = new Set();
  let trades = 0, volume = 0;
  const perMarket = [];

  for (const m of state.markets) {
    let before, n = 0, vol = 0;
    const who = new Set();
    for (;;) {
      const sigs = await conn.getSignaturesForAddress(new PublicKey(m.marketPda), { before, limit: 1000 });
      if (!sigs.length) break;
      for (const s of sigs) {
        if (s.err) continue;
        const tx = await conn.getTransaction(s.signature, { maxSupportedTransactionVersion: 0 });
        if (!tx) continue;
        const logs = (tx.meta.logMessages || []).join("\n");
        if (!/Instruction: Swap/i.test(logs)) continue;
        const keys = tx.transaction.message.staticAccountKeys || tx.transaction.message.accountKeys;
        const payer = keys[0].toBase58();
        if (payer === agent) continue;
        // USDC that entered/left the trader's own account = the USDC leg.
        const pre = (tx.meta.preTokenBalances || []).find((b) => b.mint === usdc && b.owner === payer);
        const post = (tx.meta.postTokenBalances || []).find((b) => b.mint === usdc && b.owner === payer);
        const delta = Math.abs((post?.uiTokenAmount.uiAmount || 0) - (pre?.uiTokenAmount.uiAmount || 0));
        n++; vol += delta; who.add(payer); traders.add(payer);
      }
      before = sigs[sigs.length - 1].signature;
      if (sigs.length < 1000) break;
    }
    trades += n; volume += vol;
    perMarket.push({ id: m.marketId, name: m.name, trades: n, traders: who.size, volumeUsdc: +vol.toFixed(2) });
  }

  const out = {
    cluster: config.MARKET_CLUSTER,
    markets: state.markets.length,
    uniqueTraders: traders.size,
    trades,
    volumeUsdc: +volume.toFixed(2),
    feesUsdc: +(volume * 0.02).toFixed(2),
    creatorFeesUsdc: +(volume * 0.01).toFixed(2),
    perMarket,
  };
  console.log(JSON.stringify(out, null, 2));
  fs.writeFileSync(`./data/traction-${config.MARKET_CLUSTER}.json`, JSON.stringify(out, null, 2));
})().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
