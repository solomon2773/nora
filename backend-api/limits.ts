// @ts-nocheck
// Agent, resource, and backup limits.
//
// Every limit is optional. A blank or missing environment variable means "no
// limit", represented as `null` throughout. For the limits an administrator can
// set per user, the order is: the user's own value, then the environment, then
// no limit.
const db = require("./db");

const DEFAULT_BACKUP_RETENTION_DAYS = 30;
// The columns that store these values are 32-bit integers, so this is the
// largest value a limit or a resource request can hold.
const MAX_STORED_INTEGER = 2147483647;

// Environment

/**
 * Read an optional whole-number limit. Anything other than blank or a whole
 * number in range throws, so a typo stops startup instead of silently removing
 * or changing a limit.
 *
 * @param {Object} env - Environment to read.
 * @param {string} name - Variable name.
 * @param {Object} [options={}] - Minimum accepted value and value used when blank.
 * @returns {number|null} Parsed limit, or the blank value.
 */
function readLimit(env, name, { min = 0, whenBlank = null } = {}) {
  const raw = String(env[name] ?? "").trim();
  if (!raw) return whenBlank;
  const value = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
  if (!Number.isInteger(value) || value < min || value > MAX_STORED_INTEGER) {
    const blankMeaning = whenBlank == null ? "no limit" : `the default of ${whenBlank}`;
    const error = new Error(
      `${name} must be a whole number of ${min} or greater, or blank for ${blankMeaning}.`,
    );
    error.code = "INVALID_LIMIT_CONFIGURATION";
    throw error;
  }
  return value;
}

function readPlatformLimits(env = process.env) {
  return Object.freeze({
    max_vcpu: readLimit(env, "MAX_VCPU", { min: 1 }),
    max_ram_mb: readLimit(env, "MAX_RAM_MB", { min: 1 }),
    max_disk_gb: readLimit(env, "MAX_DISK_GB", { min: 1 }),
    max_agents: readLimit(env, "MAX_AGENTS"),
    backup_limit_per_agent: readLimit(env, "NORA_BACKUP_LIMIT_PER_AGENT"),
    backup_storage_mb: readLimit(env, "NORA_BACKUP_STORAGE_MB"),
    // Retention is a cleanup schedule rather than a cap, so it keeps a default.
    backup_retention_days: readLimit(env, "NORA_BACKUP_RETENTION_DAYS", {
      whenBlank: DEFAULT_BACKUP_RETENTION_DAYS,
    }),
  });
}

const PLATFORM_LIMITS = readPlatformLimits();

// Per-user values

function normalizeLimitOverride(value) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function normalizeNullableBoolean(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (["1", "true", "yes", "on"].includes(normalized)) return true;
    if (["0", "false", "no", "off"].includes(normalized)) return false;
  }
  return null;
}

function isAdminUser(user = {}) {
  return (
    String(user?.role || "")
      .trim()
      .toLowerCase() === "admin"
  );
}

/**
 * Resolve one limit and say where its value came from.
 *
 * @param {*} override - Administrator's value for this user, if any.
 * @param {number|null} platformValue - Environment value, if any.
 * @param {boolean} isAdmin - Administrators are exempt from environment limits.
 * @returns {Object} Effective value, base value without the override, and source.
 */
function resolveLimit(override, platformValue, isAdmin) {
  const normalizedOverride = normalizeLimitOverride(override);
  const base = isAdmin ? null : (platformValue ?? null);
  const baseSource = isAdmin
    ? "admin_default_unlimited"
    : base == null
      ? "unlimited"
      : "platform_setting";
  return {
    value: normalizedOverride ?? base,
    base,
    override: normalizedOverride,
    source: normalizedOverride == null ? baseSource : "admin_override",
  };
}

/**
 * Build the effective limits for a user row without touching the database.
 *
 * @param {Object} [user={}] - User role and per-user limit columns.
 * @param {Object} [platform=PLATFORM_LIMITS] - Environment limits.
 * @returns {Object} Effective limits, overrides, and sources.
 */
function buildUserLimits(user = {}, platform = PLATFORM_LIMITS) {
  const isAdmin = isAdminUser(user);
  const agents = resolveLimit(user?.agent_limit_override, platform.max_agents, isAdmin);
  const count = resolveLimit(
    user?.backup_limit_per_agent_override,
    platform.backup_limit_per_agent,
    isAdmin,
  );
  const storage = resolveLimit(
    user?.backup_storage_mb_override,
    platform.backup_storage_mb,
    isAdmin,
  );
  const retentionOverride = normalizeLimitOverride(user?.backup_retention_days_override);
  const enabledOverride = normalizeNullableBoolean(user?.managed_backups_enabled_override);
  const backupsEnabled = enabledOverride ?? true;
  const backupCount = backupsEnabled ? count.value : 0;
  const backupStorage = backupsEnabled ? storage.value : 0;

  return {
    agent_limit: agents.value,
    base_agent_limit: agents.base,
    agent_limit_override: agents.override,
    agent_limit_source: agents.source,
    is_unlimited: agents.value == null,
    max_vcpu: platform.max_vcpu,
    max_ram_mb: platform.max_ram_mb,
    max_disk_gb: platform.max_disk_gb,
    managed_backups_enabled: backupsEnabled,
    managed_backups_enabled_override: enabledOverride,
    managed_backups_source: enabledOverride === null ? "default" : "admin_override",
    backup_limit_per_agent: backupCount,
    backup_limit_per_agent_override: count.override,
    backup_limit_source: count.source,
    backup_storage_mb: backupStorage,
    backup_storage_mb_override: storage.override,
    backup_storage_source: storage.source,
    backup_retention_days: retentionOverride ?? platform.backup_retention_days,
    backup_retention_days_override: retentionOverride,
    backup_retention_source: retentionOverride == null ? "platform_setting" : "admin_override",
    backup_is_unlimited: backupCount == null && backupStorage == null,
  };
}

