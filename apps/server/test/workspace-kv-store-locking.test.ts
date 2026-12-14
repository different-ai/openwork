import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import type { ServerConfig } from "../src/types.js";
import { createWorkspaceKvStore } from "../src/workspace-kv-store.js";

const concurrentWriter = `
  import assert from "node:assert/strict";
  import { once } from "node:events";
  import { setTimeout } from "node:timers/promises";

  const specifier = process.versions.bun ? "bun:sqlite" : "node:sqlite";
  const { Database, DatabaseSync } = await import(specifier);
  const db = new (Database ?? DatabaseSync)(process.argv.at(-1));
  try {
    assert.equal(db.prepare("PRAGMA journal_mode").get().journal_mode, "delete");
    db.exec("BEGIN IMMEDIATE");
    db.prepare("INSERT INTO kv_lock_regression VALUES (?, ?, ?)").run("other", JSON.stringify("committed"), 1);
    const release = once(process.stdin, "end");
    process.stdin.resume();
    console.log("locked");
    await release;
    console.log("releasing");
    await setTimeout(80);
    db.exec("COMMIT");
  } finally {
    db.close();
  }
`;

test("workspace KV upsert waits for a concurrent SQLite writer to commit", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "openwork-kv-lock-"));
  const dbPath = join(dir, "runtime.sqlite");
  const override = process.env.OPENWORK_RUNTIME_DB;
  process.env.OPENWORK_RUNTIME_DB = dbPath;
  t.after(async () => {
    if (override === undefined) delete process.env.OPENWORK_RUNTIME_DB;
    else process.env.OPENWORK_RUNTIME_DB = override;
    await rm(dir, { recursive: true, force: true });
  });

  const config: ServerConfig = {
    host: "127.0.0.1", port: 0, token: "fixture", hostToken: "fixture",
    configPath: join(dir, "openwork.json"), approval: { mode: "auto", timeoutMs: 1000 },
    corsOrigins: [], workspaces: [], authorizedRoots: [], readOnly: false, startedAt: 0,
    tokenSource: "generated", hostTokenSource: "generated", logFormat: "json", logRequests: false,
  };
  const store = createWorkspaceKvStore<string>({
    tableName: "kv_lock_regression",
    valueColumn: "value_json",
    parse: JSON.parse,
    serialize: JSON.stringify,
  });
  await store.set(config, "desktop", "initial", 1);

  const writer = spawn(process.execPath, ["--input-type=module", "-e", concurrentWriter, "--", dbPath], {
    stdio: ["pipe", "pipe", "inherit"],
  });
  const exited = once(writer, "close");
  const lines = createInterface({ input: writer.stdout });
  try {
    const output = lines[Symbol.asyncIterator]();
    assert.equal((await output.next()).value, "locked");
    writer.stdin.end();
    assert.equal((await output.next()).value, "releasing");
    await store.setSerialized(config, "desktop", store.serialize("updated"), 2);
  } finally {
    writer.stdin.end();
    lines.close();
    assert.deepEqual(await exited, [0, null]);
  }

  assert.equal(await store.get(config, "desktop"), "updated");
  assert.equal(await store.get(config, "other"), "committed");
});
