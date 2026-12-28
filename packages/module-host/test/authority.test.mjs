import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createHost, operation, z } from "../index.mjs"

const read = "notes.read@1"
const edit = "notes.save@1"
const wake = "notes.wake@1"
const base = { defaults: [read], reviewers: ["reviewer"], permitted: [read, edit, wake] }
const denied = code => error => error.code === code
function setup(t) {
  const root = mkdtempSync(join(tmpdir(), "module-host-"))
  let now = Date.UTC(2026, 11, 28, 15, 59)
  const start = () => {
    const host = createHost({ filename: join(root, "test.db"), clock: () => now })
    host.register({ id: "notes", operations: [
      operation(read, "Read my notes", z.strictObject({}), ctx => ctx.list("notes")),
      operation(edit, "Save", z.strictObject({ text: z.string() }), (ctx, data) => {
        ctx.put("notes", "only", 0, data)
        return { saved: true }
      }, { effect: "write" }),
      operation(wake, "Wake", z.strictObject({}), ctx => ctx.invoke("alarm", {}), { effect: "provider" }),
    ] })
    return host
  }
  let host = start()
  t.after(() => { host.close(); rmSync(root, { recursive: true, force: true }) })
  host.configure("tenant", base)
  for (const actor of ["writer", "reviewer"]) {
    host.account("tenant", actor, { member: actor, kind: "person", allowed: base.permitted })
  }
  host.install("tenant", "app", { allowed: base.permitted })
  const issue = (actor, app = "app", actions = [read, edit, wake]) => host.issue({ org: "tenant", actor, app, actions })
  return {
    host, issue, actor: issue("writer"), reviewer: issue("reviewer"),
    advance: amount => { now += amount },
    restart() { host.close(); host = start(); return host },
  }
}

test("41 — creation defaults, independent review, enforced limits and retirement are distinct", async t => {
  const { host, actor, reviewer, issue } = setup(t)
  const proposal = host.propose(actor, "editor")
  assert.deepEqual(proposal.allowed, [read])
  assert.throws(() => issue("writer", "editor", [read]), denied("revoked"))
  assert.throws(() => host.review(actor, "editor", proposal.revision, true), denied("independent_review"))
  assert.throws(() => host.review(reviewer, "editor", 0, true), denied("review_changed"))
  host.review(reviewer, "editor", proposal.revision, true)
  const grant = issue("writer", "editor", [read])
  assert.throws(() => issue("writer", "editor", [edit]), denied("excess_authority"))
  host.configure("tenant", { ...base, defaults: [edit] })
  assert.deepEqual(await host.invoke(grant, read, {}), [])
  host.configure("tenant", { ...base, permitted: [edit] })
  await assert.rejects(host.invoke(grant, read, {}), denied("missing_permission"))
  host.configure("tenant", base)
  host.install("tenant", "editor", { active: false, allowed: [read] })
  await assert.rejects(host.invoke(grant, read, {}), denied("revoked"))
  host.install("tenant", "editor", { allowed: [read] })
  await assert.rejects(host.invoke(grant, read, {}), denied("grant_retired"))
  assert.deepEqual(await host.invoke(issue("writer", "editor", [read]), read, {}), [])
})

test("40 — opening a view before the end of the shift does not authorize later use or a delayed wake", async t => {
  const { host, actor, advance } = setup(t)
  host.configure("tenant", { ...base, hours: { from: 9, until: 16 } })
  let calls = 0
  host.bind("tenant", "notes", "alarm", () => ++calls)
  assert.deepEqual(await host.invoke(actor, read, {}), [])
  assert.equal(await host.invoke(actor, wake, {}), 1)
  advance(60_000)
  await assert.rejects(host.invoke(actor, read, {}), denied("outside_hours"))
  await assert.rejects(host.invoke(actor, wake, {}), denied("outside_hours"))
  assert.equal(calls, 1)
})

test("47 — a private audit destination receives one stable ID after a lost acknowledgement and a restart", async t => {
  const f = setup(t)
  await f.host.invoke(f.actor, edit, { text: "Private draft" }, "save1")
  const sink = new Map()
  await assert.rejects(f.host.drainAudit(async event => {
    sink.set(event.event, event)
    throw new Error("Lost acknowledgement")
  }), /Lost acknowledgement/)
  const host = f.restart()
  assert.deepEqual(await host.invoke(f.actor, edit, { text: "Private draft" }, "save1"), { saved: true })
  assert.equal(await host.drainAudit(async event => {
    assert.deepEqual(sink.get(event.event), event)
    sink.set(event.event, event)
    return event.event
  }), 1)
  assert.equal(await host.drainAudit(() => assert.fail()), 0)
  assert.equal(sink.size, 1)
  assert.equal(JSON.stringify([...sink.values()]).includes("Private draft"), false)
})

