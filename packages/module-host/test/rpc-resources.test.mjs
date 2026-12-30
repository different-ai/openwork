import assert from "node:assert/strict"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { setImmediate as turn } from "node:timers/promises"
import { createHost } from "../host.mjs"
import { publish, review } from "../source/build.mjs"
import { installFunctions } from "../source/server.mjs"

// Compile the same ordinary TypeScript against two different permission sets.
const server = `
  import { blobs, identity, request, storage } from "@openwork/module-host/server"
  const turn = () => new Promise<void>(resolve => setImmediate(resolve))

  /** @tool */
  export async function read(key: string, blobKey = key) {
    const row = await storage.get(key)
    const file = await blobs.get(blobKey)
    return {
      text: typeof row?.value === "string" ? row.value : null, revision: row?.revision ?? 0,
      bytes: file ? Array.from(file.bytes) : null, media: file?.contentType ?? null, fileRevision: file?.revision ?? 0,
    }
  }

  export async function list(after = "", limit = 100) {
    const rows = await storage.list({ after, limit })
    return rows.map(row => ({ key: row.key, revision: row.revision }))
  }

  export async function snapshot(key: string, write = false) {
    if (write) {
      const value = { lines: [{ text: "original" }], pinned: true }
      await storage.put(key, value)
      value.lines[0].text = "changed"
      await blobs.put(key, new Uint8Array(1048576).fill(255))
    }
    const copy = (await storage.list())[0]?.value
    if (copy && typeof copy === "object" && !Array.isArray(copy)) copy.lines = []
    const file = await blobs.get(key)
    file?.bytes.fill(0)
    const original = await blobs.get(key)
    return {
      record: JSON.stringify((await storage.get(key))?.value), size: original?.bytes.length ?? 0,
      last: original?.bytes.at(-1) ?? 0, type: original?.contentType ?? "",
    }
  }

  /** @tool */
  export async function save(key: string, text: string, bytes: number[], expected?: number, blobKey = key) {
    const start = identity()
    const trace = request()
    const row = await storage.put(key, text, expected)
    const data = Uint8Array.from(bytes)
    const file = await blobs.put(blobKey, data, {
      contentType: "audio/webm", ...(expected === undefined ? {} : { expectedRevision: expected }),
    })
    data.fill(0)
    await turn()
    return {
      start, end: identity(), requestId: request().requestId,
      active: !trace.signal.aborted && trace.deadline === request().deadline && trace.requestId === request().requestId,
      row, file, pending: await list(), value: await read(key, blobKey),
    }
  }

  export async function probe(resource: "identity" | "storage" | "blobs") {
    if (resource === "identity") identity()
    if (resource === "storage") await storage.put("key", "text")
    if (resource === "blobs") await blobs.put("key", new Uint8Array(1))
  }

  export async function fail(key: string, mode: string) {
    await storage.put(key, "uncommitted", 0)
    if (mode === "duplicate") await storage.put(key, "again")
    if (mode === "json") await storage.put("bad", NaN)
    await blobs.put(key, new Uint8Array(mode === "size" ? 1048577 : 1), {
      contentType: mode === "mime" ? "bad type" : "audio/webm",
    })
    if (mode === "throw") throw new Error("abandon")
    return NaN
  }

  const waiting = new Set<string>()
  export async function staged(key: string) { return waiting.has(key) }
  export async function hold(key: string) {
    await storage.put(key, "pending")
    await blobs.put(key, new Uint8Array([1]))
    waiting.add(key)
    await new Promise<void>(resolve => request().signal.addEventListener("abort", () => resolve(), { once: true }))
    waiting.delete(key)
  }

  let late: Promise<boolean[]> = Promise.resolve([])
  export async function detach(key: string) {
    const signal = request().signal
    late = turn().then(async () => {
      const attempts = await Promise.allSettled([
        storage.put(key, "late"), blobs.put(key, new Uint8Array([1])), storage.get(key), blobs.get(key),
      ])
      return [signal.aborted, ...attempts.map(result => result.status === "rejected")]
    })
  }
  export async function detached() { return late }
`

const org = "team"
const permissions = ["storage.read", "storage.write", "blobs.read", "blobs.write", "identity.read"]
const readOnly = ["storage.read", "blobs.read"]
let root, folder, digest, actions

