import { test } from "node:test"
import assert from "node:assert/strict"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises"
import { createHost } from "../host.mjs"
import { publish, review } from "../source/build.mjs"
import { installFunctions } from "../source/server.mjs"

const org = "local"
const app = "office"
const member = "seller"

async function prepare(t) {
  const directory = await mkdtemp(join(tmpdir(), "functions-only-"))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const file = join(directory, "spec.json")
  const server = join(directory, "server.ts")
  await writeFile(file, JSON.stringify({
    organizationId: org, apps: [{ id: app, name: "Office", version: "1.0.0", modules: [] }], services: ["."],
  }))
  await writeFile(join(directory, "openwork.json"), JSON.stringify({ name: "Tools", server: "server.ts" }))
  const compile = async label => {
    await writeFile(server, `
      import {request} from "@openwork/module-host/server"
      const label: string = "` + label + `"
      function privateHelper(note: string) { return note.trim().length }
      export async function count(note: string) { return {size: privateHelper(note), request: request().requestId} }
      /** @tool */
      export async function report(note: string) { return {label, size: (await count(note)).size} }
      export async function archive() {}
    `)
    const result = await review(file)
    const output = join(directory, label)
    assert.ok(!result.client.includes("privateHelper") && !result.client.includes(label))
    await publish(result, result.digest, output)
    return (host, options) => installFunctions(host, output, result.digest, "tools", options)
  }
  return compile
}

function setup(t, actions) {
  const host = createHost()
  t.after(host.close)
  host.configure(org, { permitted: actions })
  host.install(org, app, { allowed: actions })
  const account = (actor, kind) => {
    host.account(org, actor, { member, kind, allowed: actions })
    return host.issue({ org, actor, app, actions })
  }
  return { host, person: account(member, "person"), agent: account("robot", "agent"), hook: account("web", "hook") }
}

const count = "rpc-tools.count@1", report = "rpc-tools.report@1", archive = "rpc-tools.archive@1"
const actions = [count, report, archive]

test("named server-only exports require two explicit choices for tool use and still need a grant", async t => {
  const build = await prepare(t)
  const install = await build("internal-label")
  const { host, person, agent, hook } = setup(t, actions)
  await assert.rejects(install(host, { tools: ["count"] }), { code: "unapproved_tool" })
  const first = await install(host)
  assert.deepEqual(host.discover(agent).operations, [])
  await assert.rejects(host.invoke(agent, report, { note: "sample" }), { code: "access_denied" })
  first.uninstall()
  const current = await install(host, { tools: ["report"] })
  const ops = host.discover(agent).operations
  assert.equal(ops.length, 1)
  assert.equal(ops[0].action, report)
  assert.equal(ops[0].export, "report")
  assert.equal(ops[0].tool, true)
  assert.equal(ops[0].requiresRequest, true)
  assert.equal(ops[0].schema.additionalProperties, false)
  assert.equal(ops[0].schema.properties.note.type, "string")
  assert.equal(ops[0].output.additionalProperties, false)
  assert.equal(ops[0].output.properties.size.type, "number")
  assert.deepEqual(host.discover(hook).operations, [])
  const direct = host.discover(person)
  assert.equal(direct.operations.length, 3)
  assert.equal(direct.operations.find(op => op.action === archive).output.type, "null")
  assert.equal(await host.invoke(person, archive, {}), null)
  assert.deepEqual(await host.invoke(person, count, { note: " 123 " }, "specified"), { size: 3, request: "specified" })
  assert.deepEqual(await host.invoke(agent, report, { note: " a " }), { label: "internal-label", size: 1 })
  await assert.rejects(host.invoke(agent, count, { note: "x" }, "manual"), { code: "access_denied" })
  await assert.rejects(host.invoke(hook, report, { note: "x" }), { code: "access_denied" })
  await assert.rejects(host.invoke(person, report, { note: "x", extra: 1 }), { code: "invalid" })
  const reduced = host.issue({ org, actor: "robot", app, actions: [archive] })
  await assert.rejects(host.invoke(reduced, report, { note: "x" }), { code: "missing_permission" })
  assert.deepEqual(host.discover(reduced).operations, [])
  const events = []
  await host.drainAudit(row => { events.push(row); return row.event })
  assert.ok(events.some(row => row.actor === "robot" && row.operation === report && row.status === "succeeded"))
  assert.ok(events.some(row => row.actor === "robot" && row.operation === count && row.status === "access_denied"))
  assert.equal(events.filter(row => row.operation === count && row.status === "succeeded").length, 1)
  assert.ok(!JSON.stringify(events).includes("internal-label"))
  current.uninstall()
  assert.deepEqual(host.discover(person).operations, [])
})

