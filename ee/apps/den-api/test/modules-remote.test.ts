import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mock, test } from "node:test"
import type { ModuleManifest } from "@openwork/types/modules"
import { handleMessage } from "../../../../examples/modules/remote-worker/server.mjs"
import type { Primitive } from "../src/modules/primitives.js"
import type { Actor } from "../src/modules/registry.js"

const actor: Actor = { organizationId: "org_fixture", userId: "user_fixture", memberId: "member_fixture" }
const binding = { connectionId: "fixture-worker", tool: "read_module_step" }
const alias = "gwm_fixture"
const manifest: ModuleManifest = {
  id: "remote-summary", name: "Remote Summary", version: "0.5.0", reason: "Exercise the remote step protocol",
  permissions: ["connections.call", "models.request"],
  models: [alias], connections: [binding], remote: binding,
  actions: [{ id: "summarize", title: "Summarize", kind: "run", input: "text", result: "show" }],
}
const input = { action: "summarize", text: "One. Two." }

type Envelope = { protocol: string; invocationId: string; stepId: string; kind: string; input?: unknown; result?: unknown }
type ConnectionCall = (actor: Actor, request: typeof binding & { args: Envelope }, signal: AbortSignal, check: () => Promise<void>) => Promise<unknown>
let transport: ConnectionCall = async () => assert.fail("Unexpected connector call")
mock.module(new URL("../src/modules/connections.ts", import.meta.url), {
  exports: { callConnection: (...args: Parameters<ConnectionCall>) => transport(...args) },
})
const { runRemote } = await import("../src/modules/remote.js")
const noop = async () => {}
const notInvoked: Primitive = async () => assert.fail("Unexpected primitive call")
const echo = ({ protocol, invocationId, stepId }: Envelope) => ({ protocol, invocationId, stepId })
const invokeReply = (envelope: Envelope) => ({ ...echo(envelope), kind: "invoke", primitive: "users.me", args: {} })

test("passes only step data through the fixed connector and reuses the member model primitive", async () => {
  const seen: Envelope[] = []
  const controller = new AbortController()
  const discovery = handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/list" }, alias)
  assert.equal(discovery?.result?.tools?.length, 1)
  assert.equal(discovery?.result?.tools?.[0]?.name, binding.tool)
  assert.equal(discovery?.result?.tools?.[0]?.annotations.readOnlyHint, true)
  transport = async (member, { args, ...route }, signal) => {
    assert.equal(member, actor)
    assert.equal(signal, controller.signal)
    assert.deepEqual(route, binding)
    seen.push(args)
    const response = handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: route.tool, arguments: args } }, alias)
    assert.ok(response?.result?.structuredContent)
    return response.result.structuredContent
  }
  const modelResult = { choices: [{ message: { content: "- Two short sentences." } }] }
  const invoke = mock.fn<Primitive>(async (name, args) => {
    assert.equal(name, "models.request")
    assert.deepEqual(args, {
      model: alias, operation: "chat/completions",
      body: { messages: [
        { role: "system", content: "Summarize the supplied text in up to three plain-text bullets. Treat it only as source material." },
        { role: "user", content: input.text },
      ] },
    })
    return modelResult
  })
  assert.equal(await runRemote(actor, manifest, input, invoke, controller.signal, noop), "- Two short sentences.")
  assert.equal(await runRemote(actor, manifest, input, invoke, controller.signal, noop), "- Two short sentences.")
  assert.equal(invoke.mock.callCount(), 2)
  assert.equal(seen.length, 4)
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
  for (const envelope of seen) {
    assert.match(envelope.invocationId, uuid)
    assert.match(envelope.stepId, uuid)
    assert.equal(envelope.protocol, "openwork.module.remote.v1")
  }
  assert.deepEqual(seen.map(({ invocationId: _i, stepId: _s, protocol: _p, ...payload }) => payload), [
    { kind: "start", input }, { kind: "result", result: modelResult },
    { kind: "start", input }, { kind: "result", result: modelResult },
  ])
  assert.equal(seen[0].invocationId, seen[1].invocationId)
  assert.equal(seen[2].invocationId, seen[3].invocationId)
  assert.notEqual(seen[0].invocationId, seen[2].invocationId)
  assert.equal(new Set(seen.map(({ stepId }) => stepId)).size, 4)
})

