import assert from "node:assert/strict"
import { test } from "node:test"
import { createProvider, remoteBackend } from "@openwork/module-host/backend"
import descriptor from "../workerd/echo.json" with { type: "json" }

const token = "browser-fixture-only"
const provider = { id: "echo", digest: "1".repeat(64), revision: 1 }
const consumer = { id: "viewer", digest: "2".repeat(64), revision: 1 }
const actor = { organizationId: "demo", kind: "person", memberId: "alex" }
const channel = {
  protocol: "openwork.channel.v1", provider, consumer, actor, channel: "tab", mode: "watch", lease: "a".repeat(64),
}
const connect = (server, credential = token) => remoteBackend({
  origin: "https://provider.invalid", token: credential, fetch: request => server.fetch(request),
})

test("only the bound audience and lease owner can read or release a view", async t => {
  let opened = 0, disposed = 0
  const server = createProvider({
    organizationId: "demo", token, descriptor, maxLeases: 1,
    channels: { tab({ signal }) {
      opened++
      signal.addEventListener("abort", () => disposed++)
      return { next: () => Uint8Array.of(10, 40) }
    } },
  })
  t.after(() => server.close())
  const client = connect(server)
  const call = (op, overrides) => client.channel({ ...channel, operation: { op }, ...overrides })
  await assert.rejects(connect(server, "other").describe())
  await assert.rejects(call("open", { actor: { ...actor, organizationId: "other" } }))
  await assert.rejects(call("open", { provider: { ...provider, id: "different" } }))
  await assert.rejects(call("open", { actor: { ...actor, kind: "agent" } }))
  assert.equal(opened, 0)
  await call("open")
  await assert.rejects(call("open"))
  await assert.rejects(call("open", { lease: "b".repeat(64) }))
  for (const scope of [
    { actor: { ...actor, memberId: "other" } }, { mode: "control" }, { consumer: { ...consumer, revision: 2 } },
    { provider: { ...provider, digest: "f".repeat(64) } },
  ]) {
    await assert.rejects(call("next", scope))
    await assert.rejects(call("close", scope))
  }
  assert.equal(opened, 1)
  assert.equal(disposed, 0)
  assert.deepEqual(await call("next"), Uint8Array.of(10, 40))
  await call("close")
  assert.equal(disposed, 1)
  await assert.rejects(call("next"))
  await call("open", { lease: "b".repeat(64) })
  server.close()
  server.close()
  assert.equal(disposed, 2)
  await assert.rejects(call("open"))
})

test("a closed lease aborts a pending frame and allows no late output", async () => {
  const started = Promise.withResolvers()
  const server = createProvider({
    organizationId: "demo", token, descriptor,
    channels: { tab: () => ({
      next: signal => new Promise(resolve => {
        signal.addEventListener("abort", () => resolve(Uint8Array.of(99)), { once: true })
        started.resolve()
      }),
    }) },
  })
  const client = connect(server)
  const call = op => client.channel({ ...channel, operation: { op } })
  await call("open")
  const reading = call("next")
  await started.promise
  await assert.rejects(call("next"))
  server.close()
  await assert.rejects(reading)
})

test("workspace bindings are isolated, invocation-scoped and fail closed", async t => {
  const { workspace } = await import("@openwork/module-host/server")
  const first = crypto.randomUUID(), second = crypto.randomUUID()
  const held = []
  const server = createProvider({
    token, organizationId: "demo", descriptor,
    functions: { async echo({ text }, ctx) {
      const room = ctx.workspace.open(text)
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(workspace.open(text).id, text)
      assert.throws(() => workspace.open(text === first ? second : first))
      const notes = room.collection("notes")
      held.push(notes)
      assert.throws(() => notes.list())
      if (text === second) assert.throws(() => notes.create({ text }))
      else notes.create({ text })
      return text
    } },
  })
  t.after(() => server.close())
  const client = connect(server)
  const call = text => ({ protocol: descriptor.protocol, name: "echo", id: descriptor.id, revision: descriptor.revision,
    requestId: crypto.randomUUID(), actor: { ...actor, actorId: actor.memberId, installationId: descriptor.id },
    input: { text }, permissions: [] })
  const [a, b] = await Promise.all([first, second].map(id => client.invokeWorkspace(call(id), {
    id, collection: "notes", installationRevision: 1, permissions: ["create"], write: id === first, rows: [],
  })))
  assert.equal(a.result, first)
  assert.equal(a.mutation.data.text, first)
  assert.equal(b.result, second)
  assert.equal(b.mutation, undefined)
  for (const notes of held) assert.throws(() => notes.create({ text: "late" }))
  await assert.rejects(client.invoke(call(first)))
  assert.throws(() => workspace.open(first))
})