test("replay rechecks operator policy and never returns a receipt for a changed release", async t => {
  const build = await prepare(t)
  const { host, person } = setup(t, actions)
  let open = true
  const first = await (await build("first-label"))(host, { authorize: ({ name, identity }) =>
    open && name === "report" && identity.actor === member })
  const submit = id => host.invoke(person, report, { note: "private" }, id)
  assert.equal((await submit("stable")).label, "first-label")
  open = false
  await assert.rejects(submit("stable"), { code: "access_denied" })
  open = true
  assert.equal((await submit("stable")).label, "first-label")
  first.uninstall()
  await (await build("second-label"))(host)
  await assert.rejects(submit("stable"), { code: "request_conflict" })
  assert.equal((await submit("new")).label, "second-label")
})

test("a typed release initializes only the chosen service, with fresh state per installation", async t => {
  const folder = await mkdtemp(join(tmpdir(), "module-factory-"))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const services = ["private", "unknown", "legacy"]
  for (const name of services) {
    await mkdir(join(folder, name))
    await writeFile(join(folder, name, "openwork.json"), JSON.stringify({ name, server: "index.ts" }))
    await writeFile(join(folder, name, "index.ts"), name === "private"
      ? "let counter = 0; export async function increment() { return ++counter }"
      : name === "legacy" ? "throw new Error('legacy initializer'); export default { save() {} }"
        : "throw new Error('unknown initializer'); export async function other() {}")
  }
  const file = join(folder, "deployment.json")
  await writeFile(file, JSON.stringify({
    organizationId: org, apps: [{ id: app, name: "Office", version: "1.0.0", modules: [] }], services,
  }))
  const result = await review(file)
  const release = join(folder, "published")
  await publish(result, result.digest, release)
  for (let i = 0; i < 2; i++) {
    const key = "rpc-private.increment@1"
    const { host, person } = setup(t, [key])
    await installFunctions(host, release, result.digest, "private")
    assert.equal(await host.invoke(person, key, {}), 1)
    assert.equal(await host.invoke(person, key, {}), 2)
  }
})

test("a detached dependency cannot commit a successful parent receipt or staged record", async t => {
  const folder = await mkdtemp(join(tmpdir(), "pending-typed-"))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const permissions = ["storage.read", "storage.write", "models.generate"]
  await writeFile(join(folder, "openwork.json"), JSON.stringify({ name: "Delayed", server: "index.ts", permissions }))
  await writeFile(join(folder, "index.ts"), `
    import {storage,models} from "@openwork/module-host/server"
    export async function start() { await storage.put("pending",true); void models.generate("First pass"); return true }
    export async function saved() { return !!await storage.get("pending") }
  `)
  const file = join(folder, "deployment.json")
  await writeFile(file, JSON.stringify({
    organizationId: org, apps: [{ id: app, name: "Office", version: "1.0.0", modules: [] }], services: ["."],
  }))
  const result = await review(file)
  const release = join(folder, "published")
  await publish(result, result.digest, release)
  const start = "rpc-delayed.start@1", saved = "rpc-delayed.saved@1"
  const { host, person } = setup(t, [start, saved, "gateway.chat@1"])
  const { operation, z } = await import("../index.mjs")
  host.register({ id: "gateway", operations: [
    operation("gateway.chat@1", "Generate", z.strictObject({ text: z.string() }),
      async ctx => new Promise((_resolve, reject) => ctx.signal.addEventListener("abort", () => reject(ctx.signal.reason))),
      { effect: "provider" }),
  ] })
  await installFunctions(host, release, result.digest, "delayed", { permissions })
  await assert.rejects(host.invoke(person, start, {}, "pending"), { code: "pending_call" })
  assert.equal(await host.invoke(person, saved, {}), false)
})
