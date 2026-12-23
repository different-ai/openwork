import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import {
  listRuntimeOpencodeConfigRows,
  migrateWorkspaceRuntimeConfigToEngineGlobal,
  readGlobalRuntimeOpencodeConfig,
} from "../src/runtime-opencode-config-store.js";
import type { ServerConfig } from "../src/types.js";

async function runtimeConfigFixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "openwork runtime recovery #"));
  const previousOverride = process.env.OPENWORK_RUNTIME_DB;
  const dbPath = join(dir, "runtime.sqlite");
  process.env.OPENWORK_RUNTIME_DB = dbPath;
  t.after(async () => {
    if (previousOverride === undefined) delete process.env.OPENWORK_RUNTIME_DB;
    else process.env.OPENWORK_RUNTIME_DB = previousOverride;
    await rm(dir, { recursive: true, force: true });
  });
  const config: ServerConfig = {
    configPath: join(dir, "openwork.json"),
    host: "127.0.0.1",
    port: 0,
    token: "fixture",
    hostToken: "fixture",
    approval: { mode: "auto", timeoutMs: 1000 },
    corsOrigins: [],
    workspaces: [],
    authorizedRoots: [dir],
    readOnly: false,
    startedAt: 0,
    tokenSource: "generated",
    hostTokenSource: "generated",
    logFormat: "json",
    logRequests: false,
  };
  return { config, dbPath };
}

function seedRuntimeDb(path: string, leaveHotJournal: boolean) {
  const sqliteImport = process.versions.bun
    ? 'import { Database } from "bun:sqlite";'
    : 'import { DatabaseSync as Database } from "node:sqlite";';
  const result = spawnSync(process.execPath, ["-e", `
    ${sqliteImport}
    const db = new Database(process.argv[1]);
    db.exec(\`
      PRAGMA journal_mode = DELETE;
      CREATE TABLE runtime_opencode_configs (workspace_id TEXT PRIMARY KEY, config_json TEXT NOT NULL, updated_at INTEGER NOT NULL);
      INSERT INTO runtime_opencode_configs VALUES ('workspace', '{"plugin":["committed"]}', 1);
    \`);
    if (process.argv[2] === "true") {
      db.exec(\`
        PRAGMA synchronous = FULL;
        PRAGMA cache_size = 1;
        PRAGMA cache_spill = ON;
        BEGIN IMMEDIATE;
        UPDATE runtime_opencode_configs SET config_json = '{"plugin":["uncommitted"]}';
        INSERT INTO runtime_opencode_configs VALUES ('spill', zeroblob(1048576), 2);
      \`);
      process.kill(process.pid, "SIGKILL");
    }
    db.close();
  `, path, String(leaveHotJournal)], { encoding: "utf8", timeout: 10000 });
  assert.ifError(result.error);
  if (leaveHotJournal) assert.notEqual(result.status, 0, result.stderr);
  else assert.equal(result.status, 0, result.stderr);
}

const hotJournalMagic = Buffer.from("d9d505f920a163d7", "hex");

test("startup migration recovers the hot journal and migrates only committed configuration", async (t) => {
  const { config, dbPath } = await runtimeConfigFixture(t);
  seedRuntimeDb(dbPath, true);
  assert.deepEqual((await readFile(`${dbPath}-journal`)).subarray(0, 8), hotJournalMagic);

  assert.deepEqual(await migrateWorkspaceRuntimeConfigToEngineGlobal(config), { changed: true });
  assert.deepEqual((await readGlobalRuntimeOpencodeConfig(config)).plugin, ["committed"]);
  assert.deepEqual((await listRuntimeOpencodeConfigRows(config)).find((row) => row.workspaceId === "workspace")?.value, {});
  assert.equal(existsSync(`${dbPath}-journal`), false);
});

test("a read-only server can list clean rows", async (t) => {
  const { config, dbPath } = await runtimeConfigFixture(t);
  config.readOnly = true;
  seedRuntimeDb(dbPath, false);
  assert.deepEqual(await listRuntimeOpencodeConfigRows(config), [
    { workspaceId: "workspace", value: { plugin: ["committed"] }, updatedAt: 1 },
  ]);
});

test("a read-only server leaves a hot journal untouched", async (t) => {
  const { config, dbPath } = await runtimeConfigFixture(t);
  config.readOnly = true;
  seedRuntimeDb(dbPath, true);
  const journal = await readFile(`${dbPath}-journal`);
  assert.deepEqual(journal.subarray(0, 8), hotJournalMagic);

  await assert.rejects(listRuntimeOpencodeConfigRows(config), /readonly database/i);
  assert.deepEqual(await readFile(`${dbPath}-journal`), journal);
});

test("listing a missing database does not create it", async (t) => {
  const { config, dbPath } = await runtimeConfigFixture(t);
  assert.deepEqual(await listRuntimeOpencodeConfigRows(config), []);
  assert.equal(existsSync(dbPath), false);
});

test("listing a corrupt database surfaces the SQLite error", async (t) => {
  const { config, dbPath } = await runtimeConfigFixture(t);
  const corruptDb = Buffer.alloc(4096, "not a database");
  await writeFile(dbPath, corruptDb);

  await assert.rejects(listRuntimeOpencodeConfigRows(config), /file is not a database/i);
  assert.deepEqual(await readFile(dbPath), corruptDb);
});