before(async () => {
  root = await mkdtemp(join(tmpdir(), "rpc-resources-"))
  folder = join(root, "release")
  const deployment = join(root, "deployment.json")
  const apps = ["office", "field"].map(id => ({ id, name: id, version: "1.0.0", modules: [] }))
  await writeFile(deployment, JSON.stringify({ organizationId: org, apps, services: ["notes", "reader"] }))
  for (const [name, allowed] of [["notes", permissions], ["reader", readOnly]]) {
    await mkdir(join(root, name))
    await writeFile(join(root, name, "openwork.json"), JSON.stringify({ name, server: "server.ts", permissions: allowed }))
    await writeFile(join(root, name, "server.ts"), server)
  }
  const release = await review(deployment)
  digest = release.digest
  await publish(release, digest, folder)
  actions = Object.fromEntries(release.metadata.services.map(service =>
    [service.id, Object.fromEntries(service.functions.map(fn => [fn.name, fn.action]))]))
})

after(async () => { if (root) await rm(root, { recursive: true, force: true }) })

async function setup(t, { tools = [], filename, reader = false } = {}) {
  const host = createHost({ filename })
  t.after(() => host.close())
  const notes = await installFunctions(host, folder, digest, "notes", { permissions, tools })
  const allowed = [...notes.actions]
  if (reader) {
    const other = await installFunctions(host, folder, digest, "reader", { permissions: readOnly, tools: [] })
    allowed.push(...other.actions)
  }
  function register(organization) {
    host.configure(organization, { permitted: allowed })
    for (const member of ["first", "second"]) host.account(organization, member, { member, kind: "person", allowed })
    for (const app of ["office", "field"]) host.install(organization, app, { allowed })
  }
  register(org)
  const issue = options => host.issue({ org, actor: "first", app: "office", actions: allowed, ...options })
  const token = issue()
  function call(method, input, { secret = token, request, signal, module = "notes" } = {}) {
    return host.invoke(secret, actions[module][method], input, request, true, { signal })
  }
  return { host, allowed, token, issue, call, register }
}

const empty = { text: null, revision: 0, bytes: null, media: null, fileRevision: 0 }
const entry = { key: "note", text: "title", bytes: [0, 255, 42], expected: 0 }
const saved = { text: entry.text, revision: 1, bytes: entry.bytes, media: "audio/webm", fileRevision: 1 }

test("overlapping awaits keep the member, actor, app, request and both collections separate", async t => {
  const { host, allowed, issue, call, register } = await setup(t, { tools: ["read", "save"] })
  host.account(org, "worker", { member: "first", kind: "agent", allowed })
  const people = [
    ["first", "first", "office"], ["second", "second", "office"],
    ["first", "first", "field"], ["worker", "first", "office"],
  ]
  const tokens = people.map(([actor, , app]) => issue({ actor, app }))
  const outputs = await Promise.all(tokens.map((secret, i) =>
    call("save", { ...entry, text: "note-" + i, bytes: [i] }, { secret, request: "req-" + i })))
  for (const [i, [actorId, memberId, appId]] of people.entries()) {
    const who = { actorId, memberId, organizationId: org, appId, kind: actorId === "worker" ? "agent" : "person" }
    const value = { ...saved, text: "note-" + i, bytes: [i] }
    const answer = outputs[i]
    assert.deepEqual(answer.start, who)
    assert.deepEqual(answer.end, who)
    assert.equal(answer.requestId, "req-" + i)
    assert.equal(answer.active, true)
    assert.deepEqual(answer.value, value)
    assert.deepEqual(await call("read", { key: "note" }, { secret: tokens[i] }), value)
  }
  host.account(org, "worker", { member: "second", kind: "agent", allowed })
  await assert.rejects(call("read", { key: "note" }, { secret: tokens[3] }), { code: "grant_retired" })
  assert.deepEqual(await call("read", { key: "note" }, { secret: issue({ actor: "worker" }) }), empty)
  register("other")
  const foreign = issue({ org: "other" })
  assert.deepEqual(host.discover(foreign).operations, [])
  await assert.rejects(call("read", { key: "note" }, { secret: foreign }), { code: "access_denied" })
})

test("resource approval, per-module permissions, package storage and grant scopes remain independent", async t => {
  const { host, call, issue } = await setup(t, { reader: true })
  await assert.rejects(installFunctions(host, folder, digest, "notes", { permissions: readOnly, tools: [] }),
    { code: "unapproved_resource" })
  await call("save", entry)
  const secret = issue({ actions: [actions.notes.read] })
  assert.deepEqual(await call("read", { key: "note" }, { secret }), saved)
  await assert.rejects(call("save", entry, { secret }), { code: "missing_permission" })
  assert.deepEqual(await call("read", { key: "note" }, { module: "reader" }), empty)
  for (const resource of ["identity", "storage", "blobs"]) {
    await assert.rejects(call("probe", { resource }, { module: "reader" }), { code: "missing_resource" })
  }
})

