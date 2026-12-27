import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { defineExtension, startEmbeddedServer, type SessionHarness } from "../src/index.js";

async function setup(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "session-harness-")));
  const folders = [join(root, "one"), join(root, "two")];
  await Promise.all(folders.map(folder => mkdir(folder)));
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
  return { configPath: join(root, "server.json"), workspaces: folders, host: "127.0.0.1", port: 0, logRequests: false, manageOpencode: true };
}

test("an alternative harness owns the actual v1 session lifecycle while OpenWork owns access", async t => {
  const options = await setup(t);
  const opened: string[] = [];
  const closed: string[] = [];
  const requests: Request[] = [];
  let runs = 0;
  const session = "/session/ses_demo";
  const open: SessionHarness["open"] = ({ id, directory, signal }) => {
    opened.push(id);
    signal.addEventListener("abort", () => closed.push(id));
    let created = false;
    const messages: string[] = [];
    return async request => {
      requests.push(request);
      const url = new URL(request.url);
      const path = url.pathname;
      if (path === "/event") return new Response("data: {\"type\":\"server.connected\"}\n\n", {
        headers: { "content-type": "text/event-stream", "set-cookie": "private" },
      });
      if (path === "/session" && request.method === "POST") created = true;
      if (!created) return Response.json({}, { status: 404 });
      if (path === "/session" || path === session) return Response.json({ id: "ses_demo", directory, time: {} });
      if (path === `${session}/abort`) return Response.json(true);
      if (path === `${session}/message`) {
        if (request.method === "GET") return Response.json(messages);
        runs++;
        const input = await request.json();
        if (input.fail) throw new Error("private adapter details");
        if (input.redirect) return Response.redirect("https://example.invalid");
        messages.push(input.parts[0].text);
        return Response.json({ text: messages.join(" ") }, { headers: { "set-cookie": "private" } });
      }
      return Response.json({}, { status: 404 });
    };
  };
  const selection = { version: 1 as const, key: "alternate", open };
  const mod = defineExtension({ id: "local", version: 1, contributes: { "session.harness": [selection] } });
  const server = await startEmbeddedServer({
    ...options, sessionHarnesses: mod.contributes["session.harness"],
    permissionPolicies: { "attachments.add": [{ version: 1, id: "text", evaluate: () => "deny" }] },
  });
  t.after(server.stop);
  selection.open = () => assert.fail("factory changed after startup");
  assert.equal(server.managedOpencode, null);
  const [one, two] = server.config.workspaces;
  const base = `/workspace/${one.id}/opencode`;
  const headers = { authorization: `Bearer ${server.config.token}`, "content-type": "application/json", "x-openwork-client-id": "private" };
  const call = (path: string, body?: unknown) => fetch(server.url + path, {
    headers, method: body === undefined ? "GET" : "POST", body: JSON.stringify(body), signal: AbortSignal.timeout(5000),
  });
  const message = (text: string) => ({ parts: [{ type: "text", text }] });
  const path = `${base}${session}/message`;
  assert.equal((await fetch(server.url + path)).status, 401);
  assert.equal((await call(`${base}/auth/other`, {})).status, 404);
  assert.equal((await call(`${base}/session`, {})).status, 200);
  const first = await call(`${path}?directory=private&token=private`, message("one"));
  assert.equal(first.headers.get("set-cookie"), null);
  assert.deepEqual(await first.json(), { text: "one" });
  const input = requests.at(-1);
  assert.ok(input);
  assert.equal(new URL(input.url).search, "");
  assert.deepEqual([...input.headers.keys()], ["content-type"]);
  assert.deepEqual(await (await call(`/opencode${session}/message`, message("two"))).json(), { text: "one two" });
  assert.deepEqual(await (await call(path)).json(), ["one", "two"]);
  assert.equal((await call(`/workspace/${two.id}/opencode${session}/message`)).status, 404);
  const wrongWorkspace = `/workspace/${two.id}/opencode${session}/message`;
  const count = requests.length;
  assert.equal((await call(wrongWorkspace, message("wrong workspace"))).status, 404);
  assert.deepEqual(requests.slice(count).map(r => r.method), ["GET"]);
  assert.equal((await call(path, message("a".repeat(2 * 1024 ** 2)))).status, 413);
  assert.deepEqual(opened, [one.id, two.id]);
  assert.equal((await call(path, { parts: [{ type: "file" }] })).status, 403);
  server.config.readOnly = true;
  assert.equal((await call(path, message("three"))).status, 403);
  server.config.readOnly = false;
  assert.equal(runs, 2);
  const events = await call(`${base}/event`);
  assert.match(await events.text(), /server.connected/);
  assert.equal(events.headers.get("set-cookie"), null);
  const failure = await call(path, { fail: true });
  assert.equal(failure.status, 503);
  assert.doesNotMatch(await failure.text(), /private/);
  assert.equal((await call(path, { redirect: true })).status, 503);
  assert.equal(runs, 4);
  assert.deepEqual(await (await call(`${base}${session}/abort`, {})).json(), true);
  await Promise.all([server.stop(), server.stop()]);
  assert.deepEqual(closed, opened);
});

test("a disconnected client cancels an in-flight request without replay", async t => {
  const options = await setup(t);
  const ready = Promise.withResolvers<void>();
  const cancelled = Promise.withResolvers<void>();
  let calls = 0;
  const harness: SessionHarness = {
    version: 1, key: "alternate",
    open: () => async request => {
      calls++;
      request.signal.addEventListener("abort", () => cancelled.resolve(), { once: true });
      ready.resolve();
      return new Promise<never>(() => {});
    },
  };
  const server = await startEmbeddedServer({ ...options, sessionHarnesses: [harness] });
  t.after(server.stop);
  const controller = new AbortController();
  const pending = fetch(`${server.url}/opencode/session`, {
    signal: controller.signal, headers: { authorization: `Bearer ${server.config.token}` },
  });
  await ready.promise;
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  await cancelled.promise;
  assert.equal(calls, 1);
  await server.stop();
});

test("a competing engine or a second registration fails before a harness can start", async t => {
  const options = await setup(t);
  const harness: SessionHarness = { version: 1, key: "local", open: () => assert.fail("must not open") };
  await assert.rejects(startEmbeddedServer({ ...options, sessionHarnesses: [harness, harness] }), /one session harness/);
  await assert.rejects(startEmbeddedServer({
    ...options, opencodeBaseUrl: "http://127.0.0.1:1", sessionHarnesses: [harness],
  }), /one session harness/);
  process.env.OPENWORK_ENGINE_V2_PREVIEW = "chat";
  await assert.rejects(startEmbeddedServer({ ...options, sessionHarnesses: [harness] }), /dedicated server/);
});
