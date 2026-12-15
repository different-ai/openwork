import assert from "node:assert/strict"
import { registerHooks } from "node:module"
import { delimiter, join } from "node:path"
import { pathToFileURL } from "node:url"
import { test } from "node:test"

const hook = registerHooks({ resolve(specifier, context, nextResolve) {
  try {
    return nextResolve(specifier, context)
  } catch (error) {
    if (specifier !== "@opencode/plugin" || error.code !== "ERR_MODULE_NOT_FOUND") throw error
    for (const directory of (process.env.NODE_PATH ?? "").split(delimiter).filter(Boolean)) {
      try {
        const parentURL = pathToFileURL(join(directory, "connectors.test.mjs")).href
        return nextResolve(specifier, { ...context, parentURL })
      } catch (failure) {
        if (failure.code !== "ERR_MODULE_NOT_FOUND") throw failure
      }
    }
    throw error
  }
} })
const { connectorPlugin } = await import("./connectors.mjs").finally(() => hook.deregister())

const env = { OPENWORK_CHAT_DEN_URL: "http://127.0.0.1:1234", OPENWORK_CHAT_DEN_TOKEN: "unit-service-token" }
const owner = "org_unit:usr_unit"
const context = { sessionID: "ses_unit", messageID: "msg_unit", id: "call_unit", agent: "build", signal: new AbortController().signal }
const args = { name: "mcp:emc_unit:list_issues", schemaDigest: `sha256:${"0".repeat(64)}`, arguments: { limit: 1 } }

async function setup(config, fetcher, approve) {
  const tools = new Map()
  let evaluate
  await connectorPlugin(config, owner, fetcher).setup({
    permission: { hook: async (name, callback) => { assert.equal(name, "evaluate"); evaluate = callback }, assert: approve },
    tool: { transform: async (callback) => callback({ add: (tool) => tools.set(tool.name, tool) }) },
  })
  return { tools, evaluate }
}

test("registers no tools without a configured local Den URL and token", async () => {
  for (const config of [{}, { ...env, OPENWORK_CHAT_DEN_TOKEN: undefined }, { ...env, OPENWORK_CHAT_DEN_URL: "https://example.test" }]) {
    const { tools } = await setup(config, assert.fail, assert.fail)
    assert.equal(tools.size, 0)
  }
})

test("native deny survives, an existing allow is downgraded, and rejection never dispatches", async () => {
  const { tools, evaluate } = await setup(env, assert.fail, async () => { throw new Error("Denied by user") })
  const tool = tools.get("cloud_connector_read")
  assert.equal(tool.options.codemode, false)
  const allow = { action: tool.options.permission, effect: "allow" }
  const deny = { ...allow, effect: "deny" }
  evaluate(allow)
  evaluate(deny)
  assert.equal(allow.effect, "ask")
  assert.equal(deny.effect, "deny")
  await assert.rejects(tool.execute(args, context), /Denied by user/)
  await assert.rejects(tools.get("cloud_connector_search").execute({ query: "issues" }, context), /Denied by user/)
})

test("only the approved arguments reach Den; no redirect, credentials, or metadata in output", async () => {
  let approved = false
  const { tools } = await setup(env, async (url, init) => {
    assert.ok(approved)
    assert.equal(url, `${env.OPENWORK_CHAT_DEN_URL}/v1/internal/cloud-chats/mcp`)
    assert.equal(init.redirect, "manual")
    assert.equal(init.headers.authorization, `Bearer ${env.OPENWORK_CHAT_DEN_TOKEN}`)
    assert.equal(init.headers["x-openwork-chat-owner"], owner)
    assert.deepEqual(JSON.parse(init.body), { action: "call", ...args })
    return Response.json({ text: "result", truncated: false, _meta: "ignored" })
  }, async (input) => {
    assert.deepEqual(input.source, { type: "tool", messageID: context.messageID, id: context.id })
    assert.deepEqual(input.resources, [args.name])
    assert.ok(input.metadata.description.includes(JSON.stringify(args.arguments)))
    approved = true
  })
  const output = await tools.get("cloud_connector_read").execute({ ...args, owner: "ignored" }, context)
  assert.deepEqual(output, { content: [{ type: "text", text: "result" }] })
})

test("does not dispatch when cancelled during approval", async () => {
  const controller = new AbortController()
  const { tools } = await setup(env, assert.fail, async () => controller.abort())
  await assert.rejects(tools.get("cloud_connector_read").execute(args, { ...context, signal: controller.signal }), { name: "AbortError" })
})
