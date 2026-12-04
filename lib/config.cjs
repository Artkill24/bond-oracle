// Central config. Everything comes from env vars (see .env.example).
const fs = require("fs");
const path = require("path");
const { PublicKey } = require("@solana/web3.js");

// Minimal .env loader (no extra dependency).
const envFile = path.join(__dirname, "..", ".env");
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}

const env = (k, d) => (process.env[k] !== undefined && process.env[k] !== "" ? process.env[k] : d);
const num = (k, d) => Number(env(k, d));

const HELIUS = env("HELIUS_API_KEY", "");
const MARKET_CLUSTER = env("MARKET_CLUSTER", "devnet"); // where pm-AMM markets live

if (!["devnet", "mainnet"].includes(MARKET_CLUSTER)) {
  throw new Error(`MARKET_CLUSTER must be devnet or mainnet, got ${MARKET_CLUSTER}`);
}

const USDC = {
  devnet: "3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ", // mock USDC
  mainnet: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", // real USDC
};

const isMainnet = MARKET_CLUSTER === "mainnet";

const config = {
  MARKET_CLUSTER,
  isMainnet,
  PROGRAM_ID: new PublicKey("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y"),
  USDC_MINT: new PublicKey(USDC[MARKET_CLUSTER]),

  // pump.fun data ALWAYS comes from mainnet (read-only).
  PUMP_RPC: env("PUMP_RPC", HELIUS ? `https://mainnet.helius-rpc.com/?api-key=${HELIUS}` : ""),
  PUMP_WS: env("PUMP_WS", HELIUS ? `wss://mainnet.helius-rpc.com/?api-key=${HELIUS}` : ""),

  // RPC for the cluster where markets live.
  MARKET_RPC: env(
    "MARKET_RPC",
    isMainnet
      ? HELIUS ? `https://mainnet.helius-rpc.com/?api-key=${HELIUS}` : ""
      : HELIUS ? `https://devnet.helius-rpc.com/?api-key=${HELIUS}` : "https://api.devnet.solana.com",
  ),

  WALLET: env("WALLET", isMainnet ? "./mainnet-wallet.json" : "./devnet-wallet.json"),
  APP_URL: env("APP_URL", isMainnet ? "https://pm-amm.xyz" : "https://pm-amm-devnet.vercel.app"),
  STATE_FILE: env("STATE_FILE", `./data/state-${MARKET_CLUSTER}.json`),

  // Market policy
  DURATION_SECS: num("DURATION_SECS", 6 * 3600),
  LIQUIDITY_USDC: num("LIQUIDITY_USDC", isMainnet ? 5 : 50),
  MAX_OPEN_MARKETS: num("MAX_OPEN_MARKETS", isMainnet ? 2 : 8),
  MAX_MARKETS_PER_DAY: num("MAX_MARKETS_PER_DAY", isMainnet ? 3 : 24),
  SCAN_EVERY_SECS: num("SCAN_EVERY_SECS", isMainnet ? 1800 : 900),

  // Candidate filter (tunable)
  MIN_PROGRESS: num("MIN_PROGRESS", 0.3),
  MAX_PROGRESS: num("MAX_PROGRESS", 0.85),
  WINDOW_SECS: num("WINDOW_SECS", 600),
  MIN_UNIQUE_BUYERS: num("MIN_UNIQUE_BUYERS", 15),
  MIN_WINDOW_SOL: num("MIN_WINDOW_SOL", 3),

  // Safety: mainnet only runs when explicitly confirmed.
  CONFIRM_MAINNET: env("CONFIRM_MAINNET", "") === "yes",

  API_PORT: num("API_PORT", 8787),
  PUBLIC_URL: env("PUBLIC_URL", ""), // e.g. your tunnel URL, used in Blink links
  // RPCs given to the browser (never put a paid key here: it is public)
  WEB_RPC: env("WEB_RPC", isMainnet ? "https://api.mainnet-beta.solana.com" : "https://api.devnet.solana.com"),
  WEB_MAINNET_RPC: env("WEB_MAINNET_RPC", "https://api.mainnet-beta.solana.com"),
};

module.exports = config;
