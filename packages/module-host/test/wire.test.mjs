import assert from "node:assert/strict"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { build } from "esbuild"
import { z } from "zod"
import { operation, parse } from "../protocol.mjs"
import { decode, encode } from "../source/wire-client.mjs"
import { schemas } from "../source/wire.mjs"

const field = (name, type, optional = false) => ({ name, type, optional })
const object = (...fields) => ({ kind: "object", fields })
const array = items => ({ kind: "array", items })
const literal = value => ({ kind: "literal", value })
const union = (...variants) => ({ kind: "union", variants })
const text = { kind: "string" }
const number = { kind: "number" }
const nullable = { kind: "null" }
const line = object(field("text", text), field("score", number, true))
const signature = {
  name: "summarize", title: "Summarize", action: "notes.summarize@1", tool: false,
  parameters: [field("lines", array(line)), field("format", union(literal("short"), literal("full")), true),
    field("save", { kind: "boolean" }, true)],
  result: union(object(field("summary", text)), nullable),
}

test("operation discovery publishes closed named inputs and the declared output", () => {
  const { input, output } = schemas(signature)
  const op = operation(signature.action, signature.title, input, () => null)
  const { schema } = op.description
  assert.equal(schema.additionalProperties, false)
  assert.deepEqual(schema.required, ["lines"])
  assert.equal(schema.properties.lines.maxItems, 10_000)
  assert.equal(schema.properties.lines.items.additionalProperties, false)
  assert.deepEqual(schema.properties.lines.items.required, ["text"])
  assert.deepEqual(schema.properties.format.anyOf.map(option => option.const), ["short", "full"])
  const result = z.toJSONSchema(output, { io: "output" })
  assert.equal(result.anyOf[0].additionalProperties, false)
  assert.deepEqual(result.anyOf[0].required, ["summary"])
  assert.equal(result.anyOf[1].type, "null")
})

test("positional arguments cross the boundary by name, omitting only optional parameters", () => {
  const { input, output } = schemas(signature)
  const lines = [{ text: "A" }, { text: "B", score: 0 }]
  for (const args of [[lines], [lines, "short"], [lines, undefined, false]]) {
    const named = encode(signature, args)
    assert.deepEqual(named, { lines, ...(args[1] && { format: args[1] }), ...(args.length > 2 && { save: false }) })
    const parsed = parse(input, JSON.parse(JSON.stringify(named)))
    assert.deepEqual(signature.parameters.map(p => parsed[p.name]), [lines, args[1], args[2]])
  }
  for (const value of [null, { summary: "Done" }]) {
    assert.deepEqual(decode(signature, JSON.parse(JSON.stringify(parse(output, value)))), value)
  }
  for (const args of [[], [undefined], [lines, "other"], [lines, null], [lines, "short", false, undefined]]) {
    assert.throws(() => encode(signature, args), /arguments/)
  }
  for (const named of [{}, { lines, format: undefined }, { lines, extra: true }]) {
    assert.equal(input.safeParse(named).success, false)
  }
})

test("only void uses null on the wire and returns undefined to callers", () => {
  const method = { parameters: [], result: { kind: "void" } }
  const { input, output } = schemas(method)
  assert.deepEqual(input.parse(encode(method, [])), {})
  assert.throws(() => encode(method, [undefined]))
  assert.equal(z.toJSONSchema(output, { io: "output" }).type, "null")
  assert.equal(decode(method, output.parse(null)), undefined)
  assert.equal(decode({ result: nullable }, null), null)
  for (const value of [undefined, false, 0, ""]) {
    assert.throws(() => decode(method, value))
    assert.equal(output.safeParse(value).success, false)
  }
})

function rejects(type, values) {
  const method = { parameters: [field("value", type)], result: type }
  const { input, output } = schemas(method)
  for (const value of values) {
    assert.throws(() => encode(method, [value]), { name: "TypeError", message: /^The arguments do not match the RPC signature\.$/ })
    assert.throws(() => decode(method, value), { name: "TypeError", message: /^The result does not match the RPC signature\.$/ })
    assert.throws(() => parse(input, { value }), { code: "invalid" })
    assert.throws(() => parse(output, value), { code: "invalid" })
  }
}

