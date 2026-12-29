import { test } from "node:test"
import assert from "node:assert/strict"
import { createHost } from "../../host.mjs"
import { reviewInstallation, installBackend } from "../install.mjs"
import meetings from "../examples/meetings.json" with { type: "json" }

const scope = {
  organizationId: "demo", installationId: "office", backend: "meetings-v1",
  resources: { "storage.read": "records-v1" },
  tools: ["getMeeting"], delegate: { memberId: "alex", actorId: "assistant" },
}
const plan = reviewInstallation(meetings, scope)
const [search, get] = plan.actions
const input = { id: "m1" }
const row = { id: "m1", title: "Planning", notes: "Private notes." }
const denied = { code: "access_denied" }
function fixture(t) {
  const host = createHost()
  t.after(() => host.close())
  const state = { calls: [], enabled: true, permitted: true, resource: true, descriptor: meetings }
  const service = {
    async describe() { return state.descriptor },
    async invoke(call, { signal }) {
      state.calls.push(call)
      if (state.dispatch) return state.dispatch(call, signal)
      return call.name === "getMeeting" ? row : []
    },
  }
  const operator = {
    backends: { "meetings-v1": service },
    resources: { "records-v1": ({ actor, permission }) => permission === "storage.read" &&
      actor.memberId === "alex" && state.resource },
    enabled: actor => actor.organizationId === "demo" && state.enabled,
    authorize: ({ input, actor }) => state.permitted && actor.memberId === "alex" && input.id !== "off-limits",
  }
  return { host, state, service, operator }
}
function credentials(host, installed = plan, org = "demo", app = "office", agent = "assistant", member = "alex") {
  const allowed = installed.actions
  host.configure(org, { permitted: allowed })
  host.install(org, app, { allowed })
  host.account(org, member, { kind: "person", member, allowed })
  host.account(org, agent, { kind: "agent", member, allowed })
  return {
    person: host.issue({ org, actor: member, app, actions: allowed }),
    // Even an overly broad credential cannot turn a person-only call into a tool.
    agent: host.issue({ org, actor: agent, app, actions: allowed }),
  }
}
async function setup(t) {
  const f = fixture(t)
  const installed = await installBackend(f.host, plan, plan.digest, f.operator)
  return { ...f, installed, ...credentials(f.host, installed) }
}

test("installation approval pins the release, tenant, app, backend, resources, tool set and delegate", async t => {
  const { host, operator } = fixture(t)
  assert.deepEqual(plan.grants, [{ source: "meetings", export: "getMeeting", action: get }])
  assert.deepEqual(plan.agentActions, [get])
  assert.notEqual(plan.descriptorDigest, plan.digest)
  const none = reviewInstallation(meetings, {
    organizationId: "demo", installationId: "office", backend: "meetings-v1", resources: scope.resources,
  })
  assert.deepEqual(none.agentActions, [])
  assert.deepEqual(none.grants, [])
  const changed = [
    { descriptor: { ...meetings, revision: "2" } },
    ...[{ organizationId: "next" }, { installationId: "field" }, { backend: "other" },
      { tools: ["searchMeetings"] }, { resources: { "storage.read": "other" } },
      { delegate: { actorId: "other", memberId: "alex" } }].map(edit => ({ policy: { ...scope, ...edit } })),
  ]
  for (const patch of changed) {
    await assert.rejects(installBackend(host, { ...plan, ...patch }, plan.digest, operator), { code: "review_changed" })
  }
  await assert.rejects(installBackend(host, plan, plan.descriptorDigest, operator), { code: "review_changed" })
  for (const patch of [{ enabled: null }, { authorize: null }, { resources: {} }, { backends: {} },
    { backends: Object.create(operator.backends) }, { backends: { "meetings-v1": { describe() {} } } }]) {
    await assert.rejects(installBackend(host, plan, plan.digest, { ...operator, ...patch }),
      e => ["policy_missing", "binding_missing"].includes(e.code))
  }
  const { agent } = credentials(host)
  assert.deepEqual(host.discover(agent).operations, [])
  await assert.rejects(host.invoke(agent, get, input), { code: "unavailable" })
})

