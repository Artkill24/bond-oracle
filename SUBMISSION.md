# Submission text (copy into the hackathon form)

> Fill in the [brackets] on Tuesday with the real numbers from `/api/stats` and the links. Never round numbers up.

**Project name:** Bond Oracle

**One-liner:** Prediction markets that run themselves: an autonomous agent opens, prices and resolves pm-AMM markets on pump.fun graduations, with on-chain proof.

**Links**
- Live app: [public URL]
- Repo: [GitHub URL]
- Demo video: [YouTube/Loom URL]
- Probability feed: [public URL]/api/feed

**Description**

Every day thousands of tokens launch on pump.fun, and the one question every trader is asking about each of them is: *will it graduate?* There is no market for that question, because no human can create, price and resolve thousands of six-hour markets.

Bond Oracle is an agent that does exactly that. It streams every pump.fun trade on Solana mainnet, ranks launches by 10-minute momentum (unique buyers, net SOL, bonding-curve progress), and opens a pm-AMM market on the best candidate: *"Will $X graduate on pump.fun by 22:00 UTC?"*. It seeds the opening odds itself and logs why. At expiry it reads the bonding curve in a finalized slot: graduated before the deadline → YES, otherwise NO. Every resolution publishes its evidence (slot, block time, raw curve bytes, graduation transaction) and anyone can re-check it on mainnet from the app with one click. Ambiguous cases go to review; the agent never guesses.

Visitors trade in one tap with a burner wallet funded by the devnet faucet, or straight from X through a Blink. Every open market is also a live probability in a public JSON feed that other bots and agents can read.

**Why pm-AMM**

Short-lived markets break other designs. An order book needs a market maker for every question. A constant-product AMM gets drained as the answer becomes obvious near expiry. LMSR needs a fixed subsidy and ignores time. The dynamic pm-AMM shrinks liquidity as √(time left), which keeps LP losses uniform over the market's life, and lets the agent seed any prior from 1% to 99%. That makes "an agent opens a market every few minutes" economically possible.

**Why Solana**

pump.fun lives on Solana; the questions, the data and the proof are all on the same chain, and creating a market costs cents.

**Traction (built and run during the hackathon)**
- Markets opened by the agent: [N] (devnet [N], mainnet [N])
- Resolved automatically: [N], needing review: [N]
- Unique traders: [N] · trades: [N] · volume: [N] USDC · fees to the creator: [N] USDC
- Brier score, agent seed vs. crowd closing price: [x] vs [y]

**What was built during the hackathon:** everything in the repo (agent, resolver, web app, Blinks, feed).

**Open-source components:** `@pm-amm/sdk` (MIT), `@solana/web3.js`, `@solana/spl-token`, pump.fun public IDL layouts (`pump-fun/pump-public-docs`). Infra: Helius (participant Developer plan).

**Honest limits:** resolution is signed by the agent's key (pm-AMM resolution is authority-only today), but the rule is deterministic and every input is on-chain and published. Next step: a permissionless oracle adapter so anyone can trigger the same rule. The seed model is a v0 heuristic, to be calibrated on the logged data.

**What's next:** more question types from the same stream (e.g. "will the dev sell before…", "top-3 volume in the next hour" as multi-outcome groups), an oracle adapter for trustless resolution, and the feed as an API for trading bots.
