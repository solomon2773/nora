// @ts-nocheck
const mockDb = { query: jest.fn() };
jest.mock("../db", () => mockDb);

const workspaceBudgets = require("../workspaceBudgets");

// One persisted budget row that honours the module's alert-state writes.
function stubBudget(overrides = {}) {
  const row = {
    id: "wb-1",
    workspace_id: "ws-1",
    period: "monthly",
    limit_usd: "100.00",
    soft_threshold_pct: 80,
    last_alerted_at: null,
    last_alerted_pct: null,
    ...overrides,
  };
  mockDb.query.mockImplementation(async (sql, params) => {
    if (sql.includes("FROM workspace_budgets")) return { rows: [{ ...row }] };
    if (sql.includes("UPDATE workspace_budgets")) {
      const guarded = sql.includes("last_alerted_pct = $3");
      if (!guarded || row.last_alerted_pct === params[2]) row.last_alerted_pct = params[1];
    }
    return { rows: [] };
  });
  return row;
}

function evaluate(totalUsd) {
  return workspaceBudgets.evaluateBudgetCrossings("ws-1", 0, {
    costResolver: async () => ({ totalUsd }),
  });
}

describe("evaluateBudgetCrossings", () => {
  beforeEach(() => mockDb.query.mockReset());

  it("suppresses repeats and still escalates from soft to hard", async () => {
    const row = stubBudget();
    expect(await evaluate(85)).toMatchObject([{ bucket: "soft", pct: 85 }]);
    row.last_alerted_pct = 85;
    expect(await evaluate(90)).toEqual([]);
    expect(await evaluate(120)).toMatchObject([{ bucket: "hard", pct: 120 }]);
  });

  it("reports a new crossing after earlier spend has aged out", async () => {
    const row = stubBudget({ last_alerted_pct: 120 });
    expect(await evaluate(120)).toEqual([]);
    expect(await evaluate(10)).toEqual([]);
    expect(row.last_alerted_pct).toBeNull();
    expect(await evaluate(120)).toMatchObject([{ bucket: "hard", pct: 120 }]);
  });

  it("re-arms the hard limit without repeating the soft alert", async () => {
    const row = stubBudget({ last_alerted_pct: 120 });
    expect(await evaluate(90)).toEqual([]);
    expect(row.last_alerted_pct).toBe(90);
    expect(await evaluate(101)).toMatchObject([{ bucket: "hard" }]);
  });

  it("does not re-arm while spend hovers just below a threshold", async () => {
    const row = stubBudget({ last_alerted_pct: 80 });
    expect(await evaluate(79)).toEqual([]);
    expect(row.last_alerted_pct).toBe(80);
    expect(await evaluate(80)).toEqual([]);
  });
});