test("one receipt commits both writes once across concurrent retries and SQLite reopen", async t => {
  const options = { filename: join(root, "receipts.sqlite") }
  const f = await setup(t, options)
  const once = () => f.call("save", entry, { request: "save" })
  const [first, duplicate] = await Promise.all([once(), once()])
  assert.deepEqual(duplicate, first)
  assert.deepEqual(first.value, saved)
  assert.deepEqual(first.row, { key: "note", revision: 1 })
  assert.deepEqual(first.file, first.row)
  assert.deepEqual(first.pending, [first.row])
  await assert.rejects(f.call("save", entry), { code: "conflict" })
  const next = await f.call("save", { ...entry, expected: 1, text: "changed" })
  assert.deepEqual(next.value, { ...saved, revision: 2, fileRevision: 2, text: "changed" })
  f.host.close()
  const reopened = await setup(t, options)
  const retry = { request: "save", secret: f.token }
  assert.deepEqual(await reopened.call("save", entry, retry), first)
  await assert.rejects(reopened.call("save", { ...entry, text: "other" }, retry), { code: "request_conflict" })
  assert.deepEqual(await reopened.call("read", { key: "note" }), next.value)
  reopened.host.revoke(f.token)
  await assert.rejects(reopened.call("save", entry, retry), { code: "invalid_credential" })
})

test("nested records and a full-size blob are snapshots during and after commit", async t => {
  const { call } = await setup(t)
  const expected = {
    record: JSON.stringify({ lines: [{ text: "original" }], pinned: true }),
    size: 1_048_576, last: 255, type: "application/octet-stream",
  }
  assert.deepEqual(await call("snapshot", { key: "note", write: true }), expected)
  assert.deepEqual(await call("snapshot", { key: "note" }), expected)
  await assert.rejects(call("read", { key: "../other" }), { code: "invalid" })
})

test("a blob revision race rolls back the losing transaction's earlier record write", async t => {
  const { call } = await setup(t)
  const keys = ["alpha", "beta"]
  const results = await Promise.allSettled(keys.map((key, i) => call("save", { ...entry, key, blobKey: "same", bytes: [i] })))
  const winner = results.findIndex(result => result.status === "fulfilled")
  assert.notEqual(winner, -1)
  assert.equal(results[1 - winner].reason?.code, "conflict")
  assert.deepEqual(await call("list", {}), [{ key: keys[winner], revision: 1 }])
  assert.deepEqual(await call("read", { key: keys[winner], blobKey: "same" }), { ...saved, bytes: [winner] })
  await call("save", { ...entry, key: "last" })
  assert.deepEqual(await call("list", { after: keys[winner], limit: 1 }), [{ key: "last", revision: 1 }])
  await assert.rejects(call("list", { limit: 201 }), { code: "invalid_limit" })
})

test("invalid results, handler failures and rejected writes leave neither a record nor a blob", async t => {
  const { call } = await setup(t)
  for (const [mode, error] of [
    ["duplicate", { code: "duplicate_write" }], ["json", TypeError], ["size", { code: "invalid_blob" }],
    ["mime", { code: "invalid" }], ["throw", /abandon/], ["result", { code: "invalid_result" }],
  ]) {
    await assert.rejects(call("fail", { key: "note", mode }), error)
    assert.deepEqual(await call("read", { key: "note" }), empty)
  }
  assert.deepEqual(await call("list", {}), [])
})

for (const [cause, code] of [["cancel", "cancelled"], ["revoke", "invalid_credential"], ["close", "closed"]]) {
  test("staged storage and blob writes disappear on " + cause, { timeout: 5000 }, async t => {
    const options = { filename: join(root, cause + ".sqlite") }
    const f = await setup(t, options)
    const controller = new AbortController()
    const input = { key: cause }
    const pending = assert.rejects(f.call("hold", input, { signal: controller.signal }), { code })
    await turn()
    assert.equal(await f.call("staged", input), true)
    assert.deepEqual(await f.call("read", input), empty)
    if (cause === "cancel") controller.abort()
    if (cause === "revoke") f.host.revoke(f.token)
    if (cause === "close") f.host.close()
    await pending
    f.host.close()
    const restored = await setup(t, options)
    assert.deepEqual(await restored.call("read", input), empty)
  })
}

test("a continuation escaping its completed request cannot read or stage either collection", async t => {
  const { call } = await setup(t)
  assert.equal(await call("detach", { key: "late" }), null)
  assert.deepEqual(await call("detached", {}), [true, true, true, true, true])
  assert.deepEqual(await call("read", { key: "late" }), empty)
})
