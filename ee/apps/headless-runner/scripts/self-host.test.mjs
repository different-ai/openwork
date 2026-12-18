import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomBytes } from "node:crypto"
import { Store } from "../src/store.ts"
import { nodeSqlite } from "../src/node-sqlite.ts"
import { diskBlobStore } from "../src/blobs.ts"
import { tmpdir } from "node:os"
import { checkBackup, plan, saveBackup } from "./volume-migration.mjs"
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { address, bucket, eventually, fleet, needs, url } from "../../../packages/cell-host/test/local/fixture/harness.mjs"
import { createBucketClient } from "../../../packages/cell-host/src/s3.mjs"

const secret = () => randomBytes(32).toString("hex")
const required = await needs("WORKERD_BIN", "RUSTFS_BIN")
test("self-hosted runner on a two-node fleet", { skip: required }, async t => {
  const f = await fleet(t)
  const vars = join(f.root, "vars.json")
  writeFileSync(vars, JSON.stringify({ HEADLESS_FILES: "off" }))
  execFileSync(process.execPath, ["--import", "tsx", "scripts/worker-bundle.ts", f.bundle, vars, "--with-stage"], { cwd: new URL("../", import.meta.url) })
  const env = {
    ...f.env, RUNNER_STAGE: "1", CELL_HOST_BUCKET: bucket, POD_IP: "127.0.0.1", RUNNER_BUNDLE: f.bundle,
    HEADLESS_API_TOKEN: secret(), HEADLESS_GRANT_KEY: secret(), HEADLESS_DEN_CALLBACK_TOKEN: secret(),
    HEADLESS_DEN_API_URL: url(18900), HEADLESS_MODEL: "test", HEADLESS_MODEL_PROTOCOL: "openai", HEADLESS_MODEL_BASE_URL: url(18900),
    HEADLESS_S3_BUCKET: "runner-files", CELL_TRANSFER_TOKEN: secret(),
  }
  await createBucketClient({ bucket: "s3://runner-files", env }).createBucket()
  const launch = async port => {
    const proc = f.start(process.execPath, [join(import.meta.dirname, "self-host-workerd.mjs")], {
      ...env, HEADLESS_PORT: String(port), PEER_PORT: String(port + 10),
    })
    await proc.checkReady(() => f.command("ready", "--cluster-addr", address(port + 10), "--url", url(port), "--timeout-ms", "15000"))
    await eventually(async () => assert.equal((await fetch(url(port) + "/health")).status, 200))
    return proc
  }
  const nodes = await Promise.all([launch(18931), launch(18932)])
  const source = join(f.root, "source")
  const backup = join(f.root, "backup")
  const db = nodeSqlite(join(source, "headless.sqlite"))
  const store = new Store(db)
  const owner = "wb:" + "d".repeat(40)
  const id = "hs_c_" + "a".repeat(32)
  store.putSession(id, { title: "original", owner, memoryScope: "owner" })
  store.admitTurn({ sessionId: id, messageId: "turn1", prompt: "test prompt", model: null })
  db.exec("UPDATE turns SET status='completed'")
  store.appendMessage(id, "turn1", { role: "user", text: "test prompt" })
  db.prepare("INSERT INTO owner_memory VALUES (?,?,?,?,?)").run(owner, "memory/profile.md", "note", 4, 123)
  const unowned = store.createSession({ title: "unowned" })
  const key = "sessions/" + id + "/attachment"
  db.prepare("INSERT INTO saved_files VALUES (?,?,?,?,?,?,?,?,?)").run("fl_" + "c".repeat(32), id, "file.bin", "application/octet-stream", 4, "user", key, 123, 123)
  db.exec("DROP TABLE trace_events; DROP TABLE trace_cursors; UPDATE meta SET value='8' WHERE key='schema_version'")
  db.close()
  await diskBlobStore(join(source, "files")).put(key, Buffer.from([0, 42, 235, 255]))
  const cli = join(f.root, "runner-migrate.mjs")
  execFileSync(join(import.meta.dirname, "../node_modules/.bin/esbuild"), [
    "scripts/runner-migrate.mjs", "--platform=node", "--target=node24", "--bundle", "--format=esm", "--outfile=" + cli,
  ], { cwd: new URL("../", import.meta.url), stdio: "pipe" })
  assert.equal(JSON.parse(execFileSync(process.execPath, [cli, "inspect", "--source", source], { cwd: f.root, env })).cells, 3)
  const run = (...args) => JSON.parse(execFileSync(process.execPath, [cli, "--backup", backup, ...args], { env, cwd: new URL("../", import.meta.url), encoding: "utf8", stdio: "pipe" }))
  assert.equal(run("backup", "--stopped", "--source", source).cells, 3)
  const dest = ["--to", url(18931)]
  assert.equal(run("status", ...dest).missingCells, 3)
  assert.throws(() => run("verify", ...dest), /incomplete transfer/)
  const other = join(f.root, "other")
  const otherDb = nodeSqlite(join(other, "headless.sqlite"))
  new Store(otherDb).putSession(id, { title: "conflicting session", owner, memoryScope: "owner" })
  new Store(otherDb).putSession(unowned.id, { title: "unowned" })
  otherDb.close()
  const conflict = join(f.root, "conflict")
  saveBackup(other, conflict)
  const conflictStart = () => execFileSync(process.execPath, [cli, "start", "--backup", conflict, ...dest], { env, cwd: new URL("../", import.meta.url), stdio: "pipe" })
  assert.equal(run("start", ...dest, "--canary").selected, 2)
  assert.throws(conflictStart, /destination cell differs/)
  assert.equal(run("status", ...dest).missingCells, 1)
  assert.equal(run("start", ...dest).complete, true)
  assert.equal(run("start", ...dest).complete, true)
  assert.equal(run("verify", "--to", url(18932)).complete, true)
  assert.equal((await fetch(url(18931) + "/v1/sessions/" + id)).status, 503)
  const restore = join(f.root, "restored")
  assert.equal(run("rollback", "--stopped", "--restore-to", restore).restored, true)
  assert.deepEqual(readFileSync(join(source, "headless.sqlite")), readFileSync(join(restore, "headless.sqlite")))
  await Promise.all(nodes.map(proc => proc.stop()))
  env.RUNNER_STAGE = "0"
  delete env.CELL_TRANSFER_TOKEN
  await Promise.all([launch(18933), launch(18934)])
  const headers = { authorization: "Bearer " + env.HEADLESS_API_TOKEN, "x-openwork-headless-owner": owner }
  await eventually(async () => {
    const response = await fetch(url(18933) + "/v1/sessions/" + id, { headers })
    assert.equal(response.status, 200)
    const data = await response.json()
    assert.equal(data.session.title, "original")
    assert.equal(data.turns[0].status, "completed")
    assert.equal(data.messages[0].text, "test prompt")
  }, 30000)
  const listed = await fetch(url(18934) + "/v1/sessions?owner=" + encodeURIComponent(owner), { headers })
  assert.deepEqual((await listed.json()).sessions.map(row => row.id), [id])
  const api = url(18934) + "/v1/sessions/" + id
  const memory = await fetch(api + "/files/content?path=memory/profile.md", { headers })
  assert.equal(await memory.text(), "note")
  const file = await fetch(api + "/saved-files/fl_" + "c".repeat(32), { headers })
  assert.equal(file.status, 200)
  assert.deepEqual(new Uint8Array(await file.arrayBuffer()), Uint8Array.of(0, 42, 235, 255))
  const thread = await fetch(url(18933) + "/v1/sessions/" + unowned.id, { headers: { authorization: headers.authorization } })
  assert.equal((await thread.json()).session.title, "unowned")
  const denied = await fetch(api, { headers: { ...headers, "x-openwork-headless-owner": "wb:other" } })
  assert.equal(denied.status, 404)
  const created = await fetch(url(18934) + "/v1/sessions/hs_c_" + "b".repeat(32), {
    method: "PUT", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify({ title: "after migration", memoryScope: "owner" }),
  })
  assert.equal(created.status, 201)
  assert.equal((await fetch(url(18934) + "/cell-transfer/v1/stage")).status, 404)
})

