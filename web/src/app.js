import { Buffer } from "buffer";
globalThis.Buffer = Buffer;

import { Connection, PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { i80f48ToNumber, priceFromReserves, estimateSwapOutput } from "@pm-amm/sdk/math";
import { loadOrCreateBurner, exportBurner, getBalances, fundBurner, createBurnerClient } from "./burner.js";
import pump from "../../lib/pump.cjs";
import { PmAmmClient } from "@pm-amm/sdk";

const CFG = window.BOND || {};
const PROGRAM_ID = new PublicKey("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");
const USDC_MINT = new PublicKey(CFG.usdcMint || "3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ");
const IS_DEVNET = (CFG.cluster || "devnet") === "devnet";
const conn = new Connection(CFG.rpc || "https://api.devnet.solana.com", "confirmed");
const mainnetConn = new Connection(CFG.mainnetRpc || "https://api.mainnet-beta.solana.com", "confirmed");
let API = CFG.api || "";
const FALLBACK = CFG.fallback || null; // static snapshot folder, used when the live agent is offline
let offline = false;
const SOLSCAN = (kind, id, cluster) => `https://solscan.io/${kind}/${id}${cluster === "devnet" ? "?cluster=devnet" : ""}`;

const kp = IS_DEVNET ? loadOrCreateBurner() : null;
const client = kp ? createBurnerClient(conn, kp, PROGRAM_ID, USDC_MINT) : PmAmmClient.readOnly(conn, PROGRAM_ID, USDC_MINT);

const state = { markets: [], stats: null, chain: {}, positions: {}, balances: null, busy: {}, toast: null, amt: {}, openProof: {}, verifyOut: {} };
const $ = (s) => document.querySelector(s);
const now = () => Math.floor(Date.now() / 1000);
const pct = (p) => `${(p * 100).toFixed(1)}%`;
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const bnNum = (v) => Number(v.toString());

function priceOf(m) {
  if (m.resolved) return m.winningSide === 1 ? 1 : m.winningSide === 2 ? 0 : 0.5;
  const endTs = bnNum(m.endTs), last = bnNum(m.lastAccrualTs);
  const lZero = i80f48ToNumber(m.lZero);
  const x = i80f48ToNumber(m.reserveYes), y = i80f48ToNumber(m.reserveNo);
  const lEff = lZero * Math.sqrt(Math.max(endTs - last, 1));
  return lEff > 0 && (x > 0 || y > 0) ? priceFromReserves(x, y, lEff) : (m.initialPriceBps || 5000) / 1e4;
}

function reservesNow(m) {
  const endTs = bnNum(m.endTs), last = bnNum(m.lastAccrualTs);
  const remaining = Math.max(endTs - now(), 1);
  const scale = Math.sqrt(remaining / Math.max(endTs - last, 1));
  const lZero = i80f48ToNumber(m.lZero);
  return { x: i80f48ToNumber(m.reserveYes) * scale, y: i80f48ToNumber(m.reserveNo) * scale, lEff: lZero * Math.sqrt(remaining) };
}

function fmtLeft(endTs) {
  const s = endTs - now();
  if (s <= 0) return "expired";
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return h ? `${h}h ${m}m` : `${m}m ${String(sec).padStart(2, "0")}s`;
}

function toast(msg, kind = "info") {
  state.toast = { msg, kind, at: Date.now() };
  renderToast();
  setTimeout(() => {
    if (state.toast && Date.now() - state.toast.at >= 5500) { state.toast = null; renderToast(); }
  }, 6000);
}

// ---------------------------------------------------------------- data
async function loadApi() {
  if (FALLBACK) {
    // Live agent first (tunnel); if it is down, the frozen snapshot.
    const live = CFG.api && (await fetch(`${CFG.api}/api/stats`, { signal: AbortSignal.timeout(6000) }).then((r) => r.ok).catch(() => false));
    API = live ? CFG.api : FALLBACK;
    offline = !live;
  }
  const [markets, stats, feed] = await Promise.all([
    fetch(`${API}/api/markets`).then((r) => r.json()),
    fetch(`${API}/api/stats`).then((r) => r.json()),
    fetch(`${API}/api/feed`).then((r) => r.json()).catch(() => ({ feed: [] })),
  ]);
  state.feed = Object.fromEntries((feed.feed || []).map((f) => [f.marketPda, f.probability]));
  state.markets = markets.sort((a, b) => b.createdAt - a.createdAt);
  state.stats = stats;
}

async function loadChain() {
  const validKey = (k) => { try { new PublicKey(k); return true; } catch { return false; } };
  const visible = state.markets.slice(0, 30).filter((m) => validKey(m.marketPda));
  const keys = visible.map((m) => new PublicKey(m.marketPda));
  for (let i = 0; i < keys.length; i += 10) {
    const batch = keys.slice(i, i + 10);
    const accs = await Promise.all(batch.map((k) => client.fetchMarket(k).catch(() => null)));
    batch.forEach((k, j) => { if (accs[j]) state.chain[k.toBase58()] = accs[j]; });
  }
  if (kp && client) {
    // positions: YES/NO balances for every visible market in one RPC call
    const atas = visible.flatMap((m) => {
      const pk = new PublicKey(m.marketPda);
      return [getAssociatedTokenAddressSync(client.yesMint(pk), kp.publicKey), getAssociatedTokenAddressSync(client.noMint(pk), kp.publicKey)];
    });
    for (let i = 0; i < atas.length; i += 100) {
      const infos = await conn.getMultipleAccountsInfo(atas.slice(i, i + 100));
      infos.forEach((info, j) => {
        const idx = i + j, m = visible[Math.floor(idx / 2)], side = idx % 2 ? "no" : "yes";
        const amt = info && info.data.length >= 72 ? Number(Buffer.from(info.data).readBigUInt64LE(64)) : 0;
        (state.positions[m.marketPda] ||= {})[side] = amt;
      });
    }
    state.balances = await getBalances(conn, kp.publicKey, USDC_MINT);
  }
}

async function refresh() {
  try {
    await loadApi();
  } catch (e) {
    $("#status").textContent = `Agent API unreachable: ${e.message}`;
    return;
  }
  render();
  try {
    await loadChain();
  } catch (e) {
    console.warn("RPC", e);
    $("#status").textContent += " · Solana RPC busy, prices may lag";
  }
  render();
}

// ---------------------------------------------------------------- actions
async function ensureFunds(minUsdc) {
  state.balances = await getBalances(conn, kp.publicKey, USDC_MINT);
  if (state.balances.usdc < minUsdc) {
    toast("Funding your test wallet from the faucet…");
    const r = await fundBurner(conn, kp.publicKey);
    if (!r.funded) { toast(`Faucet: ${esc(r.reason)}`, "err"); return false; }
    state.balances = await getBalances(conn, kp.publicKey, USDC_MINT);
  }
  if (state.balances.sol < 0.003) {
    toast("Adding a little devnet SOL for fees…");
    const r = await fetch(`${API}/api/drip`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ wallet: kp.publicKey.toBase58() }),
    }).then((x) => x.json()).catch((e) => ({ error: e.message }));
    if (r.error) { toast(`Gas top-up: ${esc(r.error)}`, "err"); return false; }
    for (let i = 0; i < 10 && state.balances.sol < 0.003; i++) {
      await new Promise((res) => setTimeout(res, 1500));
      state.balances = await getBalances(conn, kp.publicKey, USDC_MINT);
    }
  }
  toast(`Wallet ready: ${state.balances.usdc.toFixed(0)} mUSDC · ${state.balances.sol.toFixed(3)} SOL`, "ok");
  return true;
}

