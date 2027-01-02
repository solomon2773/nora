// @ts-nocheck
// Limits are optional in both platform modes: the user's own value wins, then
// the environment, then no limit.

const LIMIT_ENV_KEYS = [
  "PLATFORM_MODE",
  "MAX_VCPU",
  "MAX_RAM_MB",
  "MAX_DISK_GB",
  "MAX_AGENTS",
  "NORA_BACKUP_LIMIT_PER_AGENT",
  "NORA_BACKUP_STORAGE_MB",
  "NORA_BACKUP_RETENTION_DAYS",
];
const originalEnv = Object.fromEntries(LIMIT_ENV_KEYS.map((key) => [key, process.env[key]]));

function clearLimitEnv() {
  for (const key of LIMIT_ENV_KEYS) delete process.env[key];
}

function loadLimits(env = {}) {
  jest.resetModules();
  clearLimitEnv();
  Object.assign(process.env, env);
  const mockDb = { query: jest.fn() };
  jest.doMock("../db", () => mockDb);
  return { limits: require("../limits"), mockDb };
}

function userRow(overrides = {}) {
  return {
    id: "user-1",
    role: "user",
    agent_limit_override: null,
    managed_backups_enabled_override: null,
    backup_limit_per_agent_override: null,
    backup_storage_mb_override: null,
    backup_retention_days_override: null,
    ...overrides,
  };
}

afterAll(() => {
  clearLimitEnv();
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value !== undefined) process.env[key] = value;
  }
  jest.resetModules();
});

describe.each(["selfhosted", "paas"])("limits in %s mode", (platformMode) => {
  it("has no limits when nothing is set, and keeps the 30-day backup retention", async () => {
    const { limits, mockDb } = loadLimits({ PLATFORM_MODE: platformMode });
    mockDb.query.mockResolvedValueOnce({ rows: [userRow()] });

    await expect(limits.getUserLimits("user-1")).resolves.toEqual({
      agent_limit: null,
      base_agent_limit: null,
      agent_limit_override: null,
      agent_limit_source: "unlimited",
      is_unlimited: true,
      max_vcpu: null,
      max_ram_mb: null,
      max_disk_gb: null,
      managed_backups_enabled: true,
      managed_backups_enabled_override: null,
      managed_backups_source: "default",
      backup_limit_per_agent: null,
      backup_limit_per_agent_override: null,
      backup_limit_source: "unlimited",
      backup_storage_mb: null,
      backup_storage_mb_override: null,
      backup_storage_source: "unlimited",
      backup_retention_days: 30,
      backup_retention_days_override: null,
      backup_retention_source: "platform_setting",
      backup_is_unlimited: true,
    });
  });

  it("uses the environment for ordinary users and exempts administrators", async () => {
    const { limits } = loadLimits({
      PLATFORM_MODE: platformMode,
      MAX_AGENTS: "3",
      NORA_BACKUP_LIMIT_PER_AGENT: "10",
      NORA_BACKUP_STORAGE_MB: "2048",
      NORA_BACKUP_RETENTION_DAYS: "7",
    });

    expect(limits.buildUserLimits(userRow())).toMatchObject({
      agent_limit: 3,
      agent_limit_source: "platform_setting",
      is_unlimited: false,
      backup_limit_per_agent: 10,
      backup_storage_mb: 2048,
      backup_retention_days: 7,
      backup_is_unlimited: false,
    });
    expect(limits.buildUserLimits(userRow({ role: "admin" }))).toMatchObject({
      agent_limit: null,
      agent_limit_source: "admin_default_unlimited",
      is_unlimited: true,
      backup_limit_per_agent: null,
      backup_storage_mb: null,
      backup_retention_days: 7,
    });
  });

  it("lets the user's own value win, above or below the environment and for administrators", () => {
    const { limits } = loadLimits({ PLATFORM_MODE: platformMode, MAX_AGENTS: "3" });

    expect(limits.buildUserLimits(userRow({ agent_limit_override: 25 }))).toMatchObject({
      agent_limit: 25,
      base_agent_limit: 3,
      agent_limit_source: "admin_override",
    });
    expect(limits.buildUserLimits(userRow({ agent_limit_override: 0 }))).toMatchObject({
      agent_limit: 0,
      is_unlimited: false,
    });
    expect(
      limits.buildUserLimits(userRow({ role: "admin", agent_limit_override: 1 })),
    ).toMatchObject({ agent_limit: 1, agent_limit_source: "admin_override" });
  });

  it("allows any number of agents without counting them when there is no limit", async () => {
    const { limits, mockDb } = loadLimits({ PLATFORM_MODE: platformMode });
    mockDb.query.mockResolvedValueOnce({ rows: [userRow()] });

    await expect(limits.enforceAgentLimit("user-1")).resolves.toMatchObject({ allowed: true });
    expect(mockDb.query).toHaveBeenCalledTimes(1);
  });

  it("stops at the agent limit", async () => {
    const { limits, mockDb } = loadLimits({ PLATFORM_MODE: platformMode, MAX_AGENTS: "3" });
    mockDb.query
      .mockResolvedValueOnce({ rows: [userRow()] })
      .mockResolvedValueOnce({ rows: [{ count: "2" }] })
      .mockResolvedValueOnce({ rows: [userRow()] })
      .mockResolvedValueOnce({ rows: [{ count: "3" }] });

    await expect(limits.enforceAgentLimit("user-1")).resolves.toMatchObject({ allowed: true });
    const denied = await limits.enforceAgentLimit("user-1");
    expect(limits.agentLimitResponse(denied)).toEqual({
      error: "Agent limit reached (3/3). Contact your administrator.",
      code: "agent_limit_reached",
      limits: expect.objectContaining({ agent_limit: 3 }),
    });
  });

  it("stops at the backup count and storage limits", async () => {
    const { limits, mockDb } = loadLimits({
      PLATFORM_MODE: platformMode,
      NORA_BACKUP_LIMIT_PER_AGENT: "5",
      NORA_BACKUP_STORAGE_MB: "1",
    });
    mockDb.query
      .mockResolvedValueOnce({ rows: [userRow()] })
      .mockResolvedValueOnce({ rows: [{ used_bytes: "10" }] })
      .mockResolvedValueOnce({ rows: [{ count: 5 }] })
      .mockResolvedValueOnce({ rows: [userRow()] })
      .mockResolvedValueOnce({ rows: [{ used_bytes: String(1024 * 1024) }] })
      .mockResolvedValueOnce({ rows: [{ count: 0 }] });

    await expect(
      limits.enforceBackupLimits("user-1", { agentId: "agent-1" }),
    ).resolves.toMatchObject({
      allowed: false,
      code: "backup_limit_reached",
      error: "Backup limit reached (5/5). Contact your administrator.",
    });
    await expect(
      limits.enforceBackupLimits("user-1", { agentId: "agent-1" }),
    ).resolves.toMatchObject({ allowed: false, code: "backup_storage_limit_reached" });
  });

  it("turns managed backups off for one user", async () => {
    const { limits, mockDb } = loadLimits({ PLATFORM_MODE: platformMode });
    mockDb.query.mockResolvedValueOnce({
      rows: [userRow({ managed_backups_enabled_override: false })],
    });

    await expect(limits.enforceBackupLimits("user-1")).resolves.toMatchObject({
      allowed: false,
      code: "managed_backups_disabled",
      limits: { managed_backups_enabled: false, backup_limit_per_agent: 0, backup_storage_mb: 0 },
    });
    expect(mockDb.query).toHaveBeenCalledTimes(1);
  });
});

