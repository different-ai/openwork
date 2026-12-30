import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createTaskRecovery } from "../src/task-recovery.js";
import type { ServerConfig, WorkspaceInfo } from "../src/types.js";

test("Desktop restart never replaces a Persistent request with an ordinary recovery prompt", async t => {
  const root = await mkdtemp(join(tmpdir(), "persistent-recovery-"));
  const previous = process.env.OPENWORK_RUNTIME_DB;
  process.env.OPENWORK_RUNTIME_DB = join(root, "runtime.sqlite");
  t.after(async () => {
    if (previous === undefined) delete process.env.OPENWORK_RUNTIME_DB;
    else process.env.OPENWORK_RUNTIME_DB = previous;
    await rm(root, { recursive: true, force: true });
  });
  const variant = "ow_persist_" + "a".repeat(24);
  const workspace: WorkspaceInfo = { id: "ws_local", name: "Local", path: root, preset: "starter", workspaceType: "local" };
  const config: ServerConfig = {
    host: "127.0.0.1", port: 0, token: "test", hostToken: "test-host", configPath: join(root, "server.json"),
    approval: { mode: "auto", timeoutMs: 1000 }, corsOrigins: [], workspaces: [workspace], authorizedRoots: [root],
    readOnly: false, startedAt: Date.now(), tokenSource: "generated", hostTokenSource: "generated", logFormat: "json", logRequests: false,
  };
  const prompts: string[] = [];
  let active = true;
  const cases = ["ses_session", "ses_marked", "ses_assistant", "ses_plain"];
  const observe = async (request: Request) => {
    const path = new URL(request.url).pathname.split("/api/session/")[1];
    if (request.method === "POST") {
      prompts.push(path);
      return Response.json({});
    }
    if (path === "active") return Response.json({ data: active ? Object.fromEntries(cases.map(id => [id, { type: "running" }])) : {} });
    const [id, action] = path.split("/");
    if (!action) return Response.json({ data: {
      model: { id: "astra", variant: id === "ses_session" ? variant : "high" },
      outcome: active ? "running" : "interrupted",
    } });
    if (action === "context") return Response.json({ data: [
      { id: "msg_user", type: "user", metadata: id === "ses_marked" ? { openwork: { persistentVariant: variant } } : {} },
      { id: "msg_reply", type: "assistant", model: { id: "astra" }, variant: id === "ses_assistant" ? variant : "high" },
    ] });
    return Response.json({ data: [] });
  };
  const initial = await createTaskRecovery(config, observe);
  try {
    for (const id of cases) {
      const path = "/opencode2/api/session/" + id + "/prompt";
      const req = new Request("http://127.0.0.1" + path, { method: "POST" });
      await initial.forward(workspace, "v2", path, req, async () => Response.json({}));
    }
  } finally {
    await initial.stop();
  }
  active = false;
  const restarted = await createTaskRecovery(config, observe);
  try {
    await restarted.tick();
    await restarted.tick();
    assert.deepEqual(prompts, ["ses_plain/prompt"]);
  } finally {
    await restarted.stop();
  }
});
