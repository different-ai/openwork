import assert from "node:assert/strict"
import { createHash, generateKeyPairSync, sign } from "node:crypto"
import { once } from "node:events"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { Worker } from "node:worker_threads"
import { createDevicePreview, deviceSignaturePayload } from "../device-preview.mjs"
import { createProvider } from "../provider.mjs"
import { remoteBackend } from "../transports.mjs"
import descriptor from "../workerd/echo.json" with { type: "json" }

const fixture = new URL("./fixtures/standby.mjs", import.meta.url)
const artifact = readFileSync(fixture)
const { publicKey, privateKey } = generateKeyPairSync("ed25519")
const actor = { organizationId: "demo", memberId: "owner", kind: "person" }
const provider = { id: descriptor.id, digest: "a".repeat(64), revision: 3 }
const consumer = { id: "monitor", digest: "b".repeat(64), revision: 2 }
const binding = { actor, provider, consumer, deviceId: "desk", helper: "test-pattern",
  sha256: createHash("sha256").update(artifact).digest("hex") }
const signed = { binding, publisher: publicKey, artifact, signature: sign(null, deviceSignaturePayload(binding), privateKey) }

function setup(t, overrides = {}) {
  const owner = new AbortController()
  const events = []
  const host = createDevicePreview({ ...signed, signal: owner.signal,
    authorized: target => { assert.deepEqual(target, binding); return true },
    approve: (_, effect) => { events.push(effect); return true },
    async startStandby(bytes, signal) {
      assert.deepEqual(bytes, readFileSync(fixture))
      const worker = new Worker(fixture)
      const exit = once(worker, "exit")
      t.after(async () => { owner.abort(); await exit })
      signal.addEventListener("abort", () => { events.push("stop"); void worker.terminate() }, { once: true })
      const [ready] = await once(worker, "message", { signal })
      assert.equal(ready, "standby")
      return { closed: exit, async next(frame) {
        events.push("frame")
        const response = once(worker, "message", { signal: frame })
        worker.postMessage("preview")
        return (await response)[0]
      } }
    }, ...overrides })
  const token = "local-fixture-only"
  const server = createProvider({ token, organizationId: actor.organizationId, descriptor, channels: { preview: host.channel } })
  const client = remoteBackend({ origin: "https://fixture.invalid", token, fetch: request => server.fetch(request) })
  t.after(() => { owner.abort(); server.close() })
  const call = (op, patch = {}) => client.channel({ protocol: "openwork.channel.v1", provider, consumer, actor,
    mode: "watch", channel: "preview", lease: "c".repeat(64), operation: { op }, ...patch })
  return { call, host, events, owner }
}

test("verify signed release and exact bytes before activation", () => {
  for (const patch of [{ artifact: Uint8Array.of(1) }, { publisher: generateKeyPairSync("ed25519").publicKey },
    { signature: Buffer.alloc(64) }, { binding: { ...binding, helper: "other" } },
    { binding: { ...binding, provider: { ...provider, revision: 4 } } }, { binding: { ...binding, command: "other" } }]) {
    assert.throws(() => createDevicePreview({ ...signed, signal: new AbortController().signal, ...patch }), /unavailable|unrecognized/i)
  }
})

test("explicit standby survives pane close; preview needs fresh approval and uses the real provider lease", async t => {
  const { host, events, call, owner } = setup(t)
  await assert.rejects(call("open"))
  assert.deepEqual(events, [])
  await host.activate()
  assert.equal(host.status(), "standby")
  await assert.rejects(host.activate())
  await assert.rejects(call("open"))
  assert.deepEqual(events, ["standby"])
  await host.allowPreview()
  for (const patch of [{ mode: "control" }, { actor: { ...actor, memberId: "other" } },
    { consumer: { ...consumer, revision: 3 } }, { provider: { ...provider, digest: "f".repeat(64) } }]) {
    await assert.rejects(call("open", patch))
  }
  await call("open")
  await assert.rejects(call("open", { lease: "e".repeat(64) }))
  assert.deepEqual(events, ["standby", "watch"])
  assert.deepEqual([...await call("next")], [24, 80, 112, 255])
  await call("close")
  assert.equal(host.status(), "standby")
  await assert.rejects(call("open"))
  owner.abort()
  host.stop()
  assert.equal(host.status(), "stopped")
  assert.deepEqual(events, ["standby", "watch", "frame", "stop"])
})

test("denied activation and cancelled preview cannot start a feed", async t => {
  const denied = setup(t, { approve: () => false })
  await assert.rejects(denied.host.activate())
  assert.equal(denied.host.status(), "stopped")
  const answer = Promise.withResolvers()
  const asking = Promise.withResolvers()
  const { host, call } = setup(t, { approve: (_, effect) => {
    if (effect === "standby") return true
    asking.resolve()
    return answer.promise
  } })
  await host.activate()
  const decision = host.allowPreview()
  await asking.promise
  host.endPreview()
  answer.resolve(true)
  await assert.rejects(decision)
  await assert.rejects(call("open"))
  assert.equal(host.status(), "standby")
})

test("helper exit ends the watch lifetime without restarting", async t => {
  const exit = Promise.withResolvers()
  let lifetime
  const { host, call } = setup(t, { startStandby: () => ({ closed: exit.promise,
    next(_, viewing) { lifetime = viewing; return Uint8Array.of(1) } }) })
  await host.activate()
  await host.allowPreview()
  await call("open")
  await call("next")
  assert.equal(lifetime.aborted, false)
  exit.resolve()
  await exit.promise
  assert.equal(lifetime.aborted, true)
  assert.equal(host.status(), "stopped")
  await assert.rejects(call("next"))
  await assert.rejects(host.activate())
})

test("a positive answer cannot override a withdrawn permission", async t => {
  let enabled = true
  let launched = false
  const { host } = setup(t, { authorized: () => enabled, approve: () => { enabled = false; return true },
    startStandby: () => { launched = true } })
  await assert.rejects(host.activate())
  assert.equal(launched, false)
  assert.equal(host.status(), "stopped")
})

test("oversized frames end the view, not standby", async t => {
  const { host, call } = setup(t, { startStandby: () => ({ closed: Promise.withResolvers().promise,
    next: () => new Uint8Array(1_048_577) }) })
  await host.activate()
  await host.allowPreview()
  await call("open")
  await assert.rejects(call("next"))
  assert.equal(host.status(), "standby")
  await assert.rejects(call("open"))
})

test("revocation during a frame discards the bytes and stops the helper", async t => {
  let allowed = true
  const { host, call } = setup(t, { authorized: () => allowed,
    startStandby: () => ({ closed: Promise.withResolvers().promise, next() { allowed = false; return Uint8Array.of(1) } }) })
  await host.activate()
  await host.allowPreview()
  await call("open")
  await assert.rejects(call("next"))
  assert.equal(host.status(), "stopped")
  await assert.rejects(call("next"))
})
