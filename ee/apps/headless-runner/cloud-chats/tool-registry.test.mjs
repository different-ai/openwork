import assert from "node:assert/strict"
import { test } from "node:test"
import { createToolRegistry, registerRegistryTools } from "./tool-registry.mjs"

const input = { type: "object", required: ["value"], additionalProperties: false, properties: { value: { type: "string" } } }
const descriptor = {
  name: "lookup", description: "Look up a value.", input, permission: "lookup", effect: "read", target: "none",
  describe: ({ value }) => ({ resources: [value], metadata: {}, detail: value }),
  execute: async ({ value }) => value,
}
const model = () => ({ sessionID: "ses_root", rootID: "ses_root", messageID: "msg_turn", callID: "call_lookup",
  origin: "model", agent: "build", signal: new AbortController().signal })

function setup({ descriptors = [descriptor], mode = "auto", approval, ...options } = {}) {
  const requests = []
  const records = []
  const registry = createToolRegistry({ descriptors, bindings: { approval: async () => mode },
    permission: { async assert(request) { requests.push(request); return approval?.(request) } },
    audit: record => records.push(record), ...options })
  return { registry, requests, records }
}

test("a descriptor provider registers only through run; code and child callers need explicit opt-in", async () => {
  const { registry, requests } = setup({ descriptors: [], mode: "ask", providers: [registry => [{
    ...descriptor, execute: async () => registry.get("lookup").name,
  }]] })
  const tools = new Map()
  registerRegistryTools({ add: tool => tools.set(tool.name, tool) }, registry)
  const context = model()
  assert.deepEqual(await tools.get("lookup").execute({ value: "action" }, { ...context, id: context.callID }), {
    content: [{ type: "text", text: "lookup" }],
  })
  assert.deepEqual(requests.map(request => request.metadata.description), ["action"])
  for (const origin of ["code", "child"]) {
    const scope = origin === "child" ? { ...context, sessionID: "ses_child", rootAgent: "build", origin } : { ...context, origin }
    assert.deepEqual(registry.list(scope), [])
    await assert.rejects(registry.run("lookup", { value: "blocked" }, scope), /can't run from here/)
  }
})

test("unknown tools, incomplete descriptors and invalid inputs are refused before approval", async () => {
  const { registry, requests } = setup({ descriptors: [descriptor,
    { ...descriptor, name: "missing-detail", describe: undefined },
    { ...descriptor, name: "unknown-effect", effect: "other" },
    { ...descriptor, name: "unknown-target", target: "other" },
  ], mode: "ask" })
  assert.deepEqual(registry.list(model()).map(tool => tool.name), ["lookup"])
  for (const name of ["unknown", "missing-detail", "unknown-effect", "unknown-target"]) {
    await assert.rejects(registry.run(name, { value: "x" }, model()), /not available/)
  }
  await assert.rejects(registry.run("lookup", { value: 1 }, model()), /required fields/)
  await assert.rejects(registry.run("lookup", { value: "x", unexpected: true }, model()), /required fields/)
  assert.deepEqual(requests, [])
})
