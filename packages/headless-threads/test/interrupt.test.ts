import assert from "node:assert/strict";
import test from "node:test";
import { createHeadlessThreadClient } from "../src/index.js";

function stop(payload: unknown) {
  const client = createHeadlessThreadClient({
    baseUrl: "http://openwork.test", workspaceId: "ws_1", token: "test-token", engine: "v2",
    fetch: async (url, init) => {
      assert.equal(init?.method, "POST");
      assert.equal(new URL(url).pathname, "/workspace/ws_1/opencode2/api/session/ses_root/interrupt");
      return Response.json(payload);
    },
  });
  return client.abortThread("ses_root");
}

test("stop accepts the direct result when a delegated child was interrupted", async () => {
  assert.equal((await stop({ interrupted: true })).accepted, true);
});

test("stop preserves a native idle result", async () => {
  assert.equal((await stop({ data: { interrupted: false } })).accepted, false);
});

test("stop rejects a non-boolean interrupt result", async () => {
  await assert.rejects(stop({ interrupted: "false" }), /unexpected payload/);
});
