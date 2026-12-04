// Offline tests: no network. Builds synthetic pump.fun payloads and checks decoding,
// resolution-event extraction, candidate selection and naming.
const assert = require("assert");
const { Keypair, PublicKey } = require("@solana/web3.js");
const bs58mod = require("bs58");
const bs58 = bs58mod.default || bs58mod;
const pump = require("../lib/pump.cjs");
const { completeEventIn } = require("../lib/resolver.cjs");
const { pickCandidates, seedProbability, brier } = require("../lib/model.cjs");

const u64 = (v) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v)); return b; };
const i64 = (v) => { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(v)); return b; };
const str = (s) => { const d = Buffer.from(s); const l = Buffer.alloc(4); l.writeUInt32LE(d.length); return Buffer.concat([l, d]); };

const mint = Keypair.generate().publicKey;
const user = Keypair.generate().publicKey;
const curve = pump.bondingCurvePda(mint);

// TradeEvent with the full modern tail (extra fields must be ignored).
const trade = Buffer.concat([
  pump.DISC.TradeEvent, mint.toBuffer(), u64(2_500_000_000), u64(1_000_000), Buffer.from([1]), user.toBuffer(), i64(1_765_000_000),
  u64(30_000_000_000), u64(800_000_000_000_000), u64(40_000_000_000), u64(396_550_000_000_000),
  Buffer.alloc(300, 7), // tail
]);
const ev = pump.decodeEvent(trade.toString("base64"));
assert.equal(ev.type, "trade");
assert.equal(ev.mint, mint.toBase58());
assert.equal(ev.isBuy, true);
assert.equal(Number(ev.solAmount), 2.5e9);
assert.equal(ev.timestamp, 1_765_000_000);
const prog = pump.progressOf(ev.realTokenReserves, 793_100_000_000_000n);
assert.ok(Math.abs(prog - 0.5) < 1e-9, `progress ${prog}`);

// CreateEvent
const create = Buffer.concat([pump.DISC.CreateEvent, str("Cat Coin"), str("CAT"), str("https://x"), mint.toBuffer(), Buffer.alloc(200)]);
const cev = pump.decodeEvent(create.toString("base64"));
assert.deepEqual([cev.type, cev.symbol, cev.mint], ["create", "CAT", mint.toBase58()]);

// CompleteEvent in logs
const complete = Buffer.concat([pump.DISC.CompleteEvent, user.toBuffer(), mint.toBuffer(), curve.toBuffer(), i64(1_765_000_500), Buffer.alloc(32)]);
const logs = ["Program 6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P invoke [1]", "Program log: Instruction: Buy", `Program data: ${complete.toString("base64")}`];
const evs = pump.eventsFromLogs(logs);
assert.equal(evs.length, 1);
assert.equal(evs[0].bondingCurve, curve.toBase58());

// CompleteEvent via emit_cpi inner instruction (no Program data log)
const tag = Buffer.from([228, 69, 165, 46, 81, 203, 154, 29]);
const fakeTx = {
  meta: {
    logMessages: ["Program log: Instruction: Buy"],
    loadedAddresses: { writable: [], readonly: [] },
    innerInstructions: [{ index: 0, instructions: [{ programIdIndex: 1, accounts: [], data: bs58.encode(Buffer.concat([tag, complete])) }] }],
  },
  transaction: { message: { staticAccountKeys: [user, pump.PUMP_PROGRAM_ID] } },
};
const cpi = completeEventIn(fakeTx);
assert.equal(cpi.mint, mint.toBase58());
assert.equal(cpi.timestamp, 1_765_000_500);

// BondingCurve account
const acct = Buffer.concat([pump.DISC.BondingCurve, u64(1), u64(2), u64(0), u64(85e9), u64(1e15), Buffer.from([1]), user.toBuffer(), Buffer.alloc(150)]);
const bc = pump.decodeBondingCurve(acct);
assert.equal(bc.complete, true);
assert.equal(bc.realTokenReserves, 0n);
assert.equal(bc.creator, user.toBase58());
assert.equal(pump.decodeBondingCurve(Buffer.alloc(100)), null);

