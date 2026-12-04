// Candidate selection + seed probability. Deliberately simple and transparent:
// every seed is logged with its features so the model can be calibrated later
// (Brier score of the agent's seed vs. the crowd's closing price vs. outcome).

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/**
 * Seed P(graduates before expiry) from window features. Heuristic v1.
 * Deliberately conservative: momentum on pump.fun fades fast, so the agent
 * never opens above 80% or below 5%. Let the crowd move it from there.
 */
function seedProbability({ progress, buyers, netSol }) {
  const z = -2.5 + 3 * progress + 0.4 * Math.log(1 + buyers / 20) + 0.04 * clamp(netSol, -10, 20);
  return clamp(1 / (1 + Math.exp(-z)), 0.05, 0.8);
}

function score({ progress, buyers, netSol }) {
  return buyers + 2 * clamp(netSol, -10, 30) + 20 * progress;
}

function pickCandidates(snapshot, cfg, usedMints) {
  return snapshot
    .filter((c) => !c.graduated)
    .filter((c) => c.progress >= cfg.MIN_PROGRESS && c.progress <= cfg.MAX_PROGRESS)
    .filter((c) => c.buyers >= cfg.MIN_UNIQUE_BUYERS && c.grossSol >= cfg.MIN_WINDOW_SOL)
    .filter((c) => !c.mint || !usedMints.has(c.mint))
    .map((c) => ({ ...c, score: score(c), seed: seedProbability(c) }))
    .sort((a, b) => b.score - a.score);
}

/** Brier score helper for the stats feed. */
function brier(rows) {
  if (!rows.length) return null;
  return rows.reduce((a, r) => a + (r.p - r.outcome) ** 2, 0) / rows.length;
}

module.exports = { seedProbability, pickCandidates, brier };
