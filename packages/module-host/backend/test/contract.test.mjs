import { workspaceContext } from "../workspace.mjs"
import test from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { actionFor, parseDescriptor, describeBackend, reviewDescriptor, validated } from "../contract.mjs"
import meetings from "../examples/meetings.json" with { type: "json" }

function changed(fn) {
  const value = structuredClone(meetings)
  fn(value, value.functions[0])
  return value
}

test("discovery matches the offline review with named arguments and explicit tools", async () => {
  const review = reviewDescriptor(meetings)
  assert.deepEqual(await describeBackend({describe: async () => meetings}), review)
  assert.deepEqual(review.actions, ["rpc-meetings.search-meetings@1", "rpc-meetings.get-meeting@1"])
  assert.deepEqual(review.permissions, ["storage.read"])
  assert.deepEqual(review.tools, ["searchMeetings", "getMeeting"])
  assert.throws(() => review.descriptor.functions[0].permissions.push("storage.write"))
  assert.equal(reviewDescriptor(review.descriptor).digest, review.digest)
  assert.notEqual(reviewDescriptor(changed(d => d.revision = "2")).digest, review.digest)
  assert.notEqual(reviewDescriptor(changed((_, fn) => fn.tool = false)).digest, review.digest)
  assert.equal(actionFor("example", "setHTTPServer"), "rpc-example.set-http-server@1")
})

test("closed schemas reject unsupported and ambiguous contracts before approval", () => {
  for (const edit of [
    d => d.protocol = "v2", d => d.id = "vendor.name", d => d.revision = 1,
    d => d.functions.push(d.functions[0]), d => d.functions = [],
    (d, fn) => { fn.name = "getURL"; d.functions[1].name = "getUrl" },
    (_, fn) => fn.input.properties.query = { $ref: "file:///unused" },
    (_, fn) => fn.output.items.properties.title.pattern = ".*",
    (_, fn) => fn.input.required = ["unknown"], (_, fn) => fn.output.type = "arrayish",
    (_, fn) => fn.input.additionalProperties = true, (_, fn) => fn.input = { type: "number" },
    (_, fn) => fn.input.required = null, (_, fn) => fn.name = "then", (_, fn) => fn.tool = "false",
    (_, fn) => fn.output = {anyOf:[]}, (_, fn) => fn.name = "constructor",
    (_, fn) => fn.permissions = ["storage.write","storage.write"],
    (_, fn) => fn.permissions = ["shell.exec"], (_, fn) => fn.binding = "https://example.invalid",
    (_, fn) => fn.input.properties = JSON.parse('{"__proto__":{"type":"string"}}'),
    (_, fn) => fn.input.properties.query = {const:Infinity},
  ]) assert.throws(() => parseDescriptor(changed(edit)), {code:"invalid_descriptor"})
})

test("validate exact input, nested output and nullable results with bounded plain JSON", () => {
  const [search, get] = parseDescriptor(meetings).functions
  assert.deepEqual(validated(search.input, {query:"agenda"}), {query:"agenda"})
  assert.equal(validated(get.output, null, true), null)
  assert.deepEqual(validated(search.output, [{id:"1",title:"Staff"}], true), [{id:"1",title:"Staff"}])
  assert.throws(() => validated(search.output, [{id:"1",title:"Staff",private:true}], true), {code:"invalid_result"})
  assert.throws(() => validated(get.output, {id:"1",title:"Staff"}, true), {code:"invalid_result"})
  for (const input of [undefined, null, {query:5}, {}, {query:"",actorId:"spoof"}, {query:"x".repeat(1048576)}]) {
    assert.throws(() => validated(search.input, input), {code:"invalid"})
  }
  let touched = false
  assert.throws(() => validated(search.input, {get query() { touched = true; return "hidden" }}), {code:"invalid"})
  assert.equal(touched, false)
  const integer = {type:"integer"}
  assert.equal(validated(integer, 42), 42)
  for (const n of [Infinity, NaN, 1.2, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => validated(integer, n), {code:"invalid"})
  }
})

test("review only reads JSON and refuses client generation for a stale digest", () => {
  const run = (...args) => spawnSync(process.execPath, ["cli.mjs",...args], {
    cwd:fileURLToPath(new URL("../", import.meta.url)), encoding:"utf8",
  })
  const review = run("review", "examples/meetings.json")
  assert.equal(review.status, 0, review.stderr)
  assert.deepEqual(JSON.parse(review.stdout), reviewDescriptor(meetings))
  const stale = run("client","examples/meetings.json","0".repeat(64))
  assert.equal(stale.status, 1)
  assert.equal(stale.stdout, "")
  assert.match(stale.stderr, /review_changed/)
})

test("documented envelopes match the Office tool and the optional workspace view", () => {
  const doc = readFileSync(new URL("../CONTRACT.md", import.meta.url), "utf8")
  const blocks = Array.from(doc.matchAll(/^```json\n([\s\S]*?)^```/gm), match => JSON.parse(match[1]))
  assert.equal(blocks.length, 3)
  const [call, reply, view] = blocks
  const context = workspaceContext(view, new AbortController().signal)
  const room = context.workspace.open(view.id)
  assert.equal(room.can(["data", "notes"], "create"), true)
  assert.throws(() => room.collection("notes").create({ text: "check only" }))
  assert.equal(context.close(), undefined)
  const policy = JSON.parse(readFileSync(new URL("../examples/office.json", import.meta.url), "utf8"))
  const descriptor = parseDescriptor(meetings)
  const fn = descriptor.functions.find(fn => fn.name === call.name)
  assert.ok(fn.tool && policy.tools.includes(call.name))
  assert.equal(call.protocol, descriptor.protocol)
  assert.equal(call.id, descriptor.id)
  assert.equal(call.revision, descriptor.revision)
  assert.deepEqual(call.permissions, fn.permissions)
  assert.deepEqual(call.actor, {
    ...policy.delegate, kind: "agent", organizationId: policy.organizationId, installationId: policy.installationId,
  })
  assert.equal(call.requestId, reply.requestId)
  assert.deepEqual(validated(fn.input, call.input), { id: "m1" })
  assert.equal(validated(fn.output, reply.result, true).id, call.input.id)
})
