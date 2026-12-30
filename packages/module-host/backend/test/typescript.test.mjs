import assert from "node:assert/strict"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { review } from "../../source/build.mjs"
import { signatures } from "../../source/signatures.mjs"
import { schemas } from "../../source/wire.mjs"
import { describeBackend, protocol, reviewDescriptor, validated } from "../contract.mjs"
import { generateClient } from "../generate.mjs"
import { descriptorFromTypeScript, typescriptBackend } from "../typescript.mjs"

const person = {
  organizationId: "local", installationId: "office", memberId: "member", actorId: "member", kind: "person",
}
const agent = { ...person, kind: "agent", actorId: "assistant" }
const lookup = {
  name: "lookup", title: "Lookup", action: "rpc-items.lookup@1", tool: true,
  parameters: [{ name: "key", type: { kind: "string" }, optional: false }], result: { kind: "string" },
}
const service = { id: "items", functions: [lookup], permissions: ["identity.read", "storage.read"] }
const call = {
  protocol, id: "items", revision: "1", name: "lookup", actor: person, requestId: "request-1",
  input: { key: "draft" }, permissions: service.permissions,
}

test("the real handoff build describes all named exports and a trusted operator runs its compiled countWords", async () => {
  const file = fileURLToPath(new URL("../../../../examples/modules/composition/handoff.json", import.meta.url))
  const { metadata, server, digest } = await review(file)
  const [entry] = metadata.services
  const descriptor = descriptorFromTypeScript(entry, digest)
  const reviewed = reviewDescriptor(descriptor)
  assert.deepEqual(reviewed.actions, entry.functions.map(fn => fn.action))
  assert.deepEqual(reviewed.tools, ["countWords", "readHandoff"])
  assert.equal(descriptor.functions.length, 5)
  for (const fn of descriptor.functions) {
    const native = entry.functions.find(f => f.name === fn.name)
    assert.equal(fn.description, native.description ?? native.title)
    assert.deepEqual(fn.permissions, [...entry.permissions].sort())
    assert.equal(fn.input.additionalProperties, false)
  }
  const summarize = descriptor.functions.find(fn => fn.name === "summarize")
  assert.deepEqual(summarize.input.required, ["id"])
  assert.deepEqual(summarize.input.properties.expectedRevision, { type: "number" })
  assert.doesNotMatch(JSON.stringify(descriptor), /server\.ts|files|handlers|digest/)
  assert.doesNotMatch(generateClient(descriptor), /storage\.write|Use a note between|server\.ts/)

  // Only this test operator loads the reviewed fixture. The adapter receives metadata and dispatch.
  const { default: [source] } = await import("data:text/javascript;base64," + Buffer.from(server).toString("base64"))
  const handlers = await source.load()
  let ran = 0
  const backend = typescriptBackend(entry, digest, async ({ name, input }) => {
    ran++
    assert.equal(name, "countWords")
    return handlers.countWords(input.text)
  })
  assert.deepEqual(await describeBackend(backend), reviewed)
  const request = {
    ...call, id: entry.id, revision: digest, name: "countWords", permissions: reviewed.permissions,
    input: { text: "One two three" },
  }
  assert.deepEqual(await backend.invoke(request), { words: 3 })
  await assert.rejects(backend.invoke({ ...request, actor: agent }), { code: "access_denied" })
  assert.equal(ran, 1)
})

