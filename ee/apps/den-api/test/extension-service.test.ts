import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import { reviewDescriptor } from "@openwork/module-host/backend"
import { extensionDigest, extensionRelease, sha256 } from "@openwork/types/extensions"
import { extensionServices, InvalidExtensionInput } from "../src/modules/extension-service.js"

const id = "team-notes"
const actor = { organizationId: "org_test", userId: "user_test", memberId: "member_test" }
const input = { type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: false }
const get = { name: "read", description: "Read a note.", input, output: { type: "string" }, permissions: ["storage.read"], tool: true }
const edit = { ...get, name: "edit", description: "Edit a note.", permissions: ["storage.write"], tool: false }
const descriptor = { protocol: "openwork.backend.v1", id, revision: "notes_01", functions: [get, edit] }
const review = reviewDescriptor(descriptor)
const release = extensionRelease.parse({
  format: 1, name: "Notes", id, version: "1.0.0", permissions: review.permissions, requiredPermissions: ["agent_permissions.manage"],
  backend: { binding: "notes", descriptor },
})
const pin = { id, name: release.name, version: release.version, revision: 1, client: false,
  actions: ["rpc-team-notes.read@1", "rpc-team-notes.edit@1"], digest: await extensionDigest(release) }
const read = { action: "rpc-team-notes.read@1", request: "req_a", input: { id: "a1" } }
const write = { ...read, action: "rpc-team-notes.edit@1" }

async function fixture(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "ow-test-"))
  const file = join(directory, "policy.json")
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const token = randomUUID()
  const events: string[] = []
  const controller = new AbortController()
  const backend = {
    description: descriptor,
    reply: (requestId: string, result: unknown = "Member note") => ({ requestId, result }),
    duringDescribe() {},
    duringInvoke() {},
    calls: new Array<unknown>(),
  }
  const server = createServer(async (req, res) => {
    assert.equal(req.headers.authorization, "Bearer " + token)
    res.setHeader("content-type", "application/json")
    if (req.url === "/v1/describe") {
      events.push("describe")
      backend.duringDescribe()
      return res.end(JSON.stringify(backend.description))
    }
    assert.equal(req.url, "/v1/invoke")
    events.push("invoke")
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk)
    const call = JSON.parse(Buffer.concat(chunks).toString())
    backend.calls.push(call)
    backend.duringInvoke()
    res.end(JSON.stringify(backend.reply(call.requestId)))
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  const address = server.address()
  assert.ok(address && typeof address === "object")
  const binding = {
    organizationId: actor.organizationId, extensionId: id, binding: "notes", token,
    origin: "http://127.0.0.1:" + address.port, descriptorDigest: review.digest,
    functions: ["read", "edit"], permissions: release.permissions, requiredPermissions: release.requiredPermissions,
    reads: ["read"],
  }
  const save = (value: unknown) => writeFileSync(file, JSON.stringify(value), { mode: 0o600 })
  save([binding])
  const broker = extensionServices(file)
  const options = {
    release, pin, actor, call: read, signal: controller.signal,
    recheck: async () => { events.push("auth"); return true },
    reserve: async () => { events.push("reserve") },
  }
  return { binding, save, backend, broker, options, controller, events }
}

