import { test, before, after } from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createHost } from "../../../../packages/module-host/index.mjs"
import { review, publish } from "../../../../packages/module-host/source/build.mjs"
import { installFunctions } from "../../../../packages/module-host/source/server.mjs"
import { gateway } from "../../workbench/gateway.mjs"
import { functions } from "./setup.mjs"
import { demoModel } from "../adapters/demo-model.mjs"

let root, directory, bundle
const org = "local", app = "workspace", member = "seller"
const service = "handoff"
const id = "current"
const text = "First stop on Tuesday. Bring the files."
const usage = "gateway.usage@1", model = "gateway.chat@1"

before(async () => {
  root = await mkdtemp(join(tmpdir(), "reviewed-handoff-"))
  directory = join(root, "release")
  bundle = await review(functions)
  await publish(bundle, bundle.digest, directory)
})
after(() => rm(root, { recursive: true, force: true }))

async function sample(t, adapter = demoModel, permit) {
  const host = createHost()
  t.after(host.close)
  const unbind = host.register(gateway)
  const seen = []
  host.bind(org, "gateway", "private", (payload, ctx) => {
    seen.push({ ...payload, ctx })
    return adapter(payload, ctx)
  })
  const source = bundle.metadata.services.find(item => item.id === service)
  const pack = await installFunctions(host, directory, bundle.digest, service, {
    permissions: source.permissions, tools: ["countWords"],
  })
  const byName = Object.fromEntries(source.functions.map(fn => [fn.name, fn.action]))
  const allowed = [...pack.actions, ...pack.dependencies, usage]
  const routes = [{ name: "private", access: "private", purpose: ["chat"], cents: 1 }]
  if (permit) host.policy("inference", permit)
  host.configure(org, { permitted: allowed, required: permit ? { [model]: ["inference"] } : {}, rules: {
    gateway: { cap: 1, preferEconomyAt: 1, privateOnly: true, routes },
  } })
  host.install(org, app, { allowed })
  host.account(org, member, { kind: "person", member, allowed })
  const issue = actions => host.issue({ org, actor: member, app, actions })
  const full = issue(allowed)
  const call = (name, input, request, signal) => host.invoke(full, byName[name], input, request, true, { signal })
  const saved = await call("saveHandoff", { id, text, revision: 0 }, "save")
  assert.deepEqual(saved, { text, revision: 1, member })
  return { host, unbind, byName, seen, call, issue, meter: () => host.invoke(full, usage, {}) }
}

test("the client uses generated calls, the gateway reserves once and the blob matches the saved record", async t => {
  const { host, byName, call, seen, meter, issue } = await sample(t)
  const info = bundle.metadata.clients.find(item => item.id === service)
  assert.deepEqual(info.permissions, Object.values(byName))
  assert.ok(!bundle.client.includes("Unknown saved handoff format"))
  assert.ok(!bundle.client.includes("gateway.chat@1"))
  assert.deepEqual(await call("downloadHandoff", { id }), { text, revision: 1 })
  const request = () => call("summarize", { id }, "one")
  const values = await Promise.all([request(), request(), request()])
  for (const value of values) assert.deepEqual(value, { summary: "First stop on Tuesday", revision: 1, cents: 1 })
  assert.deepEqual(await request(), values[0])
  assert.equal(seen.length, 1)
  assert.equal(seen[0].ctx.org, org)
  assert.equal(seen[0].ctx.member, member)
  assert.equal(seen[0].ctx.app, app)
  assert.equal(seen[0].ctx.action, model)
  assert.equal(seen[0].payload.text, text)
  await assert.rejects(call("summarize", { id }, "two"), { code: "budget" })
  assert.deepEqual((await meter()).charges.map(item => [item.status, item.cents]), [["settled", 1]])
  const restricted = issue([byName.summarize, byName.readHandoff])
  assert.equal((await host.invoke(restricted, byName.readHandoff, { id })).text, text)
  await assert.rejects(host.invoke(restricted, byName.summarize, { id }, "three"), { code: "missing_permission" })
  await assert.rejects(host.invoke(restricted, byName.summarize, { id }, "one"), { code: "missing_permission" })
  assert.equal(seen.length, 1)
  const events = []
  await host.drainAudit(row => { events.push(row); return row.event })
  assert.ok(!JSON.stringify(events).includes(text))
  assert.equal(events.filter(row => row.operation === model && row.status === "succeeded").length, 1)
  assert.equal(events.filter(row => row.operation === byName.readHandoff && row.status === "succeeded").length, 1)
})

