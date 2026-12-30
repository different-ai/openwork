import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { createHost, fingerprint, operation, z } from "../index.mjs"
import { gateway } from "../../../examples/modules/workbench/gateway.mjs"

const org = "tenant", actor = "helper", app = "desk"
const chat = "gateway.chat@1", usage = "gateway.usage@1"
const permitted = [chat, usage]
const route = { name: "private", access: "private", cents: 10, purpose: ["chat"] }
const settings = { permitted, rules: { gateway: { privateOnly: true, cap: 100, preferEconomyAt: 100, routes: [route] } } }
const input = { text: "Local example" }
const result = ({ operation }) => ({ operation, result: "Delivered", cents: 7 })

function setup(t, options = {}) {
  const folder = mkdtempSync(join(tmpdir(), "module-provider-"))
  const filename = join(folder, "host.sqlite")
  let now = Date.UTC(2026, 11, 28, 14)
  const open = () => createHost({ ...options, filename, clock: () => now })
  let host = open()
  let remove = host.register(gateway)
  const register = tenant => {
    host.configure(tenant, settings)
    for (const member of ["owner", "another"]) {
      host.account(tenant, member, { member, kind: "person", allowed: permitted })
    }
    host.account(tenant, actor, { member: "owner", kind: "agent", allowed: permitted })
    host.install(tenant, app, { allowed: permitted })
  }
  register(org)
  const issue = (extra = {}) => host.issue({ org, app, actor, actions: permitted, ...extra })
  const grant = issue()
  t.after(() => { host.close(); rmSync(folder, { recursive: true, force: true }) })
  return {
    get host() { return host }, filename, folder, issue, grant, register, open,
    get now() { return now }, advance(ms) { now += ms },
    reopen() { host.close(); host = open(); remove = host.register(gateway) },
    remove() { remove() },
    bind(handler, options) { return host.bind(org, "gateway", route.name, handler, options) },
    invoke(token = grant, request = "note", signal) { return host.invoke(token, chat, input, request, false, { signal }) },
    async ledger() {
      const { spent, reserved, charges } = await host.invoke(issue({ actor: "owner" }), usage, {})
      return { spent, reserved, states: charges.map(item => item.status) }
    },
  }
}

const held = { spent: 0, reserved: 10, states: ["pending"] }
const settled = { spent: 7, reserved: 0, states: ["settled"] }

test("lost acknowledgement survives SQLite reopen and is settled only from the original verified receipt", async t => {
  const f = setup(t)
  const path = join(f.folder, "remote.sqlite")
  const remote = new DatabaseSync(path)
  remote.exec("CREATE TABLE deliveries(id TEXT PRIMARY KEY, reply TEXT NOT NULL)")
  const generation = "endpoint-v1"
  let calls = 0
  f.bind((payload, ctx) => {
    calls++
    remote.prepare("INSERT INTO deliveries VALUES(?,?)").run(ctx.effectId, JSON.stringify(result(payload)))
    throw new Error("lost acknowledgement")
  }, { generation })
  await assert.rejects(f.invoke(), /lost acknowledgement/)
  remote.close()
  assert.deepEqual(await f.ledger(), held)
  await assert.rejects(f.invoke(), { code: "reconciliation_required" })
  await assert.rejects(f.host.invoke(f.grant, chat, { text: "Different" }, "note"), { code: "request_conflict" })
  f.reopen()
  const recovered = new DatabaseSync(path)
  t.after(() => recovered.close())
  const unsafe = () => { calls++; return null }
  const reconcile = (payload, ctx) => {
    const row = recovered.prepare("SELECT reply FROM deliveries WHERE id=?").get(ctx.effectId)
    assert.equal(ctx.generation, generation)
    assert.equal(ctx.org, org)
    assert.equal(ctx.actor, actor)
    assert.deepEqual(JSON.parse(row.reply), result(payload))
    return { state: "committed", effectId: ctx.effectId, result: JSON.parse(row.reply) }
  }
  f.bind(unsafe, { generation: "endpoint-v2", reconcile: () => assert.fail() })
  await assert.rejects(f.invoke(), { code: "binding_changed" })
  f.bind(unsafe, { generation, reconcile: () => ({ state: "unknown" }) })
  await assert.rejects(f.invoke(), { code: "reconciliation_required" })
  f.bind(unsafe, { generation, reconcile: (...args) => ({ ...reconcile(...args), effectId: "unrelated" }) })
  await assert.rejects(f.invoke(), { code: "reconciliation_required" })
  f.bind(unsafe, { generation, reconcile: (...args) => {
    const receipt = reconcile(...args)
    return { ...receipt, result: { ...receipt.result, operation: "unrelated" } }
  } })
  await assert.rejects(f.invoke(), { code: "invalid_receipt" })
  assert.deepEqual(await f.ledger(), held)
  f.bind(unsafe, { generation, reconcile })
  const answer = await f.invoke()
  assert.equal(answer.result, "Delivered")
  assert.deepEqual(await f.ledger(), settled)
  f.reopen()
  assert.deepEqual(await f.invoke(), answer)
  assert.deepEqual(await f.ledger(), settled)
  assert.equal(calls, 1)
  assert.equal(recovered.prepare("SELECT COUNT(*) AS total FROM deliveries").get().total, 1)
})

