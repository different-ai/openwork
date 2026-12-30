import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"
import ts from "typescript"
import { connect } from "../../client.mjs"
import { createHost } from "../../host.mjs"
import { listen } from "../../http.mjs"
import { operation } from "../../protocol.mjs"
import { operationInput, parseDescriptor, reviewDescriptor, validated } from "../contract.mjs"
import meetings from "../examples/meetings.json" with { type: "json" }
import { generateClient } from "../generate.mjs"

const closed = (properties, required) => ({
  type: "object", properties, ...(required && { required }), additionalProperties: false,
})
const probe = {
  name: "checkStatus", description: "PRIVATE_DESCRIPTION", permissions: [], tool: false,
  input: closed({
    count: { type: "integer" }, score: { type: "number" }, pinned: { type: "boolean" },
    state: { anyOf: [{ const: "ready" }, { const: 3 }, { const: false }, { const: null }] },
  }, ["count"]),
  output: { anyOf: [closed({ ok: { const: true } }, ["ok"]), { type: "null" }] },
}
const quotedKey = 'a"\\</script>\u2028'
const quotedValue = '"; throw new Error("injected"); //\u2029'
const quoted = {
  ...probe, name: "echoLabels", input: closed({ [quotedKey]: { const: quotedValue } }, [quotedKey]),
  output: { type: "array", items: { anyOf: [{ const: quotedValue }, { const: -0.5 }, { type: "null" }] } },
}
const extended = { ...meetings, functions: [...meetings.functions, probe, quoted, {
  ...probe, name: "ping", input: closed({}), output: { const: "pong" },
}] }

