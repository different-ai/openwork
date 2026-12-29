import assert from "node:assert/strict"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { after, before, test } from "node:test"
import { createHost } from "../host.mjs"
import { publish, review } from "../source/build.mjs"
import { installFunctions } from "../source/server.mjs"

const server = `
  import { blobs, identity, models, storage } from "@openwork/module-host/server"
  let memo = ""

  export async function save(text: string) {
    memo = text
    await storage.put("note", text)
    await blobs.put("note", new Uint8Array([14, 29]))
  }

  /** @tool */
  export async function getNote() {
    const row = await storage.get("note")
    return { text: typeof row?.value === "string" ? row.value : null, identity: identity(), memo }
  }

  /** @tool */
  export async function searchNotes() {
    return (await storage.list()).map(row => typeof row.value === "string" ? row.value : "")
  }

  /** @tool */
  export async function download() {
    const file = await blobs.get("note")
    return file ? Array.from(file.bytes) : []
  }

  /** @tool */
  export async function change(target: "note" | "file" | "model") {
    if (target === "note") await save("changed")
    if (target === "file") await blobs.put("note", new Uint8Array([0]))
    if (target === "model") await models.generate("new request")
  }
`

const org = "sample"
const app = "desk"
const person = "person"
const actor = "agent"
const permissions = ["identity.read", "storage.read", "blobs.read", "storage.write", "blobs.write", "models.generate"]
const delegate = { organizationId: org, userId: person, actorId: actor, installation: app, permissions: ["identity.read", "storage.read"] }
const localAccount = { organizationId: org, userId: person, installation: app }
const tools = ["getNote", "searchNotes"]
let root, folder, digest, names, allowed, grants

before(async () => {
  root = await mkdtemp(join(tmpdir(), "approved-tool-"))
  folder = join(root, "release")
  const deployment = join(root, "deployment.json")
  await writeFile(deployment, JSON.stringify({
    organizationId: "local", apps: [{ id: "office", name: "Office", version: "1.0.0", modules: [] }], services: ["."],
  }))
  await writeFile(join(root, "openwork.json"), JSON.stringify({ name: "Notes", server: "server.ts", permissions }))
  await writeFile(join(root, "server.ts"), server)
  const result = await review(deployment)
  digest = result.digest
  await publish(result, digest, folder)
  names = Object.fromEntries(result.metadata.services[0].functions.map(fn => [fn.name, fn.action]))
  allowed = [...Object.values(names), "gateway.chat@1"]
  grants = tools.map(name => names[name])
})
after(async () => { if (root) await rm(root, { recursive: true, force: true }) })

function setup(t, filename) {
  const host = createHost({ filename })
  t.after(host.close)
  const install = options => installFunctions(host, folder, digest, "notes", { permissions, tools, localAccount, delegate, ...options })
  const register = (team, agentActions = grants) => {
    host.configure(team, { permitted: allowed })
    for (const id of [person, "coworker"]) host.account(team, id, { member: id, kind: "person", allowed })
    host.account(team, actor, { member: person, kind: "agent", allowed: agentActions })
    for (const id of [app, "field"]) host.install(team, id, { allowed })
  }
  const issue = options => host.issue({ org, app, actor, actions: grants, ...options })
  register(org)
  const user = issue({ actor: person, actions: allowed })
  const agent = issue()
  const call = (token, method, input = {}, request) => host.invoke(token, names[method], input, request, true)
  return { host, install, register, issue, user, agent, call }
}

