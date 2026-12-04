// Thin wrapper around @pm-amm/sdk (CommonJS build).
const fs = require("fs");
const { Connection, Keypair, PublicKey } = require("@solana/web3.js");
const { AnchorProvider, Wallet } = require("@anchor-lang/core");
const { PmAmmClient } = require("@pm-amm/sdk");
const { i80f48ToNumber, priceFromReserves, estimateSwapOutput } = require("@pm-amm/sdk/math");
const config = require("./config.cjs");

function loadKeypair(file, { create = false } = {}) {
  if (fs.existsSync(file)) {
    return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(file, "utf8"))));
  }
  if (!create) throw new Error(`wallet file not found: ${file}`);
  const kp = Keypair.generate();
  fs.writeFileSync(file, JSON.stringify(Array.from(kp.secretKey)), { mode: 0o600 });
  console.log(`created ${file} — keep it secret, never commit it`);
  return kp;
}

function makeClient({ createWallet = false } = {}) {
  if (!config.MARKET_RPC) throw new Error("MARKET_RPC missing (set HELIUS_API_KEY or MARKET_RPC)");
  if (config.isMainnet && !config.CONFIRM_MAINNET) {
    throw new Error("Refusing to touch mainnet: set CONFIRM_MAINNET=yes in .env first");
  }
  const conn = new Connection(config.MARKET_RPC, "confirmed");
  const kp = loadKeypair(config.WALLET, { create: createWallet && !config.isMainnet });
  const provider = new AnchorProvider(conn, new Wallet(kp), { commitment: "confirmed" });
  const client = PmAmmClient.fromProvider(provider, config.PROGRAM_ID, config.USDC_MINT);
  return { conn, kp, client };
}

const bn = (v) => (typeof v === "number" ? v : Number(v.toString()));

/** Current YES price, computed like the reference app (L_eff at last accrual). */
function marketState(m, nowSecs = Math.floor(Date.now() / 1000)) {
  const endTs = bn(m.endTs);
  const lastAccrualTs = bn(m.lastAccrualTs);
  const lZero = i80f48ToNumber(m.lZero);
  const x = i80f48ToNumber(m.reserveYes);
  const y = i80f48ToNumber(m.reserveNo);
  const lEffLast = lZero * Math.sqrt(Math.max(endTs - lastAccrualTs, 1));
  let price;
  if (m.resolved) price = m.winningSide === 1 ? 1 : m.winningSide === 2 ? 0 : 0.5;
  else if (lEffLast > 0 && (x > 0 || y > 0)) price = priceFromReserves(x, y, lEffLast);
  else price = (m.initialPriceBps || 5000) / 10_000;

  // Reserves rescaled to "now" (what the next swap sees after accrual).
  const remaining = Math.max(endTs - nowSecs, 1);
  const scale = Math.sqrt(remaining / Math.max(endTs - lastAccrualTs, 1));
  const lEffNow = lZero * Math.sqrt(remaining);
  return { price, endTs, expired: nowSecs >= endTs, xNow: x * scale, yNow: y * scale, lEffNow };
}

/** minOutput for a USDC→YES/NO buy (2% fee off the input, 1% slippage). */
function minOutForBuy(m, side, amountInMicro) {
  const s = marketState(m);
  const { output } = estimateSwapOutput(s.xNow, s.yNow, s.lEffNow, Math.floor(amountInMicro * 0.98), side);
  return Math.max(0, Math.floor(output * 0.99));
}

function decodeName(arr) {
  const bytes = Buffer.from(arr);
  const end = bytes.indexOf(0);
  return bytes.subarray(0, end === -1 ? bytes.length : end).toString("utf8");
}

/** Devnet only: top up mUSDC from the pm-AMM faucet when low. Never throws. */
async function topUpDevnet(conn, owner, minUsdc) {
  if (config.isMainnet) return;
  const { getAssociatedTokenAddressSync } = require("@solana/spl-token");
  try {
    const ata = getAssociatedTokenAddressSync(config.USDC_MINT, owner);
    const bal = await conn.getTokenAccountBalance(ata).then((b) => Number(b.value.uiAmount)).catch(() => 0);
    if (bal >= minUsdc) return;
    const res = await fetch("https://pm-amm-devnet.vercel.app/api/faucet", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ wallet: owner.toBase58() }),
    });
    const body = await res.json().catch(() => ({}));
    if (res.ok) await conn.confirmTransaction(body.signature, "confirmed");
    else console.warn(`[faucet] ${res.status} ${body.error || ""}`);
  } catch (e) {
    console.warn("[faucet]", e.message);
  }
}

/**
 * Seconds the chain clock is ahead of this PC (negative = behind).
 * The SDK computes endTs from the PC clock, but the program checks it against
 * the chain clock, so a PC running slow makes short markets "Invalid duration".
 */
async function chainClockOffset(conn) {
  try {
    const slot = await conn.getSlot("confirmed");
    const t = await conn.getBlockTime(slot);
    return t ? t - Math.floor(Date.now() / 1000) : 0;
  } catch {
    return 0;
  }
}

module.exports = { chainClockOffset, topUpDevnet, makeClient, loadKeypair, marketState, minOutForBuy, decodeName, PublicKey };
