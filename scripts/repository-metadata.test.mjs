import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const readRepoFile = (file) => readFileSync(path.join(repoRoot, file), "utf8");

test("root license is the canonical Apache-2.0 text", () => {
  const digest = createHash("sha256").update(readRepoFile("LICENSE"), "utf8").digest("hex");
  assert.equal(digest, "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30");
});

test("repository attribution and public license copy stay aligned", () => {
  assert.equal(readRepoFile("NOTICE"), "Nora\nCopyright 2026 Nora Contributors\n");
  assert.match(readRepoFile("README.md"), /Apache License 2\.0/);
  assert.match(readRepoFile("CONTRIBUTING.md"), /Nora is Apache-2\.0 licensed/);
});

// Nora has no billing. Stripe stays only as an integration that agents can use,
// and in code that recognizes Stripe secrets or explains the removal.
const STRIPE_ALLOWED = [
  /^CHANGELOG\.md$/,
  /^docs\//,
  /^\.github\/workflows\/scripts\/scan-secrets/,
  /^backend-api\/agent-hub-templates\//,
  /^backend-api\/integrations\//,
  /^backend-api\/mcpServers\.ts$/,
  /^backend-api\/releaseUpgrade\.ts$/,
  /^backend-api\/removedBillingNotice\.ts$/,
  /^backend-api\/routes\/otlp\.ts$/,
  /^e2e\/integrations\//,
  /(^|\/)__tests__\//,
  /\.test\.[cm]?[jt]sx?$/,
];
const BILLING_TERMS =
  /stripe|BILLING_ENABLED|billingEnabled|\/billing\b|["'./]billing["']|checkout session|subscription plan|plan tier|paid feature/i;

test("billing stays out of the platform", () => {
  const files = execFileSync("git", ["ls-files", "-z"], { cwd: repoRoot, encoding: "utf8" })
    .split("\0")
    .filter((file) => /(\.([cm]?[jt]sx?|json|sql|sh|ps1|ya?ml|mdx?|tpl)|\.env[^/]*)$/.test(file))
    .filter((file) => existsSync(path.join(repoRoot, file)));
  assert.ok(files.length > 500, "expected to inspect the whole repository");

  const found = files.filter(
    (file) =>
      !STRIPE_ALLOWED.some((pattern) => pattern.test(file)) &&
      BILLING_TERMS.test(readRepoFile(file)),
  );
  assert.deepEqual(found, []);

  for (const file of files.filter((name) => /(^|\/)package(-lock)?\.json$/.test(name))) {
    const manifest = JSON.parse(readRepoFile(file));
    const names = [
      ...Object.keys(manifest.dependencies ?? {}),
      ...Object.keys(manifest.devDependencies ?? {}),
      ...Object.keys(manifest.packages ?? {}).map((name) => name.replace(/^.*node_modules\//, "")),
    ];
    assert.equal(names.includes("stripe"), false, `${file} must not depend on stripe`);
  }

  assert.doesNotMatch(
    readRepoFile("backend-api/db_schema.sql"),
    /CREATE TABLE IF NOT EXISTS subscriptions/,
  );
});