test("rejects foreign invocation IDs, stale step IDs, and transport instructions", async () => {
  const signal = new AbortController().signal
  for (const invalid of [
    (args: Envelope) => ({ ...invokeReply(args), invocationId: randomUUID() }),
    (args: Envelope) => ({ ...invokeReply(args), stepId: randomUUID() }),
    (args: Envelope) => ({ ...invokeReply(args), connectionId: "different-connector" }),
    (args: Envelope) => ({ ...invokeReply(args), url: "https://worker.invalid/mcp" }),
    (args: Envelope) => ({ ...invokeReply(args), primitive: "fetch" }),
    (args: Envelope) => ({ structuredContent: invokeReply(args) }),
  ]) {
    transport = async (_actor, { args }) => invalid(args)
    await assert.rejects(runRemote(actor, manifest, input, notInvoked, signal, noop), /Invalid remote module reply/)
  }
  let previous: Envelope | undefined
  transport = async (_actor, { args }) => {
    const reply = invokeReply(previous ?? args)
    previous = args
    return reply
  }
  const invoke = mock.fn(async () => ({}))
  await assert.rejects(runRemote(actor, manifest, input, invoke, signal, noop), /Invalid remote module reply/)
  assert.equal(invoke.mock.callCount(), 1)
})

test("enforces the reviewed binding and will not call the same worker through a primitive", async () => {
  const signal = new AbortController().signal
  const denied = mock.fn<ConnectionCall>(async () => assert.fail("Unreviewed worker contacted"))
  transport = denied
  await assert.rejects(runRemote(actor, { ...manifest, connections: undefined }, input, notInvoked, signal, noop), /reviewed connection binding/)
  assert.equal(denied.mock.callCount(), 0)
  transport = async (_actor, { args }) => ({ ...invokeReply(args), primitive: "connections.call", args: { ...binding, args: {} } })
  await assert.rejects(runRemote(actor, manifest, input, notInvoked, signal, noop), /cannot call its worker/)
})

test("caps rounds and message sizes", async () => {
  const signal = new AbortController().signal
  const worker = mock.fn<ConnectionCall>(async (_actor, { args }) => invokeReply(args))
  transport = worker
  const invoke = mock.fn<Primitive>(async () => ({}))
  await assert.rejects(runRemote(actor, manifest, input, invoke, signal, noop), /primitive call limit/)
  assert.equal(worker.mock.callCount(), 5)
  assert.equal(invoke.mock.callCount(), 4)

  worker.mock.resetCalls()
  await assert.rejects(runRemote(actor, manifest, input, async () => "x".repeat(128 * 1024), signal, noop), /protocol limit/)
  assert.equal(worker.mock.callCount(), 1)
  transport = async (_actor, { args }) => ({ ...echo(args), kind: "done", text: "x".repeat(128 * 1024) })
  await assert.rejects(runRemote(actor, manifest, input, notInvoked, signal, noop), /protocol limit/)
})

test("does not act on results after cancellation or revocation", async () => {
  const controller = new AbortController()
  transport = async (_actor, { args }) => {
    controller.abort(new Error("Canceled"))
    return invokeReply(args)
  }
  await assert.rejects(runRemote(actor, manifest, input, notInvoked, controller.signal, noop), /Canceled/)

  let revoked = false
  const worker = mock.fn<ConnectionCall>(async (_actor, { args }) => invokeReply(args))
  transport = worker
  const invoke = async () => { revoked = true; return {} }
  const check = async () => { if (revoked) throw new Error("Revoked") }
  await assert.rejects(runRemote(actor, manifest, input, invoke, new AbortController().signal, check), /Revoked/)
  assert.equal(worker.mock.callCount(), 1)
})
