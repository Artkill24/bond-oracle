// HTTP server: public feed API, the web app (web/dist), and Solana Actions (Blinks)
// so a market can be traded straight from a post on X.
const fs = require("fs");
const path = require("path");
const http = require("http");
const { PublicKey, Transaction, ComputeBudgetProgram, SystemProgram, sendAndConfirmTransaction, LAMPORTS_PER_SOL } = require("@solana/web3.js");
const {
  getAssociatedTokenAddressSync,
  createAssociatedTokenAccountIdempotentInstruction,
} = require("@solana/spl-token");
const { PROTOCOL_DAO, CU } = require("@pm-amm/sdk");
const { estimateSwapOutput } = require("@pm-amm/sdk/math");
const config = require("./config.cjs");
const { marketState } = require("./pmamm.cjs");

const WEB = path.join(__dirname, "..", "web", "dist");
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json" };
const CHAIN_ID = config.isMainnet ? "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp" : "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1";
const now = () => Math.floor(Date.now() / 1000);

function actionHeaders(res) {
  res.setHeader("access-control-allow-origin", "*");
  res.setHeader("access-control-allow-methods", "GET,POST,PUT,OPTIONS");
  res.setHeader("access-control-allow-headers", "Content-Type, Authorization, Content-Encoding, Accept-Encoding, X-Accept-Action-Version, X-Accept-Blockchain-Ids");
  res.setHeader("access-control-expose-headers", "X-Action-Version, X-Blockchain-Ids");
  res.setHeader("x-action-version", "2.4");
  res.setHeader("x-blockchain-ids", CHAIN_ID);
}

function readBody(req) {
  return new Promise((resolve) => {
    let b = "";
    req.on("data", (c) => (b += c.length + b.length < 1e5 ? c : ""));
    req.on("end", () => {
      try { resolve(JSON.parse(b || "{}")); } catch { resolve({}); }
    });
  });
}

function origin(req) {
  if (config.PUBLIC_URL) return config.PUBLIC_URL.replace(/\/$/, "");
  const proto = req.headers["x-forwarded-proto"] || "http";
  return `${proto}://${req.headers["x-forwarded-host"] || req.headers.host}`;
}

/** Build an unsigned buy transaction for `account` (Blink POST). */
async function buildBuyTx(client, marketPda, side, usdc, account) {
  const user = new PublicKey(account);
  const market = new PublicKey(marketPda);
  const m = await client.fetchMarket(market);
  if (!m) throw new Error("market not found");
  const st = marketState(m);
  if (m.resolved || st.expired) throw new Error("market closed");
  const amountIn = Math.round(usdc * 1e6);
  const { output } = estimateSwapOutput(st.xNow, st.yNow, st.lEffNow, Math.floor(amountIn * 0.98), side);
  const minOut = Math.max(0, Math.floor(output * 0.97));
  const mint = m.collateralMint;
  const yesMint = client.yesMint(market);
  const noMint = client.noMint(market);
  const ata = (owner, mt, offCurve = false) => getAssociatedTokenAddressSync(mt, owner, offCurve);
  const ixs = [
    ComputeBudgetProgram.setComputeUnitLimit({ units: CU.HEAVY }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 20_000 }),
    createAssociatedTokenAccountIdempotentInstruction(user, ata(user, yesMint), user, yesMint),
    createAssociatedTokenAccountIdempotentInstruction(user, ata(user, noMint), user, noMint),
    createAssociatedTokenAccountIdempotentInstruction(user, ata(PROTOCOL_DAO, mint, true), PROTOCOL_DAO, mint),
  ];
  if (!m.authority.equals(user)) {
    ixs.push(createAssociatedTokenAccountIdempotentInstruction(user, ata(m.authority, mint, true), m.authority, mint));
  }
  ixs.push(
    await client.ix.swap({
      signer: user,
      market,
      direction: side === "yes" ? "usdcToYes" : "usdcToNo",
      amountIn,
      minOutput: minOut,
      creatorAuthority: m.authority,
      collateralMint: mint,
    }),
  );
  const tx = new Transaction().add(...ixs);
  tx.feePayer = user;
  tx.recentBlockhash = (await client.connection.getLatestBlockhash("confirmed")).blockhash;
  return tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64");
}

// Devnet gas drip: the pm-AMM faucet funds mUSDC but not always SOL, so a visitor's
// burner wallet can't pay fees. The agent tops it up with a tiny amount of devnet SOL.
const DRIP_LAMPORTS = 0.01 * LAMPORTS_PER_SOL;
const dripped = new Map(); // key -> last ts
let dripTotal = 0;
async function drip({ conn, kp, wallet, ip }) {
  if (config.isMainnet) throw new Error("drip is devnet only");
  const to = new PublicKey(wallet);
  const t = now();
  for (const k of [`w:${wallet}`, `ip:${ip}`]) {
    if (t - (dripped.get(k) || 0) < 3600) throw new Error("already topped up in the last hour");
  }
  if (dripTotal >= 2 * LAMPORTS_PER_SOL) throw new Error("drip budget used up for this run");
  if ((await conn.getBalance(to)) >= 0.005 * LAMPORTS_PER_SOL) return { skipped: true };
  const sig = await sendAndConfirmTransaction(conn, new Transaction().add(SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: to, lamports: DRIP_LAMPORTS })), [kp], { commitment: "confirmed" });
  dripped.set(`w:${wallet}`, t);
  dripped.set(`ip:${ip}`, t);
  dripTotal += DRIP_LAMPORTS;
  return { sig, sol: DRIP_LAMPORTS / LAMPORTS_PER_SOL };
}

