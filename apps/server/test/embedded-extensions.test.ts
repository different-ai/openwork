import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { defineExtension, startEmbeddedServer } from "../src/index.js";

test("embedded startup honors source actions, approval hooks and workspace restrictions", { timeout: 30_000 }, async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "embedded-extensions-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [key, value] of Object.entries({
    OPENWORK_DATA_DIR: root, OPENWORK_RUNTIME_DB: join(root, "runtime.sqlite"), OPENWORK_TOKEN_STORE: join(root, "tokens.json"),
    OPENCODE_DB: join(root, "history.db"), OPENWORK_ENGINE_V2_PREVIEW: "0",
  })) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  let allow = false;
  let calls = 0;
  const target = { extensionId: "starter", action: "count" };
  const { contributes } = defineExtension({
    id: "starter", version: 1,
    contributes: {
      "server.extensionAction": [{
        version: 1, ...target, title: "Count", description: "Count invocations.", inputSchema: { type: "object" },
        handle: () => ({ ok: true, count: ++calls }),
      }],
      "extensions.call": [{ version: 1, id: "check", evaluate: () => "ask" }],
      "workspace.request": [{ version: 1, id: "private", evaluate: () => "deny" }],
    },
  });
  const app = await startEmbeddedServer({
    configPath: join(root, "server.json"), workspaces: [], host: "127.0.0.1", port: 0, engineAutoUpgrade: false,
    extensionActions: contributes["server.extensionAction"],
    extensionActionAccess: { policies: contributes["extensions.call"] ?? [], confirm: async () => allow },
    permissionPolicies: { "workspace.request": contributes["workspace.request"] },
  });
  t.after(() => app.stop());
  const headers = { authorization: `Bearer ${app.config.token}`, "content-type": "application/json" };
  const call = () => fetch(`${app.url}/experimental/extensions/call`, { method: "POST", body: JSON.stringify(target), headers });
  assert.equal((await call()).status, 403);
  assert.equal(calls, 0);
  allow = true;
  assert.deepEqual(await (await call()).json(), { ok: true, count: 1 });
  assert.equal((await fetch(`${app.url}/workspaces`, { headers })).status, 403);
});
