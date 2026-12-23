import assert from "node:assert/strict"
import { EventEmitter, on } from "node:events"
import { registerHooks } from "node:module"
import { delimiter, join } from "node:path"
import { pathToFileURL } from "node:url"
import { test } from "node:test"
import { createToolRegistry } from "./tool-registry.mjs"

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
const { connectorPlugin, connectorDescriptors } = await import("./connectors.mjs").finally(() => hook.deregister())

const env = { OPENWORK_CHAT_DEN_URL: "http://127.0.0.1:1234", OPENWORK_CHAT_DEN_TOKEN: "unit-service-token" }
const owner = "org_unit:usr_unit"
const context = { sessionID: "ses_unit", messageID: "msg_unit", id: "call_unit", agent: "build", signal: new AbortController().signal }
const args = { name: "mcp:emc_unit:list_issues", schemaDigest: `sha256:${"0".repeat(64)}`, arguments: { limit: 1 } }

test("catalog searches never prompt, reads follow chat mode and provider refusals are not retried", async () => {
  for (const mode of ["auto", "ask"]) {
    let prompts = 0, calls = 0
    const descriptors = connectorDescriptors(env, owner, undefined, async (_url, init) => {
      calls++
      if (JSON.parse(init.body).action === "search") return Response.json({ matches: [] })
      if (calls === 7) return Response.json({ error: "needs_approval" }, { status: 403 })
      return Response.json({ text: "repository", truncated: false })
    })
    const registry = createToolRegistry({ descriptors, bindings: { approval: async () => mode },
      permission: { async assert() { prompts++ } } })
    const run = (name, input) => registry.run(name, input, { ...context, rootID: context.sessionID, origin: "model", callID: `call_${calls}` })
    for (const query of ["repo", "repository", "github", "archive", "download"]) {
      await run("cloud_connector_search", { query, includeWrites: query === "repo" })
    }
    assert.equal(prompts, 0)
    await run("cloud_connector_read", args)
    await assert.rejects(run("cloud_connector_read", args), /separate approval/)
    assert.equal(prompts, mode === "auto" ? 0 : 2)
    assert.equal(calls, 7)
  }
})