async function getUserRow(userId) {
  const result = await db.query(
    `SELECT id,
            role,
            agent_limit_override,
            managed_backups_enabled_override,
            backup_limit_per_agent_override,
            backup_storage_mb_override,
            backup_retention_days_override
       FROM users
      WHERE id = $1`,
    [userId],
  );
  return result.rows[0] || null;
}

async function getUserLimits(userId) {
  return buildUserLimits((await getUserRow(userId)) || {});
}

// Agent count

/**
 * Check a user's owned-agent count against their effective limit.
 *
 * @param {string} userId - User attempting to create an agent.
 * @returns {Promise<Object>} Allow/deny decision and effective limits.
 */
async function enforceAgentLimit(userId) {
  const limits = await getUserLimits(userId);
  if (limits.agent_limit == null) return { allowed: true, limits };

  const result = await db.query("SELECT COUNT(*) FROM agents WHERE user_id = $1", [userId]);
  const count = Number.parseInt(result.rows[0].count, 10);
  if (count >= limits.agent_limit) {
    return {
      allowed: false,
      code: "agent_limit_reached",
      error: `Agent limit reached (${count}/${limits.agent_limit}). Contact your administrator.`,
      limits,
    };
  }
  return { allowed: true, limits };
}

function agentLimitResponse(decision) {
  return { error: decision.error, code: decision.code, limits: decision.limits };
}

// Backups

/**
 * Measure aggregate active backup storage for a user and, when requested, the
 * active backup count for one agent.
 *
 * @param {string} userId - Backup owner.
 * @param {Object} [options={}] - Optional agent id for the per-agent count.
 * @returns {Promise<Object>} Aggregate bytes and per-agent backup count.
 */
async function getBackupUsage(userId, options = {}) {
  const statusScope = ["queued", "running", "ready", "ready_with_warnings"];
  const params = [userId, statusScope];
  let agentClause = "";
  if (options.agentId) {
    params.push(options.agentId);
    agentClause = `AND agent_id = $${params.length}`;
  }

  const [storageResult, countResult] = await Promise.all([
    db.query(
      `SELECT COALESCE(SUM(size_bytes), 0)::bigint AS used_bytes
         FROM backups
        WHERE user_id = $1
          AND status = ANY($2)
          AND kind = 'agent'`,
      [userId, statusScope],
    ),
    db.query(
      `SELECT COUNT(*)::int AS count
         FROM backups
        WHERE user_id = $1
          AND status = ANY($2)
          AND kind = 'agent'
          ${agentClause}`,
      params,
    ),
  ]);

  return {
    backup_storage_used_bytes: Number(storageResult.rows[0]?.used_bytes || 0),
    backup_count_for_agent: Number(countResult.rows[0]?.count || 0),
  };
}

function backupStorageLimitBytes(limits = {}) {
  return Number.isInteger(limits.backup_storage_mb) ? limits.backup_storage_mb * 1024 * 1024 : null;
}

/**
 * Enforce managed-backup access, count, and user-wide storage limits; count is
 * agent-scoped only when an id is supplied.
 *
 * @param {string} userId - User attempting the backup.
 * @param {Object} [options={}] - Optional target agent id.
 * @returns {Promise<Object>} Allow/deny decision with limits and usage context.
 */
async function enforceBackupLimits(userId, options = {}) {
  const limits = await getUserLimits(userId);
  if (!limits.managed_backups_enabled) {
    return {
      allowed: false,
      code: "managed_backups_disabled",
      error: "Managed backups are turned off for your account. Contact your administrator.",
      limits,
    };
  }

  const usage = await getBackupUsage(userId, options);
  if (
    Number.isInteger(limits.backup_limit_per_agent) &&
    usage.backup_count_for_agent >= limits.backup_limit_per_agent
  ) {
    return {
      allowed: false,
      code: "backup_limit_reached",
      error: `Backup limit reached (${usage.backup_count_for_agent}/${limits.backup_limit_per_agent}). Contact your administrator.`,
      limits,
      usage,
    };
  }

  const storageLimitBytes = backupStorageLimitBytes(limits);
  if (storageLimitBytes != null && usage.backup_storage_used_bytes >= storageLimitBytes) {
    return {
      allowed: false,
      code: "backup_storage_limit_reached",
      error: "Backup storage limit reached. Delete old backups or contact your administrator.",
      limits,
      usage,
    };
  }

  return { allowed: true, limits, usage };
}

module.exports = {
  DEFAULT_BACKUP_RETENTION_DAYS,
  MAX_STORED_INTEGER,
  PLATFORM_LIMITS,
  agentLimitResponse,
  backupStorageLimitBytes,
  buildUserLimits,
  enforceAgentLimit,
  enforceBackupLimits,
  getBackupUsage,
  getUserLimits,
  normalizeLimitOverride,
  normalizeNullableBoolean,
  readPlatformLimits,
};