test("review rejects extra bindings, undeclared tools, write-capable tools and implicit delegation", () => {
  for (const patch of [{ resources: {} }, { resources: { ...scope.resources, "models.generate": "text" } },
    { tools: ["saveMeeting"] }, { tools: ["getMeeting", "getMeeting"] }, { tools: [] },
    { delegate: { actorId: "alex", memberId: "alex" } }]) {
    assert.throws(() => reviewInstallation(meetings, { ...scope, ...patch }))
  }
  const unmarked = structuredClone(meetings)
  unmarked.functions[1].tool = false
  assert.throws(() => reviewInstallation(unmarked, scope), { code: "unapproved_tool" })
  for (const permission of ["storage.write", "blobs.read", "models.generate"]) {
    const unsafe = structuredClone(meetings)
    unsafe.functions[1].permissions.push(permission)
    assert.throws(() => reviewInstallation(unsafe, {
      ...scope, resources: { ...scope.resources, [permission]: "second" },
    }), { code: "unapproved_tool" })
  }
})

test("only approved operations are advertised, the host supplies the actor and keeps audit data minimal", async t => {
  const { host, person, agent, state } = await setup(t)
  const visible = host.discover(person).operations
  assert.deepEqual(visible.map(o => o.action), [search, get])
  assert.deepEqual(visible.map(o => o.tool), [false, true])
  const [op] = host.discover(agent).operations
  assert.equal(op.export, "getMeeting")
  assert.deepEqual(op.schema, meetings.functions[1].input)
  assert.deepEqual(op.output, plan.descriptor.functions[1].output)
  assert.equal(op.toolDescription, meetings.functions[1].description)
  assert.deepEqual(host.discover(agent).operations, [op])
  await assert.rejects(host.invoke(agent, search, { query: "test" }), denied)
  await assert.rejects(host.invoke(agent, get, { id: "off-limits" }), denied)
  for (const value of [{ id: 2 }, { id: "m1", actor: "alex" }, { id: "m1", memberId: "alex" }, {}, []]) {
    await assert.rejects(host.invoke(agent, get, value), { code: "invalid" })
  }
  assert.equal(state.calls.length, 0)
  assert.deepEqual(await host.invoke(agent, get, input, "read-1", true), row)
  assert.deepEqual(state.calls, [{
    protocol: meetings.protocol, id: "meetings", revision: "1", name: "getMeeting", input, requestId: "read-1",
    actor: { organizationId: "demo", installationId: "office", memberId: "alex", actorId: "assistant", kind: "agent" },
    permissions: ["storage.read"],
  }])
  assert.deepEqual(await host.invoke(agent, get, input, "read-1", true), row)
  assert.equal(state.calls.length, 2)
  await assert.rejects(host.invoke(agent, get, { id: "m2" }, "read-1"), { code: "request_conflict" })
  assert.deepEqual(await host.invoke(person, get, input, "read-1"), row)
  assert.equal(state.calls.length, 3)
  assert.equal(state.calls[2].actor.actorId, "alex")
  const audit = []
  await host.drainAudit(e => { audit.push(e); return e.event })
  assert.ok(audit.some(e => e.actor === "assistant" && e.member === "alex" &&
    e.status === "succeeded" && e.request === "read-1" && e.operation === get))
  assert.ok(audit.some(e => e.status === "access_denied"))
  assert.ok(!JSON.stringify(audit).includes(row.notes))
})

test("wrong organization, app, delegate, member, kind or release scope reveals no backend", async t => {
  const { host, state, installed } = await setup(t)
  const noMarker = host.issue({ org: "demo", app: "office", actor: "alex", actions: [get] })
  host.account("demo", "webhook", { kind: "service", member: "alex", allowed: installed.actions })
  const service = host.issue({ org: "demo", app: "office", actor: "webhook", actions: installed.actions })
  for (const secret of [noMarker, service, ...Object.values(credentials(host, installed, "different")),
    ...Object.values(credentials(host, installed, "demo", "field")), credentials(host, installed, "demo", "office", "other").agent,
    ...Object.values(credentials(host, installed, "demo", "office", "second", "sam"))]) {
    assert.deepEqual(host.discover(secret).operations, [])
    await assert.rejects(host.invoke(secret, get, input), denied)
  }
  assert.equal(state.calls.length, 0)
})