test("mandatory rule removal, hidden ingress, failed transactions and changed idempotency keys", async t => {
  const { host, actor } = setup(t)
  assert.deepEqual(host.discover(actor).operations, [])
  await assert.rejects(host.invoke(actor, read, {}, "read", true), denied("unavailable"))
  host.configure("tenant", { ...base, required: { [edit]: ["team"] } })
  await assert.rejects(host.invoke(actor, edit, { text: "Hi" }), denied("policy_denied"))
  const remove = host.policy("team", () => true)
  await host.invoke(actor, edit, { text: "Hi" }, "key")
  await assert.rejects(host.invoke(actor, edit, { text: "Oops" }, "key"), denied("request_conflict"))
  remove()
  await assert.rejects(host.invoke(actor, edit, { text: "Hi" }, "key"), denied("policy_denied"))
  assert.equal((await host.invoke(actor, read, {}))[0].value.text, "Hi")
})

test("47 — an authenticated client cannot suppress denied scope and invalid input records", async t => {
  const { host, issue, actor } = setup(t)
  const grant = issue("writer", "app", [read])
  await assert.rejects(host.invoke(grant, edit, { text: "Personal" }, "deny"), denied("missing_permission"))
  await assert.rejects(host.invoke(actor, edit, { other: "Personal" }, "bad"), denied("invalid"))
  await assert.rejects(host.invoke(actor, read, {}, "private", true), denied("unavailable"))
  await assert.rejects(host.invoke("invalid", read, {}, "anonymous"), denied("invalid_credential"))
  const copy = []
  await host.drainAudit(event => { copy.push(event); return event.event })
  assert.deepEqual(copy.map(e => e.status), ["missing_permission", "invalid", "unavailable"])
  assert.ok(copy.every(e => e.actor === "writer" && e.app === "app" && !JSON.stringify(e).includes("Personal")))
})

test("41 — a retired grant cannot return a pending result and disposing an old module twice leaves its replacement live", async t => {
  const { host, actor, issue } = setup(t)
  const started = Promise.withResolvers()
  const complete = Promise.withResolvers()
  host.bind("tenant", "notes", "alarm", () => { started.resolve(); return complete.promise })
  const pending = host.invoke(actor, wake, {})
  await started.promise
  host.install("tenant", "app", { active: false })
  host.install("tenant", "app", { allowed: base.permitted })
  complete.resolve("private")
  await assert.rejects(pending, denied("grant_retired"))
  const pack = { id: "notes", operations: [
    operation("notes.list@1", "List", z.strictObject({}), () => []),
  ] }
  const remove = host.register(pack)
  remove()
  host.register(pack)
  remove()
  host.configure("tenant", { permitted: ["notes.list@1"] })
  host.install("tenant", "app", { allowed: ["notes.list@1"] })
  host.account("tenant", "writer", { member: "writer", kind: "person", allowed: ["notes.list@1"] })
  assert.deepEqual(await host.invoke(issue("writer", "app", ["notes.list@1"]), "notes.list@1", {}), [])
})

test("nested operations retain the same grant and reject undeclared dependencies and cycles", async t => {
  const host = createHost()
  t.after(host.close)
  const run = "client.run@1", relay = "relay.send@1", who = "identity.member@1", hidden = "identity.private@1"
  const permitted = [run, relay, who, hidden]
  host.configure("tenant", { permitted })
  host.account("tenant", "editor", { member: "editor", kind: "person", allowed: permitted })
  host.install("tenant", "desk", { allowed: permitted })
  const request = z.strictObject({ action: z.string() })
  host.register({ id: "client", operations: [
    operation(run, "Run", request, (ctx, input) => ctx.call(relay, input), {
      effect: "provider", dependencies: [relay], visibility: "external", cache: false,
    }),
  ] })
  host.register({ id: "relay", operations: [
    operation(relay, "Forward", request, (ctx, { action }) => ctx.call(action, {}), {
      effect: "provider", dependencies: [who, run], cache: false,
    }),
  ] })
  host.register({ id: "identity", operations: [
    operation(who, "Member", z.strictObject({}), ctx => ctx.identity),
    operation(hidden, "Private", z.strictObject({}), () => "hidden"),
  ] })
  const issue = actions => host.issue({ org: "tenant", actor: "editor", app: "desk", actions })
  const token = issue(permitted)
  const invoke = (token, action) => host.invoke(token, run, { action }, undefined, true)
  assert.deepEqual(host.discover(token).operations.map(item => item.action), [run])
  assert.deepEqual(await invoke(token, who), host.discover(token).identity)
  await assert.rejects(invoke(issue([run, relay]), who), denied("missing_permission"))
  await assert.rejects(invoke(token, hidden), denied("undeclared_dependency"))
  await assert.rejects(invoke(token, run), denied("cyclic_call"))
  await assert.rejects(host.invoke(token, who, {}, undefined, true), denied("unavailable"))
})
