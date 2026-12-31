// @ts-nocheck
const http = require("http");
const { Agent } = require("undici");

const { getStorageObject } = require("../../agent-runtime/lib/objectStorage");

// Log search and export hand an undici Agent to Node's built-in fetch as its
// `dispatcher` (see sharedDispatcher in logSearch.ts). The two come from
// different copies of undici: the Agent from backend-api's dependency, fetch
// from the copy bundled with Node. If their majors drift apart they stop
// sharing a handler API and every request fails with "fetch failed" — undici 8
// against Node 24 does exactly that ("invalid onRequestStart method").
//
// Every other storage test replaces global.fetch, so this is the only one that
// sends a real request through the dispatcher.
describe("undici Agent as the dispatcher for Node's built-in fetch", () => {
  let server;
  let endpoint;
  const requests = [];

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      requests.push({ method: req.method, url: req.url });
      res.writeHead(200, { "content-type": "application/octet-stream" });
      res.end("segment-bytes");
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    endpoint = `http://127.0.0.1:${server.address().port}`;
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it("reads an S3 object through a sized Agent", async () => {
    const dispatcher = new Agent({ connections: 2 });
    try {
      const body = await getStorageObject(
        "logs/segment-1",
        {
          storageBackend: "s3",
          bucket: "nora-logs",
          region: "us-east-1",
          endpoint,
          accessKeyId: "test-access-key",
          secretAccessKey: "test-secret-key",
        },
        { dispatcher },
      );
      expect(body.toString("utf8")).toBe("segment-bytes");
      expect(requests).toEqual([{ method: "GET", url: "/nora-logs/logs/segment-1" }]);
    } finally {
      await dispatcher.close();
    }
  });
});
