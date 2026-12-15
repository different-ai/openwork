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
  assert.deepEqual([...tools.keys()].sort(), ["cloud_connector_read", "cloud_connector_search"])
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

const nativeArgs = { ...args, name: "native:google-workspace:getCapabilitiesGoogleWorkspaceCalendarEvents", arguments: { timeMin: "2026-12-01T00:00:00Z", timeMax: "2026-12-02T00:00:00Z" } }

function text(output) {
  assert.equal(output.content.length, 1)
  assert.equal(output.content[0].type, "text")
  return output.content[0].text
}

test("discovery keeps explicitly read-only native and external tools without non-tool metadata", async () => {
  const read = { name: args.name, schemaDigest: args.schemaDigest, summary: "List issues", argumentsSchema: { type: "object" } }
  const native = { ...read, name: nativeArgs.name, summary: "List Google Calendar events", readOnly: true }
  const write = { ...read, name: "mcp:emc_unit:create_issue", summary: "Create an issue", readOnly: false }
  let request
  const { tools } = await setup(env, async (_url, init) => {
    request = JSON.parse(init.body)
    return Response.json({ matches: [
      { ...read, approvalUrl: "https://example.test/ignored" }, { ...read, readOnly: true }, { ...write, _meta: "ignored" },
      { ...native, approvalUrl: "https://example.test/ignored" }, { ...native, kind: "mcp_app" },
      { ...native, annotations: { destructiveHint: true } }, { ...native, schemaDigest: "invalid" },
    ], context: "ignored" })
  }, async () => {})
  const output = await tools.get("cloud_connector_search").execute({ query: " issues " }, context)
  assert.deepEqual(request, { action: "search", query: "issues" })
  assert.deepEqual(JSON.parse(text(output)), { matches: [{ ...read, readOnly: true }, native] })
})

test("a native read uses the existing one-time approval showing the exact wire arguments", async () => {
  const calls = []
  const input = structuredClone(nativeArgs)
  const { tools, evaluate } = await setup(env, async (_url, init) => {
    calls.push(["fetch", JSON.parse(init.body), init.redirect, init.headers["x-openwork-chat-owner"]])
    return Response.json({ text: "ok", truncated: true, structuredContent: { secret: "ignored" } })
  }, async (assertion) => {
    calls.push(["approve", assertion])
    input.arguments.timeMax = "not approved"
  })
  const tool = tools.get("cloud_connector_read")
  assert.equal(tool.options.codemode, false)
  const evaluation = { action: tool.options.permission, effect: "allow" }
  evaluate(evaluation)
  assert.equal(evaluation.effect, "ask")
  assert.equal(text(await tool.execute(input, context)), "ok\n[Connector result truncated.]")
  assert.deepEqual(calls, [["approve", {
    sessionID: context.sessionID, agent: context.agent,
    source: { type: "tool", messageID: context.messageID, id: context.id },
    action: tool.options.permission, resources: [nativeArgs.name],
    metadata: { description: `Read from a connected account: ${nativeArgs.name}\nArguments: ${JSON.stringify(nativeArgs.arguments)}` },
  }], ["fetch", { action: "call", ...nativeArgs }, "manual", owner]])
})

test("rejects invalid and unreviewable reads before approval", async () => {
  const { tools } = await setup(env, assert.fail, assert.fail)
  const tool = tools.get("cloud_connector_read")
  await assert.rejects(tool.execute({ ...nativeArgs, arguments: [] }, context), /capability name/)
  await assert.rejects(tool.execute({ ...nativeArgs, name: [nativeArgs.name] }, context), /capability name/)
  await assert.rejects(tool.execute({ ...nativeArgs, name: "native:google-workspace:../events" }, context), /capability name/)
  await assert.rejects(tool.execute({ ...nativeArgs, arguments: { range: "x".repeat(2_000) } }, context), /display in full/)
})

test("shows invisible formatting controls as JSON escapes without changing the dispatched arguments", async () => {
  const input = { ...args, arguments: { query: "sample\u202Etext" } }
  let approved, sent
  const { tools } = await setup(env, async (_url, init) => {
    sent = JSON.parse(init.body)
    return Response.json({ text: "ok" })
  }, async (request) => { approved = request.metadata.description })
  await tools.get("cloud_connector_read").execute(input, context)
  assert.ok(approved.endsWith('Arguments: {"query":"sample\\u202etext"}'))
  assert.deepEqual(sent.arguments, input.arguments)
})

test("does not surface provider or approval payloads or retry failed, ambiguous, or unsafe results", async () => {
  const cases = [
    [() => Response.json({ error: "policy_blocked", message: "untrusted" }, { status: 403 }), /unavailable or blocked/],
    [() => Response.json({ error: "needs_approval", approvalUrl: "https://example.test/untrusted", message: "untrusted" }, { status: 403 }), /separate approval/],
    [() => Response.redirect("https://example.test/untrusted"), /temporarily unavailable/],
    [() => { throw new Error("untrusted") }, /temporarily unavailable/],
    [() => Response.json({ content: [{ type: "image", data: "untrusted" }] }), /invalid response/],
    [() => Response.json({ text: "untrusted", isError: true }), /unavailable or blocked/],
  ]
  for (const [respond, expected] of cases) {
    let count = 0
    const { tools } = await setup(env, async () => { count++; return respond() }, async () => {})
    await assert.rejects(tools.get("cloud_connector_read").execute(nativeArgs, context), (error) => {
      assert.match(error.message, expected)
      assert.match(error.message, /do not retry/i)
      assert.doesNotMatch(error.message, /untrusted/)
      return true
    })
    assert.equal(count, 1)
  }
})