test("the selected agent can search one person's records without acting as that person", async t => {
  const filename = join(root, "notebook.sqlite")
  const { host, user, agent, install, call } = setup(t, filename)
  const config = structuredClone(delegate)
  await install({ delegate: config })
  config.userId = "coworker"
  config.permissions.splice(0, 2, "models.generate")
  const discovery = host.discover(agent)
  assert.deepEqual(discovery.operations.map(op => op.export), tools)
  assert.ok(discovery.operations.every(op => op.tool))
  assert.equal(await call(user, "save", { text: "teal" }), null)
  const response = await call(agent, "getNote", {}, "request")
  assert.deepEqual(response, {
    text: "teal", memo: "",
    identity: { organizationId: org, appId: app, actorId: actor, memberId: person, kind: "agent" },
  })
  assert.equal((await call(user, "getNote", {}, "request")).memo, "teal")
  assert.deepEqual(await call(agent, "searchNotes"), ["teal"])
  await call(user, "save", { text: "blue" })
  assert.deepEqual(await call(agent, "getNote", {}, "request"), response)
  assert.deepEqual(await call(agent, "searchNotes"), ["blue"])
  const db = new DatabaseSync(filename, { readOnly: true })
  t.after(() => db.close())
  const logged = db.prepare("SELECT * FROM audit WHERE actor=? AND request=? AND status='succeeded'").all(actor, "request")
  assert.equal(logged.length, 1)
  const [row] = logged
  assert.deepEqual([row.org, row.actor, row.member, row.app, row.operation], [org, actor, person, app, names.getNote])
  const receipts = db.prepare("SELECT actor FROM results WHERE request=? ORDER BY actor").all("request")
  assert.deepEqual(receipts.map(r => r.actor), [actor, person])
})

test("delegated reads require the exact organization, installation, actor, role, member and operation", async t => {
  const { host, register, install, issue, call, user } = setup(t)
  await install()
  await call(user, "save", { text: "teal" })
  register("other")
  host.account(org, "otherAgent", { member: person, kind: "agent", allowed })
  for (const token of [issue({ org: "other" }), issue({ app: "field" }), issue({ actor: "otherAgent" }),
    issue({ actor: "coworker" }), issue({ actor: person, app: "field" })]) {
    assert.deepEqual(host.discover(token).operations, [])
    await assert.rejects(call(token, "getNote"), { code: "access_denied" })
  }
  const narrow = issue({ actions: [names.getNote] })
  assert.deepEqual(host.discover(narrow).operations.map(op => op.export), ["getNote"])
  await assert.rejects(call(narrow, "searchNotes"), { code: "missing_permission" })
  register(org, allowed)
  const broad = issue({ actions: allowed })
  assert.deepEqual(host.discover(broad).operations.map(op => op.export), tools)
  for (const name of ["download", "change", "save"]) await assert.rejects(call(broad, name), { code: "access_denied" })
  for (const [kind, member] of [["service", person], ["agent", "coworker"]]) {
    host.account(org, actor, { kind, member, allowed })
    const token = issue()
    assert.deepEqual(host.discover(token).operations, [])
    await assert.rejects(call(token, "getNote"), { code: "access_denied" })
  }
})

test("declared model and mutation permissions cannot flow into a delegated call, even through another local export", async t => {
  const { register, install, issue, call, user } = setup(t)
  register(org, allowed)
  const agent = issue({ actions: allowed })
  const all = [...tools, "change", "download"]
  const first = await install({ tools: all })
  await call(user, "save", { text: "teal" })
  for (const target of ["note", "file", "model"]) {
    await assert.rejects(call(agent, "change", { target }), { code: "missing_resource" })
  }
  await assert.rejects(call(agent, "download"), { code: "missing_resource" })
  assert.deepEqual(await call(user, "searchNotes"), ["teal"])
  assert.deepEqual(await call(user, "download"), [14, 29])
  first.uninstall()
  await install({ tools: all, delegate: { ...delegate, permissions: ["blobs.read"] } })
  assert.deepEqual(await call(agent, "download"), [14, 29])
  await assert.rejects(call(agent, "searchNotes"), { code: "missing_resource" })
})