test("UI-only releases require no server or grants, unknown or ambiguous bindings fail closed", async t => {
  const { binding, save, broker, events } = await fixture(t)
  const client = { abi: 1, code: "1", sha256: await sha256("1") }
  const ui = extensionRelease.parse({ ...release, permissions: [], client, backend: undefined })
  assert.deepEqual(extensionServices(undefined).backendActions(ui, actor.organizationId), [])
  await extensionServices(undefined).validateBackend(ui, actor.organizationId)
  assert.throws(() => extensionServices(undefined).backendActions(release, actor.organizationId))
  assert.throws(() => broker.backendActions(release, "other"))
  assert.throws(() => broker.backendActions({ ...release, requiredPermissions: [] }, actor.organizationId))
  assert.throws(() => broker.backendActions({ ...release, permissions: ["storage.read"] }, actor.organizationId))
  assert.deepEqual(broker.backendActions(release, actor.organizationId), pin.actions)
  save([{ ...binding, functions: ["read"] }])
  assert.deepEqual(broker.backendActions(release, actor.organizationId), [read.action])
  for (const changed of [
    { token: "" }, { origin: "http://example.invalid" }, { descriptorDigest: "1".repeat(64) }, { permissions: [] },
    { origin: "https://den.invalid/new-path" }, { origin: "https://user:pass@den.invalid" }, { reads: ["edit"] },
    { binding: "unknown" }, { extensionId: "unknown" }, { functions: ["read", "read"] }, { functions: ["missing"] },
  ]) {
    save([{ ...binding, ...changed }])
    assert.throws(() => broker.backendActions(release, actor.organizationId))
  }
  save([binding, binding])
  assert.throws(() => broker.backendActions(release, actor.organizationId))
  assert.deepEqual(events, [])
})

test("authenticated service calls carry only the whitelisted action, scoped identity, input and request ID", async t => {
  const { broker, options, backend, events } = await fixture(t)
  assert.equal(await broker.invokeBackend(options), "Member note")
  assert.deepEqual(events, ["auth", "describe", "auth", "invoke", "auth"])
  assert.deepEqual(backend.calls, [{
    protocol: descriptor.protocol, id, revision: descriptor.revision, name: get.name, input: read.input,
    requestId: read.request, permissions: get.permissions,
    actor: { organizationId: actor.organizationId, installationId: id, memberId: actor.memberId, actorId: actor.memberId, kind: "person" },
  }])
  events.length = 0
  assert.equal(await broker.invokeBackend({ ...options, call: write }), "Member note")
  assert.deepEqual(events, ["auth", "describe", "auth", "reserve", "auth", "invoke", "auth"])
  await assert.rejects(broker.invokeBackend({ ...options, call: write, reserve: async () => { throw new Error("duplicate") } }), /duplicate/)
  assert.equal(backend.calls.length, 2)
})

test("invalid arguments cannot describe, reserve or dispatch a write and do not revoke the pin", async t => {
  const { broker, options, backend, events } = await fixture(t)
  const call = { ...write, input: { id: 42 } }
  await assert.rejects(broker.invokeBackend({ ...options, call }), InvalidExtensionInput)
  assert.deepEqual(events, [])
  assert.deepEqual(backend.calls, [])
  assert.equal(await broker.invokeBackend({ ...options, call: write }), "Member note")
  assert.deepEqual(events, ["auth", "describe", "auth", "reserve", "auth", "invoke", "auth"])
})

test("invalid pins, wrong org, revoked function, extra arguments and abort cannot dispatch", async t => {
  const { broker, options, backend, binding, save, controller } = await fixture(t)
  for (const changes of [
    { actor: { ...actor, organizationId: "other" } }, { pin: { ...pin, digest: "0".repeat(64) } },
    { pin: { ...pin, actions: [] } }, { call: { ...read, input: { id: 0 } } },
    { call: { ...read, input: { ...read.input, organizationId: "other" } } }, { recheck: async () => false },
  ]) await assert.rejects(broker.invokeBackend({ ...options, ...changes }))
  save([{ ...binding, functions: ["read"] }])
  await assert.rejects(broker.invokeBackend({ ...options, call: write }))
  controller.abort()
  await assert.rejects(broker.invokeBackend(options))
  assert.equal(backend.calls.length, 0)
})