async function trade(pda, side, usdc) {
  const key = `${pda}:${side}`;
  if (state.busy[key]) return;
  state.busy[key] = true; render();
  try {
    if (!(await ensureFunds(usdc))) return;
    const market = new PublicKey(pda);
    const m = await client.fetchMarket(market);
    const r = reservesNow(m);
    const amountIn = Math.round(usdc * 1e6);
    const { output } = estimateSwapOutput(r.x, r.y, r.lEff, Math.floor(amountIn * 0.98), side);
    const minOut = Math.max(0, Math.floor(output * 0.97));
    const sig = await client.send.swap(market, side === "yes" ? "usdcToYes" : "usdcToNo", amountIn, minOut);
    toast(`Bought ${side.toUpperCase()} for ${usdc} mUSDC · <a target=_blank href="${SOLSCAN("tx", sig, "devnet")}">tx</a>`, "ok");
  } catch (e) {
    toast(`Trade failed: ${esc(e.message).slice(0, 160)}`, "err");
  } finally {
    state.busy[key] = false;
    await refresh();
  }
}

async function sellAll(pda, side) {
  const key = `${pda}:sell${side}`;
  if (state.busy[key]) return;
  state.busy[key] = true; render();
  try {
    const amt = state.positions[pda]?.[side] || 0;
    if (!amt) return;
    const market = new PublicKey(pda);
    const m = await client.fetchMarket(market);
    const r = reservesNow(m);
    const { output } = estimateSwapOutput(r.x, r.y, r.lEff, amt, side === "yes" ? "no" : "yes");
    const minOut = Math.max(0, Math.floor(output * 0.98 * 0.97));
    const sig = await client.send.swap(market, side === "yes" ? "yesToUsdc" : "noToUsdc", amt, minOut);
    toast(`Sold ${side.toUpperCase()} · <a target=_blank href="${SOLSCAN("tx", sig, "devnet")}">tx</a>`, "ok");
  } catch (e) {
    toast(`Sell failed: ${esc(e.message).slice(0, 160)}`, "err");
  } finally {
    state.busy[key] = false;
    await refresh();
  }
}