describe("limit configuration", () => {
  it("treats blank and whitespace as no limit", () => {
    const { limits } = loadLimits({ MAX_VCPU: "", MAX_AGENTS: "  " });

    expect(limits.PLATFORM_LIMITS).toMatchObject({ max_vcpu: null, max_agents: null });
  });

  it("accepts zero where it can mean something", () => {
    const { limits } = loadLimits({ MAX_AGENTS: "0", NORA_BACKUP_RETENTION_DAYS: "0" });

    expect(limits.PLATFORM_LIMITS).toMatchObject({ max_agents: 0, backup_retention_days: 0 });
  });

  it.each([
    ["MAX_VCPU", "0"],
    ["MAX_VCPU", "unlimited"],
    ["MAX_RAM_MB", "32gb"],
    ["MAX_DISK_GB", "-1"],
    ["MAX_AGENTS", "3.5"],
    ["MAX_AGENTS", "2147483648"],
    ["NORA_BACKUP_STORAGE_MB", "1e3"],
  ])("refuses to start with %s=%s instead of guessing", (name, value) => {
    expect(() => loadLimits({ [name]: value })).toThrow(new RegExp(`^${name} must be a whole`));
  });
});

describe("agent size limits", () => {
  it("bounds each value only when its limit is set", () => {
    loadLimits();
    const { clampDeploymentDefaults } = require("../platformSettings");
    const requested = { vcpu: 64, ram_mb: 262144, disk_gb: 4000 };

    expect(clampDeploymentDefaults(requested)).toEqual(requested);
    expect(
      clampDeploymentDefaults(requested, { max_vcpu: null, max_ram_mb: 4096, max_disk_gb: null }),
    ).toEqual({ vcpu: 64, ram_mb: 4096, disk_gb: 4000 });
  });
});
