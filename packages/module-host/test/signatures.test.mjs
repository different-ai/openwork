import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { signatures } from "../source/signatures.mjs"

async function fixture(t, files = {}) {
  const dir = await mkdtemp(join(tmpdir(), "server-signatures-"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const entry = join(dir, "server.ts")
  for (const [file, text] of Object.entries(files)) await writeFile(join(dir, file), text)
  return async (text, id = "notes") => {
    await writeFile(entry, text)
    return signatures(entry, id)
  }
}

const string = { kind: "string" }
const number = { kind: "number" }
const boolean = { kind: "boolean" }
const literal = value => ({ kind: "literal", value })
const field = (name, type, optional = false) => ({ name, type, optional })

test("review reads only the public TS contract, preserves optional fields and never executes source", async t => {
  const inspect = await fixture(t, {
    "feature.ts": `
      type Ref = string
      export interface Draft { title: Ref; options?: { pinned: boolean; labels?: readonly string[] } }
      const secret = "private-value"
      /** @tool */
      export async function internalSave(id: Ref, draft: Draft, revision?: number): Promise<"added" | "updated"> {
        if (secret) return "added"
        return "updated"
      }
      export async function unused() { return secret }
    `,
  })
  const source = `
    throw new Error("do not execute")
    export type * from "./feature"
    export type { Draft, unused as OnlyAType } from "./feature"
    export { internalSave as saveNote } from "./feature"
    export type Status = "ready"
    export interface Health { ok: boolean }
    /** Private prose about a tool and @tooling. */
    export const flush = async (force = false): Promise<void> => {}
  `
  const expected = [
    { name: "flush", action: "rpc-notes.flush@1", title: "Flush", tool: false,
      parameters: [field("force", boolean, true)], result: { kind: "void" } },
    { name: "saveNote", action: "rpc-notes.save-note@1", title: "Save note", tool: true,
      parameters: [
        field("id", string),
        field("draft", { kind: "object", fields: [
          field("title", string),
          field("options", { kind: "object", fields: [
            field("pinned", boolean), field("labels", { kind: "array", items: string }, true),
          ] }, true),
        ] }),
        field("revision", number, true),
      ],
      result: { kind: "union", variants: [literal("added"), literal("updated")] } },
  ]
  const result = await inspect(source)
  assert.deepEqual(result, expected)
  assert.deepEqual(await inspect(source), expected)
  assert.deepEqual(JSON.parse(JSON.stringify(result)), expected)
})

test("SDK and Node types are available outside the repository, with contextual and inferred return types", async t => {
  const inspect = await fixture(t, {
    "tsconfig.json": '{"compilerOptions":{"strict":false,"paths":{"@openwork/module-host/server":["./fake"]}}}',
    "fake.ts": "export const identity = null",
  })
  const methods = await inspect(`
    import { identity, models, request, storage } from "@openwork/module-host/server"
    import { basename } from "node:path"
    /** @tool */
    export const ask: (prompt: string) => Promise<{text: string, cents: number}> = async prompt => {
      const {text, cents} = await models.generate(prompt)
      return {text, cents}
    }
    export async function lookup(key: string) {
      const name = basename(key)
      const rev = (await storage.get(name))?.revision ?? 0
      return { name, rev, cancelled: request().signal.aborted, trace: process.env.NODE_ENV === "test" }
    }
    export async function who() { return identity() }
  `)
  assert.equal(methods[0].tool, true)
  assert.deepEqual(methods[0].parameters, [field("prompt", string)])
  assert.deepEqual(methods[0].result, { kind: "object", fields: [field("text", string), field("cents", number)] })
  assert.deepEqual(methods[1].result, { kind: "object", fields: [
    field("name", string), field("rev", number), field("cancelled", boolean), field("trace", boolean),
  ] })
  assert.deepEqual(methods[2].result.fields.map(f => f.name), ["organizationId", "appId", "memberId", "actorId", "kind"])
})

test("a local alias preserves literal data, nullability and nested discriminated unions", async t => {
  const inspect = await fixture(t)
  const [method] = await inspect(`
    type Outcome = { ok: true; code: 200 } | { ok: false; reason: null }
    async function compute(values: Array<Outcome>, note?: string | null) { return values }
    export { compute as getHTTPStatus }
  `)
  assert.equal(method.action, "rpc-notes.get-http-status@1")
  assert.equal(method.tool, false)
  assert.deepEqual(method.result, { kind: "array", items: { kind: "union", variants: [
    { kind: "object", fields: [field("ok", literal(true)), field("code", literal(200))] },
    { kind: "object", fields: [field("ok", literal(false)), field("reason", { kind: "null" })] },
  ] } })
  assert.deepEqual(method.parameters[0], field("values", method.result))
  assert.equal(method.parameters[1].optional, true)
  assert.deepEqual(method.parameters[1].type.variants.map(v => v.kind).sort(), ["null", "string"])
})

test("inferred object unions keep each branch closed, including parenthesized async arrows", async t => {
  const inspect = await fixture(t)
  const [method] = await inspect(`
    export const lookup = (async (active = false, id: string) => {
      if (active) return { ok: true, id } as const
      return { ok: false, reason: "inactive" } as const
    }) satisfies (active: boolean | undefined, id: string) => Promise<object>
  `)
  assert.deepEqual(method.parameters, [field("active", boolean, true), field("id", string)])
  assert.deepEqual(method.result, { kind: "union", variants: [
    { kind: "object", fields: [field("ok", literal(true)), field("id", string)] },
    { kind: "object", fields: [field("ok", literal(false)), field("reason", literal("inactive"))] },
  ] })
})

test("compiler diagnostics identify the source location without disclosing private data", async t => {
  const inspect = await fixture(t, { "private-helper.ts": 'export const token: number = "private-value"' })
  for (const [source, reason] of [
    ['export async function bad(): Promise<number> { return "private-value" }', /TS2322 in server entry at 1:/],
    ['import { token } from "./private-helper"; export async function read() { return token }', /TS2322 in server dependency at 1:/],
    ['export async function bad(privateParameter) { return "value" }', /TS7006/],
    ['import { secret } from "./private-file"; export async function bad() { return secret }', /TS2307/],
  ]) {
    await assert.rejects(inspect(source), error => {
      assert.match(error.message, reason)
      assert.doesNotMatch(error.message, /private|helper|token|secret|server-signatures|\.ts\b/i)
      return true
    })
  }
})

test("rejects ambiguous and unsupported value exports before publication", async t => {
  const inspect = await fixture(t, { "part.ts": "export async function read() { return true }" })
  for (const [source, reason] of [
    ["export type T = string", /at least one/],
    ['export * from "./part"', /Wildcard/],
    ['export * as api from "./part"', /namespace/],
    ['export async function save() {}; module.exports.run = save', /CommonJS/],
    ['export async function save() {}; exports.run = save', /CommonJS/],
    ['export const dynamic = Math.random() ? async () => 1 : async () => 2', /async named function/],
    ['export { read as delete } from "./part"', /lowerCamelCase/],
    ['export { read as await } from "./part"', /lowerCamelCase/],
    ['export default async function save() {}', /lowerCamelCase|named/],
    ['export const api = { save: async () => {} }', /async named function/],
    ['export function sync() { return Promise.resolve(1) }', /async named function/],
    ['export let mutable = async () => true', /async named function/],
    ['export async function generic<T>(item: T) { return item }', /generic type parameters/],
    ['export function get(id: string): Promise<string>; export async function get(id: string) { return id }', /overloads/],
    ['export async function rest(...args: string[]) {}', /rest/],
    ['export async function nested({value}: {value: string}) {}', /destructuring/],
    ['export async function bound(this: {id: string}) {}', /this parameter/],
    ['export async function withSignal(signal: AbortSignal) {}', /closed data object|ordinary data fields|declared fields/],
    ['/** @tool */ export const one = async () => 1, two = async () => 2', /own declaration/],
    ['/** @tool false */ export async function misleading() {}', /bare/],
  ]) await assert.rejects(inspect(source), reason, source)
})

test("unsafe names, action collisions and oversized signatures fail review", async t => {
  const inspect = await fixture(t)
  for (const key of ["then", "constructor", "prototype", "valueOf", "UpperCase", "snake_case", "a".repeat(65)]) {
    await assert.rejects(inspect("export async function " + key + "() {}"), /lowerCamelCase/)
  }
  await assert.rejects(inspect("export async function save(constructor: string) {}"), /forbidden/)
  await assert.rejects(inspect("export async function save(data: { __proto__: boolean }) {}"), /forbidden/)
  await assert.rejects(inspect("export async function getURL() {}; export async function getUrl() {}"), /collides/)
  await assert.rejects(inspect("export async function " + "a".repeat(64) + "() {}", "b".repeat(64)), /oversized action/)
  const args = Array.from({ length: 17 }, (_, i) => "p" + i + ": string").join(", ")
  await assert.rejects(inspect("export async function huge(" + args + ") {}"), /16 ordinary parameters/)
  const functions = Array.from({ length: 65 }, (_, i) => "export async function f" + i + "() {}").join("\n")
  await assert.rejects(inspect(functions), /64 functions/)
})

test("unsupported wire types never degrade to unconstrained validators", async t => {
  const inspect = await fixture(t)
  for (const type of [
    "any", "unknown", "never", "void", "number | undefined", "{flag?: boolean | undefined}", "bigint", "symbol", "Date", "Uint8Array",
    "Record<string, number>", "string & {readonly tag:true}", "[]", "[string, number]", "{}", "object",
    "{ entries: Array<{raw: any}> }", "{ method(): void }", "{ get value(): string }", "() => string",
  ]) {
    await assert.rejects(inspect("export async function save(data: " + type + ") {}"), /save\.data/, type)
  }
  await assert.rejects(inspect("type Node = { next?: Node }; export async function save(data: Node) {}"), /recursive/)
  await assert.rejects(inspect("class Box { id = 1 }; export async function save() { return new Box() }"), /closed data object/)
  await assert.rejects(inspect("export async function save(): Promise<unknown> { return 1 }"), /result cannot be any or unknown/)
  await assert.rejects(inspect("export async function save(): Promise<string | void> {}"), /result has an unsupported type/)
  const deep = "Array<".repeat(30) + "number" + ">".repeat(30)
  await assert.rejects(inspect("export async function save(data: " + deep + ") {}"), /depth limit/)
})

test("only opted-in functions publish their reviewed JSDoc summary to tool discovery", async t => {
  const inspect = await fixture(t, {})
  const contracts = await inspect(`
    /** Private implementation hint. */
    export async function ordinary() { return 1 }
    /** Search saved titles.
     * Read details using the matching ID.
     * @tool
     */
    export async function searchNotes(term: string) { return [term] }
  `)
  assert.equal(contracts.find(row => row.name === "ordinary").description, undefined)
  assert.equal(contracts.find(row => row.name === "searchNotes").description, "Search saved titles. Read details using the matching ID.")
  await assert.rejects(() => inspect("/** " + "A".repeat(1025) + "\n * @tool\n */\nexport async function longText() {}"), /plain-text tool description/)
})
