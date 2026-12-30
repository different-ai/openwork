import assert from "node:assert/strict"
import { link, mkdtemp, readFile, rename, rm, stat, symlink, unlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { connect } from "../client.mjs"
import { approvedTools, build, selectModel, watch } from "../dev/preview.mjs"
import { workspaceState } from "../dev/state.mjs"
import { localServices } from "../dev/worker-client.mjs"
import { publish } from "../source/build.mjs"

const account = { organizationId: "org_preview", userId: "user_preview", memberId: "member_preview" }
const handoff = fileURLToPath(new URL("../../../examples/modules/composition/functions.json", import.meta.url))

async function fixture(t) {
  const cleanup = new AsyncDisposableStack()
  t.after(() => cleanup.disposeAsync())
  const home = await mkdtemp(join(tmpdir(), "openwork-dev-"))
  cleanup.defer(() => rm(home, { recursive: true, force: true }))
  async function open(file = handoff, member = account) {
    const state = await workspaceState(home, file, member)
    cleanup.defer(state.close)
    return state
  }
  return { home, cleanup, open }
}

test("only the same project, organization and member reopen a database, always with a fresh workspace", async t => {
  const { open, home } = await fixture(t)
  const file = join(home, "deployment.json")
  await writeFile(file, "{}")
  const first = await open(file)
  if (process.platform !== "win32") {
    assert.equal((await stat(first.database)).mode & 0o777, 0o600)
    assert.equal((await stat(dirname(first.database))).mode & 0o777, 0o700)
  }
  await writeFile(join(first.root, "workspace", "draft"), "unsaved")
  await first.close()
  await assert.rejects(stat(first.root), { code: "ENOENT" })
  await writeFile(file, '{"updated":true}')
  const reopened = await open(file)
  assert.equal(reopened.database, first.database)
  assert.deepEqual(reopened.localAccount, first.localAccount)
  assert.notEqual(reopened.root, first.root)
  await assert.rejects(stat(join(reopened.root, "workspace", "draft")), { code: "ENOENT" })
  const scopes = [
    reopened,
    await open(handoff),
    await open(file, { ...account, organizationId: "org_other" }),
    await open(file, { ...account, userId: "user_other" }),
    await open(file, { ...account, memberId: "member_after_rejoining" }),
  ]
  assert.equal(new Set(scopes.map(state => state.database)).size, scopes.length)
  assert.equal(new Set(scopes.map(state => state.localAccount.installation)).size, scopes.length)
})

test("preview storage refuses linked database files and a redirected installation directory", {
  skip: process.platform === "win32",
}, async t => {
  const { open, home } = await fixture(t)
  const { database } = await open()
  const target = join(home, "untouched")
  await writeFile(target, "outside", { mode: 0o644 })
  const mode = (await stat(target)).mode
  await unlink(database)
  await symlink(target, database)
  await assert.rejects(open(), { code: "ELOOP" })
  await unlink(database)
  await link(target, database)
  await assert.rejects(open(), /Unsafe preview database/)
  await unlink(database)
  const folder = dirname(database)
  await rename(folder, folder + "-original")
  await symlink(folder + "-original", folder)
  await assert.rejects(open(), /Unsafe preview directory/)
  assert.equal(await readFile(target, "utf8"), "outside")
  assert.equal((await stat(target)).mode, mode)
})

test("model choice requires exactly one granted match and supports a Google-only inventory", () => {
  const google = { provider: "ipr_google", model: "gwm_a", name: "Shared", npm: "@ai-sdk/google" }
  const other = { provider: "ipr_other", model: "gwm_b", name: "Shared", npm: "@ai-sdk/anthropic" }
  const models = [google, other]
  assert.equal(selectModel([google]), google)
  assert.equal(selectModel(models), other)
  assert.equal(selectModel(models, "gwm_a"), google)
  assert.equal(selectModel(models, "ipr_other/gwm_b"), other)
  assert.equal(selectModel([other], "Shared"), other)
  assert.throws(() => selectModel([], "gwm_a"), /No granted/)
  for (const selector of ["Shared", "gwm_missing", "ipr_other/gwm_a"]) {
    assert.throws(() => selectModel(models, selector), /Choose one granted provider/)
  }
})

async function editing(t) {
  const { home } = await fixture(t)
  const file = join(home, "deployment.json")
  await writeFile(file, JSON.stringify({
    organizationId: "local", apps: [{ id: "test", name: "Test", version: "1.0.0", modules: ["."] }],
  }))
  await writeFile(join(home, "openwork.json"), JSON.stringify({ name: "Notes", client: "index.tsx" }))
  await writeFile(join(home, "index.tsx"), 'import { label } from "./label"; export default { label }')
  const edit = source => writeFile(join(home, "label.ts"), source)
  await edit('export const label = "original"')
  const initial = await build(file)
  const controller = new AbortController()
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)])
  const events = []
  const run = (approve, replace = () => assert.fail("Only a fresh approval can replace the preview")) => watch({
    file, initial, signal, interval: 1, approve, replace,
    report(event) {
      events.push(event)
      if (event.type === "retained" || event.type === "invalid") controller.abort()
    },
  })
  return { edit, initial, events, run, done: () => controller.abort() }
}