for (const [cause, code] of [
  ["rotate", "binding_changed"], ["detach", "binding_changed"], ["revoke", "invalid_credential"],
  ["uninstall", "uninstalled"], ["cancel", "cancelled"], ["close", "closed"],
  ["policy", "policy_denied"], ["organization", "organization_inactive"],
]) {
  test("a stalled provider is cancelled on " + cause + " and cannot publish a late receipt", { timeout: 2000 }, async t => {
    const f = setup(t)
    const started = Promise.withResolvers(), release = Promise.withResolvers()
    const cancel = new AbortController()
    let calls = 0
    const service = async (payload, ctx) => {
      calls++
      started.resolve(ctx)
      await release.promise
      return result(payload)
    }
    const remove = f.bind(service)
    const rule = () => true
    if (cause === "policy") {
      f.host.configure(org, { ...settings, required: { [chat]: ["approved"] } })
      f.host.policy("approved", rule)
    }
    const pending = f.invoke(f.grant, "note", cancel.signal)
    const context = await started.promise
    assert.equal(context.signal.aborted, false)
    assert.equal(context.deadline, f.now + 30_000)
    if (cause === "rotate") { f.bind(service); remove() }
    if (cause === "detach") remove()
    if (cause === "revoke") f.host.revoke(f.grant)
    if (cause === "uninstall") f.remove()
    if (cause === "cancel") cancel.abort()
    if (cause === "close") f.host.close()
    if (cause === "policy") f.host.policy("approved", rule)
    if (cause === "organization") f.host.configure(org, { ...settings, active: false })
    assert.equal(context.signal.aborted, true)
    await assert.rejects(pending, { code })
    release.resolve()
    if (cause === "close") f.reopen()
    if (cause === "organization") f.host.configure(org, settings)
    if (cause === "uninstall") f.host.register(gateway)
    if (cause === "detach" || cause === "close") f.bind(service)
    const retry = cause === "organization" ? "grant_retired"
      : ["rotate", "detach", "close"].includes(cause) ? "binding_changed" : "reconciliation_required"
    await assert.rejects(f.invoke(f.issue()), { code: retry })
    assert.deepEqual(await f.ledger(), held)
    assert.equal(calls, 1)
  })
}

test("explicit idempotency is pinned to the first upstream key, payload and retention window", async t => {
  const f = setup(t)
  const generation = "ledger-v1"
  const deliveries = new Map()
  const attempts = []
  const deliver = (payload, ctx) => {
    attempts.push(ctx.effectId)
    const receipt = deliveries.get(payload.operation)
    if (receipt) return receipt
    deliveries.set(payload.operation, result(payload))
    throw new Error("lost reply")
  }
  const policy = { generation, idempotencyKey: ({ operation }) => operation, retryWindowMs: 1000 }
  f.bind(deliver, policy)
  await assert.rejects(f.invoke(), /lost reply/)
  f.reopen()
  f.bind(deliver, { ...policy, idempotencyKey: () => "new-key" })
  await assert.rejects(f.invoke(), { code: "reconciliation_required" })
  f.bind(deliver, policy)
  assert.equal((await f.invoke()).result, "Delivered")
  assert.equal(attempts[0], attempts[1])
  assert.equal(deliveries.size, 1)
  assert.deepEqual(await f.ledger(), settled)
  await assert.rejects(f.invoke(f.grant, "other"), /lost reply/)
  f.advance(1000)
  f.bind(deliver, { ...policy, retryWindowMs: 5000 })
  await assert.rejects(f.invoke(f.grant, "other"), { code: "reconciliation_required" })
  assert.equal(attempts.length, 3)
  assert.equal(deliveries.size, 2)
})

