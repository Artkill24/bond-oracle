# Bond Oracle

**Prediction markets that run themselves.** An autonomous agent watches pump.fun on Solana mainnet, picks the launches that matter, opens a [pm-AMM](https://predict-pm-amm.dev) market on each one (*"Will $CAT graduate on pump.fun by 22:00 UTC?"*), seeds the odds, and resolves it from on-chain proof. No human creates, prices or resolves anything.

The open markets double as a public **probability feed** for pump.fun launches (`/api/feed`) that traders, bots and other agents can read.

## Why this matters (2027 thesis)

Today a prediction market needs a human to write the question, someone to make the market and someone to resolve it, so markets only exist for a few big questions. Bond Oracle shows the opposite model: machines open thousands of short micro-markets from on-chain data and close them with verifiable proof. That only works if:

- **No one has to make the market** → an AMM, not an order book.
- **LPs survive near expiry** → pm-AMM, not constant-product or LMSR (see below).
- **It's cheap and fast** → Solana, where the data (pump.fun) already lives.

## Why pm-AMM

| Option | Problem for 6-hour micro-markets |
|---|---|
| Order book | Nobody quotes hundreds of tiny, short-lived questions. Empty books. |
| Constant-product AMM | As the outcome becomes obvious near expiry, LPs get drained by informed flow. |
| LMSR | Fixed subsidy, liquidity doesn't adapt to time remaining. |
| Fixed-odds betting | The house carries the risk and has to set every price by hand. |
| **pm-AMM (dynamic)** | Liquidity decays as `L₀·√(T−t)`, which keeps LP losses uniform over the market's life (Paradigm, 2024), and the agent can seed any prior from 1% to 99%. Built for exactly this. |

## How it works

1. **Watch.** Streams pump.fun trades from mainnet via Helius (`logsSubscribe`, with automatic fallback to bonding-curve account streaming).
2. **Select.** Every scan, ranks curves by 10-minute momentum: unique buyers, net SOL, curve progress (30–85%).
3. **Seed.** A transparent heuristic sets the initial YES probability; every seed is logged with its features.
4. **Open.** `createMarket` on pm-AMM with that seed and the agent's liquidity.
5. **Resolve.** At expiry, reads the bonding curve in a **finalized** slot after `endTs`:
   - not `complete` → **NO** (`complete` never flips back, so this is proof);
   - `complete` → finds the `CompleteEvent` transaction and compares its block time with `endTs`.
   - Anything ambiguous goes to `needs_review`. The agent never guesses.
   Every resolution stores its evidence: slot, block time, raw curve bytes, graduation tx.
6. **Score.** `/api/stats` reports the Brier score of the agent's seed vs. the crowd's closing price.

## Run it

```bash
npm install
cp .env.example .env          # add HELIUS_API_KEY
npm test                      # offline tests (decoders, resolver, model, Blink tx)
npm run smoke                 # devnet: faucet → create → buy → resolve → claim (~6 min)
npm run watch                 # dry run on live pump.fun data, creates nothing
npm start                     # agent + web app + API + Blinks on :8787
npm run demo                  # UI preview with fake sample data (no chain)
npm run traction              # on-chain traders / trades / volume / fees
npm run snapshot              # static copy of the site for GitHub Pages
```

- **Web app** `/`: live odds, one-tap trading with a devnet burner wallet (funded by the pm-AMM faucet), resolution proofs with a "verify it yourself on mainnet" button.
- **Feed** `/api/feed` · `/api/markets` · `/api/stats` · `/api/events`
- **Blinks** `/actions.json` + `/api/actions/market/<marketPda>`: trade a market from a post on X.

Mainnet: set `MARKET_CLUSTER=mainnet`, `CONFIRM_MAINNET=yes` and a funded `WALLET`. Mainnet defaults are deliberately small (5 USDC per market, max 2 open, 3 per day).

## Honest limits

- Resolution is performed by the agent's key (pm-AMM resolution is authority-only today). The rule is deterministic and every input is on-chain and published, so anyone can check it, but it is not yet trustless. A permissionless oracle adapter is the natural next step.
- The seed model is a v0 heuristic and will be calibrated on the logged data.
- pm-AMM is unaudited, with a single-key upgrade authority. Mainnet amounts are kept tiny on purpose.

## Built during the hackathon

Everything in this repo. Open-source components: `@pm-amm/sdk` (MIT), `@solana/web3.js`, pump.fun public IDL layouts (`pump-fun/pump-public-docs`). Infrastructure: Helius (free Developer plan for participants).
