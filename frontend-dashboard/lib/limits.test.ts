import assert from "node:assert/strict";
import test from "node:test";
import { describeLimitSource, formatLimit, formatMemoryLimit, resourceChoices } from "./limits";

const selected = { vcpu: 1, ramMb: 1024, diskGb: 10 };

test("a missing limit reads as unlimited, and zero stays a limit", () => {
  assert.equal(formatLimit(null), "Unlimited");
  assert.equal(formatLimit(undefined, "GB"), "Unlimited");
  assert.equal(formatLimit(0), "0");
  assert.equal(formatLimit(500, "GB"), "500 GB");
  assert.equal(formatMemoryLimit(null), "Unlimited");
  assert.equal(formatMemoryLimit(32768), "32 GB");
  assert.equal(formatMemoryLimit(1536), "1536 MB");
});

test("an unlimited installation asks for typed sizes", () => {
  for (const limits of [null, undefined, {}, { max_vcpu: null, max_ram_mb: null }]) {
    assert.deepEqual(resourceChoices(limits, selected), { vcpu: null, ramMb: null, diskGb: null });
  }
});

test("a limited installation lists sizes up to and including the limit", () => {
  const choices = resourceChoices(
    { max_vcpu: 4, max_ram_mb: 6000, max_disk_gb: 60 },
    { vcpu: 1, ramMb: 1024, diskGb: 10 },
  );
  assert.deepEqual(choices.vcpu, [1, 2, 3, 4]);
  assert.deepEqual(choices.ramMb, [512, 1024, 2048, 4096, 6000]);
  assert.deepEqual(choices.diskGb, [10, 20, 50, 60]);
});

test("a very high vCPU limit is typed instead of listed", () => {
  assert.equal(resourceChoices({ max_vcpu: 512 }, selected).vcpu, null);
});

test("each limit source has its own wording", () => {
  const sources = ["admin_override", "admin_default_unlimited", "platform_setting", "unlimited"];
  assert.equal(new Set(sources.map(describeLimitSource)).size, sources.length);
});
