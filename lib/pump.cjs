// pump.fun (mainnet) read-only helpers: event decoding, bonding-curve state.
// Layouts from pump-fun/pump-public-docs idl/pump.json.
const { PublicKey } = require("@solana/web3.js");

const PUMP_PROGRAM_ID = new PublicKey("6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P");

const DISC = {
  TradeEvent: Buffer.from([189, 219, 127, 211, 78, 230, 97, 238]),
  CompleteEvent: Buffer.from([95, 114, 97, 156, 212, 46, 152, 8]),
  CreateEvent: Buffer.from([27, 114, 169, 77, 222, 235, 99, 118]),
  BondingCurve: Buffer.from([23, 183, 248, 55, 96, 216, 172, 96]),
};

// Default if the Global account can't be read: 793.1M tokens (6 dp).
const DEFAULT_INITIAL_REAL_TOKEN_RESERVES = 793_100_000_000_000n;

const pk = (buf, o) => new PublicKey(buf.subarray(o, o + 32)).toBase58();
const u64 = (buf, o) => buf.readBigUInt64LE(o);
const i64 = (buf, o) => buf.readBigInt64LE(o);

function readString(buf, o) {
  const len = buf.readUInt32LE(o);
  if (len > 200) throw new Error("bad string");
  return [buf.subarray(o + 4, o + 4 + len).toString("utf8"), o + 4 + len];
}

/** Decode one "Program data: <base64>" payload. Returns null if not an event we use. */
function decodeEvent(b64) {
  let buf;
  try {
    buf = Buffer.from(b64, "base64");
  } catch {
    return null;
  }
  if (buf.length < 8) return null;
  const d = buf.subarray(0, 8);
  try {
    if (d.equals(DISC.TradeEvent) && buf.length >= 8 + 121) {
      // mint, sol_amount, token_amount, is_buy, user, timestamp,
      // virtual_sol_reserves, virtual_token_reserves, real_sol_reserves, real_token_reserves
      let o = 8;
      const mint = pk(buf, o); o += 32;
      const solAmount = u64(buf, o); o += 8;
      const tokenAmount = u64(buf, o); o += 8;
      const isBuy = buf[o] === 1; o += 1;
      const user = pk(buf, o); o += 32;
      const timestamp = Number(i64(buf, o)); o += 8;
      o += 8; // virtual_sol_reserves
      o += 8; // virtual_token_reserves
      const realSolReserves = u64(buf, o); o += 8;
      const realTokenReserves = u64(buf, o);
      return { type: "trade", mint, solAmount, tokenAmount, isBuy, user, timestamp, realSolReserves, realTokenReserves };
    }
    if (d.equals(DISC.CompleteEvent) && buf.length >= 8 + 104) {
      let o = 8;
      const user = pk(buf, o); o += 32;
      const mint = pk(buf, o); o += 32;
      const bondingCurve = pk(buf, o); o += 32;
      const timestamp = Number(i64(buf, o));
      return { type: "complete", user, mint, bondingCurve, timestamp };
    }
    if (d.equals(DISC.CreateEvent)) {
      let o = 8;
      let name, symbol;
      [name, o] = readString(buf, o);
      [symbol, o] = readString(buf, o);
      [, o] = readString(buf, o); // uri
      const mint = pk(buf, o);
      return { type: "create", name, symbol, mint };
    }
  } catch {
    return null;
  }
  return null;
}

/** Extract decoded events from a logs notification (array of log lines). */
function eventsFromLogs(logs) {
  const out = [];
  for (const line of logs || []) {
    if (!line.startsWith("Program data: ")) continue;
    const ev = decodeEvent(line.slice("Program data: ".length).trim());
    if (ev) out.push(ev);
  }
  return out;
}

function bondingCurvePda(mint) {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("bonding-curve"), new PublicKey(mint).toBuffer()],
    PUMP_PROGRAM_ID,
  )[0];
}

function globalPda() {
  return PublicKey.findProgramAddressSync([Buffer.from("global")], PUMP_PROGRAM_ID)[0];
}

/** Decode the fixed prefix of a BondingCurve account. */
function decodeBondingCurve(data) {
  const buf = Buffer.from(data);
  if (buf.length < 81 || !buf.subarray(0, 8).equals(DISC.BondingCurve)) return null;
  return {
    virtualTokenReserves: u64(buf, 8),
    virtualQuoteReserves: u64(buf, 16),
    realTokenReserves: u64(buf, 24),
    realQuoteReserves: u64(buf, 32),
    tokenTotalSupply: u64(buf, 40),
    complete: buf[48] === 1,
    creator: pk(buf, 49),
  };
}

/** Read initial_real_token_reserves from the Global account (offset 89). */
async function fetchInitialRealTokenReserves(conn) {
  try {
    const info = await conn.getAccountInfo(globalPda());
    if (info && info.data.length >= 97) {
      const v = Buffer.from(info.data).readBigUInt64LE(89);
      if (v > 0n) return v;
    }
  } catch (e) {
    console.warn("[pump] could not read Global, using default:", e.message);
  }
  return DEFAULT_INITIAL_REAL_TOKEN_RESERVES;
}

/** 0..1 progress of the bonding curve toward graduation. */
function progressOf(realTokenReserves, initialRealTokenReserves) {
  const r = Number(realTokenReserves) / Number(initialRealTokenReserves);
  return Math.max(0, Math.min(1, 1 - r));
}

/** Fetch a curve with the slot it was read at (used as resolution evidence). */
async function fetchCurve(conn, mint) {
  const pda = bondingCurvePda(mint);
  const res = await conn.getAccountInfoAndContext(pda, "finalized");
  return {
    pda: pda.toBase58(),
    slot: res.context.slot,
    curve: res.value ? decodeBondingCurve(res.value.data) : null,
    rawBase64: res.value ? Buffer.from(res.value.data).subarray(0, 81).toString("base64") : null,
  };
}

/** Token symbol/name via Helius DAS getAsset (works for SPL + Token-2022). */
async function fetchTokenMeta(rpcUrl, mint) {
  try {
    const res = await fetch(rpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getAsset", params: { id: mint } }),
    });
    const j = await res.json();
    const md = j?.result?.content?.metadata || {};
    return { name: md.name || null, symbol: md.symbol || null };
  } catch {
    return { name: null, symbol: null };
  }
}

module.exports = {
  PUMP_PROGRAM_ID,
  DISC,
  decodeEvent,
  eventsFromLogs,
  bondingCurvePda,
  decodeBondingCurve,
  fetchInitialRealTokenReserves,
  progressOf,
  fetchCurve,
  fetchTokenMeta,
};
