import assert from "node:assert/strict"
import { test } from "node:test"
import { MessageChannel } from "node:worker_threads"
import { servicePeers } from "../../app/src/react-app/kernel/modules/extension-services.ts"
import { createProvider } from "../../../packages/module-host/backend/provider.mjs"
import { reviewDescriptor } from "../../../packages/module-host/backend/contract.mjs"
import { workerdBackend } from "../../../packages/module-host/backend/transports.mjs"
import { serveLocalBackend } from "../electron/local-backends/broker.mjs"

const descriptor = { protocol: "openwork.backend.v1", id: "device", revision: "1", functions: [{ name: "status",
  description: "Read device state", tool: false, permissions: [],
  input: { type: "object", properties: {}, required: [], additionalProperties: false },
  output: { type: "string" } }] }
const provider = { id: "device", revision: 1, digest: "a".repeat(64) }
const consumer = { id: "viewer", revision: 1, digest: "b".repeat(64) }
const actor = { kind: "person", organizationId: "org", memberId: "member" }
const offer = { functions: ["status"], channels: [{ id: "preview", control: false }, { id: "rig", control: true }] }
const permissions = ["service.device.status", "channel.device.preview.watch", "channel.device.rig.watch", "channel.device.rig.control"]

function setup(t, options = {}) {
  const owner = new AbortController()
  const events = [], controls = [], checks = []
  const reserved = new Set()
  let current = true, allow = true
  const token = "fixture-token"
  const instance = createProvider({ descriptor, organizationId: "org", token, functions: { status(_, context) {
    assert.equal(context.actor.actorId, "member")
    return "Standby"
  } }, channels: {
    preview({ signal }) { events.push("preview-open"); signal.addEventListener("abort", () => events.push("preview-close"), { once: true });
      return { next: () => Uint8Array.of(42, 17) } },
    rig() { return { next: () => Uint8Array.of(7), send: input => { controls.push(input) } } },
  } })
  t.after(() => { owner.abort(); instance.close() })
  const localBackend = { providerId: provider.id, async connect(pin) {
    assert.deepEqual(pin, provider)
    const { port1, port2 } = new MessageChannel()
    serveLocalBackend({ port: port1, signal: owner.signal,
      scope: { organizationId: "org", actor, provider, consumer, sessionId: "session", deviceId: "device" },
      service: workerdBackend({ service: instance, token }), descriptor,
      descriptorDigest: options.badDigest ? "0".repeat(64) : reviewDescriptor(descriptor).digest, offers: offer,
      authorize(scope) { checks.push(scope.permission); return allow && permissions.includes(scope.permission) },
      reserve({ requestId }) { if (reserved.has(requestId)) return false; reserved.add(requestId); return true },
      safe: options.safe ?? (() => true),
    })
    return port2
  } }
  const remote = []
  const peers = servicePeers({ memberId: actor.memberId, permissions, signal: owner.signal, localBackends: [localBackend],
    resolve: () => current ? provider : undefined,
    send: async () => { remote.push("send"); throw new Error("unexpected") },
    frames: async () => { remote.push("frames"); throw new Error("unexpected") },
  })
  return { open: peers["openwork:channels"].openChannel, status: peers["openwork:service/device"].status,
    controls, checks, events, remote, revoke() { allow = false }, removePin() { current = false }, owner }
}

test("existing client calls typed status, watch and control through local provider", async t => {
  const x = setup(t)
  assert.equal(await x.status({}), "Standby")
  const preview = await x.open("device.preview")
  assert.deepEqual(await preview.next(), Uint8Array.of(42, 17))
  await assert.rejects(preview.send({ value: 1 }))
  const rig = await x.open("device.rig", { mode: "control" })
  assert.deepEqual(await rig.next(), Uint8Array.of(7))
  await rig.send({ type: "brightness", value: 42 })
  assert.deepEqual(x.controls, [{ type: "brightness", value: 42 }])
  assert.deepEqual(x.remote, [])
  assert.ok(x.checks.includes("service.device.status"))
  assert.ok(x.checks.includes("channel.device.rig.control"))
  assert.ok(x.checks.includes("channel.device.rig.watch"))
  preview.close()
  rig.close()
})

test("unsupported control, malformed typed input and revoked scope deny without fallback", async t => {
  const x = setup(t)
  await assert.rejects(x.status({ extra: true }))
  await assert.rejects(x.open("device.preview", { mode: "control" }))
  const rig = await x.open("device.rig", { mode: "control" })
  x.revoke()
  await assert.rejects(rig.send({ type: "brightness", value: 1 }))
  assert.deepEqual(x.controls, [])
  assert.deepEqual(x.remote, [])
})

test("unsafe data or changed provider pin closes the channel", async t => {
  const x = setup(t, { safe: result => !(result instanceof Uint8Array) })
  const preview = await x.open("device.preview")
  await assert.rejects(preview.next())
  assert.equal(preview.signal.aborted, true)
  const y = setup(t)
  const second = await y.open("device.rig")
  y.removePin()
  await assert.rejects(second.next())
  assert.equal(second.signal.aborted, true)
})

test("a repeated function request is rejected across ports", async t => {
  const x = setup(t)
  assert.equal(await x.status({}, { request: "same-request" }), "Standby")
  await assert.rejects(x.status({}, { request: "same-request" }))
  assert.deepEqual(x.remote, [])
})

test("a mismatched descriptor or agent actor is never accepted as a member", () => {
  for (const overrides of [
    { descriptorDigest: "f".repeat(64) },
    { scope: { organizationId: "org", actor: { ...actor, kind: "agent" }, provider, consumer } },
  ]) {
    const { port1, port2 } = new MessageChannel()
    assert.throws(() => serveLocalBackend({ port: port1, signal: new AbortController().signal,
      scope: { organizationId: "org", actor, provider, consumer }, service: {}, descriptor,
      descriptorDigest: reviewDescriptor(descriptor).digest, offers: offer,
      authorize: () => true, reserve: () => true, safe: () => true, ...overrides }))
    port1.close()
    port2.close()
  }
})
