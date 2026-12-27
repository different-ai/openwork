import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ActionAccess, ActionFacts } from "../src/extensions/action-admission.js";
import { startServer } from "../src/server.js";
import type { ServerConfig } from "../src/types.js";

async function fixture(access: ActionAccess) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "action-admission-")));
  const config: ServerConfig = {
    host: "127.0.0.1", port: 0, token: "fixture", hostToken: "host", configPath: join(root, "server.json"),
    approval: { mode: "auto", timeoutMs: 1000 }, corsOrigins: [], workspaces: [], authorizedRoots: [root],
    readOnly: false, startedAt: Date.now(), tokenSource: "generated", hostTokenSource: "generated", logFormat: "json",
    logRequests: false, engineAutoUpgrade: false, extensionActionAccess: access,
  };
  const app = await startServer(config, { deferManagedEngineStartup: true });
  const base = `http://127.0.0.1:${app.port}`;
  const host = { "x-openwork-host-token": config.hostToken, "content-type": "application/json" };
  return {
    async issue(scope: "collaborator" | "viewer") {
      const response = await fetch(`${base}/tokens`, { method: "POST", headers: host, body: JSON.stringify({ scope }) });
      assert.equal(response.status, 201);
      return response.json();
    },
    async revoke(id: string) {
      const response = await fetch(`${base}/tokens/${id}`, { method: "DELETE", headers: host });
      assert.equal(response.status, 200);
    },
    call(token = config.token, action = "status") {
      return fetch(`${base}/experimental/extensions/call`, {
        method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        signal: AbortSignal.timeout(5000),
        body: JSON.stringify({ extensionId: "openai-image-generation", action, approved: true,
          args: { sample: "private" }, context: { scope: "owner" } }),
      });
    },
    async [Symbol.asyncDispose]() {
      await app.stop();
      await rm(root, { recursive: true, force: true });
    },
  };
}

test("authentication precedes action policies and only the server supplies scope", async () => {
  const checks: ActionFacts[] = [];
  let mode: "ask" | "pass" | "deny" = "ask";
  await using server = await fixture({
    policies: [{ id: "sample", version: 1, evaluate(facts) { checks.push(facts); return mode; } }],
  });
  const viewer = await server.issue("viewer");
  assert.equal((await server.call("invalid")).status, 401);
  assert.equal((await server.call(viewer.token)).status, 403);
  assert.equal((await server.call(undefined, "unknown")).status, 404);
  assert.equal(checks.length, 0);
  const refused = await server.call();
  assert.equal(refused.status, 403);
  assert.equal((await refused.json()).code, "extension_confirmation_required");
  assert.deepEqual(checks, [{ scope: "collaborator", extensionId: "openai-image-generation", action: "status" }]);
  mode = "deny";
  assert.equal((await server.call()).status, 403);
  mode = "pass";
  const response = await server.call();
  assert.equal(response.status, 200);
  assert.equal((await response.json()).action, "status");
});

test("revocation while a person is answering stops the extension, even after confirmation", { timeout: 15_000 }, async () => {
  const waiting = Promise.withResolvers<void>();
  const answer = Promise.withResolvers<boolean>();
  await using server = await fixture({
    policies: [{ id: "confirm", version: 1, evaluate: () => "ask" }],
    confirm: async () => { waiting.resolve(); return answer.promise; },
  });
  const member = await server.issue("collaborator");
  const response = server.call(member.token);
  await waiting.promise;
  await server.revoke(member.id);
  answer.resolve(true);
  const result = await response;
  assert.equal(result.status, 403);
  assert.equal((await result.json()).code, "extension_action_denied");
});
