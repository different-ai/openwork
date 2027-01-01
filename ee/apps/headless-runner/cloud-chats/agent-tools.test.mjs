import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { test } from "node:test"
import { createAgentTools } from "./agent-tools.mjs"
import { createToolRegistry, registerRegistryTools } from "./tool-registry.mjs"

const env = { OPENWORK_CHAT_CATALOG: "1", OPENWORK_CHAT_DEN_URL: "http://127.0.0.1:8789", OPENWORK_CHAT_DEN_TOKEN: "fixture-token" }
const owner = "org_fixture:usr_fixture"
const inputSchema = { type: "object", required: ["title"], properties: { title: { type: "string" } }, additionalProperties: false }
const entry = (name, effect = "read", extras) => ({ name, title: effect === "write" ? "Create an artifact" : "Read an artifact", description: "Fixture tool", inputSchema, effect, ...extras })
const manifest = tools => ({ version: `sha256:${"a".repeat(64)}`, tools })
const args = { title: "Sample calculator" }
const approvedAt = "2026-01-01T00:00:00.000Z"
const approvalReceipt = { requestId: "per_fixture", approvedAt }
const approveTool = request => ({ ...approvalReceipt, detail: request.metadata.description })
const launch = { connectionId: "fixture_app", toolName: "open_app", resourceUri: "ui://fixture/app", arguments: { input: { value: 1 } } }
const context = (agent, callID = "call_fixture") => ({ agent, origin: "model", sessionID: "ses_fixture", messageID: "msg_fixture", callID, signal: new AbortController().signal })

function storageFixture() {
  const data = new Map()
  let tail = Promise.resolve()
  const storage = {
    get: async key => structuredClone(data.get(key)),
    put: async (key, value) => data.set(key, structuredClone(value)),
    transaction(run) {
      const operation = tail.then(() => run(storage))
      tail = operation.catch(() => {})
      return operation
    },
  }
  return storage
}

async function fixture({ mode = "auto", storage = storageFixture(), payload = manifest([entry("read_app"), entry("create_app", "write")]),
  response = () => Response.json({ text: "Done" }), descriptors, nativeTools, approve = approveTool } = {}) {
  const calls = []
  const approvals = []
  const bridge = createAgentTools(env, owner, storage, async (url, init) => {
    assert.equal(new URL(url).origin, env.OPENWORK_CHAT_DEN_URL)
    assert.equal(init.headers.authorization, "Bearer fixture-token")
    assert.equal(init.headers["x-openwork-chat-drive"], url.includes("/agent/") ? "1" : undefined)
    assert.equal(init.headers["x-openwork-chat-owner"], owner)
    assert.equal(init.redirect, "manual")
    if (url.endsWith("/agent/manifest")) {
      assert.equal(init.method, "GET")
      return Response.json(payload)
    }
    if (url.endsWith("/skills")) {
      assert.equal(init.method, "POST")
      const { action, query } = JSON.parse(init.body)
      assert.equal(action, "list")
      if (query === "cob_hidden") return Response.json({ skills: [] })
      assert.equal(query, "cob_fixture")
      return Response.json({ skills: [{ name: "weekly-summary-abcd1234", title: "Weekly summary", description: "Weekly notes", capability: "plugin:fixture:cob_fixture" }] })
    }
    assert.ok(url.endsWith("/agent/call"))
    assert.equal(init.method, "POST")
    assert.equal(init.headers["content-type"], "application/json")
    const wire = JSON.parse(init.body)
    calls.push(wire)
    return await response(wire)
  })
  const loaded = await bridge.loadManifest()
  const registry = createToolRegistry({ descriptors, bindings: { approval: async () => mode },
    permission: { assert(request) { approvals.push(request); return approve(request) } },
    providers: [registry => bridge.descriptors(loaded)(registry, { nativeTools })],
  })
  return { storage, bridge, loaded, registry, calls, approvals }
}

const text = result => result.content[0].text

test("manifest validates entries and does not shadow registry or native tools", async () => {
  const valid = entry("read_app")
  const { loaded, registry } = await fixture({ payload: manifest([null, {}, entry("Read-App"), entry("x".repeat(65)),
    entry("bad_effect", "external"), entry("bad_title", "read", { title: 5 }), entry("bad_description", "read", { description: " " }),
    entry("bad_input", "read", { inputSchema: [] }), entry("bad_schema", "read", { inputSchema: { type: "invalid" } }),
    entry("cloud_skill_get"), entry("execute"), entry("constructor"), entry("read"), entry("question"), valid, entry("read_app", "write")]),
  descriptors: [{ name: "read" }], nativeTools: [{ id: "question", name: "question" }],
  })
  assert.deepEqual(loaded.tools, [entry("read"), entry("question"), valid])
  assert.deepEqual(registry.list().map(({ name, input, description }) => ({ name, input, description })), [
    { name: "read_app", input: inputSchema, description: valid.description },
  ])
  for (const payload of [null, { version: "bad", tools: [] }, manifest({}), manifest(Array.from({ length: 25 }, () => valid)), manifest([entry("oversize", "read", { description: "a".repeat(512 * 1024) })])]) {
    const { loaded, registry } = await fixture({ payload })
    assert.equal(loaded, null)
    assert.deepEqual(registry.list(), [])
  }
  assert.ok(createAgentTools({ ...env, OPENWORK_CHAT_CATALOG: "0" }, owner))
  assert.ok(createAgentTools({ ...env, OPENWORK_CHAT_MODEL_URL: "http://127.0.0.1:9000" }, owner))
  assert.equal(createAgentTools({ ...env, OPENWORK_CHAT_DEN_URL: undefined }, owner), null)
})

