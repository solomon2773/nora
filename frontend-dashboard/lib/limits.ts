// Shared wording and helpers for agent, resource, and backup limits. A null or
// missing limit always means "no limit".

export type ResourceLimits = {
  max_vcpu?: number | null;
  max_ram_mb?: number | null;
  max_disk_gb?: number | null;
  max_agents?: number | null;
};

// Longer lists are slower to use than typing the number.
const MAX_LISTED_VCPU = 64;
const RAM_CHOICES_MB = [512, 1024, 2048, 4096, 8192, 16384, 32768, 65536];
const DISK_CHOICES_GB = [10, 20, 50, 100, 200, 500, 1000];

export function limitValue(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) ? value : null;
}

export function formatLimit(value: unknown, unit = ""): string {
  const limit = limitValue(value);
  if (limit == null) return "Unlimited";
  return unit ? `${limit} ${unit}` : String(limit);
}

export function formatMemoryLimit(valueMb: unknown): string {
  const limit = limitValue(valueMb);
  if (limit == null) return "Unlimited";
  return limit % 1024 === 0 ? `${limit / 1024} GB` : `${limit} MB`;
}

export function describeLimitSource(source: unknown): string {
  switch (source) {
    case "admin_override":
      return "Set by your administrator";
    case "admin_default_unlimited":
      return "Administrators have no limit by default";
    case "platform_setting":
      return "Default for this Nora installation";
    case "unlimited":
      return "No limit is set";
    default:
      return "Limit is being loaded";
  }
}

function choicesUpTo(choices: number[], max: number, selected: number | "") {
  const values = new Set(choices.filter((value) => value <= max));
  values.add(max);
  if (typeof selected === "number" && selected > 0) values.add(selected);
  return [...values].sort((left, right) => left - right);
}

/**
 * Values to offer for each resource, or null when the size should be typed
 * because the installation has no limit (or a very high one).
 */
export function resourceChoices(
  limits: ResourceLimits | null | undefined,
  selected: { vcpu: number | ""; ramMb: number | ""; diskGb: number | "" },
) {
  const maxVcpu = limitValue(limits?.max_vcpu);
  const maxRamMb = limitValue(limits?.max_ram_mb);
  const maxDiskGb = limitValue(limits?.max_disk_gb);
  return {
    vcpu:
      maxVcpu != null && maxVcpu <= MAX_LISTED_VCPU
        ? Array.from({ length: maxVcpu }, (_, index) => index + 1)
        : null,
    ramMb: maxRamMb == null ? null : choicesUpTo(RAM_CHOICES_MB, maxRamMb, selected.ramMb),
    diskGb: maxDiskGb == null ? null : choicesUpTo(DISK_CHOICES_GB, maxDiskGb, selected.diskGb),
  };
}
