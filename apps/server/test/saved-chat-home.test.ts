import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { resolveServerConfig } from "../src/config.js";
import { listOpenSessions } from "../src/worker-activity-heartbeat.js";

async function savedConfig(t: TestContext, workspaces: (root: string) => unknown[]) {
  const root = await mkdtemp(join(tmpdir(), "saved-chat-home-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const configPath = join(root, "server.json");
  await writeFile(configPath, JSON.stringify({ workspaces: workspaces(root), authorizedRoots: [root] }));
  return { root, configPath };
}

test("a restart with a startup folder keeps the saved chat home, and only that", async (t) => {
  const { root, configPath } = await savedConfig(t, (dir) => [
    { id: "home", name: "OpenWork Chat", path: join(dir, "chat-homes", "chat-1"), chatHome: true },
    { id: "main", path: join(dir, "main") },
    { id: "other", path: join(dir, "other") },
  ]);
  const { workspaces } = await resolveServerConfig({ configPath, workspaces: [join(root, "main")] });
  assert.deepEqual(workspaces.map(({ path, chatHome }) => [path, chatHome]), [
    [join(root, "main"), undefined],
    [join(root, "chat-homes", "chat-1"), true],
  ]);
  assert.equal(workspaces[1]?.id, "home");
});

test("starting in the chat home itself does not list it twice, and saved order is untouched without a startup folder", async (t) => {
  const { root, configPath } = await savedConfig(t, (dir) => [
    { id: "home", path: join(dir, "chat"), chatHome: true },
    { id: "main", path: join(dir, "main") },
  ]);
  const started = await resolveServerConfig({ configPath, workspaces: [join(root, "chat")] });
  assert.deepEqual(started.workspaces.map(({ id, chatHome }) => [id, chatHome]), [["home", true]]);
  const saved = await resolveServerConfig({ configPath, workspaces: [] });
  assert.deepEqual(saved.workspaces.map(({ id }) => id), ["home", "main"]);
});

test("the activity heartbeat counts work in every workspace once, not just the active one", async (t) => {
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    const directory = url.searchParams.get("directory") ?? decodeURIComponent(String(request.headers["x-opencode-directory"] ?? ""));
    const session = (id: string) => ({ id, title: id, directory, time: { created: 1, updated: 1 } });
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify([session("shared"), session(directory.endsWith("chat") ? "chat" : "main")]));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => server.close());
  const address = server.address();
  assert(address && typeof address === "object");
  const { configPath } = await savedConfig(t, (dir) => ["main", "chat"].map((id) => ({
    id, path: join(dir, id), baseUrl: `http://127.0.0.1:${address.port}`,
  })));
  const sessions = await listOpenSessions(await resolveServerConfig({ configPath, workspaces: [] }));
  assert.deepEqual(sessions.map((session) => session && typeof session === "object" && "id" in session ? session.id : null).sort(), ["chat", "main", "shared"]);
});