test("an exact single-action agent grant can count words without access to inference or the other functions", async t => {
  const { host, unbind, byName, seen } = await sample(t)
  const actor = "assistant"
  const actions = [byName.countWords]
  host.account(org, actor, { kind: "agent", member, allowed: actions })
  const exact = { action: byName.countWords, input: { text }, request: "count" }
  const token = host.issue({ org, actor, app, actions, exact })
  unbind()
  assert.deepEqual(host.discover(token).operations.map(op => op.export), ["countWords"])
  assert.deepEqual(await host.invoke(token, exact.action, exact.input, exact.request, true), { words: 7 })
  await assert.rejects(host.invoke(token, exact.action, { text: "changed" }, "count"), { code: "wrong_delegation" })
  await assert.rejects(host.invoke(token, model, { text }), { code: "missing_permission" })
  assert.equal(seen.length, 0)
})

test("a malformed chat receipt cannot settle budget or trigger a second dispatch on retry", async t => {
  const { call, seen, meter } = await sample(t, ({ operation }) => ({ operation, result: [0, 1], cents: 1 }))
  await assert.rejects(call("summarize", { id }, "malformed"), { code: "invalid_receipt" })
  assert.deepEqual((await meter()).charges.map(item => item.status), ["pending"])
  assert.equal((await meter()).spent, 0)
  assert.equal((await meter()).reserved, 1)
  await assert.rejects(call("summarize", { id }, "malformed"), { code: "reconciliation_required" })
  assert.equal(seen.length, 1)
})

test("aborting the browser request cancels the model binding and keeps an uncertain reservation", async t => {
  const started = Promise.withResolvers()
  const { call, meter } = await sample(t, (_payload, ctx) => {
    started.resolve(ctx.signal)
    return new Promise((_resolve, reject) => ctx.signal.addEventListener("abort", () => reject(ctx.signal.reason)))
  })
  const life = new AbortController()
  const result = call("summarize", { id }, "cancel", life.signal)
  const signal = await started.promise
  life.abort()
  await assert.rejects(result, { code: "cancelled" })
  assert.ok(signal.aborted)
  assert.equal((await meter()).reserved, 1)
  await assert.rejects(call("summarize", { id }, "cancel"), { code: "reconciliation_required" })
})

test("the gateway's input policy runs again before replay without dispatching or charging twice", async t => {
  let open = true
  const { call, seen, meter } = await sample(t, demoModel, scope =>
    open && scope.actor.member === member && scope.input.text === text && scope.action === model)
  const summarize = () => call("summarize", { id }, "stable")
  const original = await summarize()
  open = false
  await assert.rejects(summarize(), { code: "policy_denied" })
  open = true
  assert.deepEqual(await summarize(), original)
  assert.equal(seen.length, 1)
  assert.equal((await meter()).spent, 1)
})

test("a stale draft revision is rejected before sending a newer handoff to a model", async t => {
  const { call, seen, meter } = await sample(t)
  await call("saveHandoff", { id, revision: 1, text: "Edited on another tablet." })
  await assert.rejects(call("summarize", { id, expectedRevision: 1 }), /handoff changed/)
  assert.equal(seen.length, 0)
  assert.equal((await meter()).reserved, 0)
})