test("a new contract cannot retroactively authorize a duplicate submission", async t => {
  const f = setup(t)
  const generation = "plain"
  f.bind(() => { throw new Error("lost reply") }, { generation })
  await assert.rejects(f.invoke(), /lost reply/)
  f.bind(() => assert.fail(), { generation, idempotencyKey: ({ operation }) => operation, retryWindowMs: 1000 })
  await assert.rejects(f.invoke(), { code: "reconciliation_required" })
  assert.deepEqual(await f.ledger(), held)
})

test("concurrent calls share a confirmed response and never execute a second dispatch", { timeout: 2000 }, async t => {
  const f = setup(t)
  const started = Promise.withResolvers(), release = Promise.withResolvers()
  let calls = 0
  f.bind(async payload => {
    calls++
    started.resolve()
    await release.promise
    return result(payload)
  }, { generation: "endpoint" })
  const first = f.invoke()
  await started.promise
  const second = f.invoke(f.issue())
  const cancel = new AbortController()
  const dropped = f.invoke(f.grant, "note", cancel.signal)
  cancel.abort()
  await assert.rejects(dropped, { code: "cancelled" })
  const competitor = f.open()
  competitor.register(gateway)
  competitor.bind(org, "gateway", route.name, () => assert.fail(), { generation: "endpoint", reconcile: () => assert.fail() })
  await assert.rejects(competitor.invoke(f.grant, chat, input, "note"), { code: "request_busy" })
  competitor.close()
  release.resolve()
  assert.deepEqual(await first, await second)
  assert.equal(calls, 1)
  assert.deepEqual(await f.ledger(), settled)
})

test("identical actor names and client request IDs in two organizations produce distinct effects", async t => {
  const f = setup(t)
  const ids = []
  const deliver = (payload, ctx) => { ids.push(ctx.effectId); return result(payload) }
  f.bind(deliver)
  f.register("other")
  f.host.bind("other", "gateway", route.name, deliver)
  await f.invoke()
  await f.invoke(f.issue({ org: "other" }))
  assert.notEqual(ids[0], ids[1])
  assert.equal(ids.length, 2)
})

for (const scope of ["actor", "member", "app", "organization"]) {
  test("retiring and restoring the " + scope + " cannot transfer a cached result to a new grant", async t => {
    const f = setup(t)
    let calls = 0
    f.bind(payload => { calls++; return result(payload) })
    await f.invoke()
    if (scope === "actor") {
      f.host.account(org, actor, { kind: "agent", member: "another", allowed: permitted })
      await assert.rejects(f.invoke(f.issue()), { code: "grant_retired" })
    }
    if (scope === "member") f.host.account(org, "owner", { member: "owner", kind: "person", active: false, allowed: permitted })
    if (scope === "app") f.host.install(org, app, { active: false })
    if (scope === "organization") f.host.configure(org, { ...settings, active: false })
    f.register(org)
    await assert.rejects(f.invoke(f.issue()), { code: "grant_retired" })
    assert.equal(calls, 1)
  })
}

test("a bounded lease expires even if the provider ignores its abort signal", { timeout: 2000 }, async t => {
  const f = setup(t, { providerTimeoutMs: 40 })
  let signal
  f.bind((_, context) => {
    signal = context.signal
    assert.equal(context.deadline, f.now + 40)
    return new Promise(() => {})
  })
  await assert.rejects(f.invoke(), { code: "lease_expired" })
  assert.equal(signal.aborted, true)
  await assert.rejects(f.invoke(), { code: "reconciliation_required" })
  assert.deepEqual(await f.ledger(), held)
})