// Model
const cfg = { MIN_PROGRESS: 0.3, MAX_PROGRESS: 0.85, MIN_UNIQUE_BUYERS: 15, MIN_WINDOW_SOL: 3 };
const snap = [
  { curve: "a", mint: "A", progress: 0.5, buyers: 40, netSol: 8, grossSol: 20, graduated: false },
  { curve: "b", mint: "B", progress: 0.2, buyers: 90, netSol: 30, grossSol: 50, graduated: false }, // too early
  { curve: "c", mint: "C", progress: 0.7, buyers: 20, netSol: 2, grossSol: 5, graduated: false },
  { curve: "d", mint: "D", progress: 0.6, buyers: 50, netSol: 9, grossSol: 25, graduated: true }, // done
  { curve: "e", mint: "E", progress: 0.6, buyers: 50, netSol: 9, grossSol: 25, graduated: false }, // used
];
const picked = pickCandidates(snap, cfg, new Set(["E"]));
assert.deepEqual(picked.map((p) => p.mint), ["A", "C"]);
for (const p of picked) assert.ok(p.seed >= 0.05 && p.seed <= 0.95);
assert.ok(seedProbability({ progress: 0.8, buyers: 40, netSol: 10 }) > seedProbability({ progress: 0.35, buyers: 40, netSol: 10 }));
assert.equal(brier([{ p: 1, outcome: 1 }, { p: 0, outcome: 0 }]), 0);

console.log("all offline tests passed");
console.log("sample seeds:", picked.map((p) => `${p.mint}:${(p.seed * 100).toFixed(1)}%`).join(" "));

// Tracker: feed synthetic log notifications (no websocket opened).
const { Tracker } = require("../lib/tracker.cjs");
const t = new Tracker({ wsUrl: "ws://127.0.0.1:1", rpcUrl: "http://127.0.0.1:1", windowSecs: 600, initialReal: 793_100_000_000_000n, log: () => {} });
t.mode = "logs";
const nowS = Math.floor(Date.now() / 1000);
for (let i = 0; i < 20; i++) {
  const buyer = Keypair.generate().publicKey;
  const b = Buffer.from(trade); buyer.toBuffer().copy(b, 8 + 32 + 8 + 8 + 1); b.writeBigInt64LE(BigInt(nowS), 8 + 32 + 8 + 8 + 1 + 32);
  t.handleLogs({ err: null, signature: "s" + i, logs: [`Program data: ${b.toString("base64")}`] });
}
t.handleLogs({ err: null, signature: "done", logs: [`Program data: ${complete.toString("base64")}`] });
const s = t.snapshot();
assert.equal(s.length, 1);
assert.equal(s[0].buyers, 20);
assert.equal(s[0].mint, mint.toBase58());
assert.ok(Math.abs(s[0].netSol - 50) < 1e-9);
assert.equal(s[0].graduated, true);
assert.equal(t.completions.get(curve.toBase58()).ts, 1_765_000_500);
console.log("tracker test passed");

// Blink transaction builder with a mocked chain.
(async () => {
  const { BN } = require("@anchor-lang/core");
  const { Connection, Transaction } = require("@solana/web3.js");
  const { PmAmmClient } = require("@pm-amm/sdk");
  const config = require("../lib/config.cjs");
  const { buildBuyTx } = require("../lib/server.cjs");
  const client = PmAmmClient.readOnly(new Connection("http://127.0.0.1:1"), config.PROGRAM_ID, config.USDC_MINT);
  const authority = Keypair.generate().publicKey;
  const q = (v) => new BN(BigInt(Math.round(v)) * (1n << 64n) + "");
  const nowS = Math.floor(Date.now() / 1000);
  const market = client.marketPda(7);
  client.fetchMarket = async () => ({
    authority, collateralMint: config.USDC_MINT, endTs: new BN(nowS + 3600), lastAccrualTs: new BN(nowS - 10),
    lZero: q(500_000), reserveYes: q(20_000_000), reserveNo: q(20_000_000), resolved: false, winningSide: 0, initialPriceBps: 5000,
  });
  client.connection.getLatestBlockhash = async () => ({ blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 1 });
  const buyer = Keypair.generate().publicKey;
  const b64 = await buildBuyTx(client, market.toBase58(), "yes", 5, buyer.toBase58());
  const tx = Transaction.from(Buffer.from(b64, "base64"));
  assert.ok(tx.feePayer.equals(buyer));
  const programs = tx.instructions.map((i) => i.programId.toBase58());
  assert.equal(programs[programs.length - 1], config.PROGRAM_ID.toBase58());
  assert.equal(tx.instructions.length, 7); // 2 compute budget + 4 ATAs + swap
  console.log("blink tx test passed (", tx.serialize({ requireAllSignatures: false }).length, "bytes )");
})().catch((e) => { console.error(e); process.exit(1); });