test("owner cannot delegate an operation outside the owner's grant, and changes retire agent credentials", async t => {
  const { host, agent, state, installed } = await setup(t)
  const marker = installed.agentActions.at(-1)
  host.account("demo", "alex", { kind: "person", member: "alex", allowed: [marker] })
  await assert.rejects(host.invoke(agent, get, input), { code: "grant_retired" })
  const limited = host.issue({ org: "demo", actor: "assistant", app: "office", actions: installed.agentActions })
  assert.deepEqual(host.discover(limited).operations, [])
  await assert.rejects(host.invoke(limited, get, input), denied)
  host.account("demo", "alex", { kind: "person", member: "alex", allowed: [], active: false })
  await assert.rejects(host.invoke(limited, get, input), { code: "member_inactive" })
  assert.equal(state.calls.length, 0)
})

test("feature and resource revocation hide tools and deny repeated and fresh requests", async t => {
  const { host, agent, state, operator } = await setup(t)
  assert.deepEqual(await host.invoke(agent, get, input, "prior"), row)
  for (const change of [{ enabled: false }, { enabled: undefined }, { resource: false }, { resource: null }]) {
    Object.assign(state, change)
    assert.deepEqual(host.discover(agent).operations, [])
    for (const id of ["prior", "new"]) await assert.rejects(host.invoke(agent, get, input, id), denied)
    Object.assign(state, { enabled: true, resource: true })
  }
  state.permitted = false
  await assert.rejects(host.invoke(agent, get, input, "prior"), denied)
  state.permitted = true
  const original = operator.resources["records-v1"]
  delete operator.resources["records-v1"]
  await assert.rejects(host.invoke(agent, get, input), denied)
  operator.resources["records-v1"] = () => true
  await assert.rejects(host.invoke(agent, get, input), denied)
  operator.resources["records-v1"] = original
  assert.equal(host.discover(agent).operations.length, 1)
  operator.backends["meetings-v1"].invoke = () => { throw Error("replacement ran") }
  await assert.rejects(host.invoke(agent, get, input), denied)
  assert.equal(state.calls.length, 1)
})

test("an unavailable decision or promise fails closed even when a callback would eventually allow access", async t => {
  for (const failure of [() => { throw Error("private") }, async () => true, async () => { throw Error("private") }]) {
    const { host, operator, state } = fixture(t)
    operator.enabled = failure
    const installed = await installBackend(host, plan, plan.digest, operator)
    const { agent } = credentials(host, installed)
    assert.deepEqual(host.discover(agent).operations, [])
    await assert.rejects(host.invoke(agent, get, input), denied)
    assert.equal(state.calls.length, 0)
  }
})

test("a backend cannot replace an approved operation or change its descriptor in place", async t => {
  const { host, agent, operator, state, installed } = await setup(t)
  await assert.rejects(installBackend(host, plan, plan.digest, operator), { code: "ambiguous" })
  state.descriptor = { ...meetings, revision: "2" }
  await assert.rejects(host.invoke(agent, get, input), { code: "review_changed" })
  assert.deepEqual(host.discover(agent).operations, [])
  assert.equal(state.calls.length, 0)
  installed.uninstall()
  await assert.rejects(installBackend(host, plan, plan.digest, operator), { code: "review_changed" })
  const newer = reviewInstallation(state.descriptor, scope)
  const release = await installBackend(host, newer, newer.digest, operator)
  installed.uninstall()
  await assert.rejects(host.invoke(agent, get, input), denied)
  assert.deepEqual(host.discover(agent).operations, [])
  host.configure("demo", { permitted: release.actions })
  host.install("demo", "office", { allowed: release.actions })
  host.account("demo", "alex", { kind: "person", member: "alex", allowed: release.actions })
  const token = host.issue({ org: "demo", actor: "alex", app: "office", actions: release.actions })
  assert.deepEqual(await host.invoke(token, get, input), row)
  assert.equal(state.calls[0].revision, "2")
})

test("invalid backend results are redacted and never treated as a confirmed response", async t => {
  const { host, agent, state } = await setup(t)
  state.dispatch = () => ({ ...row, secret: "private-token" })
  await assert.rejects(host.invoke(agent, get, input, "invalid-1"), error =>
    error.code === "invalid_result" && error.status === 502 && !error.message.includes("private-token"))
  state.dispatch = () => null
  assert.equal(await host.invoke(agent, get, input, "invalid-1"), null)
  assert.equal(state.calls.length, 2)
})

