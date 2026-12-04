// Full lifecycle on devnet: faucet → create → buy YES → wait → resolve → claim.
//   node scripts/devnet-smoke.cjs
// Takes ~8 minutes (markets must last MORE than 300 s on-chain).
process.env.MARKET_CLUSTER = "devnet";
const { LAMPORTS_PER_SOL, PublicKey } = require("@solana/web3.js");
const { getAssociatedTokenAddressSync } = require("@solana/spl-token");
const config = require("../lib/config.cjs");
const { makeClient, marketState, minOutForBuy, chainClockOffset } = require("../lib/pmamm.cjs");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function usdcBalance(conn, owner) {
  try {
    const ata = getAssociatedTokenAddressSync(config.USDC_MINT, owner);
    return Number((await conn.getTokenAccountBalance(ata)).value.uiAmount);
  } catch {
    return 0;
  }
}

async function main() {
  const { conn, kp, client } = makeClient({ createWallet: true });
  const me = kp.publicKey;
  console.log(`wallet   ${me.toBase58()}`);

  if ((await usdcBalance(conn, me)) < 60) {
    console.log("faucet: claiming 1,000 mUSDC…");
    const res = await fetch("https://pm-amm-devnet.vercel.app/api/faucet", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ wallet: me.toBase58() }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`faucet ${res.status}: ${body.error || "error"}`);
    await conn.confirmTransaction(body.signature, "confirmed");
  }
  if ((await conn.getBalance(me)) < 0.1 * LAMPORTS_PER_SOL) {
    console.log("airdrop: requesting 1 devnet SOL…");
    try {
      const sig = await conn.requestAirdrop(me, LAMPORTS_PER_SOL);
      await conn.confirmTransaction(sig, "confirmed");
    } catch (e) {
      throw new Error(`airdrop failed — use https://faucet.solana.com for ${me.toBase58()}`);
    }
  }
  console.log(`balance  ${(await conn.getBalance(me)) / LAMPORTS_PER_SOL} SOL · ${await usdcBalance(conn, me)} mUSDC`);

  const offset = await chainClockOffset(conn);
  console.log(`clock    chain is ${offset >= 0 ? "+" : ""}${offset}s vs this PC`);
  if (Math.abs(offset) > 60) console.log("         (sync Windows time: Settings → Time & language → Sync now)");
  const { marketId, marketPda, signature } = await client.send.createMarket({
    name: `Bond Oracle smoke ${new Date().toISOString().slice(11, 19)}`,
    durationSecs: 420 + Math.max(0, offset), // on-chain: end > chain_now + 300 (strict); SDK uses the PC clock
    initialPriceBps: 3500,
    depositUsdc: 50,
  });
  const market = new PublicKey(marketPda);
  console.log(`created  market #${marketId} ${marketPda}\n         tx ${signature}`);

  let m = await client.fetchMarket(market);
  console.log(`price    YES ${(marketState(m).price * 100).toFixed(2)}% (seeded 35%)`);

  const amountIn = 5_000_000; // 5 mUSDC, raw units
  const minOut = minOutForBuy(m, "yes", amountIn);
  const swapSig = await client.send.swap(market, "usdcToYes", amountIn, minOut);
  m = await client.fetchMarket(market);
  console.log(`bought   YES for 5 mUSDC (minOut ${minOut}) → YES ${(marketState(m).price * 100).toFixed(2)}%\n         tx ${swapSig}`);

  const wait = marketState(m).endTs - (Math.floor(Date.now() / 1000) + offset) + 10;
  console.log(`waiting  ${wait}s for expiry…`);
  await sleep(wait * 1000);

  const resSig = await client.send.resolveMarket(market, "yes");
  console.log(`resolved YES  tx ${resSig}`);

  // We are also the LP: post-resolution LP exit = claimLpResiduals → claimWinnings.
  await client.send.claimLpResiduals(market);
  const yesAta = getAssociatedTokenAddressSync(client.yesMint(market), me);
  const yesBal = (await conn.getTokenAccountBalance(yesAta)).value.uiAmountString;
  const before = await usdcBalance(conn, me);
  const claimSig = await client.send.claimWinnings(market);
  const after = await usdcBalance(conn, me);
  console.log(`claimed  ${yesBal} YES → +${(after - before).toFixed(4)} mUSDC  tx ${claimSig}`);
  console.log(`\nOK — full lifecycle works. View: ${config.APP_URL}/market/${marketId}`);
}

main().catch((e) => {
  console.error("FAILED:", e.message || e);
  if (e.logs) console.error(e.logs.join("\n"));
  process.exit(1);
});
