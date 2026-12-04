// Deterministic resolution rule, from mainnet data only:
//   YES  ⇔ the pump.fun bonding curve became `complete` at or before market.endTs
//   NO   ⇔ the curve is not complete in a finalized slot whose block time ≥ endTs
// `complete` is monotonic (once true it never flips back), so a finalized read
// after endTs that says "not complete" proves NO. If the curve IS complete we
// need the graduation time: from the live tracker, else from the chain itself.
const bs58mod = require("bs58");
const bs58 = bs58mod.default || bs58mod;
const { PublicKey } = require("@solana/web3.js");
const pump = require("./pump.cjs");

const EVENT_IX_TAG = Buffer.from([228, 69, 165, 46, 81, 203, 154, 29]); // anchor emit_cpi!

/** Look for a CompleteEvent in a transaction (logs or self-CPI inner ix). */
function completeEventIn(tx) {
  for (const ev of pump.eventsFromLogs(tx?.meta?.logMessages || [])) if (ev.type === "complete") return ev;
  const keys = tx?.transaction?.message?.staticAccountKeys || tx?.transaction?.message?.accountKeys || [];
  const loaded = [...(tx?.meta?.loadedAddresses?.writable || []), ...(tx?.meta?.loadedAddresses?.readonly || [])];
  const all = [...keys, ...loaded].map((k) => (typeof k === "string" ? k : k.toBase58()));
  for (const group of tx?.meta?.innerInstructions || []) {
    for (const ix of group.instructions) {
      if (all[ix.programIdIndex] !== pump.PUMP_PROGRAM_ID.toBase58()) continue;
      let data;
      try {
        data = Buffer.from(bs58.decode(ix.data));
      } catch {
        continue;
      }
      if (data.length > 16 && data.subarray(0, 8).equals(EVENT_IX_TAG)) {
        const ev = pump.decodeEvent(data.subarray(8).toString("base64"));
        if (ev?.type === "complete") return ev;
      }
    }
  }
  return null;
}

/** Find when a curve graduated by scanning its recent transactions. */
async function findCompletion(conn, curvePda) {
  let before;
  for (let page = 0; page < 5; page++) {
    const sigs = await conn.getSignaturesForAddress(new PublicKey(curvePda), { limit: 50, before }, "finalized");
    if (!sigs.length) break;
    for (const s of sigs) {
      if (s.err) continue;
      const tx = await conn.getTransaction(s.signature, { maxSupportedTransactionVersion: 0, commitment: "finalized" });
      const ev = completeEventIn(tx);
      if (ev) return { ts: tx.blockTime ?? ev.timestamp, slot: s.slot, signature: s.signature };
    }
    before = sigs[sigs.length - 1].signature;
  }
  return null;
}

/**
 * Decide a market. Returns { side: "yes"|"no"|null, evidence, reason }.
 * side=null means "not decidable yet / needs a human" — never guess.
 */
async function decide(pumpConn, rec, tracker) {
  const read = await pump.fetchCurve(pumpConn, rec.mint);
  const blockTime = await pumpConn.getBlockTime(read.slot).catch(() => null);
  const evidence = {
    curvePda: read.pda,
    finalizedSlot: read.slot,
    slotBlockTime: blockTime,
    curveDataBase64: read.rawBase64,
    checkedAt: Math.floor(Date.now() / 1000),
  };
  if (!read.curve) return { side: null, evidence, reason: "bonding curve account not found" };
  if (blockTime === null || blockTime < rec.endTs) {
    return { side: null, evidence, reason: "finalized slot is still before endTs — retry" };
  }
  evidence.complete = read.curve.complete;
  evidence.realTokenReserves = read.curve.realTokenReserves.toString();

  if (!read.curve.complete) return { side: "no", evidence, reason: "curve not complete after endTs" };

  let done = tracker?.completions.get(read.pda) || null;
  if (!done || done.source?.startsWith("curve update")) {
    // Prefer an on-chain CompleteEvent with its block time.
    const found = await findCompletion(pumpConn, read.pda).catch(() => null);
    if (found) done = { ts: found.ts, slot: found.slot, source: `CompleteEvent ${found.signature}` };
  }
  if (!done) return { side: null, evidence, reason: "curve complete but graduation time unknown — review" };
  evidence.graduation = done;
  return done.ts <= rec.endTs
    ? { side: "yes", evidence, reason: `graduated at ${done.ts} ≤ endTs ${rec.endTs}` }
    : { side: "no", evidence, reason: `graduated at ${done.ts} > endTs ${rec.endTs}` };
}

module.exports = { decide, findCompletion, completeEventIn };
