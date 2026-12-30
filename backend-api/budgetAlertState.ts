// @ts-nocheck
// Alert-suppression state shared by agent and workspace budgets.
//
// last_alerted_pct records the highest bucket already reported so a budget
// alerts once per crossing. Budgets use rolling windows, so spend falls again as
// old usage ages out (or when the limit is raised). The state has to follow it
// down, otherwise a budget that alerted once stays silent forever.

// Spend must fall this far below a threshold before that threshold can alert
// again. Rolling spend hovering at a threshold would otherwise alert repeatedly.
const REARM_MARGIN_PCT = 5;

function bucketFor(pct, softThresholdPct) {
  if (pct >= 100) return "hard";
  if (pct >= softThresholdPct) return "soft";
  return "none";
}

function alertedBucket(budget) {
  if (budget.lastAlertedPct == null) return "none";
  return bucketFor(budget.lastAlertedPct, budget.softThresholdPct);
}

/**
 * Decide what last_alerted_pct should become after spend has fallen.
 *
 * @param {Object} budget - Serialized budget with its persisted alert state.
 * @param {number} pct - Current spend as a percentage of the limit.
 * @returns {number|null|undefined} New value, `null` to clear the state, or
 * `undefined` when the persisted state should be left alone.
 */
function rearmedAlertPct(budget, pct) {
  const soft = budget.softThresholdPct;
  if (budget.lastAlertedPct == null || bucketFor(pct, soft) === "hard") return undefined;

  // max(1, …) keeps very low thresholds re-armable once spend returns to zero.
  if (pct < soft && pct < Math.max(1, soft - REARM_MARGIN_PCT)) return null;
  if (alertedBucket(budget) === "hard" && pct < 100 - REARM_MARGIN_PCT) return Math.max(pct, soft);
  return undefined;
}

module.exports = { REARM_MARGIN_PCT, alertedBucket, bucketFor, rearmedAlertPct };