function startServer({ store, stats, livePrices, client, log, kp = null, conn = null }) {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    const p = url.pathname;
    const json = (code, obj) => {
      res.statusCode = code;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(obj));
    };
    try {
      // ---- Solana Actions / Blinks
      if (p === "/actions.json") {
        actionHeaders(res);
        return json(200, { rules: [{ pathPattern: "/market/*", apiPath: "/api/actions/market/*" }, { pathPattern: "/api/actions/**", apiPath: "/api/actions/**" }] });
      }
      if (p.startsWith("/api/actions/market/")) {
        actionHeaders(res);
        if (req.method === "OPTIONS") return res.end();
        const pda = p.split("/").pop();
        const rec = store.data.markets.find((m) => m.marketPda === pda);
        if (!rec) return json(404, { message: "Unknown market" });
        const base = `${origin(req)}/api/actions/market/${pda}`;
        if (req.method === "GET") {
          const prices = await livePrices();
          const prob = prices[pda] ?? rec.seedBps / 1e4;
          const open = rec.status === "open" && rec.endTs > now();
          return json(200, {
            type: "action",
            icon: `${origin(req)}/icon.svg`,
            title: rec.name,
            description: open
              ? `Live odds: YES ${(prob * 100).toFixed(1)}%. Opened and resolved by an autonomous agent from on-chain data (pump.fun bonding curve). ${config.isMainnet ? "USDC" : "Devnet test USDC"}.`
              : `Closed${rec.outcome ? `: resolved ${rec.outcome.toUpperCase()} with on-chain proof` : ""}.`,
            label: "Trade",
            disabled: !open,
            ...(open ? {} : { error: { message: "This market is closed" } }),
            links: {
              actions: [
                { type: "transaction", label: `YES 5 USDC`, href: `${base}?side=yes&amount=5` },
                { type: "transaction", label: `NO 5 USDC`, href: `${base}?side=no&amount=5` },
                {
                  type: "transaction",
                  label: "Buy",
                  href: `${base}?side={side}&amount={amount}`,
                  parameters: [
                    { type: "select", name: "side", label: "Side", required: true, options: [{ label: "YES", value: "yes" }, { label: "NO", value: "no" }] },
                    { type: "number", name: "amount", label: "USDC amount", required: true, min: 1, max: 500 },
                  ],
                },
              ],
            },
          });
        }
        if (req.method === "POST") {
          const body = await readBody(req);
          const side = url.searchParams.get("side");
          const amount = Number(url.searchParams.get("amount"));
          if (!["yes", "no"].includes(side) || !(amount >= 1 && amount <= 500)) return json(400, { message: "side must be yes|no, amount 1..500" });
          if (!body.account) return json(400, { message: "missing account" });
          const transaction = await buildBuyTx(client, pda, side, amount, body.account);
          store.event(`blink tx built #${rec.marketId} ${side} ${amount}`);
          return json(200, { type: "transaction", transaction, message: `Buying ${side.toUpperCase()} for ${amount} USDC on "${rec.name}"` });
        }
      }

      res.setHeader("access-control-allow-origin", "*");
      res.setHeader("access-control-allow-methods", "GET,POST,OPTIONS");
      res.setHeader("access-control-allow-headers", "Content-Type");
      if (req.method === "OPTIONS") { res.statusCode = 204; return res.end(); }
      if (p === "/api/drip" && req.method === "POST") {
        if (!kp || !conn) return json(503, { error: "drip not available" });
        const body = await readBody(req);
        const ip = String(req.headers["cf-connecting-ip"] || req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").split(",")[0];
        try {
          const r = await drip({ conn, kp, wallet: body.wallet, ip });
          if (r.sig) store.event(`drip ${r.sol} SOL → ${String(body.wallet).slice(0, 6)}…`);
          return json(200, r);
        } catch (e) {
          return json(429, { error: e.message });
        }
      }
      // ---- feed API
      if (p === "/api/feed") {
        const prices = await livePrices();
        const feed = store.open().map((m) => ({
          question: m.name, mint: m.mint, symbol: m.symbol, endTs: m.endTs,
          probability: prices[m.marketPda] ?? m.seedBps / 10_000, seed: m.seedBps / 10_000,
          marketPda: m.marketPda, trade: m.appUrl, blink: `${origin(req)}/market/${m.marketPda}`,
        }));
        return json(200, { updatedAt: now(), cluster: config.MARKET_CLUSTER, feed });
      }
      if (p === "/api/markets") return json(200, store.data.markets);
      if (p === "/api/stats") return json(200, stats());
      if (p === "/api/events") return json(200, store.data.events.slice(-100));
      if (p.startsWith("/api/")) return json(404, { error: "try /api/feed /api/markets /api/stats /api/events" });

      // ---- web app
      if (p === "/config.js") {
        res.setHeader("content-type", "text/javascript");
        return res.end(`window.BOND=${JSON.stringify({
          cluster: config.MARKET_CLUSTER,
          usdcMint: config.USDC_MINT.toBase58(),
          rpc: config.WEB_RPC,
          mainnetRpc: config.WEB_MAINNET_RPC,
          api: "",
        })};`);
      }
      // /market/<pda> → the app (Blink-aware clients use actions.json instead)
      const file = p === "/" || p.startsWith("/market/") ? "index.html" : p.slice(1);
      const full = path.join(WEB, path.normalize(file));
      if (!full.startsWith(WEB) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) return json(404, { error: "not found" });
      res.setHeader("content-type", MIME[path.extname(full)] || "application/octet-stream");
      return fs.createReadStream(full).pipe(res);
    } catch (e) {
      log("[api] error:", e.message);
      return json(500, { message: e.message });
    }
  });
  server.listen(config.API_PORT, () => log(`[web] http://localhost:${config.API_PORT}  ·  feed /api/feed  ·  blinks /actions.json`));
  return server;
}

module.exports = { startServer, buildBuyTx };
