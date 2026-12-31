const test = require("node:test");
const assert = require("node:assert");
const api = require("./client");
const agents = require("./commands/agents");

test("every agents subcommand exposes a callable run handler", () => {
  for (const [name, definition] of Object.entries(agents.subcommands)) {
    assert.strictEqual(typeof definition.run, "function", `agents ${name} is not callable`);
  }
});

for (const name of ["start", "stop", "restart", "redeploy"]) {
  test(`agents ${name} posts to the matching lifecycle endpoint`, async () => {
    const logs = [];
    const paths = [];
    const originalLog = console.log;
    const originalPost = api.post;

    console.log = (msg) => logs.push(msg);
    api.post = async (path) => {
      paths.push(path);
      return { success: true };
    };

    try {
      await agents.subcommands[name].run(["agent-1"], {});
      assert.deepStrictEqual(paths, [`/api/agents/agent-1/${name}`]);
      assert.deepStrictEqual(logs, [JSON.stringify({ success: true }, null, 2)]);
    } finally {
      console.log = originalLog;
      api.post = originalPost;
    }
  });

  test(`agents ${name} requires an agent id`, async () => {
    await assert.rejects(agents.subcommands[name].run([], {}), {
      message: `usage: nora agents ${name} <agent-id>`,
    });
  });
}

test("agents versions prints the ids that agents rollback needs", async () => {
  const rows = [
    {
      id: "8b1f0c1e-0000-4000-8000-000000000003",
      versionNumber: 3,
      source: "edit",
      message: null,
      createdAt: "2026-12-01T00:00:00.000Z",
      config: { files: [] },
    },
  ];
  const logs = [];
  const originalLog = console.log;
  const originalGet = api.get;

  console.log = (msg) => logs.push(msg);
  api.get = async (path) => {
    assert.strictEqual(path, "/api/agents/agent-1/versions");
    return rows;
  };

  try {
    await agents.subcommands.versions.run(["agent-1"], {});
    assert.match(logs[0], /^ID\s+VERSION\s+SOURCE/);
    assert.match(logs[2], new RegExp(`^${rows[0].id}\\s+v3\\s+edit`));

    logs.length = 0;
    await agents.subcommands.versions.run(["agent-1"], { json: true });
    assert.deepStrictEqual(JSON.parse(logs.join("\n")), rows);
  } finally {
    console.log = originalLog;
    api.get = originalGet;
  }
});
