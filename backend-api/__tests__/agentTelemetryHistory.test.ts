// @ts-nocheck
/**
 * __tests__/agentTelemetryHistory.test.ts — which history windows get the live
 * sample appended. The database and container manager are mocked; everything
 * else is the real module.
 */
const mockDb = { query: jest.fn() };
jest.mock("../db", () => mockDb);
const mockStats = jest.fn();
jest.mock("../containerManager", () => ({ stats: mockStats }));

const { buildAgentHistoryResponse } = require("../agentTelemetry.ts");

const agent = {
  id: "agent-1",
  container_id: "container-1",
  status: "running",
  runtime_family: "openclaw",
  deploy_target: "docker",
};
const HOUR = 60 * 60 * 1000;

beforeEach(() => {
  mockDb.query.mockReset().mockResolvedValue({ rows: [] });
  mockStats.mockReset().mockImplementation(async () => ({
    backend_type: "docker",
    current: { running: true, cpu_percent: 91, recorded_at: new Date().toISOString() },
  }));
});

async function cpuSamples(fromMs, toMs) {
  const response = await buildAgentHistoryResponse(agent, new Date(fromMs), new Date(toMs));
  return response.samples.map((sample) => sample.cpu_percent);
}

describe("buildAgentHistoryResponse live sample", () => {
  it("is appended to a window that ends now", async () => {
    const now = Date.now();
    expect(await cpuSamples(now - HOUR, now)).toEqual([91]);
  });

  it("is still appended when reading live stats takes longer than the tolerance", async () => {
    const start = Date.now();
    const clock = jest.spyOn(Date, "now").mockReturnValue(start);
    mockStats.mockImplementation(async () => {
      clock.mockReturnValue(start + 30000);
      return {
        backend_type: "docker",
        current: {
          running: true,
          cpu_percent: 91,
          recorded_at: new Date(start + 30000).toISOString(),
        },
      };
    });
    try {
      expect(await cpuSamples(start - HOUR, start)).toEqual([91]);
    } finally {
      clock.mockRestore();
    }
  });

  it("is left out of a window that ended in the past", async () => {
    const end = Date.now() - 24 * HOUR;
    expect(await cpuSamples(end - HOUR, end)).toEqual([]);
  });

  it("is left out of a window that starts in the future", async () => {
    const start = Date.now() + HOUR;
    expect(await cpuSamples(start, start + HOUR)).toEqual([]);
  });
});