test("recheck access after discovery and before dispatch", async t => {
  const { host, service, state, operator } = fixture(t)
  const ready = Promise.withResolvers()
  const resume = Promise.withResolvers()
  let first = true
  service.describe = async () => {
    if (first) { first = false; return meetings }
    ready.resolve()
    await resume.promise
    return meetings
  }
  const installed = await installBackend(host, plan, plan.digest, operator)
  const token = credentials(host, installed).agent
  const response = host.invoke(token, get, input)
  await ready.promise
  state.enabled = false
  resume.resolve()
  await assert.rejects(response, denied)
  assert.equal(state.calls.length, 0)
})

for (const reason of ["cancel", "revoke", "uninstall", "guard"]) {
  test("no late result after " + reason + " during remote execution", { timeout: 5000 }, async t => {
    const { host, agent, state, installed } = await setup(t)
    const started = Promise.withResolvers()
    const reply = Promise.withResolvers()
    state.dispatch = (call, signal) => { started.resolve(signal); return reply.promise }
    const controller = new AbortController()
    const response = host.invoke(agent, get, input, "in-flight", true, { signal: controller.signal })
    const signal = await started.promise
    if (reason === "cancel") controller.abort()
    if (reason === "revoke") host.revoke(agent)
    if (reason === "uninstall") installed.uninstall()
    if (reason === "guard") state.resource = false
    else assert.equal(signal.aborted, true)
    reply.resolve(row)
    const expected = { cancel: "cancelled", revoke: "invalid_credential", uninstall: "uninstalled", guard: "access_denied" }
    await assert.rejects(response, { code: expected[reason] })
    const entries = []
    await host.drainAudit(e => { entries.push(e); return e.event })
    assert.equal(entries.some(e => e.status === "succeeded"), false)
  })
}

test("the same ID never replays a private read or a malformed release", async t => {
  const { host, agent, state } = await setup(t)
  const getAgain = () => host.invoke(agent, get, input, "same")
  assert.deepEqual(await getAgain(), row)
  state.dispatch = () => null
  assert.equal(await getAgain(), null)
  state.descriptor = { ...meetings, protocol: "unknown" }
  await assert.rejects(getAgain(), { code: "invalid_descriptor" })
  state.descriptor = meetings
  assert.deepEqual(host.discover(agent).operations, [])
  await assert.rejects(getAgain(), denied)
  assert.equal(state.calls.length, 2)
})

test("teardown retires credentials even if the same plan is reactivated", async t => {
  const { host, agent, installed, operator, state } = await setup(t)
  assert.deepEqual(await host.invoke(agent, get, input), row)
  installed.uninstall()
  const second = await installBackend(host, plan, plan.digest, operator)
  assert.notEqual(second.actions.at(-1), installed.actions.at(-1))
  assert.deepEqual(host.discover(agent).operations, [])
  await assert.rejects(host.invoke(agent, get, input), denied)
  const fresh = credentials(host, second).agent
  await assert.rejects(host.invoke(agent, get, input), { code: "grant_retired" })
  assert.deepEqual(await host.invoke(fresh, get, input), row)
  assert.equal(state.calls.length, 2)
})

test("a potentially effectful dispatch cannot run twice, even on an ambiguous result", async t => {
  const { host, person, state } = await setup(t)
  const invoke = id => host.invoke(person, search, { query: "test" }, id)
  assert.deepEqual(await invoke("once"), [])
  await assert.rejects(invoke("once"), { code: "reconciliation_required" })
  state.dispatch = () => { throw new Error("unknown outcome") }
  await assert.rejects(invoke("ambiguous"))
  await assert.rejects(invoke("ambiguous"), { code: "reconciliation_required" })
  assert.equal(state.calls.length, 2)
  const unsafe = structuredClone(meetings)
  unsafe.functions[0].permissions.push("storage.write")
  assert.throws(() => reviewInstallation(unsafe, {
    ...scope, resources: { ...scope.resources, "storage.write": "writer" }, reads: ["searchMeetings"],
  }), { code: "invalid_read" })
})