test("manifest normalizes repairable schemas and skips tools that still have provider problems", async () => {
  const combined = {
    type: "object", anyOf: [inputSchema, { type: "object", properties: { count: { type: "integer" } }, required: ["count"] }],
  }
  const { loaded, registry, calls } = await fixture({ payload: manifest([
    entry("combined", "read", { inputSchema: combined }),
    entry("nested_ref", "read", { inputSchema: { type: "object", properties: { title: { $ref: "#/$defs/title" } }, $defs: { title: { type: "string" } } } }),
    entry("large_bound", "read", { inputSchema: { type: "object", properties: { title: { type: "string", maxLength: 32_001 } } } }),
    entry("read_app"),
  ]) })
  assert.deepEqual(loaded.tools.map(tool => tool.name), ["combined", "read_app"])
  const safe = registry.get("combined").input
  assert.equal(safe.type, "object")
  assert.equal(Object.hasOwn(safe, "anyOf"), false)
  assert.deepEqual(safe.properties, { title: { type: "string" }, count: { type: "integer" } })
  assert.equal(text(await registry.run("combined", { count: 3 }, context("build"))), "Done")
  assert.deepEqual(calls[0].arguments, { count: 3 })
})

test("a manifest load times out after its own five-second deadline even with an unresponsive transport", async t => {
  const timeout = new AbortController()
  t.mock.method(AbortSignal, "timeout", ms => {
    assert.equal(ms, 5_000)
    return timeout.signal
  })
  const entered = Promise.withResolvers()
  const unresponsive = Promise.withResolvers()
  const bridge = createAgentTools(env, owner, storageFixture(), (_url, { signal }) => {
    assert.equal(signal, timeout.signal)
    entered.resolve()
    return unresponsive.promise
  })
  const loaded = bridge.loadManifest()
  await entered.promise
  timeout.abort()
  assert.equal(await loaded, null)
  assert.equal(await bridge.loadSnapshot(), null)
})

test("registry applies Build and Plan scopes and Ask and Auto modes to shared agent tools", async () => {
  for (const mode of ["auto", "ask"]) for (const agent of ["build", "plan"]) {
    const { registry, calls, approvals } = await fixture({ mode })
    assert.equal(text(await registry.run("read_app", args, context(agent))), "Done")
    assert.deepEqual(calls[0], { name: "read_app", arguments: args, agent })
    const scope = context(agent, "call_write")
    if (agent === "plan") {
      assert.ok(!registry.list(scope).some(tool => tool.name === "create_app"))
      await assert.rejects(registry.run("create_app", args, scope), { message: "Plan is read-only. Switch to Build to make changes." })
    } else {
      assert.equal(text(await registry.run("create_app", args, scope)), "Done")
      const digest = createHash("sha256").update(JSON.stringify([scope.sessionID, scope.messageID, scope.callID])).digest("hex")
      assert.deepEqual(calls[1], { name: "create_app", arguments: args, agent, idempotencyKey: digest, approval: approvalReceipt })
      assert.equal(approvals.at(-1).metadata.description, "Create an artifact: Sample calculator\nIt uses no connected tools.")
    }
    assert.equal(calls.length, agent === "build" ? 2 : 1)
    assert.equal(approvals.length, Number(mode === "ask") + Number(agent === "build"))
  }
  const { registry, calls } = await fixture({ mode: "ask", approve: () => { throw new Error("No approval") } })
  await assert.rejects(registry.run("create_app", args, context("build")), /No approval/)
  assert.deepEqual(calls, [])
  const unverified = await fixture({ approve: () => undefined })
  await assert.rejects(unverified.registry.run("create_app", args, context("build")), /no verified one-time approval/)
  assert.deepEqual(unverified.calls, [])
})

