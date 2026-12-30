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