test("both ends reject invalid unions, nested extra keys, non-finite numbers and lossy JSON", () => {
  rejects(number, [NaN, Infinity, -Infinity, "1", 1n, undefined, new Number(1)])
  rejects(union(literal(0), literal(true), nullable), [false, 1, "true", "0", "null"])
  rejects(array(line), [[{ text: "ok", extra: "private" }], [{ text: "x", score: undefined }], [{ score: 1 }]])
  rejects(array(number), [new Array(1), [undefined], Object.assign([1], { extra: true }),
    new Uint8Array([1]), new (class extends Array {})(1, 2)])
  rejects(object(), [new Date(), new Map(), new (class {})(), Object.create({ extra: true }),
    { [Symbol("private")]: 1 }, Object.defineProperty({}, "hidden", { value: 1 })])
})

test("the browser bundle has no imports and agrees with the published server schemas", async () => {
  const { outputFiles, metafile } = await build({
    entryPoints: [fileURLToPath(new URL("../source/wire-client.mjs", import.meta.url))],
    platform: "browser", format: "esm", bundle: true, minify: true, write: false, metafile: true,
  })
  assert.equal(Object.keys(metafile.inputs).length, 1)
  assert.deepEqual(Object.values(metafile.outputs)[0].imports, [])
  const browser = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64"))
  const primitives = [text, number, { kind: "boolean" }, nullable, literal(2)]
  const base = [...primitives, union(...primitives, literal("a"))]
  const types = [...base, ...base.map(array), ...base.flatMap(type => [object(field("a", type)), object(field("a", type, true))])]
  const options = ["", "a", "0", 0, 1, 2, true, false, null, undefined, Infinity, NaN, 1n, {}, []]
  const values = options.flatMap(a => [a, { a }, [a], { a, extra: 1 }])
  const attempt = fn => {
    try { return { success: true, data: fn() } }
    catch { return { success: false } }
  }
  for (const type of types) {
    const method = { parameters: [field("value", type)], result: type }
    const { input, output } = schemas(method)
    for (const value of values) {
      assert.deepEqual(attempt(() => browser.encode(method, [value])), attempt(() => input.parse({ value })))
      assert.deepEqual(attempt(() => browser.decode(method, value)), attempt(() => output.parse(value)))
    }
  }
})

test("an invalid batch yields one bounded diagnostic without user data", () => {
  const result = array(union(...Array.from({ length: 16 }, (_, i) => literal(i))))
  const { output } = schemas({ parameters: [], result })
  const rejected = output.safeParse(Array(100).fill({ private: "private" }))
  assert.equal(rejected.error.issues.length, 1)
  assert.ok(rejected.error.message.length < 256)
  assert.doesNotMatch(rejected.error.message, /private/)
})

test("dangerous keys and accessors never reach a handler or serializer", () => {
  let reads = 0
  const fail = () => { reads++; throw new Error("private") }
  rejects(line, [{ get text() { return fail() } }, { text: "ok", toJSON: fail },
    new Proxy({}, { ownKeys: () => { throw new Error("private") } }),
    ...["__proto__", "prototype", "constructor", "toString"].map(key => ({ text: "ok", [key]: true }))])
  rejects(array(number), [Object.defineProperty([0], "0", { get: fail })])
  assert.equal(reads, 0)
})

test("structurally shared data is copied, cycles and oversized payloads fail closed", () => {
  const row = { text: "original" }
  const named = encode(signature, [[row, row]])
  row.text = "mutated"
  assert.deepEqual(named.lines, [{ text: "original" }, { text: "original" }])
  row.self = row
  rejects(line, [row])
  const limit = "é".repeat(524_287)
  assert.equal(decode({ result: text }, limit), limit)
  rejects(text, ["a".repeat(1_048_576), "é".repeat(524_288), "\n".repeat(524_288)])
  rejects(array(number), [Array(10_001).fill(0)])
  rejects(array(array(number)), [Array(10).fill(Array(10_000).fill(0))])
  let type = number
  let value = 0
  for (let i = 0; i < 65; i++) {
    type = array(type)
    value = [value]
  }
  rejects(type, [value])
})

test("invalid descriptors cannot register open schemas or shadow prototype properties", () => {
  for (const name of ["__proto__", "constructor", "prototype", "toJSON", "toString", "a\nb", "x".repeat(129)]) {
    assert.throws(() => schemas({ parameters: [field(name, text)], result: text }), /field/)
  }
  assert.throws(() => schemas({ parameters: [field("a", text), field("a", text)], result: text }), /field/)
  for (const result of [object(field("bad", { kind: "void" })), union(), { kind: "any" }, literal(Infinity)]) {
    assert.throws(() => schemas({ parameters: [], result }), /Unsupported/)
  }
})