async function claim(pda) {
  try {
    const sig = await client.send.claimWinnings(new PublicKey(pda));
    toast(`Winnings claimed · <a target=_blank href="${SOLSCAN("tx", sig, "devnet")}">tx</a>`, "ok");
  } catch (e) {
    toast(`Claim failed: ${esc(e.message).slice(0, 160)}`, "err");
  }
  await refresh();
}

async function verify(pda) {
  const rec = state.markets.find((m) => m.marketPda === pda);
  const set = (html) => { state.verifyOut[pda] = html; render(); };
  set("Reading the bonding curve on Solana mainnet…");
  try {
    const info = await mainnetConn.getAccountInfo(new PublicKey(rec.curvePda || pump.bondingCurvePda(rec.mint)));
    const c = info && pump.decodeBondingCurve(info.data);
    if (!c) return set("Bonding curve account not found.");
    const g = rec.resolution?.evidence?.graduation;
    const graduatedInTime = !!g && g.ts <= rec.endTs;
    const expected = graduatedInTime ? "yes" : "no";
    const lines = [
      `Curve complete now: ${c.complete ? "yes" : "no"}`,
      g ? `Graduated at ${new Date(g.ts * 1000).toISOString().replace(".000", "")}` : "No graduation found before the market closed",
      `Market closed at ${new Date(rec.endTs * 1000).toISOString().replace(".000", "")}`,
      !c.complete && graduatedInTime ? "⚠ curve not complete but a graduation was recorded — inconsistent" : "",
      `Rule gives ${expected.toUpperCase()} · agent resolved ${String(rec.outcome).toUpperCase()} ${expected === rec.outcome && !( !c.complete && graduatedInTime) ? "✓ match" : "✗ MISMATCH"}`,
    ].filter(Boolean);
    set(lines.map(esc).join("<br>"));
  } catch (e) {
    set(`Could not verify: ${esc(e.message)}`);
  }
}