test("compiler-inferred signatures match native wire schemas for optional, union, nullable and void types", async t => {
  const dir = await mkdtemp(join(tmpdir(), "backend-ts-"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, "server.ts")
  await writeFile(file, `
    type Row = { label: string, score?: number | null, flag: true | "skip" | 7 }
    export async function echo(rows: Row[], saved?: boolean): Promise<Row[] | null> {
      return saved ? rows : null
    }
    export async function clear(): Promise<void> {}
  `)
  const metadata = { id: "items", permissions: [], functions: await signatures(file, "items") }
  const descriptor = descriptorFromTypeScript(metadata, "2")
  const [clear, echo] = descriptor.functions
  const native = schemas(metadata.functions[1])
  const rows = [{ label: "x", flag: true }, { label: "y", score: null, flag: "skip" }, { label: "z", score: 0, flag: 7 }]
  for (const input of [{ rows }, { rows: [], saved: false }, { rows, saved: true }]) {
    assert.deepEqual(validated(echo.input, input), native.input.parse(input))
  }
  for (const result of [null, rows, []]) assert.deepEqual(validated(echo.output, result, true), native.output.parse(result))
  for (const input of [{}, { rows, saved: undefined }, { rows, extra: true }, { rows, saved: 1 }]) {
    assert.equal(native.input.safeParse(input).success, false)
    assert.throws(() => validated(echo.input, input), { code: "invalid" })
  }
  for (const bad of [[{ label: "x" }], [{ ...rows[0], flag: false }], [{ ...rows[1], extra: 1 }], [null], undefined]) {
    assert.equal(native.output.safeParse(bad).success, false)
    assert.throws(() => validated(echo.output, bad, true), { code: "invalid_result" })
  }
  assert.deepEqual(clear.input, { type: "object", properties: {}, required: [], additionalProperties: false })
  assert.deepEqual(clear.output, { type: "null" })
  const backend = typescriptBackend(metadata, "2", async () => undefined)
  const request = { ...call, revision: "2", name: "clear", input: {}, permissions: [] }
  assert.equal(await backend.invoke(request), schemas(metadata.functions[0]).output.parse(null))
  await assert.rejects(backend.invoke({ ...request, name: "echo", input: { rows } }), { code: "invalid_result" })
})

test("unknown, legacy, ambiguous and malformed service metadata fail closed without reading getters", () => {
  const field = lookup.parameters[0]
  for (const change of [
    { action: "rpc-other.lookup@1" }, { tool: "true" }, { permissions: [] }, { title: null },
    { parameters: [field, field] }, { parameters: [{ ...field, optional: 1 }] },
    { parameters: [{ ...field, name: "__proto__" }] }, { parameters: [{ ...field, type: { kind: "void" } }] },
    { result: { kind: "any" } }, { result: { kind: "number", minimum: 2 } },
    { result: { kind: "array", items: { kind: "void" } } }, { result: { kind: "object", fields: [field, field] } },
    { result: { kind: "union", variants: [{ kind: "null" }] } }, { result: { kind: "literal", value: {} } },
  ]) {
    assert.throws(() => descriptorFromTypeScript({ ...service, functions: [{ ...lookup, ...change }] }, "1"),
      { code: "invalid_descriptor" })
  }
  let touched = false
  for (const invalid of [
    null, { id: "items", permissions: [] }, { ...service, handlers: {} }, { ...service, functions: [] },
    { ...service, digest: "wrong" }, { ...service, entry: "legacy.js" }, { ...service, files: ["file", 1] },
    { ...service, permissions: ["network"] }, { ...service, functions: [lookup, lookup] },
    { ...service, get functions() { touched = true; return [lookup] } },
  ]) assert.throws(() => descriptorFromTypeScript(invalid, "1"), { code: "invalid_descriptor" })
  assert.equal(touched, false)
  assert.throws(() => descriptorFromTypeScript(service, ""), { code: "invalid_descriptor" })
  assert.throws(() => typescriptBackend(service, "1", {}), { code: "invalid_backend" })
})

test("only scoped host calls reach dispatch, with detached values and no browser credentials", async () => {
  const calls = []
  const metadata = structuredClone(service)
  const backend = typescriptBackend(metadata, "1", async (data, options) => {
    calls.push([data, options])
    return "saved"
  })
  metadata.permissions.push("storage.write")
  metadata.functions[0].tool = false
  const signal = new AbortController().signal
  assert.equal(await backend.invoke({ ...call, actor: agent }, { signal }), "saved")
  const [[data, options]] = calls
  assert.deepEqual(data, {
    name: "lookup", input: call.input, actor: agent, requestId: call.requestId, permissions: service.permissions,
  })
  assert.equal(options.signal, signal)
  assert.notEqual(data.input, call.input)
  assert.notEqual(data.actor, agent)
  assert.ok(Object.isFrozen(data.actor) && Object.isFrozen(data.permissions))
  for (const changed of [
    { protocol: "other" }, { id: "other" }, { revision: "2" }, { name: "unknown" }, { requestId: "bad id" },
    { actor: { ...person, actorId: "other" } }, { actor: { ...agent, actorId: agent.memberId } },
    { actor: { ...person, kind: "hook" } }, { actor: { ...agent, credential: "secret" } },
    { credential: "secret" }, { permissions: [] }, { permissions: ["identity.read", "identity.read"] },
    { permissions: [...service.permissions, "storage.write"] }, { input: { key: "k", actor: agent } },
  ]) await assert.rejects(backend.invoke({ ...call, ...changed }))
  assert.equal(calls.length, 1)
  for (const restricted of [
    { ...service, functions: [{ ...lookup, tool: false }] }, { ...service, permissions: ["blobs.read"] },
  ]) {
    const target = typescriptBackend(restricted, "1", async () => "private")
    await assert.rejects(target.invoke({ ...call, permissions: restricted.permissions, actor: agent }), { code: "access_denied" })
  }
})

test("dispatch failure, cancellation and invalid results never release implementation details", { timeout: 3000 }, async () => {
  const pending = Promise.withResolvers()
  const controller = new AbortController()
  let count = 0
  const backend = typescriptBackend(service, "1", async () => { count++; return pending.promise })
  const signal = AbortSignal.abort()
  await assert.rejects(backend.describe({ signal }), { code: "cancelled" })
  await assert.rejects(backend.invoke(call, { signal }), { code: "cancelled" })
  const late = backend.invoke(call, { signal: controller.signal })
  controller.abort()
  await assert.rejects(late, { code: "cancelled" })
  pending.resolve("stale")
  assert.equal(count, 1)
  const failed = typescriptBackend(service, "1", async () => { throw new Error("private") })
  await assert.rejects(failed.invoke(call), err => err.code === "backend_failed" && !err.message.includes("private"))
  const malformed = typescriptBackend(service, "1", async () => ({ secret: "private" }))
  await assert.rejects(malformed.invoke(call), err => err.code === "invalid_result" && !err.message.includes("private"))
})
