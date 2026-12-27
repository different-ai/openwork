import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { defineExtension, startEmbeddedServer, type ApprovalFacts, type ServerPermissionPolicies } from "../src/index.js";
import type { ApprovalRequest } from "../src/types.js";

async function fixture(t: TestContext, policies: ServerPermissionPolicies["server.approval"], manual = false) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "approval-policy-")));
  const dir = join(root, "project");
  await mkdir(dir);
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
  const mod = defineExtension({ id: "editor", version: 1, contributes: { "server.approval": policies ?? [] } });
  const app = await startEmbeddedServer({
    configPath: join(root, "server.json"), workspaces: [dir], host: "127.0.0.1", port: 0, engineAutoUpgrade: false,
    approvalMode: manual ? "manual" : "auto", approvalTimeoutMs: 2500, logRequests: false,
    permissionPolicies: { "server.approval": mod.contributes["server.approval"] },
  });
  t.after(() => app.stop());
  const workspaceId = app.config.workspaces[0].id;
  const workspace = `/workspace/${workspaceId}`;
  function request(path: string, method = "GET", data?: object, token?: string, signal?: AbortSignal) {
    const headers = new Headers({ "content-type": "application/json" });
    if (token) headers.set("authorization", `Bearer ${token}`);
    else headers.set("x-openwork-host-token", app.config.hostToken);
    return fetch(app.url + path, { headers, method, body: data && JSON.stringify(data), signal });
  }
  async function issue(scope: string): Promise<{ id: string; token: string }> {
    const res = await request("/tokens", "POST", { scope });
    assert.equal(res.status, 201);
    return res.json();
  }
  async function list(token?: string): Promise<ApprovalRequest[]> {
    const res = await request("/approvals", "GET", undefined, token);
    assert.equal(res.status, 200);
    return (await res.json()).items;
  }
  async function pending(count = 1) {
    const end = Date.now() + 1500;
    do {
      const items = await list();
      if (items.length === count) return items;
      await delay(10);
    } while (Date.now() < end);
    assert.fail(`Expected ${count} pending write(s)`);
  }
  const reply = (id: string, reply = "allow", token?: string) => request(`/approvals/${id}`, "POST", { reply }, token);
  const write = (path: string, token = app.config.token, signal?: AbortSignal) => request(`${workspace}/files/content`, "POST",
    { path, content: "private note", approved: true, action: "pass" }, token, signal);
  return { app, workspaceId, dir, write, list, pending, issue, reply, request };
}

test("auto mode can ask on individual file edits and deny skills before writing", async t => {
  const seen: ApprovalFacts[] = [];
  const { app, workspaceId, dir, write, pending, list, issue, reply, request } = await fixture(t, [
    { version: 1, id: "editor", evaluate(facts) {
      assert.ok(Object.isFrozen(facts));
      seen.push(facts);
      return facts.action === "skills.upsert" ? "deny" : "ask";
    } },
  ]);
  const owner = await issue("owner");
  const edits = [write("one.md", owner.token), write("two.md")];
  const queue = await pending(2);
  const first = queue.find(item => item.paths[0] === join(dir, "one.md"));
  const second = queue.find(item => item.paths[0] === join(dir, "two.md"));
  assert.ok(first && second);
  assert.deepEqual(seen.find(f => f.scope === "owner"), {
    workspaceId, action: "workspace.file.write", actor: "remote", scope: "owner", pathCount: 1,
  });
  assert.equal(existsSync(join(dir, "one.md")), false);
  assert.deepEqual(await list(owner.token), []);
  assert.equal((await reply(first.id, "allow", owner.token)).status, 404);
  assert.equal((await reply(second.id, "deny")).status, 200);
  assert.equal((await reply(first.id)).status, 200);
  assert.equal((await reply(first.id)).status, 404);
  assert.deepEqual((await Promise.all(edits)).map(r => r.status), [200, 403]);
  assert.equal(await readFile(join(dir, "one.md"), "utf8"), "private note");
  assert.equal(existsSync(join(dir, "two.md")), false);
  assert.equal((await request(`/workspace/${workspaceId}/skills`, "POST", {
    name: "demo", content: "private skill",
  }, app.config.token)).status, 403);
  assert.equal(seen.at(-1)?.action, "skills.upsert");
  assert.equal(existsSync(join(dir, ".opencode/skills/demo/SKILL.md")), false);
  assert.deepEqual(await list(), []);
});

test("an answer cannot authorize a revoked token, changed policy or read-only server", async t => {
  let deny = false;
  const { app, dir, write, pending, issue, reply, request } = await fixture(t, [
    { version: 1, id: "ask", evaluate: () => "ask" },
    { version: 1, id: "lock", evaluate: () => deny ? "deny" : "pass" },
  ]);
  for (const reason of ["revoked", "policy", "readonly"]) {
    const actor = await issue("collaborator");
    const edit = write("note.md", actor.token);
    const [item] = await pending();
    if (reason === "revoked") assert.equal((await request(`/tokens/${actor.id}`, "DELETE")).status, 200);
    deny = reason === "policy";
    app.config.readOnly = reason === "readonly";
    assert.equal((await reply(item.id)).status, 200);
    assert.equal((await edit).status, 403);
    assert.equal(existsSync(join(dir, "note.md")), false);
    deny = false;
    app.config.readOnly = false;
  }
});

test("passing rules preserve manual review and never grant a viewer write access", async t => {
  const { app, dir, write, pending, issue, reply, list } = await fixture(t, [
    { version: 1, id: "pass", evaluate: () => "pass" },
  ], true);
  const viewer = await issue("viewer");
  assert.equal((await write("viewer.md", viewer.token)).status, 403);
  assert.deepEqual(await list(), []);
  const edit = write("manual.md");
  const [item] = await pending();
  assert.equal((await reply(item.id, "deny")).status, 200);
  assert.equal((await edit).status, 403);
  assert.equal(existsSync(join(dir, "manual.md")), false);
  app.config.approval.mode = "auto";
  assert.equal((await write("automatic.md")).status, 200);
  assert.equal(await readFile(join(dir, "automatic.md"), "utf8"), "private note");
});

test("timeouts, cancelled clients and broken policies leave no actionable request or file", async t => {
  let broken = false;
  const { app, dir, write, pending, reply, list } = await fixture(t, [
    { version: 1, id: "review", evaluate() {
      if (broken) throw new Error("offline");
      return "ask";
    } },
  ]);
  const controller = new AbortController();
  const edit = write("note.md", undefined, controller.signal);
  const [item] = await pending();
  controller.abort();
  await assert.rejects(edit, { name: "AbortError" });
  await pending(0);
  assert.equal((await reply(item.id)).status, 404);
  app.config.approval.timeoutMs = 20;
  assert.equal((await write("note.md")).status, 403);
  broken = true;
  assert.equal((await write("note.md")).status, 403);
  assert.deepEqual(await list(), []);
  assert.equal(existsSync(join(dir, "note.md")), false);
});