test("invalid delegations fail before activation and unmarked exports cannot be selected", async t => {
  const { install } = setup(t)
  for (const invalid of [null, false, {}, { ...delegate, userId: "other" }, { ...delegate, actorId: person },
    { ...delegate, installation: "field" }, { ...delegate, organizationId: "other" }, { ...delegate, extra: true },
    ...["storage.write", "blobs.write", "models.generate", "system.admin"].map(key => ({ ...delegate, permissions: [key] }))]) {
    await assert.rejects(install({ delegate: invalid }), { code: "invalid_delegation" })
  }
  await assert.rejects(install({ tools: ["save"] }), { code: "unapproved_tool" })
  await assert.rejects(install({ localAccount: undefined }), { code: "invalid_delegation" })
})

test("narrowing or removing delegation after a restart cannot replay a private receipt, person retries still work", async t => {
  const db = join(root, "restart.sqlite")
  const first = setup(t, db)
  await first.install()
  const save = { text: "teal" }
  await first.call(first.user, "save", save, "save")
  assert.deepEqual(await first.call(first.agent, "searchNotes", {}, "old"), ["teal"])
  first.host.close()
  const { install, agent, user, call, host } = setup(t, db)
  const changed = await install({ delegate: { ...delegate, permissions: ["identity.read"] } })
  await assert.rejects(call(agent, "searchNotes", {}, "old"), { code: "request_conflict" })
  await assert.rejects(call(agent, "searchNotes"), { code: "missing_resource" })
  assert.equal(await call(user, "save", save, "save"), null)
  changed.uninstall()
  await install({ delegate: undefined })
  assert.deepEqual(host.discover(agent).operations, [])
  await assert.rejects(call(agent, "searchNotes", {}, "old"), { code: "access_denied" })
  assert.equal(await call(user, "save", save, "save"), null)
})

test("a fresh agent credential cannot regain an action removed from the member", async t => {
  const { host, install, agent, call, issue } = setup(t)
  await install()
  await call(agent, "searchNotes", {}, "old")
  host.account(org, person, { kind: "person", member: person, allowed: [names.getNote] })
  await assert.rejects(call(agent, "searchNotes", {}, "old"), { code: "grant_retired" })
  const fresh = issue()
  assert.deepEqual(host.discover(fresh).operations.map(op => op.export), ["getNote"])
  await assert.rejects(call(fresh, "searchNotes"), { code: "access_denied" })
  host.revoke(fresh)
  assert.throws(() => host.discover(fresh), { code: "invalid_credential" })
})

test("switching an independent installation between delegated and private agent storage cannot mix receipts", async t => {
  const { host, install, register, issue, call } = setup(t)
  register("local")
  const token = issue({ org: "local" })
  const owner = issue({ org: "local", actor: person, actions: allowed })
  const coworker = issue({ org: "local", actor: "coworker", actions: allowed })
  const field = issue({ org: "local", app: "field", actor: person, actions: allowed })
  const selected = [...tools]
  const pending = install({ tools: selected, localAccount: undefined, delegate: { ...delegate, organizationId: "local" } })
  selected.length = 0
  const delegated = await pending
  assert.deepEqual(host.discover(token).operations.map(op => op.export), tools)
  await call(owner, "save", { text: "teal" })
  await call(coworker, "save", { text: "other member" })
  await call(field, "save", { text: "other installation" })
  assert.deepEqual(await call(token, "searchNotes", {}, "read"), ["teal"])
  delegated.uninstall()
  await install({ localAccount: undefined, delegate: undefined })
  await assert.rejects(call(token, "searchNotes", {}, "read"), { code: "request_conflict" })
  assert.deepEqual(await call(token, "searchNotes"), [])
})

test("revocation during the commit check denies the result and leaves no completed receipt", async t => {
  const { host, install, agent, issue, call } = setup(t)
  let checks = 0
  await install({ beforeCommit() { if (++checks === 1) host.revoke(agent) } })
  await assert.rejects(call(agent, "searchNotes", {}, "blocked"), { code: "invalid_credential" })
  assert.deepEqual(await call(issue(), "searchNotes", {}, "blocked"), [])
  assert.equal(checks, 2)
})
