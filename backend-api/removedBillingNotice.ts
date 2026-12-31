// @ts-nocheck
// Nora 2.0.0 removed its Stripe billing. An upgraded install can still have
// customers whose Stripe subscriptions keep charging them, so say so at startup.
// This only reads what an earlier version left behind and never contacts Stripe.

/**
 * Count subscriptions an earlier version recorded as billed through Stripe and
 * not canceled. A database first created by 2.0.0 or later has no such table.
 *
 * @param {Object} db - Database with a `query` method.
 * @returns {Promise<number>} Remaining subscription count.
 */
async function countRemainingStripeSubscriptions(db) {
  const table = await db.query("SELECT to_regclass('subscriptions') AS name");
  if (!table.rows[0]?.name) return 0;
  const result = await db.query(
    `SELECT COUNT(*)::int AS count
       FROM subscriptions
      WHERE stripe_subscription_id IS NOT NULL
        AND status IS DISTINCT FROM 'canceled'`,
  );
  return Number(result.rows[0]?.count || 0);
}

/**
 * Warn when an upgraded install was using the removed billing. Never blocks
 * startup.
 *
 * @param {Object} db - Database with a `query` method.
 * @param {Object} [options={}] - Environment and logger overrides.
 * @returns {Promise<void>}
 */
async function warnAboutRemovedBilling(db, { env = process.env, logger = console } = {}) {
  let remaining = 0;
  try {
    remaining = await countRemainingStripeSubscriptions(db);
  } catch (error) {
    logger.warn(`Could not check for earlier Stripe subscriptions: ${error?.message || error}`);
  }

  if (remaining > 0) {
    logger.warn(
      `Nora no longer includes billing, but ${remaining} earlier Stripe subscription(s) were not recorded as canceled. Stripe keeps charging these customers until you cancel them in Stripe. See https://docs.norafleet.ai/guides/upgrades`,
    );
    return;
  }
  const billingWasOn =
    String(env.BILLING_ENABLED || "")
      .trim()
      .toLowerCase() === "true";
  if (billingWasOn) {
    logger.warn(
      "BILLING_ENABLED is ignored: Nora no longer includes billing. Remove it and the STRIPE_* settings from your environment. See https://docs.norafleet.ai/guides/upgrades",
    );
  }
}

module.exports = { countRemainingStripeSubscriptions, warnAboutRemovedBilling };
