import assert from "node:assert/strict"
import { createHash, generateKeyPairSync, sign } from "node:crypto"
import { once } from "node:events"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { MessageChannel, Worker } from "node:worker_threads"
import { servicePeers } from "../../app/src/react-app/kernel/modules/extension-services.ts"
import { createDevicePreview, deviceSignaturePayload } from "../../../packages/module-host/backend/device-preview.mjs"
import { serveDevicePreview } from "../electron/device-preview-port.mjs"

const fixture = new URL("../../../packages/module-host/backend/test/fixtures/standby.mjs", import.meta.url)
const artifact = readFileSync(fixture)
const { publicKey, privateKey } = generateKeyPairSync("ed25519")
const actor = { organizationId: "demo", memberId: "member", kind: "person" }
const provider = { id: "device", revision: 1, digest: "a".repeat(64) }
const consumer = { id: "viewer", revision: 2, digest: "b".repeat(64) }
const binding = { actor, provider, consumer, deviceId: "desk", helper: "test-pattern",
  sha256: createHash("sha256").update(artifact).digest("hex") }
const permission = "channel.device.preview.watch"
const sessionId = "test-session"
const expected = { ...binding, sessionId, channel: "preview", permission }

async function setup(t, options = {}) {
  const owner = new AbortController()
  const account = new AbortController()
  const calls = [], checks = []
  const disconnected = Promise.withResolvers()
  let pin = provider, ports = 0
  const host = createDevicePreview({ binding, artifact, publisher: publicKey, signature: sign(null, deviceSignaturePayload(binding), privateKey),
    signal: owner.signal, approve: (_, effect) => ["standby", "watch"].includes(effect),
    authorized: scope => scope.actor.memberId === actor.memberId && scope.consumer.digest === consumer.digest,
    async startStandby(bytes, signal) {
      assert.deepEqual(bytes, readFileSync(fixture))
      const worker = new Worker(fixture, { execArgv: [] })
      const closed = once(worker, "exit")
      signal.addEventListener("abort", () => { void worker.terminate() }, { once: true })
      t.after(async () => { owner.abort(); await closed })
      assert.deepEqual(await once(worker, "message", { signal }), ["standby"])
      return { closed, async next(frame) {
        const result = once(worker, "message", { signal: frame })
        worker.postMessage("preview")
        return (await result)[0]
      } }
    } })
  await host.activate()
  await host.allowPreview()
  t.after(() => account.abort())
  const localPreview = { target: "device.preview", async connect(request) {
    const { port1, port2 } = new MessageChannel()
    port1.once("close", disconnected.resolve)
    ports++
    serveDevicePreview({ host, port: port1, signal: account.signal, sessionId, request: { ...request, ...options.patch },
      authorize(scope) {
        checks.push(scope)
        return options.check ? options.check(checks.length) : true
      }, safeFrame: options.safeFrame ?? (bytes => bytes.byteLength === 4) })
    return port2
  } }
  const peers = servicePeers({ memberId: actor.memberId, signal: account.signal,
    permissions: options.permissions ?? [permission, "channel.device.preview.control", "channel.device.rig.watch",
      "channel.device.rig.control", "service.device.describeStudio"],
    resolve: id => id === provider.id ? pin : undefined,
    ...(options.remote ? {} : { localPreview }),
    async frames() { throw new Error("Unexpected remote frame") },
    async send(body, _, path) { calls.push([path, JSON.parse(body)]); return new Response(null, { status: 403 }) },
  })
  return { host, calls, checks, account, disconnected: disconnected.promise, open: peers["openwork:channels"].openChannel,
    describe: peers["openwork:service/device"]?.describeStudio, ports: () => ports, replace: () => { pin = { ...provider, revision: 2 } } }
}

test("real channel client reads a signed fixture through one port; status and rig stay on Den", async t => {
  const x = await setup(t)
  const view = await x.open("device.preview")
  assert.equal(view.mode, "watch")
  await assert.rejects(view.send({ op: "record" }))
  assert.deepEqual(await view.next(), Uint8Array.of(24, 80, 112, 255))
  assert.deepEqual(x.checks, Array(4).fill(expected))
  assert.deepEqual(x.calls, [])
  await assert.rejects(x.describe({}))
  await assert.rejects(x.open("device.rig", { mode: "control" }))
  assert.deepEqual(x.calls.map(([path, body]) => [path, body.name ?? body.channel]), [["/service", "describeStudio"], ["/channel", "rig"]])
  const ended = once(view.signal, "abort")
  x.host.endPreview()
  await ended
  assert.equal(x.host.status(), "standby")
})

test("default route remains remote and local opt-in cannot elevate preview to control", async t => {
  const remote = await setup(t, { remote: true })
  await assert.rejects(remote.open("device.preview"))
  assert.equal(remote.calls[0][0], "/channel")
  const x = await setup(t)
  await assert.rejects(x.open("device.preview", { mode: "control" }))
  assert.equal(x.ports(), 0)
  assert.deepEqual(x.calls, [])
  const missing = await setup(t, { permissions: ["channel.device.rig.watch"] })
  await assert.rejects(missing.open("device.preview"))
  assert.equal(missing.ports(), 0)
})

test("main rejects tampered requests and never falls back to a remote stream", async t => {
  for (const patch of [{ memberId: "other" }, { provider: { ...provider, revision: 3 } }, { channel: "rig" },
    { mode: "control" }, { operation: { op: "send" } }, { extra: true }]) {
    const x = await setup(t, { patch })
    await assert.rejects(x.open("device.preview"))
    assert.deepEqual(x.checks, [])
    assert.deepEqual(x.calls, [])
    assert.equal(x.host.status(), "ready")
  }
})

test("withdrawn authorization, unsafe output and changed renderer pin suppress delivery", async t => {
  for (const options of [{ check: n => n < 4 }, { safeFrame: () => false }, { replace: true }]) {
    const x = await setup(t, options)
    const view = await x.open("device.preview")
    if (options.replace) x.replace()
    await assert.rejects(view.next())
    assert.equal(view.signal.aborted, true)
    assert.deepEqual(x.calls, [])
  }
})

test("client close cancels an outstanding frame and releases the helper watch", async t => {
  const checking = Promise.withResolvers()
  const release = Promise.withResolvers()
  const x = await setup(t, { check: n => {
    if (n !== 4) return true
    checking.resolve()
    return release.promise
  } })
  const view = await x.open("device.preview")
  const frame = view.next()
  await checking.promise
  await assert.rejects(view.next(), /Wait/)
  view.close()
  await assert.rejects(frame)
  await x.disconnected
  release.resolve(true)
  assert.equal(x.host.status(), "standby")
  assert.deepEqual(x.calls, [])
})

test("session cancellation closes the watch without stopping independently owned standby", async t => {
  const x = await setup(t)
  const view = await x.open("device.preview")
  x.account.abort()
  assert.equal(x.host.status(), "standby")
  assert.equal(view.signal.aborted, true)
  await assert.rejects(view.next())
  assert.deepEqual(x.calls, [])
})
