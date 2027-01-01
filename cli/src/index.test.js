const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { version } = require("../package.json");

const entrypoint = path.join(__dirname, "index.js");

test("root help exposes the repository and a single support prompt", () => {
  const result = spawnSync(process.execPath, [entrypoint, "--help"], { encoding: "utf8" });

  assert.strictEqual(result.status, 0);
  assert.match(result.stdout, /Repository: https:\/\/github\.com\/solomon2773\/nora/);
  assert.match(result.stdout, /consider starring it/);
  assert.doesNotMatch(result.stdout, /Docs: https:\/\/github\.com\/solomon2773\/nora/);
});

test("--version prints only the package version", () => {
  const result = spawnSync(process.execPath, [entrypoint, "--version"], { encoding: "utf8" });

  assert.strictEqual(result.status, 0);
  assert.strictEqual(result.stdout, `${version}\n`);
  assert.strictEqual(result.stderr, "");
});

// A failed run would reach for a config or a server, so give it neither.
function runHelp(...args) {
  return spawnSync(process.execPath, [entrypoint, ...args], {
    encoding: "utf8",
    timeout: 10000,
    env: { ...process.env, HOME: __dirname, NORA_HOST: "", NORA_TOKEN: "" },
  });
}

for (const [name, option] of [
  ["login", "--token <key>"],
  ["doctor", "--fresh"],
  ["mcp", "--allow-destructive"],
]) {
  test(`${name} --help prints its options without running the command`, () => {
    const result = runHelp(name, "--help");

    assert.strictEqual(result.status, 0);
    assert.strictEqual(result.stderr, "");
    assert.match(result.stdout, new RegExp(`^Usage: nora ${name} \\[options\\]`));
    assert.ok(result.stdout.includes(option));
  });
}

test("--help succeeds for a command group, before or after its name", () => {
  for (const args of [
    ["agents", "--help"],
    ["--help", "agents"],
  ]) {
    const result = runHelp(...args);
    assert.strictEqual(result.status, 0);
    assert.match(result.stdout, /^Usage: nora agents <subcommand>/);
  }
  assert.strictEqual(runHelp("agents").status, 1);
});