test("shared agent tools cannot run from child or Code Mode contexts", async () => {
  const { registry, approvals, calls } = await fixture()
  for (const origin of ["child", "code"]) {
    const scope = { ...context("build"), origin, rootID: "ses_fixture", rootAgent: "build",
      ...(origin === "child" ? { sessionID: "ses_child" } : {}),
    }
    assert.deepEqual(registry.list(scope), [])
    for (const tool of ["read_app", "create_app"]) await assert.rejects(registry.run(tool, args, scope), /can't run from here/)
  }
  assert.deepEqual(approvals, [])
  assert.deepEqual(calls, [])
})

test("write approvals show every declared capability or refuse if the detail cannot fit", async () => {
  const inputSchema = { type: "object", properties: {
    title: { type: "string" }, appId: { type: "string" }, tools: { type: "array", items: { type: "object", properties: { capability: { type: "string" } } } },
  } }
  const { registry, approvals, calls } = await fixture({ payload: manifest([
    entry("create_app", "write", { inputSchema, approval: "always" }), entry("update_app", "write", { inputSchema }),
  ]) })
  const tools = [{ capability: "first_capability" }, { capability: "second_capability" }]
  await registry.run("create_app", { ...args, tools }, context("build"))
  await registry.run("update_app", { appId: "fixture_app", tools: [] }, context("build", "update"))
  await registry.run("update_app", { appId: "fixture_app" }, context("build", "keep"))
  await assert.rejects(registry.run("create_app", { ...args, tools: [{ capability: "a".repeat(2_000) }] }, context("build", "too_long")), /too long/)
  assert.deepEqual(approvals.map(request => request.metadata.description), [
    "Create an artifact: Sample calculator\nIt can use: first_capability, second_capability",
    "Update an artifact: fixture_app\nIt uses no connected tools.",
    "Update an artifact: fixture_app\nIt keeps its current tools.",
  ])
  assert.equal(calls.length, 3)
})

test("My Drive asks for the exact operation, even in Auto, and never sends denied calls", async () => {
  const name = "use_personal_drive"
  const inputSchema = { type: "object", required: ["action", "path"], properties: {
    action: { type: "string" }, path: { type: "string" }, content: { type: "string" }, expectedVersion: { type: "string" },
  } }
  const payload = manifest([entry(name, "write", { title: "My Drive", inputSchema, approval: "always" })])
  const { registry, calls, approvals } = await fixture({ payload })
  const path = "Notes/brief.txt"
  const list = { action: "list", path: "" }
  const upload = { action: "upload", path, content: "private note" }
  await registry.run(name, list, context("build", "list"))
  await registry.run(name, { action: "mkdir", path: "Notes" }, context("build", "mkdir"))
  await registry.run(name, upload, context("build", "save"))
  await registry.run(name, { ...upload, expectedVersion: "saved" }, context("build", "replace"))
  await registry.run(name, { action: "download", path, expectedVersion: "saved" }, context("build", "read"))
  assert.deepEqual(approvals.map(request => request.metadata.description), [
    "List files in My Drive", "Create folder in My Drive: Notes", "Save file to My Drive: Notes/brief.txt",
    "Replace file in My Drive: Notes/brief.txt", "Read file from My Drive: Notes/brief.txt",
  ])
  assert.equal(calls.length, 5)
  assert.ok(calls.every(call => call.approval.requestId === approvalReceipt.requestId))
  await assert.rejects(registry.run(name, list, context("plan", "plan")), /Plan is read-only/)
  const denied = await fixture({ payload, approve: () => { throw new Error("Denied") } })
  await assert.rejects(denied.registry.run(name, list, context("build")), /Denied/)
  assert.equal(denied.calls.length, 0)
  const invalid = await fixture({ payload, approve: () => ({ ...approvalReceipt, detail: "List files in My Drive" }) })
  await assert.rejects(invalid.registry.run(name, upload, context("build")), /no verified one-time approval/)
  assert.equal(invalid.calls.length, 0)
})

test("skill writes identify the target and file changes, ask once per save and never run in Plan", async () => {
  const inputSchema = { type: "object", required: ["skillMarkdown"], properties: {
    pluginName: { type: "string" }, skillId: { type: "string" }, skillMarkdown: { type: "string" },
    files: { type: "array", items: { type: "object", properties: { path: { type: "string" }, text: { type: "string" } } } },
  } }
  const payload = manifest(["create_skill", "update_skill"].map(name => entry(name, "write", { title: name, inputSchema, approval: "always" })))
  const skillMarkdown = "---\nname: weekly-summary\ndescription: Weekly notes\n---\n\nRead the notes."
  const files = [{ path: "notes.md", text: "Private supporting text" }]
  const create = { pluginName: "Weekly\nsummary", skillMarkdown, files }
  const update = { skillId: "cob_fixture", skillMarkdown }
  for (const mode of ["auto", "ask"]) {
    const { registry, approvals, calls } = await fixture({ mode, payload })
    assert.deepEqual(registry.list(context("plan")), [])
    await assert.rejects(registry.run("update_skill", update, context("plan")), /Plan is read-only/)
    await assert.rejects(registry.run("update_skill", { ...update, skillId: "cob_hidden" }, context("build")), /skill you can access/)
    await registry.run("create_skill", create, context("build", "create"))
    await registry.run("update_skill", update, context("build", "keep"))
    await registry.run("update_skill", { ...update, files }, context("build", "replace"))
    await registry.run("update_skill", { ...update, files: [] }, context("build", "clear"))
    assert.equal(calls.length, 4)
    assert.deepEqual(calls.map(call => call.approval), Array(4).fill(approvalReceipt))
    assert.deepEqual(calls[0].arguments, create)
    const details = approvals.map(request => request.metadata.description)
    assert.equal(details.length, 4)
    assert.match(details[0], /Create a private skill.*Weekly\\u000asummary.*\n.*1 supporting file/)
    assert.match(details[1], /Weekly summary.*\n.*everyone with access.*\n.*[Kk]eep/)
    assert.match(details[2], /[Rr]eplace all supporting files/)
    assert.match(details[3], /[Rr]emove all supporting files/)
    for (const detail of details) assert.doesNotMatch(detail, /cob_fixture|abcd1234|Private supporting text|Read the notes/)
  }
  const denied = await fixture({ payload, approve: () => { throw new Error("Denied") } })
  await assert.rejects(denied.registry.run("create_skill", create, context("build")), /Denied/)
  assert.deepEqual(denied.calls, [])
})

test("native results carry only allowed app-launch metadata, including on receipt replay", async () => {
  const response = () => Response.json({ text: "Created", truncated: true, meta: { "openwork/mcpApp": launch, other: "not forwarded" } })
  const { storage, registry, calls } = await fixture({ response })
  const tools = new Map()
  registerRegistryTools({ add: tool => tools.set(tool.name, tool) }, registry)
  const scope = context("build")
  const completed = await tools.get("create_app").execute(args, { ...scope, id: scope.callID })
  assert.deepEqual(completed, { content: [{ type: "text", text: "Created" }], metadata: { "openwork/mcpApp": launch, truncated: true } })
  const restarted = await fixture({ storage, response: () => assert.fail("replayed a write") })
  assert.deepEqual(await restarted.registry.run("create_app", args, scope), completed)
  await assert.rejects(restarted.registry.run("create_app", { title: "Different" }, scope), /already belongs to another action/)
  assert.equal(calls.length, 1)
  assert.equal(restarted.calls.length, 0)
})

test("pending, failed and unconfirmed write receipts never dispatch again", async () => {
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  const pending = await fixture({ response: () => { entered.resolve(); return release.promise } })
  const scope = context("build")
  const first = pending.registry.run("create_app", args, scope)
  await entered.promise
  try {
    await assert.rejects(pending.registry.run("create_app", args, scope), /Do not retry/)
    assert.equal(pending.calls.length, 1)
  } finally { release.resolve(Response.json({ text: "Done" })) }
  await first

  for (const [response, error] of [
    [() => Response.json({ isError: true, text: "Validation failed" }), /Validation failed/],
    [() => Response.json({ error: "not_allowed" }, { status: 403 }), /do not have access/],
    [() => Response.json({ error: "idempotency_conflict" }, { status: 409 }), /already belongs to another action/],
    [() => Response.json({ error: "cloud_agent_tools_unavailable", retryable: true }, { status: 503 }), /Do not retry/],
    [() => { throw new Error("Connection lost") }, /Do not retry/],
  ]) {
    const { registry, storage, calls } = await fixture({ response })
    await assert.rejects(registry.run("create_app", args, scope), error)
    const restarted = await fixture({ storage })
    await assert.rejects(restarted.registry.run("create_app", args, scope), error)
    assert.equal(calls.length, 1)
    assert.equal(restarted.calls.length, 0)
  }
})

test("read errors are capped and failed refresh cannot overwrite the saved manifest", async () => {
  const healthy = await fixture({ response: () => Response.json({ text: "e".repeat(48_000), isError: true }) })
  await assert.rejects(healthy.registry.run("read_app", args, context("plan")), { message: "e".repeat(4_000) })
  const refused = await fixture({ response: () => Response.json({ error: "tool_not_available", message: "Use Cloud connector tools instead." }, { status: 403 }) })
  await assert.rejects(refused.registry.run("read_app", args, context("plan")), { message: "Use Cloud connector tools instead." })
  await healthy.bridge.saveSnapshot(healthy.loaded)
  const bridge = createAgentTools(env, owner, healthy.storage, async () => Response.json({ error: "cloud_agent_tools_unavailable", retryable: true }, { status: 503 }))
  assert.equal(await bridge.loadManifest(), null)
  assert.deepEqual(await bridge.loadSnapshot(), healthy.loaded)
})