async function load(t, descriptor = meetings) {
  const dir = await mkdtemp(join(tmpdir(), "backend-client-"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, "client.mts")
  const source = generateClient(descriptor)
  await writeFile(file, source)
  const { createClient } = await import(pathToFileURL(file).href)
  return { createClient, dir, source }
}

test("the standalone TypeScript client compiles with connect and rejects incorrect calls and result types", async t => {
  const { dir, source } = await load(t, extended)
  assert.equal(source, generateClient(parseDescriptor(extended)))
  assert.doesNotMatch(source, /^\s*import\b|PRIVATE_DESCRIPTION|storage\.read|Authorization|\/v1\//m)
  const usage = join(dir, "consumer.mts")
  const connection = fileURLToPath(new URL("../../client.mjs", import.meta.url))
  await writeFile(usage, `
    import { createClient } from "./client.mts"
    import { connect } from ${JSON.stringify(connection)}
    const client = createClient(connect("https://example.invalid", "test"))
    const signal = new AbortController().signal
    export const rows: { id: string, title: string }[] = await client.searchMeetings({ query: "work" }, { request: "a", signal })
    export const note: string | undefined = (await client.getMeeting({ id: "1" }))?.notes
    export const pong: "pong" = await client.ping({})
    export const status: { ok: true } | null = await client.checkStatus({ count: 1, score: 1.5, state: false })
    await client.checkStatus({ count: 2 })
    export const labels: Array<${JSON.stringify(quotedValue)} | -0.5 | null> =
      await client.echoLabels({ [${JSON.stringify(quotedKey)}]: ${JSON.stringify(quotedValue)} })
    // @ts-expect-error Missing query.
    await client.searchMeetings({})
    // @ts-expect-error Extra property on a closed input.
    await client.searchMeetings({ query: "work", memberId: "other" })
    // @ts-expect-error Empty objects also reject extra properties.
    await client.ping({ extra: 1 })
    // @ts-expect-error Invalid literal in the union.
    await client.checkStatus({ count: 1, state: "pending" })
    // @ts-expect-error Input has the wrong type.
    await client.getMeeting({ id: 1 })
    // @ts-expect-error Cannot assume that this result is non-null.
    export const title = (await client.getMeeting({ id: "1" })).title
    // @ts-expect-error Transport metadata is controlled by the host.
    await client.ping({}, { actor: "someone" })
    // @ts-expect-error Unreviewed function.
    await client.deleteMeeting({ id: "1" })
  `)
  const program = ts.createProgram([usage], {
    strict: true, exactOptionalPropertyTypes: true, noUncheckedIndexedAccess: true, noUnusedLocals: true,
    allowJs: true, noEmit: true, allowImportingTsExtensions: true, skipLibCheck: true, types: [],
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
  })
  assert.deepEqual(ts.getPreEmitDiagnostics(program).map(d => [
    d.code, d.file?.getLineAndCharacterOfPosition(d.start ?? 0).line, ts.flattenDiagnosticMessageText(d.messageText, "\n"),
  ]), [])
})

test("the approved CLI digest gives reproducible client source across property orderings", () => {
  const { digest } = reviewDescriptor(meetings)
  const generated = execFileSync(process.execPath, ["cli.mjs", "client", "examples/meetings.json", digest], {
    cwd: new URL("../", import.meta.url), encoding: "utf8",
  })
  const reversed = structuredClone(meetings)
  const row = reversed.functions[0].output.items
  row.properties = Object.fromEntries(Object.entries(row.properties).reverse())
  assert.equal(reviewDescriptor(reversed).digest, digest)
  assert.equal(generateClient(reversed), generated)
})

test("connect sends only the reviewed action, input, and retry ID in the broker request", async t => {
  const { createClient } = await load(t)
  const calls = []
  const row = { id: "1", title: "Planning" }
  const connection = connect("https://example.invalid", "test", async (url, init) => {
    assert.equal(url, "https://example.invalid/v1/call")
    assert.equal(init.headers.Authorization, "Bearer test")
    calls.push(JSON.parse(init.body))
    return Response.json([row])
  })
  const client = createClient(connection)
  assert.deepEqual(Object.keys(client).sort(), ["getMeeting", "searchMeetings"])
  assert.ok(Object.isFrozen(client))
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(await client.searchMeetings({ query: "plan" }, { request: "lookup:1" }), [row])
    assert.deepEqual(calls[i], { action: "rpc-meetings.search-meetings@1", input: { query: "plan" }, request: "lookup:1" })
  }
  connection.close()
  await assert.rejects(client.searchMeetings({ query: "plan" }), { name: "AbortError" })
})

test("a generated client uses the real loopback broker and loses access when the scoped grant is revoked", async t => {
  const { createClient } = await load(t)
  const { descriptor, actions } = reviewDescriptor(meetings)
  const host = createHost()
  const server = await listen(host)
  t.after(async () => { await server.close(); host.close() })
  const calls = []
  host.register({
    id: "rpc-" + descriptor.id,
    operations: descriptor.functions.map((fn, i) => operation(actions[i], fn.description, operationInput(fn.input),
      ({ identity, request }, input) => {
        calls.push({ identity, request, input })
        return fn.name === "searchMeetings" ? [{ id: "1", title: input.query }] : null
      }, { visibility: "external" })),
  })
  const who = { org: "demo", actor: "member", app: "office" }
  host.configure(who.org, { permitted: actions })
  host.install(who.org, who.app, { allowed: actions })
  host.account(who.org, who.actor, { member: who.actor, kind: "person", allowed: actions })
  const grant = host.issue({ ...who, actions: [actions[0]] })
  const connection = connect(server.origin, grant)
  t.after(connection.close)
  const client = createClient(connection)
  assert.deepEqual((await connection.discover()).operations.map(op => op.action), [actions[0]])
  const input = { query: "Planning" }
  assert.deepEqual(await client.searchMeetings(input, { request: "lookup-01" }), [{ id: "1", title: "Planning" }])
  await assert.rejects(client.getMeeting({ id: "1" }), { code: "missing_permission", status: 403 })
  assert.equal(host.revoke(grant), true)
  await assert.rejects(client.searchMeetings(input), { code: "invalid_credential", status: 401 })
  assert.deepEqual(calls, [{ identity: { ...who, kind: "person", member: who.actor }, request: "lookup-01", input }])
})

test("bad requests, cancellation, stale results and broker denials preserve the transport boundary", async t => {
  const { createClient } = await load(t)
  const controller = new AbortController()
  const { signal } = controller
  const pending = Promise.withResolvers()
  const calls = []
  const client = createClient({ call(...args) { calls.push(args); return pending.promise } })
  await assert.rejects(client.getMeeting({ id: "1" }, { request: "bad id" }), /request ID/)
  await assert.rejects(client.getMeeting({ id: "1" }, { signal: AbortSignal.abort() }), { name: "AbortError" })
  assert.equal(calls.length, 0)
  const late = client.getMeeting({ id: "1" }, { signal, actor: "other" })
  assert.equal(calls.length, 1)
  assert.equal(calls[0][0], "rpc-meetings.get-meeting@1")
  assert.equal(calls[0][2].signal, signal)
  assert.match(calls[0][2].request, /^[\da-f-]{36}$/)
  assert.equal(calls[0][2].actor, undefined)
  controller.abort()
  pending.resolve(null)
  await assert.rejects(late, { name: "AbortError" })
  const denial = new Error("revoked")
  const revoked = createClient({ async call() { throw denial } })
  await assert.rejects(revoked.getMeeting({ id: "1" }), error => error === denial)
})

test("both boundaries enforce the host's closed schemas and bounded JSON without executing accessors", async t => {
  const { createClient } = await load(t, extended)
  const { input, output } = parseDescriptor(extended).functions.find(fn => fn.name === "checkStatus")
  const calls = []
  let reply = { ok: true }
  const client = createClient({ async call(_action, value) { calls.push(value); return reply } })
  for (const state of ["ready", 3, false, null]) {
    const request = { count: 0, score: 1.5, pinned: false, state }
    const result = await client.checkStatus(request)
    assert.deepEqual(calls.at(-1), validated(input, request))
    assert.deepEqual(result, validated(output, reply))
    assert.notEqual(calls.at(-1), request)
    assert.notEqual(result, reply)
  }
  let reads = 0
  const getter = () => { reads++; throw new Error("private") }
  const cycle = { count: 1 }
  cycle.state = cycle
  for (const bad of [
    null, {}, [], { count: 1.1 }, { count: 2 ** 53 }, { count: NaN }, { count: 1, score: Infinity },
    { count: 1, pinned: "yes" }, { count: 1, state: true }, { count: 1, extra: 1 }, { count: 1, state: undefined },
    { count: 1, toJSON: getter }, { count: 1, [Symbol()]: true }, Object.create({ count: 1 }),
    Object.defineProperty({}, "count", { get: getter, enumerable: true }), cycle,
  ]) {
    assert.throws(() => validated(input, bad))
    await assert.rejects(client.checkStatus(bad), /^TypeError: Invalid OpenWork backend input\.$/)
  }
  await assert.rejects(client.searchMeetings({ query: "é".repeat(524_288) }), /backend input/)
  assert.equal(calls.length, 4)
  for (reply of [false, { ok: false }, { ok: true, other: true }, Object.defineProperty({ ok: true }, "secret", { get: getter })]) {
    assert.throws(() => validated(output, reply, true))
    await assert.rejects(client.checkStatus({ count: 1 }), /^TypeError: Invalid OpenWork backend output\.$/)
  }
  for (reply of [new Array(1), Array(10_001).fill({ id: "1", title: "x" }), [{ id: "1", title: "x", notes: "private" }]]) {
    await assert.rejects(client.searchMeetings({ query: "plan" }), /backend output/)
  }
  assert.equal(reads, 0)
})

test("large unions share the host's evaluation budget, including unsuccessful branches", async t => {
  const output = { type: "array", items: { anyOf: Array.from({ length: 64 }, (_, i) => ({ const: i })) } }
  const { createClient } = await load(t, { ...meetings, functions: [{ ...probe, output }] })
  const client = createClient({ async call(_action, { count }) { return Array(count).fill(63) } })
  assert.deepEqual(await client.checkStatus({ count: 7_000 }), validated(output, Array(7_000).fill(63), true))
  assert.throws(() => validated(output, Array(8_000).fill(63), true), { code: "invalid_result" })
  await assert.rejects(client.checkStatus({ count: 8_000 }), /backend output/)
})

test("only parsed descriptors contribute code and strings remain inert literal data", async t => {
  for (const bad of [
    { name: "then" }, { name: "run() {}" }, { endpoint: "private" }, { output: { $ref: "remote" } },
    { input: { ...probe.input, additionalProperties: true } }, { output: { type: "string", maxLength: 1 } },
  ]) {
    assert.throws(() => generateClient({ ...meetings, functions: [{ ...probe, ...bad }] }), { code: "invalid_descriptor" })
  }
  const { createClient, source } = await load(t, { ...meetings, functions: [quoted] })
  assert.doesNotMatch(source, /<\/script>|[\u2028\u2029]/)
  const client = createClient({ async call(_action, input) { return [input[quotedKey], -0.5, null] } })
  assert.deepEqual(await client.echoLabels({ [quotedKey]: quotedValue }), [quotedValue, -0.5, null])
})
