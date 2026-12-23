import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createHeadlessThreadClient } from "../src/index.js";

test("two clients, a hard kill and a retried inbox item on the real V2 engine", { timeout: 45_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "cloud-chats-"));
  const password = randomUUID();
  const headers = { authorization: `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`, "content-type": "application/json" };
  let processHandle: ChildProcess | undefined;
  async function boot() {
    const child = spawn(process.env.OPENCODE_V2_BIN ?? "opencode2", ["serve", "--hostname", "127.0.0.1", "--port", "0"], {
      cwd: home,
      env: { PATH: process.env.PATH, HOME: home, XDG_DATA_HOME: join(home, "data"), XDG_CONFIG_HOME: join(home, "config"),
        XDG_CACHE_HOME: join(home, "cache"), XDG_STATE_HOME: join(home, "state"), OPENCODE_PASSWORD: password,
        OPENCODE_DB: join(home, "chat.db"), OPENCODE_DISABLE_MODELS_FETCH: "1" },
    });
    processHandle = child;
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("OpenCode did not announce its port")), 15_000);
      child.once("error", error => { clearTimeout(timer); reject(error); });
      child.once("exit", () => { clearTimeout(timer); reject(new Error("OpenCode exited during startup")); });
      for (const stream of [child.stdout, child.stderr]) stream.on("data", chunk => {
        const origin = String(chunk).match(/server listening on (http:\/\/127\.0\.0\.1:\d+)/)?.[1];
        if (origin) { clearTimeout(timer); resolve(origin); }
      });
    });
  }
  async function kill() {
    if (!processHandle?.pid || processHandle.exitCode !== null || processHandle.signalCode) return;
    const exited = once(processHandle, "exit");
    processHandle.kill("SIGKILL");
    await exited;
  }
  function connect(origin: string) {
    return createHeadlessThreadClient({ baseUrl: origin, workspaceId: "cloud", engine: "v2", token: "fixture",
      defaultModel: { providerId: "local", modelId: "fixture" },
      fetch: (input, init) => {
        const url = new URL(input);
        assert.equal(url.origin, origin);
        url.pathname = url.pathname.replace(/^\/workspace\/cloud\/opencode2\//, "/");
        return fetch(url, { ...init, headers });
      },
    });
  }
  const id = `ses_${randomUUID().replaceAll("-", "")}`;
  const intent = { id, title: "Planning notes" };
  const message = { id: `msg_${randomUUID().replaceAll("-", "")}`, text: "Keep this across restart", resume: false };
  async function enqueue(origin: string) {
    const response = await fetch(`${origin}/api/session/${id}/prompt`, { method: "POST", headers, body: JSON.stringify(message) });
    assert.equal(response.ok, true);
    await response.body?.cancel();
  }
  try {
    const first = await boot();
    const desktop = connect(first);
    const web = connect(first);
    assert.equal((await desktop.createThread(intent)).id, id);
    assert.equal((await web.createThread(intent)).id, id);
    const expected = [{ sessionId: id, title: intent.title }];
    assert.deepEqual((await web.listRootThreads()).chats, expected);
    await enqueue(first);
    await kill();
    const second = await boot();
    assert.deepEqual((await connect(second).listRootThreads()).chats, expected);
    await enqueue(second);
    const inbox = await (await fetch(`${second}/api/session/${id}/inbox`, { headers })).json();
    assert.equal(inbox.data.length, 1);
    assert.equal(inbox.data[0].id, message.id);
  } finally {
    await kill();
    await rm(home, { recursive: true, force: true });
  }
});
