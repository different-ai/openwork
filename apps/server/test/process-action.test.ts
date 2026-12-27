import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { defineProcessAction, startEmbeddedServer } from "../src/index.js";

const target = { extensionId: "labels", action: "measure" };
const descriptor = {
  ...target, title: "Measure", description: "Measure a label.", executable: process.execPath,
  input: { label: z.string() }, output: { length: z.number().int() },
};
const worker = `
import { readFileSync, appendFileSync } from "node:fs";
const { label, ...extra } = JSON.parse(readFileSync(0, "utf8"));
if (Object.keys(extra).length || process.env.WORKER_TEST_MARKER || process.argv.length !== 2) process.exit(9);
appendFileSync("invocations", JSON.stringify(label) + "\\n");
if (label === "stalled") setInterval(() => {}, 1000);
else if (label === "exit") { console.error("private worker detail"); process.exit(8); }
else if (label === "shape") console.log(JSON.stringify({ length: 1, detail: "private worker detail" }));
else if (label === "large") console.log(" ".repeat(65536) + '{"length":1}');
else if (label === "encoding") process.stdout.write(Buffer.from([255]));
else if (label === "double") console.log('{}\\n{}');
else console.log(JSON.stringify({ length: label.length }));
`;

async function directory(t: TestContext) {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), "process-action-")));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await writeFile(join(cwd, "worker.mjs"), worker);
  return cwd;
}

test("only authorized, schema-valid HTTP calls launch the registered worker with JSON data", async t => {
  const cwd = await directory(t);
  for (const [name, value] of Object.entries({
    OPENWORK_DATA_DIR: cwd, OPENWORK_TOKEN_STORE: join(cwd, "tokens.json"), OPENWORK_RUNTIME_DB: join(cwd, "runtime.db"),
    OPENCODE_DB: join(cwd, "history.db"), WORKER_TEST_MARKER: "must not be inherited",
  })) {
    const previous = process.env[name];
    process.env[name] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    });
  }
  const argv = ["worker.mjs"];
  const action = defineProcessAction({ ...descriptor, cwd, argv });
  argv[0] = "other.mjs";
  let allow = false;
  const app = await startEmbeddedServer({
    host: "127.0.0.1", port: 0, workspaces: [], configPath: join(cwd, "server.json"), engineAutoUpgrade: false,
    extensionActions: [action],
    extensionActionAccess: { policies: [{ version: 1, id: "labels", evaluate: () => allow ? "pass" : "deny" }] },
  });
  t.after(app.stop);
  const post = (args: unknown) => fetch(`${app.url}/experimental/extensions/call`, {
    method: "POST", headers: { authorization: `Bearer ${app.config.token}`, "content-type": "application/json" },
    body: JSON.stringify({ ...target, args, context: { private: "server only" } }), signal: AbortSignal.timeout(8000),
  });
  assert.equal((await post({ label: "denied" })).status, 403);
  allow = true;
  app.config.readOnly = true;
  assert.equal((await post({ label: "read-only" })).status, 403);
  app.config.readOnly = false;
  for (const args of [{ label: 1 }, { label: "other", executable: "other" }, { label: "x".repeat(62000) }]) {
    assert.equal((await post(args)).status, 400);
  }
  const label = "two words\n--version ✨";
  assert.deepEqual(await (await post({ label })).json(), { ok: true, result: { length: label.length } });
  const invalid = ["exit", "shape", "large", "encoding", "double"];
  for (const label of invalid) {
    const response = await post({ label });
    assert.equal(response.status, 500);
    assert.doesNotMatch(await response.text(), /private|worker\.mjs/);
  }
  const calls = await readFile(join(cwd, "invocations"), "utf8");
  assert.deepEqual(calls.trim().split("\n").map(line => JSON.parse(line)), [label, ...invalid]);
});

test("busy, cancelled, timed out and missing workers never trigger another process", { timeout: 12000 }, async t => {
  const cwd = await directory(t);
  const options = { ...descriptor, argv: ["worker.mjs"], cwd };
  const { handle } = defineProcessAction(options);
  const controller = new AbortController();
  const request = { ...target, args: { label: "stalled" }, signal: controller.signal, context: {} };
  const first = Promise.resolve(handle(request));
  const file = join(cwd, "invocations");
  for (let i = 0; i < 150 && !await stat(file).catch(() => null); i++) await delay(10);
  assert.equal((await readFile(file, "utf8")).trim(), '"stalled"');
  await assert.rejects(async () => handle(request), /busy/);
  controller.abort();
  await assert.rejects(first);
  await assert.rejects(async () => handle(request));
  const fresh = { ...request, signal: new AbortController().signal };
  await assert.rejects(async () => defineProcessAction({ ...options, timeoutMs: 1000 }).handle(fresh));
  await assert.rejects(async () => defineProcessAction({ ...options, executable: join(cwd, "missing") }).handle(fresh));
  assert.deepEqual(await handle({ ...fresh, args: { label: "ok" } }), { ok: true, result: { length: 2 } });
  assert.equal(await readFile(file, "utf8"), '"stalled"\n"stalled"\n"ok"\n');
  for (const invalid of [{ timeoutMs: 0 }, { concurrency: 17 }, { cwd: "." }, { executable: "relative" }]) {
    assert.throws(() => defineProcessAction({ ...options, ...invalid }));
  }
});