test("a changed or unavailable service cannot activate or return stale data", async t => {
  const { broker, options, backend, binding, save } = await fixture(t)
  const verify = () => broker.validateBackend(release, actor.organizationId)
  await verify()
  backend.description = { ...descriptor, revision: "changed" }
  await assert.rejects(verify())
  await assert.rejects(broker.invokeBackend(options))
  backend.description = descriptor
  backend.duringDescribe = () => save([{ ...binding, token: randomUUID() }])
  await assert.rejects(verify())
  save([binding])
  await assert.rejects(broker.invokeBackend(options))
  assert.deepEqual(backend.calls, [])
  save([binding])
  backend.duringDescribe = () => {}
  backend.duringInvoke = () => save([])
  await assert.rejects(broker.invokeBackend(options))
  assert.equal(backend.calls.length, 1)
})

test("same-length permission edits take effect even during rapid rewrites", async t => {
  const { broker, binding, save } = await fixture(t)
  const allowed = [binding]
  const withdrawn = [{ ...binding, organizationId: "org_else" }]
  assert.equal(JSON.stringify(allowed).length, JSON.stringify(withdrawn).length)
  for (let i = 0; i < 32; i++) {
    save(allowed)
    assert.deepEqual(broker.backendActions(release, actor.organizationId), pin.actions)
    save(withdrawn)
    assert.throws(() => broker.backendActions(release, actor.organizationId))
  }
})

test("validate output, request correlation and credential echoes before returning data", async t => {
  const { broker, options, backend, binding } = await fixture(t)
  const reply = backend.reply
  for (const value of [123, null, { error: "sensitive" }, "Bearer " + binding.token]) {
    backend.reply = requestId => reply(requestId, value)
    await assert.rejects(broker.invokeBackend(options))
  }
  backend.reply = () => reply("wrong")
  await assert.rejects(broker.invokeBackend(options))
})

test("local backend releases validate without an operator binding and refuse Den-side execution", async () => {
  const code = "export default () => ({ functions: { status: () => 'ready' } })"
  const localDescriptor = {
    protocol: "openwork.backend.v1",
    id: "local-kit",
    revision: "1",
    functions: [{
      name: "status",
      description: "Read local kit status.",
      tool: true,
      permissions: [],
      input: { type: "object", properties: {}, required: [], additionalProperties: false },
      output: { type: "string" },
    }],
  }
  const localRelease = extensionRelease.parse({
    format: 1,
    id: "local-kit",
    name: "Local Kit",
    version: "1.0.0",
    permissions: [],
    requiredPermissions: [],
    backend: {
      binding: "local",
      descriptor: localDescriptor,
      provides: { functions: ["status"], channels: [{ id: "preview", control: false }] },
      local: {
        abi: 1,
        runtime: "node",
        platforms: ["darwin", "linux", "win32"],
        programs: ["ffmpeg"],
        agentTools: ["status"],
        sha256: await sha256(code),
        code,
      },
    },
  })
  const broker = extensionServices(undefined)
  assert.deepEqual(broker.backendActions(localRelease, actor.organizationId), ["rpc-local-kit.status@1"])
  await broker.validateBackend(localRelease, actor.organizationId)
  const localPin = {
    id: "local-kit",
    name: localRelease.name,
    version: localRelease.version,
    revision: 1,
    client: false,
    localBackend: true as const,
    actions: ["rpc-local-kit.status@1"],
    digest: await extensionDigest(localRelease),
  }
  await assert.rejects(broker.invokeBackend({
    release: localRelease,
    pin: localPin,
    actor,
    call: { action: "rpc-local-kit.status@1", request: "req_local", input: {} },
    signal: new AbortController().signal,
    recheck: async () => true,
    reserve: async () => {},
  }))
  assert.throws(() => broker.providerBinding(localRelease, actor.organizationId, localPin.digest, {
    id: "viewer",
    digest: "a".repeat(64),
    permissions: ["service.local-kit.status"],
  }))
  await assert.rejects(broker.validateBackend({
    ...localRelease,
    backend: {
      ...localRelease.backend!,
      local: { ...localRelease.backend!.local!, sha256: "0".repeat(64) },
    },
  }, actor.organizationId))
})