// ---------------------------------------------------------------- render
function card(rec) {
  const chain = state.chain[rec.marketPda];
  const price = chain ? priceOf(chain)
    : rec.status === "resolved" ? (rec.outcome === "yes" ? 1 : 0)
    : state.feed?.[rec.marketPda] ?? rec.seedBps / 1e4;
  const pos = state.positions[rec.marketPda] || {};
  const open = rec.status === "open" && rec.endTs > now();
  const f = rec.features || {};
  const yesW = Math.round(price * 100);
  const sym = esc(rec.symbol || rec.mint.slice(0, 6));
  const pumpLink = `https://pump.fun/coin/${rec.mint}`;

  let body = "";
  if (open && IS_DEVNET) {
    body = `
      <div class="trade">
        <select id="amt-${rec.marketPda}" data-pda="${rec.marketPda}">${[5, 10, 25, 50].map((v) => `<option value="${v}" ${(state.amt[rec.marketPda] || 5) === v ? "selected" : ""}>${v} mUSDC</option>`).join("")}</select>
        <button class="yes" data-act="buy" data-side="yes" data-pda="${rec.marketPda}" ${state.busy[`${rec.marketPda}:yes`] ? "disabled" : ""}>Buy YES ${pct(price)}</button>
        <button class="no" data-act="buy" data-side="no" data-pda="${rec.marketPda}" ${state.busy[`${rec.marketPda}:no`] ? "disabled" : ""}>Buy NO ${pct(1 - price)}</button>
      </div>`;
  } else if (open) {
    body = `<div class="trade"><a class="btn" target=_blank href="${esc(rec.appUrl)}">Trade on pm-AMM</a></div>`;
  }
  const holdings = (pos.yes || pos.no)
    ? `<div class="pos">You hold ${pos.yes ? `<b>${(pos.yes / 1e6).toFixed(2)} YES</b>` : ""} ${pos.no ? `<b>${(pos.no / 1e6).toFixed(2)} NO</b>` : ""}
        ${open && IS_DEVNET ? `${pos.yes ? `<button class="link" data-act="sell" data-side="yes" data-pda="${rec.marketPda}">sell YES</button>` : ""}${pos.no ? `<button class="link" data-act="sell" data-side="no" data-pda="${rec.marketPda}">sell NO</button>` : ""}` : ""}
        ${rec.status === "resolved" && IS_DEVNET && ((rec.outcome === "yes" && pos.yes) || (rec.outcome === "no" && pos.no)) ? `<button class="yes small" data-act="claim" data-pda="${rec.marketPda}">Claim winnings</button>` : ""}
      </div>` : "";

  let proof = "";
  if (rec.status === "resolved") {
    const ev = rec.resolution?.evidence || {};
    const g = ev.graduation;
    proof = `
      <details class="proof" data-pda="${rec.marketPda}" ${state.openProof[rec.marketPda] ? "open" : ""}><summary>Resolution proof</summary>
        <div>Rule: <b>YES</b> ⇔ the pump.fun bonding curve completed at or before the end time.</div>
        <div>Read at finalized slot <b>${ev.finalizedSlot ?? "—"}</b> (block time ${ev.slotBlockTime ? new Date(ev.slotBlockTime * 1000).toISOString().replace(".000", "") : "—"})</div>
        <div>Curve: <a target=_blank href="${SOLSCAN("account", ev.curvePda || rec.curvePda, "mainnet")}">${esc((ev.curvePda || rec.curvePda || "").slice(0, 12))}…</a> · complete: <b>${ev.complete ? "true" : "false"}</b></div>
        ${g ? `<div>Graduation: ${new Date(g.ts * 1000).toISOString().replace(".000", "")} · ${esc(g.source || "").startsWith("CompleteEvent") ? `<a target=_blank href="${SOLSCAN("tx", g.source.split(" ")[1], "mainnet")}">tx</a>` : esc(g.source)}</div>` : ""}
        <div>Resolve tx: <a target=_blank href="${SOLSCAN("tx", rec.resolution.sig, rec.cluster)}">${esc(rec.resolution.sig.slice(0, 12))}…</a></div>
        <button class="link" data-act="verify" data-pda="${rec.marketPda}">Verify it yourself on mainnet</button>
        <div class="verify">${state.verifyOut[rec.marketPda] || ""}</div>
      </details>`;
  }

  const badge = rec.status === "resolved"
    ? `<span class="badge ${rec.outcome}">${rec.outcome.toUpperCase()}</span>`
    : rec.status === "needs_review" ? `<span class="badge review">REVIEW</span>`
    : open ? `<span class="badge live">LIVE · <span data-end="${rec.endTs}">${fmtLeft(rec.endTs)}</span></span>` : `<span class="badge">RESOLVING…</span>`;

  return `
  <article class="card">
    <header><h3>${esc(rec.name)}</h3>${badge}</header>
    <div class="meta"><a target=_blank href="${pumpLink}">$${sym} on pump.fun</a> · market #${rec.marketId}
      · agent seed <b>${(rec.seedBps / 100).toFixed(1)}%</b>${rec.closingPrice != null ? ` · crowd close <b>${pct(rec.closingPrice)}</b>` : ""}</div>
    <div class="bar"><div class="y" style="width:${yesW}%">YES ${pct(price)}</div><div class="n" style="width:${100 - yesW}%">NO ${pct(1 - price)}</div></div>
    <div class="why">Opened because: curve ${(f.progress * 100 || 0).toFixed(0)}% full · ${f.buyers ?? "?"} buyers & ${f.netSol ?? "?"} SOL net in 10 min</div>
    ${body}${holdings}${proof}
  </article>`;
}

