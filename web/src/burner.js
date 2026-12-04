// Burner wallet for devnet visitors: a keypair in localStorage, funded by the
// pm-AMM faucet (mUSDC + a little devnet SOL). Port of the hackathon kit's burner.ts.
// DEVNET ONLY — never use this pattern with real funds.
import { Keypair, LAMPORTS_PER_SOL, Transaction, VersionedTransaction } from "@solana/web3.js";
import { AnchorProvider } from "@anchor-lang/core";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { PmAmmClient } from "@pm-amm/sdk";
import bs58mod from "bs58";

const bs58 = bs58mod.default || bs58mod;
const KEY = "bond-oracle-burner";
export const FAUCET = "https://pm-amm-devnet.vercel.app/api/faucet";

export function loadOrCreateBurner() {
  const saved = localStorage.getItem(KEY);
  if (saved) {
    try {
      return Keypair.fromSecretKey(bs58.decode(saved));
    } catch {}
  }
  const kp = Keypair.generate();
  localStorage.setItem(KEY, bs58.encode(kp.secretKey));
  return kp;
}

export const exportBurner = () => localStorage.getItem(KEY);

export async function getBalances(conn, owner, usdcMint) {
  const ata = getAssociatedTokenAddressSync(usdcMint, owner);
  const [lamports, usdc] = await Promise.all([
    conn.getBalance(owner),
    conn.getTokenAccountBalance(ata).then((b) => Number(b.value.uiAmount ?? 0)).catch(() => 0),
  ]);
  return { sol: lamports / LAMPORTS_PER_SOL, usdc };
}

export async function fundBurner(conn, owner) {
  try {
    const res = await fetch(FAUCET, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ wallet: owner.toBase58(), role: "player" }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return { funded: false, reason: body.error || `faucet ${res.status}` };
    await conn.confirmTransaction(body.signature, "confirmed");
    return { funded: true };
  } catch (e) {
    return { funded: false, reason: `faucet unreachable (${e.message})` };
  }
}

function keypairWallet(kp) {
  const sign = (tx) => {
    if (tx instanceof VersionedTransaction) tx.sign([kp]);
    else tx.partialSign(kp);
    return tx;
  };
  return {
    publicKey: kp.publicKey,
    payer: kp,
    signTransaction: async (tx) => sign(tx),
    signAllTransactions: async (txs) => txs.map(sign),
  };
}

export function createBurnerClient(conn, kp, programId, usdcMint) {
  const provider = new AnchorProvider(conn, keypairWallet(kp), { commitment: "confirmed" });
  return PmAmmClient.fromProvider(provider, programId, usdcMint);
}

export { Transaction };
