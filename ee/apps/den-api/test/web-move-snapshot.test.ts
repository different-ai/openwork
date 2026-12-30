import assert from "node:assert/strict"
import test from "node:test"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { DatabaseSync } from "node:sqlite"
import { captureSource, withCapturedSource } from "../src/web-move/snapshot.js"

const execute = promisify(execFile)
async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "web-source-")))
  const runtime = join(root, "data")
  const volume = join(root, "persist")
  const primary = join(root, ".local/share/opencode")
  const legacy = join(runtime, "opencode-v2/state")
  for (const dir of [runtime, volume, primary, legacy]) await mkdir(dir, { recursive: true })
  const source = {
    runtime, volume,
    run: async (command: string) => {
      const result = await execute("/bin/sh", ["-c", command], { env: { PATH: process.env.PATH, HOME: root } })
      return result.stdout
    },
    read: (path: string) => readFile(path),
  }
  return { root, volume, primary, legacy, source, async [Symbol.asyncDispose]() { await rm(root, { recursive: true }) } }
}

test("both engine stores and committed WAL data survive a verified, repeatable backup", async () => {
  await using env = await fixture()
  const db = new DatabaseSync(join(env.primary, "opencode.db"))
  try {
    db.exec("PRAGMA journal_mode=WAL;CREATE TABLE messages(id TEXT);INSERT INTO messages VALUES ('one')")
    await writeFile(join(env.primary, "auth.json"), "not history")
    const old = new DatabaseSync(join(env.legacy, "opencode.db"))
    old.exec("CREATE TABLE legacy(id TEXT)")
    old.close()
    await using captured = await captureSource(env.source)
    assert.equal(captured.databases.length, 2)
    const copy = new DatabaseSync(captured.databases[0], { readOnly: true })
    assert.equal(copy.prepare("SELECT id FROM messages").get()?.id, "one")
    copy.close()
    assert.deepEqual(await readdir(env.volume), [])
    await captured.backup()
    await captured.backup()
    const files = await readdir(env.volume, { recursive: true })
    assert.equal(files.some(name => name.includes("auth")), false)
    assert.equal(files.filter(name => name.endsWith(".db")).length, 2)
    await captured.check()
    db.exec("INSERT INTO messages VALUES ('two')")
    await assert.rejects(captured.check(), /source_changed/)
  } finally { db.close() }
})

test("refuses an empty computer, a linked database, or a corrupt transfer", async () => {
  await using env = await fixture()
  await assert.rejects(captureSource(env.source), /missing_database/)
  const file = join(env.primary, "opencode.db")
  await symlink("/etc/hosts", file)
  await assert.rejects(captureSource(env.source))
  await rm(file)
  await writeFile(file, "sample")
  await assert.rejects(captureSource({ ...env.source, read: async () => Buffer.from("change") }), /download_mismatch/)
})

test("the private snapshot stays open across async work and is cleaned up after a rejected import", async () => {
  await using env = await fixture()
  await writeFile(join(env.primary, "opencode.db"), "fixture")
  let local: string | undefined
  await assert.rejects(withCapturedSource(env.source, async copy => {
    local = copy.databases[0]
    await new Promise(resolve => setTimeout(resolve, 40))
    assert.equal((await readFile(local, "utf8")), "fixture")
    throw new Error("interrupted_import")
  }), /interrupted_import/)
  assert.ok(local)
  await assert.rejects(readFile(local), { code: "ENOENT" })
})