function render() {
  const s = state.stats;
  if (s) {
    $("#stats").innerHTML = [
      ["Markets opened", s.markets],
      ["Live", s.open],
      ["Resolved", `${s.resolved}${s.resolved ? ` (${s.yes} YES)` : ""}`],
      ["Brier · agent seed", s.brierAgentSeed == null ? "—" : s.brierAgentSeed.toFixed(3)],
      ["Brier · crowd close", s.brierCrowdClose == null ? "—" : s.brierCrowdClose.toFixed(3)],
    ].map(([k, v]) => `<div><span>${k}</span><b>${v}</b></div>`).join("");
    $("#status").textContent = offline
      ? `Agent offline right now — showing the last snapshot (${s.cluster}). Trading resumes when the agent is back.`
      : s.tracker?.mode === "snapshot"
      ? `Static snapshot · markets on ${s.cluster}`
      : `Agent online · markets on ${s.cluster} · watching pump.fun (${s.tracker?.mode || "…"} stream)`;
  }
  const live = state.markets.filter((m) => m.status === "open");
  const done = state.markets.filter((m) => m.status !== "open");
  $("#live").innerHTML = live.length ? live.map(card).join("") : `<p class="empty">The agent is scanning pump.fun for the next market…</p>`;
  $("#done").innerHTML = done.length ? done.slice(0, 20).map(card).join("") : `<p class="empty">No resolved markets yet.</p>`;
  if (kp) {
    const b = state.balances;
    $("#wallet").innerHTML = `Test wallet <code>${kp.publicKey.toBase58().slice(0, 4)}…${kp.publicKey.toBase58().slice(-4)}</code>
      ${b ? `· <b>${b.usdc.toFixed(2)}</b> mUSDC · ${b.sol.toFixed(3)} SOL` : ""}
      <button class="link" data-act="fund">get test USDC</button>
      <button class="link" data-act="export">export key</button>`;
  } else {
    $("#wallet").textContent = "Mainnet: trade with your own wallet on pm-AMM or via the Blink.";
  }
}

function renderToast() {
  const el = $("#toast");
  if (!state.toast) { el.className = "toast"; el.innerHTML = ""; return; }
  el.className = `toast show ${state.toast.kind}`;
  el.innerHTML = state.toast.msg;
}

document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-act]");
  if (!b) return;
  const { act, pda, side } = b.dataset;
  if (act === "buy") trade(pda, side, Number(document.getElementById(`amt-${pda}`).value));
  if (act === "sell") sellAll(pda, side);
  if (act === "claim") claim(pda);
  if (act === "verify") verify(pda);
  if (act === "fund") { await ensureFunds(10); render(); }
  if (act === "export") { await navigator.clipboard.writeText(exportBurner()).catch(() => {}); toast("Secret key copied (devnet only — import into Phantom to keep it)."); }
});

setInterval(() => document.querySelectorAll("[data-end]").forEach((el) => (el.textContent = fmtLeft(Number(el.dataset.end)))), 1000);
document.addEventListener("change", (e) => {
  if (e.target.matches("select[data-pda]")) state.amt[e.target.dataset.pda] = Number(e.target.value);
});
document.addEventListener("toggle", (e) => {
  if (e.target.matches?.("details[data-pda]")) state.openProof[e.target.dataset.pda] = e.target.open;
}, true);
refresh();
setInterval(refresh, 15_000);