test("editing an imported file during review requires a new approval before any replacement", async t => {
  const { edit, initial, events, run, done } = await editing(t)
  await edit('export const label = "first proposal"')
  const reviews = []
  const applied = []
  await run(async candidate => {
    reviews.push(candidate.digest)
    if (reviews.length === 1) await edit('export const label = "revised proposal"')
    return true
  }, fresh => {
    applied.push(fresh.digest)
    done()
    return true
  })
  assert.deepEqual(events.map(event => event.type), ["stale"])
  assert.equal(reviews.length, 2)
  assert.equal(new Set([initial.digest, ...reviews]).size, 3)
  assert.deepEqual(applied, [reviews[1]])
})

test("declining a valid edit leaves the approved digest active", async t => {
  const { edit, initial, events, run } = await editing(t)
  await edit('export const label = "declined"')
  await run(candidate => {
    assert.notEqual(candidate.digest, initial.digest)
    return false
  })
  assert.deepEqual(events.map(({ type, digest }) => [type, digest]), [["retained", initial.digest]])
})

test("a syntax error keeps the running build and never asks for approval", async t => {
  const { edit, events, run } = await editing(t)
  await edit("export const label =")
  await run(() => assert.fail("Broken code cannot be approved"))
  assert.deepEqual(events.map(event => event.type), ["invalid"])
})

test("loss of membership after the initial check rolls back both handoff storage and the export blob", async t => {
  const { open, cleanup } = await fixture(t)
  const { root, database, localAccount } = await open()
  const release = await build(handoff)
  const directory = join(root, "approved")
  await publish(release, release.digest, directory)
  const checks = []
  let revoked = false
  const worker = await localServices({
    directory, digest: release.digest, database, localAccount, inference: true, speech: false,
  }, {
    verify() { checks.push("verify") },
    confirm() {
      checks.push("confirm")
      if (revoked) throw new Error("Membership changed")
    },
    current() { checks.push("current") },
  }, join(root, "home"))
  cleanup.defer(worker.close)
  const client = connect(worker.binding.origin, worker.binding.token)
  cleanup.defer(client.close)
  const { operations } = await client.discover()
  const api = Object.fromEntries(operations.map(row => [row.export, row.action]))
  assert.deepEqual(checks.splice(0), ["confirm"])
  const member = account.userId
  const id = "shift"
  const text = "Reconcile the register"
  const save = () => client.call(api.saveHandoff, { id, text, revision: 0 }, { request: "save-shift" })
  revoked = true
  await assert.rejects(save(), { status: 403, code: "operation_denied" })
  assert.deepEqual(checks.splice(0), ["verify", "confirm"])
  const db = new DatabaseSync(database, { readOnly: true })
  cleanup.defer(() => db.close())
  const audit = () => db.prepare("SELECT status FROM audit WHERE operation=? AND request=? ORDER BY rowid")
    .all(api.saveHandoff, "save-shift").map(row => row.status)
  const revisions = () => db.prepare("SELECT revision FROM resources WHERE key=?").all(id).map(row => row.revision)
  assert.deepEqual(audit(), ["started", "operation_denied"])
  assert.deepEqual(revisions(), [])
  assert.equal(db.prepare("SELECT count(*) AS count FROM results WHERE request=?").get("save-shift").count, 0)
  revoked = false
  assert.deepEqual(await client.call(api.readHandoff, { id }), { text: "", revision: 0, member })
  assert.deepEqual(await save(), { text, revision: 1, member })
  assert.deepEqual(await client.call(api.downloadHandoff, { id }), { text, revision: 1 })
  assert.deepEqual(checks, Array(3).fill(["verify", "confirm", "current"]).flat())
  assert.deepEqual(audit(), ["started", "operation_denied", "succeeded"])
  assert.deepEqual(revisions(), [1, 1])
})

test("a launch rollback cannot restore withdrawn tools or add newly requested ones to the old installation", () => {
  const metadata = (tools, hidden) => ({
    services: [{ id: "ledger", functions: [
      ...tools.map(name => ({ name, tool: true })), { name: hidden, tool: false },
    ] }],
  })
  const oldRelease = metadata(["summary", "lookup"], "list")
  const approved = metadata(["summary", "list"], "lookup")
  const previous = approvedTools(oldRelease, ["ledger.summary", "ledger.lookup"])
  const remaining = approvedTools(approved, previous)
  assert.deepEqual(approvedTools(oldRelease, remaining), ["ledger.summary"])
  assert.deepEqual(approvedTools(approved, []), [])
})