test("legacy intents without a principal generation are held for reconciliation", async t => {
  const f = setup(t)
  const legacy = new DatabaseSync(f.filename)
  legacy.prepare("INSERT INTO intents VALUES(?,?,?,?,?,?)").run(org, actor, app, chat, "note", fingerprint(input))
  legacy.close()
  f.bind(() => assert.fail())
  await assert.rejects(f.invoke(), { code: "reconciliation_required" })
})

test("cache:false controls result storage only and cannot make an uncertain provider safe to retry", async t => {
  const host = createHost()
  t.after(host.close)
  const action = "mail.deliver@1", allowed = [action]
  host.configure(org, { permitted: allowed })
  host.account(org, actor, { member: actor, kind: "person", allowed })
  host.install(org, app, { allowed })
  const grant = host.issue({ org, actor, app, actions: allowed })
  host.register({ id: "mail", operations: [
    operation(action, "Deliver", z.strictObject({}), async ctx => {
      try { return await ctx.invoke("mailbox", {}) } catch {
        await assert.rejects(ctx.invoke("mailbox", {}), { code: "reconciliation_required" })
        return "sent"
      }
    }, { effect: "provider", cache: false }),
  ] })
  let attempts = 0
  host.bind(org, "mail", "mailbox", () => { attempts++; throw new Error("unknown") })
  for (let n = 0; n < 2; n++) {
    await assert.rejects(host.invoke(grant, action, {}, "one"), { code: "reconciliation_required" })
  }
  assert.equal(attempts, 1)
})

test("changing a payload produced by the handler cannot replay a request with identical client input", async t => {
  const f = setup(t)
  const allowed = ["ship.send@1"]
  f.host.configure(org, { permitted: allowed })
  f.host.account(org, actor, { member: "owner", kind: "agent", allowed })
  f.host.install(org, app, { allowed })
  const token = f.issue({ actions: allowed })
  let destination = "one", calls = 0
  const invoke = () => f.host.invoke(token, allowed[0], {}, "job")
  f.host.register({ id: "ship", operations: [
    operation(allowed[0], "Send", z.strictObject({}), ctx =>
      ctx.invoke("carrier", { destination }), { effect: "provider" }),
  ] })
  f.host.bind(org, "ship", "carrier", () => { calls++; throw new Error("lost") }, {
    idempotencyKey: (_, ctx) => ctx.request, retryWindowMs: 1000,
  })
  await assert.rejects(invoke(), /lost/)
  destination = "two"
  await assert.rejects(invoke(), { code: "dispatch_changed" })
  assert.equal(calls, 1)
})

test("uninstalling a parent cancels its nested gateway dispatch and preserves the original reservation", { timeout: 2000 }, async t => {
  const f = setup(t)
  const action = "assistant.send@1"
  const allowed = [...permitted, action]
  f.host.configure(org, { ...settings, permitted: allowed })
  f.host.account(org, actor, { member: "owner", kind: "agent", allowed })
  f.host.install(org, app, { allowed })
  const pack = { id: "assistant", operations: [
    operation(action, "Send", z.strictObject({}), ctx => ctx.call(chat, input), {
      effect: "provider", dependencies: [chat], cache: false,
    }),
  ] }
  const remove = f.host.register(pack)
  const token = f.issue({ actions: allowed })
  const started = Promise.withResolvers()
  let calls = 0
  f.bind((_, ctx) => { calls++; started.resolve(ctx.signal); return new Promise(() => {}) })
  const invoke = () => f.host.invoke(token, action, {}, "send")
  const pending = invoke()
  const signal = await started.promise
  remove()
  assert.equal(signal.aborted, true)
  await assert.rejects(pending, { code: "uninstalled" })
  f.host.register(pack)
  await assert.rejects(invoke(), { code: "reconciliation_required" })
  assert.equal(calls, 1)
  assert.deepEqual(await f.ledger(), held)
})

test("credential expiry shortens the lease and an expired submission cannot be retried by a replacement grant", { timeout: 2000 }, async t => {
  const f = setup(t)
  f.bind((_, ctx) => {
    assert.equal(ctx.deadline, f.now + 35)
    return new Promise(() => {})
  })
  await assert.rejects(f.invoke(f.issue({ ttl: 35 })), { code: "invalid_credential" })
  await assert.rejects(f.invoke(), { code: "reconciliation_required" })
  assert.deepEqual(await f.ledger(), held)
})
