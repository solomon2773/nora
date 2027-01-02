// @ts-nocheck
const {
  countRemainingStripeSubscriptions,
  warnAboutRemovedBilling,
} = require("../removedBillingNotice");

function fakeDb({ table = "subscriptions", count = 0 } = {}) {
  return {
    query: jest
      .fn()
      .mockResolvedValueOnce({ rows: [{ name: table }] })
      .mockResolvedValueOnce({ rows: [{ count }] }),
  };
}

describe("removed billing notice", () => {
  it("skips a database that never had the billing table", async () => {
    const db = fakeDb({ table: null });

    await expect(countRemainingStripeSubscriptions(db)).resolves.toBe(0);
    expect(db.query).toHaveBeenCalledTimes(1);
  });

  it("warns that Stripe keeps charging until the subscriptions are canceled there", async () => {
    const logger = { warn: jest.fn() };

    await warnAboutRemovedBilling(fakeDb({ count: 2 }), { env: {}, logger });

    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn.mock.calls[0][0]).toMatch(/2 earlier Stripe subscription.*keeps charging/);
  });

  it("says a leftover BILLING_ENABLED setting does nothing", async () => {
    const logger = { warn: jest.fn() };

    await warnAboutRemovedBilling(fakeDb(), { env: { BILLING_ENABLED: "true" }, logger });

    expect(logger.warn.mock.calls[0][0]).toMatch(/BILLING_ENABLED is ignored/);
  });

  it("stays quiet when billing was never used", async () => {
    const logger = { warn: jest.fn() };

    await warnAboutRemovedBilling(fakeDb(), { env: {}, logger });

    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("never blocks startup when the check fails", async () => {
    const logger = { warn: jest.fn() };
    const db = { query: jest.fn().mockRejectedValue(new Error("connection lost")) };

    await expect(warnAboutRemovedBilling(db, { env: {}, logger })).resolves.toBeUndefined();
    expect(logger.warn.mock.calls[0][0]).toMatch(/connection lost/);
  });
});