function volume(t) {
  const root = mkdtempSync(join(tmpdir(), "runner-fixture-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const source = join(root, "data")
  const backup = join(root, "backup")
  const db = nodeSqlite(join(source, "headless.sqlite"))
  return { root, source, backup, db }
}

test("inspect a pre-versioned database with a scratch file without modifying the original", async t => {
  const { root, source, backup, db } = volume(t)
  db.exec(`
    CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT NOT NULL, instructions TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
    CREATE TABLE files (session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, path TEXT NOT NULL, content TEXT NOT NULL, size INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY(session_id, path));
    INSERT INTO sessions VALUES ('hs_legacy001', 'Existing chat', '', 10, 20);
    INSERT INTO files VALUES ('hs_legacy001', 'note.md', 'old', 3, 20);
  `)
  db.close()
  const original = readFileSync(join(source, "headless.sqlite"))
  saveBackup(source, backup)
  const result = await plan(backup, root)
  assert.equal(result.cells.length, 1)
  assert.equal(result.counts.files, 1)
  assert.deepEqual(readFileSync(join(source, "headless.sqlite")), original)
  assert.deepEqual(readFileSync(join(backup, "volume/headless.sqlite")), original)
})

test("a backup includes the WAL, refuses to overwrite and detects tampering", async t => {
  const { root, source, backup, db } = volume(t)
  const store = new Store(db)
  store.createSession({ title: "in WAL" })
  saveBackup(source, backup)
  db.close()
  assert.ok(checkBackup(backup).some(entry => entry.path === "headless.sqlite-wal"))
  assert.equal((await plan(backup, root)).counts.sessions, 1)
  assert.throws(() => checkBackup(backup, source), /EEXIST/)
  assert.throws(() => saveBackup(source, backup), /new directory/)
  writeFileSync(join(backup, "volume/headless.sqlite"), "tampered")
  assert.throws(() => checkBackup(backup), /checksum mismatch/)
})

for (const [reason, modify] of [
  ["drain active turns", (db, store, sessionId) => store.admitTurn({ sessionId, messageId: "queued", prompt: "queued", model: null })],
  ["unsupported schema", db => db.exec("UPDATE meta SET value='10' WHERE key='schema_version'")],
  ["unmapped rows", db => db.exec("INSERT INTO index_outbox VALUES ('orphan',1,'{}',0,0,0,NULL)")],
  ["missing or corrupt saved_files", (db, store, id) => db.prepare("INSERT INTO saved_files VALUES ('file',?,'file','text/plain',3,'user','missing',123,123)").run(id)],
  ["Pi sessions", db => db.exec(`UPDATE sessions SET options='{"engine":"pi-durable"}'`)],
  ["missing owner", db => db.exec("UPDATE sessions SET id='hs_c_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'")],
]) {
  test("stop before import on " + reason, async t => {
    const { root, source, backup, db } = volume(t)
    const store = new Store(db)
    const session = store.createSession({ title: "existing" })
    modify(db, store, session.id)
    db.close()
    saveBackup(source, backup)
    await assert.rejects(plan(backup, root), new RegExp(reason))
  })
}
