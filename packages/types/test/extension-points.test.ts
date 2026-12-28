import assert from "node:assert/strict"
import { test } from "node:test"
import {
  createExtensionBindings, createExtensionKit, createExtensionPolicy, dispatchExtensionAction,
  type ExtensionPolicy, type PolicyDecision,
} from "../src/extension-points.ts"

const slot = { id: "model.translator", version: 1, kind: "provider" } as const
const point = { id: "files.send", version: 1, kind: "policy" } as const
const facts = { count: 2 }
type Rule = ExtensionPolicy<typeof facts>

test("source kits preserve operator restrictions alongside host rules and reject misplaced code", async () => {
  const { defineExtension, compose } = createExtensionKit<{ "files.send": Rule; label: string }>({
    "files.send": "policy", label: "view",
  })
  const rules: Rule[] = [{ version: 1, id: "stop", evaluate: () => "deny" }]
  const source = defineExtension({ version: 1, id: "quiet", contributes: { "files.send": rules } })
  rules.length = 0
  const kit = compose([source, { version: 1, id: "titles", contributes: { label: ["title"] } }])
  assert.deepEqual(kit.ids, ["quiet", "titles"])
  assert.deepEqual(kit.get("label"), ["title"])
  const checks = kit.get("files.send", [{ id: "local", version: 1, evaluate: () => "pass" }])
  assert.equal(await createExtensionPolicy(point, checks).decide(facts), "deny")
  assert.deepEqual(compose([]).get("files.send"), [])
  assert.throws(() => compose([source, source]), /Duplicate/)
  assert.throws(() => compose([JSON.parse('{"id":"bad","version":1,"contributes":{"other":[]}}')]), /Invalid contribution/)
  assert.throws(() => compose([JSON.parse('{"id":"bad","version":2,"contributes":{}}')]), /Invalid source/)
})

test("each host owns its keys; changing registration data does not retarget an active host", () => {
  const entry = { version: 1 as const, key: "a", value: () => "first" }
  const first = createExtensionBindings(slot, [entry])
  entry.value = () => "second"
  const second = createExtensionBindings(slot, [entry])
  entry.key = "b"
  assert.equal(first.get("a")?.(), "first")
  assert.equal(second.get("a")?.(), "second")
  assert.equal(second.get("b"), undefined)
  assert.equal(first.get("constructor"), undefined)
  assert.equal(Object.isFrozen(first.describe().keys), true)
  assert.deepEqual(JSON.parse(JSON.stringify(first.describe())), { point: slot, keys: ["a"] })
})

test("bad IDs, incompatible versions, duplicate registrations and absent implementations fail at setup", () => {
  const entry = { key: "transcribe", version: 1, value: true } as const
  assert.throws(() => createExtensionBindings(slot, [entry, entry]), /Duplicate/)
  assert.throws(() => createExtensionBindings(slot, [{ ...entry, key: " " }]))
  assert.throws(() => createExtensionBindings(slot, [{ ...entry, value: null }]))
  assert.throws(() => createExtensionBindings(slot, [JSON.parse('{"version":2,"key":"x","value":1}')]))
  assert.throws(() => createExtensionBindings({ ...slot, id: "missing..part" }))
  assert.throws(() => createExtensionPolicy(slot))
  assert.throws(() => createExtensionPolicy(point, [], { timeoutMs: NaN }))
  const rule: Rule = { id: "check", version: 1, evaluate: () => "pass" }
  assert.throws(() => createExtensionPolicy(point, [rule, rule]))
})

test("priority then ID is deterministic; ask survives pass and deny wins", async () => {
  const seen: string[] = []
  function rule(id: string, result: PolicyDecision, priority = 0): Rule {
    return { id, version: 1, priority, evaluate(input) {
      assert.ok(Object.isFrozen(input))
      seen.push(id)
      return result
    } }
  }
  const checks = [rule("b", "pass"), rule("a", "ask"), rule("c", "pass", -1)]
  assert.equal(await createExtensionPolicy(point, checks).decide(facts), "ask")
  assert.deepEqual(seen, ["c", "a", "b"])
  const policy = createExtensionPolicy(point, [...checks, rule("d", "deny")])
  assert.deepEqual(policy.describe().keys, ["c", "a", "b", "d"])
  assert.equal(await policy.decide(facts), "deny")
  assert.equal(await createExtensionPolicy(point).decide(facts), "pass")
})

test("invalid replies, invalid metadata and handler failures close the gate", async () => {
  const evaluate = (fn: Rule["evaluate"]) => createExtensionPolicy(point, [{ version: 1, id: "x", evaluate: fn }]).decide(facts)
  assert.equal(await evaluate(() => JSON.parse('"allow"')), "deny")
  assert.equal(await evaluate(() => { throw new Error("offline") }), "deny")
  assert.equal(await evaluate(async () => { throw new Error("unreachable") }), "deny")
  let called = false
  const policy = createExtensionPolicy<object>(point, [{ version: 1, id: "x", evaluate() { called = true; return "pass" } }])
  assert.equal(await policy.decide({ request: { body: "private" } }), "deny")
  assert.equal(called, false)
})

test("a stalled rule cannot hang a caller, and cancelling one request leaves the others alone", async () => {
  const stopped: number[] = []
  const policy = createExtensionPolicy<typeof facts>(point, [{
    id: "slow", version: 1, evaluate(input, signal) {
      if (!input.count) return "pass"
      signal.addEventListener("abort", () => stopped.push(input.count))
      return new Promise<PolicyDecision>(() => {})
    },
  }], { timeoutMs: 40 })
  const parent = new AbortController()
  const cancelled = policy.decide({ count: 1 }, parent.signal)
  parent.abort()
  assert.equal(await cancelled, "deny")
  assert.equal(await policy.decide({ count: 0 }), "pass")
  assert.equal(await policy.decide(facts), "deny")
  assert.deepEqual(stopped, [1, 2])
})

test("an extension cannot grant host authority, skip a question or keep a revoked grant", async () => {
  let effects = 0
  let allowed = false
  const request = { facts, signal: new AbortController().signal, authorized: () => allowed, execute: () => ++effects }
  const ask = createExtensionPolicy<typeof facts>(point, [{ id: "x", version: 1, evaluate: () => "ask" }])
  assert.equal((await dispatchExtensionAction(createExtensionPolicy(point), request)).status, "denied")
  allowed = true
  assert.equal((await dispatchExtensionAction(ask, request)).status, "confirmation-required")
  const revoked = await dispatchExtensionAction({ ...ask, confirm: async () => { allowed = false; return true } }, request)
  assert.equal(revoked.status, "denied")
  assert.equal(effects, 0)
  allowed = true
  const approved = await dispatchExtensionAction({ ...ask, confirm: async () => true }, request)
  assert.deepEqual(approved, { status: "completed", result: 1 })
})

test("cancellation and policy changes during confirmation stop a dispatch; a failed effect is never retried", async () => {
  let decision: PolicyDecision = "ask"
  const controller = new AbortController()
  let calls = 0
  const request = { facts, signal: controller.signal, authorized: () => true, execute: () => { calls++; throw new Error("late failure") } }
  const gate = { decide: async () => decision, confirm: async () => { decision = "deny"; return true } }
  assert.equal((await dispatchExtensionAction(gate, request)).status, "denied")
  decision = "pass"
  await assert.rejects(dispatchExtensionAction(gate, request), /late failure/)
  decision = "ask"
  const confirm = async () => { controller.abort(); return true }
  assert.equal((await dispatchExtensionAction({ ...gate, confirm }, request)).status, "cancelled")
  assert.equal(calls, 1)
})