async function setup(config, fetcher, approve, storage) {
  const tools = new Map()
  const events = new EventEmitter()
  let evaluate
  await connectorPlugin(config, owner, fetcher, storage).setup({
    event: { async *subscribe({ signal }) { for await (const [event] of on(events, "event", { signal })) yield event } },
    permission: { hook: async (name, callback) => { assert.equal(name, "evaluate"); evaluate = callback }, async assert(request) {
      const id = "per_test_once"
      events.emit("event", { type: "permission.asked", data: { ...request, id } })
      const reply = await approve(request) ?? "once"
      events.emit("event", { type: "permission.replied", data: { sessionID: request.sessionID, requestID: id, reply } })
    } },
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

const writeArgs = { ...args, name: "mcp:emc_second:create_issue", arguments: { title: "Before\u202eafter", body: "a\nb" } }
const registryContext = { ...context, callID: context.id, origin: "model" }
const writeTool = "cloud_connector_act"

function memoryStorage(initial) {
  const saved = new Map(initial)
  let current = Promise.resolve()
  const storage = {
    async get(key) { return structuredClone(saved.get(key)) },
    async put(key, value) { saved.set(key, structuredClone(value)) },
    transaction(fn) {
      const next = current.then(() => fn(storage))
      current = next.catch(() => undefined)
      return next
    },
  }
  return { storage, saved }
}

test("write discovery preserves full schemas within the combined budget without provider metadata", async () => {
  const argumentsSchema = { type: "object", properties: { title: { type: "string", description: "Title. ".repeat(1600) } }, required: ["title"] }
  const match = { name: writeArgs.name, schemaDigest: writeArgs.schemaDigest, argumentsSchema,
    summary: "Create an issue", readOnly: false, annotations: { destructiveHint: true } }
  const { tools } = await setup(env, async (_url, init) => {
    assert.deepEqual(JSON.parse(init.body), { action: "search", query: "issues", includeWrites: true })
    return Response.json({ matches: Array.from({ length: 10 }, (_, i) => ({
      ...match, name: `${match.name}_${i}`, annotations: { ...match.annotations, untrusted: true }, _meta: "ignored",
    })) })
  }, assert.fail)
  const output = await tools.get("cloud_connector_search").execute({ query: "issues", includeWrites: true }, context)
  const { matches } = JSON.parse(text(output))
  assert.equal(matches.length, 7)
  assert.deepEqual(matches[0], { ...match, name: `${match.name}_0` })
})

test("write descriptors are external and send only the action authorized by the matching one-time decision", async () => {
  const { storage } = memoryStorage()
  const descriptors = connectorDescriptors(env, owner, storage, assert.fail)
  assert.deepEqual(descriptors.map(({ name, effect, target, permission }) => [name, effect, target, permission]), [
    ["cloud_connector_search", "read", "connector", "openwork.cloud.connector"],
    ["cloud_connector_read", "read", "connector", "openwork.cloud.connector"],
    [writeTool, "external", "connector", "openwork.cloud.connector"],
  ])
  const descriptor = descriptors.find(tool => tool.name === writeTool)
  await assert.rejects(descriptor.execute(writeArgs, registryContext), /no verified one-time approval/)
  await assert.rejects(descriptor.execute(writeArgs, { ...registryContext, approval: {
    requestId: "per_other", approvedAt: new Date().toISOString(), detail: descriptor.describe(args).detail,
  } }), /no verified one-time approval/)
  const input = structuredClone(writeArgs)
  let approved = false
  const { tools } = await setup(env, async (_url, init) => {
    assert.ok(approved)
    const { idempotencyKey, approval, ...wire } = JSON.parse(init.body)
    assert.deepEqual(wire, { action: "call", ...writeArgs, write: true })
    assert.match(idempotencyKey, /^[a-f0-9]{64}$/)
    assert.equal(approval.requestId, "per_test_once")
    assert.ok(Number.isFinite(Date.parse(approval.approvedAt)))
    return Response.json({ outcome: "completed", text: "Created one issue" })
  }, async (request) => {
    assert.deepEqual(request.resources, [writeArgs.name])
    assert.equal(request.metadata.description, `Run a connector action that may change your connected account: ${writeArgs.name}\nArguments: {"title":"Before\\u202eafter","body":"a\\nb"}`)
    input.name = "mcp:emc_other:create_issue"
    input.arguments.title = "Not approved"
    approved = true
  }, storage)
  assert.equal(text(await tools.get(writeTool).execute(input, context)), "Created one issue")
})

test("denied and non-once write decisions never dispatch", async () => {
  const { storage } = memoryStorage()
  const denied = await setup(env, assert.fail, async () => { throw new Error("Denied by user") }, storage)
  await assert.rejects(denied.tools.get(writeTool).execute(writeArgs, context), /Denied by user/)
  const remembered = await setup(env, assert.fail, async () => "always", storage)
  await assert.rejects(remembered.tools.get(writeTool).execute(writeArgs, context), /no verified one-time approval/)
})

test("Plan and actions that cannot be shown in full are refused before asking", async () => {
  const { storage } = memoryStorage()
  const { tools } = await setup(env, assert.fail, assert.fail, storage)
  const tool = tools.get(writeTool)
  await assert.rejects(tool.execute(writeArgs, { ...context, agent: "plan" }), /Plan is read-only/)
  await assert.rejects(tool.execute({ ...writeArgs, arguments: { text: "\u200c".repeat(400) } }, context), /display in full/)
})

test("completed, pending, unknown and blocked write receipts prevent replay after restart", async () => {
  const cases = [
    [() => Response.json({ outcome: "completed", text: "one result" }), "done", "one result"],
    [() => Response.json({ error: "outcome_unknown" }, { status: 409 }), "unknown", /Could not confirm.*Do not retry/],
    [() => { throw new Error("untrusted") }, "unknown", /Could not confirm.*Do not retry/],
    [() => Response.json({ error: "needs_approval" }, { status: 403 }), "failed", /separate approval.*Do not retry/],
    [() => Response.json({ error: "not_allowed" }, { status: 403 }), "failed", /do not have access.*Do not retry/],
    [() => Response.json({ error: "policy_blocked" }, { status: 403 }), "failed", /organization blocked.*Do not retry/],
  ]
  for (const [response, state, expected] of cases) {
    const { storage, saved } = memoryStorage()
    let pending
    let count = 0
    const { tools } = await setup(env, async () => {
      pending = structuredClone(saved)
      count++
      return response()
    }, async () => {}, storage)
    const check = async (call) => {
      if (typeof expected === "string") assert.equal(text(await call), expected)
      else await assert.rejects(call, expected)
    }
    await check(tools.get(writeTool).execute(writeArgs, context))
    assert.equal(count, 1)
    assert.deepEqual([...saved.values()].map(entry => entry.state), [state])
    const restarted = await setup(env, assert.fail, assert.fail, memoryStorage(saved).storage)
    await check(restarted.tools.get(writeTool).execute(writeArgs, context))
    const descriptor = connectorDescriptors(env, owner, memoryStorage(saved).storage, assert.fail).find(tool => tool.name === writeTool)
    await check(descriptor.execute(writeArgs, registryContext))
    await assert.rejects(descriptor.execute({ ...writeArgs, arguments: {} }, registryContext), /belongs to another action/)
    const interrupted = connectorDescriptors(env, owner, memoryStorage(pending).storage, assert.fail).find(tool => tool.name === writeTool)
    await assert.rejects(interrupted.execute(writeArgs, registryContext), /Could not confirm.*Do not retry/)
  }
})
