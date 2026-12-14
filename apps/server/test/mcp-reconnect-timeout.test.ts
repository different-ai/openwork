import assert from "node:assert/strict";
import { test } from "node:test";
import { reconnectWorkspaceMcp } from "../src/engine-v2-preview.js";

const directory = "/fixture";
const name = "notes";

test("a timed-out reconnect checks the named connector without replaying the request", async () => {
  const calls: string[] = [];
  await reconnectWorkspaceMcp({
    async fetchJson(path, init) {
      assert.equal(init?.directory, directory);
      calls.push(`${init?.method ?? "GET"} ${path}`);
      if (init?.method === "POST") throw new DOMException("Request timed out", "TimeoutError");
      return { status: 200, json: { data: [{ name, status: { status: "connected" } }] } };
    },
  }, directory, name);
  assert.deepEqual(calls, ["POST /api/experimental/mcp/notes/connect", "GET /api/mcp"]);
});

test("a different connected server or a failed status read cannot confirm recovery", async () => {
  for (const status of [200, 503]) {
    await assert.rejects(reconnectWorkspaceMcp({
      async fetchJson(path) {
        if (path.endsWith("/connect")) throw new DOMException("Request timed out", "TimeoutError");
        return { status, json: { data: [{ name: "other", status: { status: "connected" } }] } };
      },
    }, directory, name), { status: 504, code: "mcp_reconnect_timeout" });
  }
});

test("successful reconnects, ordinary failures and cancellation need no status probe", async () => {
  const abort = new DOMException("Canceled", "AbortError");
  for (const status of [204, 503, 0]) {
    const run = reconnectWorkspaceMcp({
      async fetchJson(path) {
        assert.ok(path.endsWith("/connect"));
        if (!status) throw abort;
        return { status, json: null };
      },
    }, directory, name);
    if (status === 204) await run;
    else if (status) await assert.rejects(run, { status: 502, code: "mcp_reconnect_failed" });
    else await assert.rejects(run, (cause) => cause === abort);
  }
});
