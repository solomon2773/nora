// @ts-nocheck
// A null limit always means "no limit".

const { jsonResponse } = require("../common");

const nullableInteger = (description) => ({ type: ["integer", "null"], description });
const nullableBoolean = (description) => ({ type: ["boolean", "null"], description });
const sourceOf = (values) => ({ type: "string", enum: values });
const numericSource = sourceOf([
  "admin_override",
  "admin_default_unlimited",
  "platform_setting",
  "unlimited",
]);

module.exports = {
  "/limits": {
    get: {
      tags: ["Limits"],
      summary: "Get the signed-in user's limits and current usage",
      description:
        "Limits are optional. A null limit means no limit. An administrator's value for the user wins over the operator's environment setting.",
      "x-session-required": true,
      responses: jsonResponse("Effective limits and usage", {
        type: "object",
        required: ["agent_limit", "agents_used", "is_unlimited", "managed_backups_enabled"],
        properties: {
          agent_limit: nullableInteger("Agents the user may own."),
          base_agent_limit: nullableInteger("Agent limit without the user's own value."),
          agent_limit_override: nullableInteger("Agent limit an administrator set for this user."),
          agent_limit_source: numericSource,
          is_unlimited: { type: "boolean", description: "True when agent_limit is null." },
          agents_used: { type: "integer", description: "Agents the user owns now." },
          max_vcpu: nullableInteger("Largest vCPU count for one agent."),
          max_ram_mb: nullableInteger("Largest memory size for one agent, in MB."),
          max_disk_gb: nullableInteger("Largest requested disk size for one agent, in GB."),
          managed_backups_enabled: { type: "boolean" },
          managed_backups_enabled_override: nullableBoolean(
            "Whether an administrator turned managed backups on or off for this user.",
          ),
          managed_backups_source: sourceOf(["default", "admin_override"]),
          backup_limit_per_agent: nullableInteger("Managed backups kept for one agent."),
          backup_limit_per_agent_override: nullableInteger("The user's own backup count."),
          backup_limit_source: numericSource,
          backup_storage_mb: nullableInteger("Managed backup storage for the user, in MB."),
          backup_storage_mb_override: nullableInteger("The user's own backup storage."),
          backup_storage_source: numericSource,
          backup_storage_used_bytes: { type: "integer" },
          backup_retention_days: {
            type: "integer",
            description: "Days before a managed backup expires. 0 keeps backups until deleted.",
          },
          backup_retention_days_override: nullableInteger("The user's own retention period."),
          backup_retention_source: sourceOf(["platform_setting", "admin_override"]),
          backup_is_unlimited: { type: "boolean" },
        },
        additionalProperties: true,
      }),
    },
  },
};
