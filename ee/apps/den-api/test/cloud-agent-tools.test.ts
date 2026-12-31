import assert from "node:assert/strict"
import { mock, test } from "node:test"
import { McpServer } from "@modelcontextprotocol/server"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import { mcpAppResourceUri } from "@openwork/types/mcp-app"
import { z } from "zod"
import { createAgentMcpHttpHandler } from "../src/mcp/agent-http.js"
import { registerAppBuilderTools } from "../src/mcp/app-builder-tools.js"
import { buildMarketplaceCapabilityName } from "../src/mcp/marketplace-capability-name.js"
import { DEN_MCP_READ_SCOPE, DEN_MCP_WRITE_SCOPE } from "../src/mcp/scopes.js"
import { cloudAgentToolCallSchema, createCloudAgentMcpDispatcher, createCloudAgentTools } from "../src/remote-sessions/cloud-agent-tools.js"
import { classifyCloudAgentTool, type CloudAgentToolPolicy } from "../src/remote-sessions/cloud-agent-policy.js"

const actor = {
  organizationId: createDenTypeId("organization"), userId: createDenTypeId("user"), memberId: createDenTypeId("member"),
}
const connectionId = createDenTypeId("configObject")
const revisionId = createDenTypeId("configObjectVersion")
const resourceUri = mcpAppResourceUri(connectionId, revisionId)
const now = Date.parse("2026-12-16T12:00:00Z")
const approval = { requestId: "per_fixture", approvedAt: new Date(now).toISOString() }
const idempotencyKey = "f".repeat(64)
const artifactCapability = buildMarketplaceCapabilityName(createDenTypeId("plugin"), connectionId)
const allowed: Record<string, CloudAgentToolPolicy> = {
  search_capabilities: { exposure: "shared", effect: "read", reason: "fixture" },
  prepare_app: { exposure: "shared", effect: "read", reason: "fixture" },
  read_app: { exposure: "shared", effect: "read", reason: "fixture" },
  execute_capability: { exposure: "shared", effect: "read", reason: "fixture" },
  create_app: { exposure: "shared", effect: "write", reason: "fixture" },
  update_app: { exposure: "shared", effect: "write", reason: "fixture" },
  get_skill: { exposure: "covered", reason: "fixture" },
  execute_capability_script: { exposure: "excluded", reason: "fixture" },
  no_effect: { exposure: "shared", reason: "fixture" },
}
const classify = (name: string): CloudAgentToolPolicy => Object.hasOwn(allowed, name) ? allowed[name]! : { exposure: "excluded", reason: "fixture" }
const unsupported = { status: 403, body: { error: "tool_not_available" } }
const unavailableCapability = { status: 403, body: { error: "tool_not_available", message: "Use cloud_connector_search, cloud_connector_read or cloud_connector_act for connected accounts." } }
const textPart = (text: string) => ({ type: "text", text })
const fixtureTool = (name: string, inputSchema: unknown = { type: "object", properties: {} }) => ({ name, title: "Fixture", description: "x".repeat(6_001), inputSchema })

type BridgeDependencies = Parameters<typeof createCloudAgentTools>[0]
function fixture(overrides: Partial<BridgeDependencies> = {}) {
  const dispatch = mock.fn<BridgeDependencies["dispatch"]>(async (_actor, rpc) => ({
    content: [textPart("ok")],
    ...(rpc.method === "tools/call" && rpc.params.name === "read_app" ? { structuredContent: { app: { appId: connectionId, revisionId } } } : {}),
  }))
  const memberIsCurrent = mock.fn(async () => true)
  const readArtifactPublication = mock.fn<BridgeDependencies["readArtifactPublication"]>(async () => ({ tools: [] }))
  const bridge = createCloudAgentTools({ classify, appMcpServersEnabled: true, dispatch, memberIsCurrent, readArtifactPublication, now: () => now, ...overrides })
  return { ...bridge, dispatch, memberIsCurrent, readArtifactPublication }
}

function call(name: string, args: Record<string, unknown> = {}, agent: "build" | "plan" = "build") {
  return {
    name,
    arguments: name === "update_app" ? { appId: connectionId, expectedRevisionId: revisionId, ...args } : args,
    agent,
    ...(classify(name).effect === "write" ? { approval, idempotencyKey } : {}),
  }
}

test("My Drive is opt-in, always asks, and never forwards file contents to another tool", async () => {
  const name = "use_personal_drive"
  const args = { action: "list", path: "" }
  const request = { ...call(name, args), approval, idempotencyKey }
  let enabled = false
  const execute = mock.fn(async () => ({ status: 200, body: { text: "{}" } } as const))
  const tools = fixture({ drive: {
    enabled: async () => enabled, execute,
    inputSchema: { type: "object", properties: { action: { type: "string" }, path: { type: "string" } } },
  } })
  tools.dispatch.mock.mockImplementation(async () => ({ tools: [fixtureTool(name)] }))
  assert.deepEqual((await tools.manifest(actor)).tools, [])
  assert.deepEqual(await tools.call(actor, request), unsupported)
  enabled = true
  const [entry] = (await tools.manifest(actor)).tools
  assert.equal(entry?.name, name)
  assert.equal(entry?.approval, "always")
  assert.equal(entry?.effect, "write")
  assert.equal((await tools.call(actor, call(name, args))).status, 403)
  assert.equal((await tools.call(actor, { ...request, agent: "plan" })).status, 403)
  assert.equal((await tools.call(actor, { ...request, approval: { ...approval, approvedAt: new Date(now - 601_000).toISOString() } })).status, 403)
  assert.equal((await tools.call(actor, { ...request, idempotencyKey: undefined })).status, 400)
  assert.equal(execute.mock.callCount(), 0)
  assert.equal((await tools.call(actor, request)).status, 200)
  assert.equal(execute.mock.callCount(), 1)
  tools.memberIsCurrent.mock.mockImplementation(async () => false)
  assert.deepEqual(await tools.call(actor, request), unsupported)
  assert.equal(execute.mock.callCount(), 1)
  assert.equal(tools.dispatch.mock.callCount(), 2)
})

test("manifest is default-deny, deployment-gated, capped and carries the real JSON schema", async () => {
  const tools = ["search_capabilities", "get_skill", "prepare_app", "create_app", "update_app", "read_app", "execute_capability", "no_effect", "execute_capability_script", "unknown", "Bad-Name"].map(name => fixtureTool(name))
  const bridge = fixture({ appMcpServersEnabled: false })
  bridge.dispatch.mock.mockImplementation(async () => ({ tools }))
  const manifest = await bridge.manifest(actor)
  assert.deepEqual(manifest.tools.map(t => t.name), ["execute_capability", "search_capabilities"])
  assert.deepEqual(manifest.tools[1]?.inputSchema, { type: "object", properties: {} })
  assert.deepEqual(bridge.dispatch.mock.calls[0]?.arguments, [actor, { method: "tools/list", params: {} }, [DEN_MCP_READ_SCOPE], undefined, undefined])
  assert.match(manifest.tools[1]!.description, /existing artifacts and saved Workflows only.*cloud_connector_search/)
  assert.equal(manifest.tools[0]!.description, "Open an existing artifact by the exact name returned by search_capabilities, with an optional launch input object.")
  assert.equal(manifest.tools[0]!.approval, undefined)
  const expanded = fixture({ classify: () => ({ exposure: "shared", effect: "write", reason: "fixture" }) })
  expanded.dispatch.mock.mockImplementation(async () => ({ tools: [fixtureTool("Bad-Name"), fixtureTool("a_invalid_schema", []), ...Array.from({ length: 26 }, (_, i) => fixtureTool(`tool_${String(i).padStart(2, "0")}`))] }))
  const big = await expanded.manifest(actor)
  assert.equal(big.tools.length, 24)
  assert.ok(big.tools.every(t => t.name.startsWith("tool_") && t.description.length === 6_000 && t.effect === "write" && t.approval === "always"))
  const enabled = fixture()
  enabled.dispatch.mock.mockImplementation(async () => ({ tools }))
  assert.deepEqual((await enabled.manifest(actor)).tools.filter(t => ["create_app", "update_app"].includes(t.name))
    .map(t => [t.name, t.effect, t.approval]), [["create_app", "write", "always"], ["update_app", "write", "always"]])
})

test("manifest digest is stable across list order, paging and schema key order", async () => {
  const bridge = fixture()
  const first = fixtureTool("search_capabilities", { type: "object", properties: { q: { type: "string", minLength: 1 } } })
  const reordered = fixtureTool("search_capabilities", { properties: { q: { minLength: 1, type: "string" } }, type: "object" })
  const second = fixtureTool("create_app")
  bridge.dispatch.mock.mockImplementation(async (_actor, rpc) => rpc.method === "tools/list" && rpc.params.cursor ? { tools: [first] } : { tools: [second], nextCursor: "next" })
  const a = await bridge.manifest(actor)
  bridge.dispatch.mock.mockImplementation(async () => ({ tools: [reordered, second] }))
  assert.match(a.version, /^sha256:[a-f0-9]{64}$/)
  assert.equal((await bridge.manifest(actor)).version, a.version)
  bridge.dispatch.mock.mockImplementation(async () => ({ tools: [first, { ...second, title: "Changed" }] }))
  assert.notEqual((await bridge.manifest(actor)).version, a.version)
})

test("manifest sanitizes schemas before hashing and leaves out schemas providers still reject", async () => {
  const bridge = fixture()
  const list = (maxLength: number) => ({ tools: [
    fixtureTool("create_app", { allOf: [{ properties: { source: { type: "string", maxLength } } }] }),
    fixtureTool("update_app", { type: "object", properties: { source: { $ref: "#/$defs/source" } } }),
  ] })
  bridge.dispatch.mock.mockImplementation(async () => list(200_000))
  const manifest = await bridge.manifest(actor)
  assert.deepEqual(manifest.tools.map(({ name, inputSchema }) => ({ name, inputSchema })), [{
    name: "create_app", inputSchema: { type: "object", properties: { source: { type: "string" } } },
  }])
  bridge.dispatch.mock.mockImplementation(async () => list(100_000))
  assert.equal((await bridge.manifest(actor)).version, manifest.version)
  bridge.dispatch.mock.mockImplementation(async () => list(5))
  assert.notEqual((await bridge.manifest(actor)).version, manifest.version)
})

test("call arguments are a strict object with explicit agent and an optional lowercase key", () => {
  const valid = call("create_app", { title: "Fixture" })
  assert.ok(cloudAgentToolCallSchema.safeParse({ ...valid, idempotencyKey: "a".repeat(64) }).success)
  for (const bad of [{ ...valid, extra: true }, { ...valid, agent: "other" }, { ...valid, arguments: [] }, { ...valid, name: "plugin:tool" }, { ...valid, idempotencyKey: "A".repeat(64) }]) {
    assert.equal(cloudAgentToolCallSchema.safeParse(bad).success, false)
  }
})

test("call refuses unknown, covered, excluded, effectless, disabled and plan-write tools before MCP", async () => {
  const bridge = fixture()
  for (const name of ["unknown", "get_skill", "execute_capability_script", "no_effect"]) assert.deepEqual(await bridge.call(actor, call(name)), unsupported)
  assert.deepEqual(await bridge.call(actor, call("create_app", {}, "plan")), { status: 403, body: { error: "plan_read_only" } })
  assert.equal(bridge.dispatch.mock.callCount(), 0)
  const disabled = fixture({ appMcpServersEnabled: false })
  for (const name of ["prepare_app", "create_app", "update_app", "read_app"]) assert.deepEqual(await disabled.call(actor, call(name)), unsupported)
  assert.equal(disabled.dispatch.mock.callCount(), 0)
})

test("skill saves need current membership and one approval even with artifact servers disabled", async () => {
  const bridge = fixture({ classify: classifyCloudAgentTool, appMcpServersEnabled: false })
  const names = ["create_skill", "update_skill"]
  bridge.dispatch.mock.mockImplementationOnce(async () => ({ tools: names.map(name => fixtureTool(name)) }))
  const { tools } = await bridge.manifest(actor)
  assert.deepEqual(tools.map(t => [t.name, t.effect, t.approval]), names.map(name => [name, "write", "always"]))
  assert.match(tools[1]!.description, /cloud_skill_list.*cloud_skill_get/)
  for (const name of names) {
    const input = { ...call(name), approval, idempotencyKey }
    assert.equal((await bridge.call(actor, { ...input, agent: "plan" })).status, 403)
    assert.equal((await bridge.call(actor, { ...input, approval: undefined })).status, 403)
    bridge.memberIsCurrent.mock.mockImplementationOnce(async () => false)
    assert.deepEqual(await bridge.call(actor, input), unsupported)
    const saved = {
      schemaVersion: "1", mode: name === "create_skill" ? "created" : "updated",
      name: "Weekly summary", description: "Summarize notes.", skillId: connectionId, pluginId: createDenTypeId("plugin"), libraryUrl: null,
    }
    bridge.dispatch.mock.mockImplementationOnce(async () => ({
      content: [textPart("Fallback")], structuredContent: { ...saved, unexpected: "private" }, _meta: { unexpected: "private" },
    }))
    const result = await bridge.call(actor, input)
    assert.equal(result.status, 200)
    assert.ok("text" in result.body)
    assert.deepEqual(JSON.parse(result.body.text), saved)
    assert.deepEqual(Object.keys(result.body), ["text"])
  }
  assert.deepEqual(bridge.dispatch.mock.calls.slice(1).map(c => c.arguments.slice(0, 3)), names.map(name => [
    actor, { method: "tools/call", params: { name, arguments: {} } }, [DEN_MCP_READ_SCOPE, DEN_MCP_WRITE_SCOPE],
  ]))
})

test("create and update cannot make artifacts public or sites or set any public name", async () => {
  const bridge = fixture()
  for (const name of ["create_app", "update_app"]) {
    for (const args of [{ public: true }, { site: true }, { publicName: "fixture" }, { publicName: null }, { publicName: "" }]) {
      assert.deepEqual(await bridge.call(actor, call(name, args)), {
        status: 403, body: { error: "not_allowed", message: "Make an artifact public from the Artifacts page." },
      })
    }
  }
  assert.equal(bridge.dispatch.mock.callCount(), 0)
  assert.deepEqual(await bridge.call(actor, call("update_app", { public: false, site: false })), { status: 200, body: { text: "ok" } })
})

test("writes need a fresh well-formed approval and idempotency key", async () => {
  const bridge = fixture()
  const input = call("create_app", { title: "Fixture" })
  for (const bad of [undefined, null, [], { ...approval, requestId: "different_namespace" },
    { ...approval, requestId: "per" + "x".repeat(126) }, { ...approval, approvedAt: "2026-12-16" },
    { ...approval, approvedAt: new Date(now + 60_001).toISOString() },
    { ...approval, approvedAt: new Date(now - 600_001).toISOString() }, { ...approval, extra: true }]) {
    assert.deepEqual(await bridge.call(actor, { ...input, approval: bad }), {
      status: 403, body: { error: "needs_approval", message: "This change needs your approval first." },
    })
  }
  assert.deepEqual(await bridge.call(actor, { ...input, idempotencyKey: undefined }), { status: 400, body: { error: "invalid_agent_tool_request" } })
  assert.equal(bridge.dispatch.mock.callCount(), 0)
  for (const time of [now, now + 60_000, now - 600_000]) {
    assert.equal((await bridge.call(actor, { ...input, approval: { ...approval, approvedAt: new Date(time).toISOString() } })).status, 200)
  }
  assert.deepEqual(bridge.dispatch.mock.calls.map(c => c.arguments[1]), Array.from({ length: 3 }, () => ({
    method: "tools/call", params: { name: "create_app", arguments: { title: "Fixture" } },
  })))
})

test("update checks the member's current artifact revision and refuses publication or unchecked revisions", async () => {
  const bridge = fixture()
  for (const state of [{ public: true, tools: [] }, { site: true, tools: [] }] as const) {
    bridge.readArtifactPublication.mock.mockImplementationOnce(async () => ({ ...state, tools: [] }))
    assert.deepEqual(await bridge.call(actor, call("update_app", { public: false, site: false })), {
      status: 403, body: { error: "not_allowed", message: "This artifact is public. Change it from the Artifacts page." },
    })
  }
  const stale = await bridge.call(actor, call("update_app", { expectedRevisionId: createDenTypeId("configObjectVersion") }))
  assert.equal(stale.status, 200)
  assert.ok("isError" in stale.body && stale.body.isError && stale.body.text.includes("mcp_app_revision_conflict"))
  assert.deepEqual(bridge.readArtifactPublication.mock.calls.map(c => c.arguments), Array.from({ length: 3 }, () => [actor, connectionId, revisionId]))
  assert.deepEqual(bridge.dispatch.mock.calls.map(c => c.arguments.slice(0, 3)), Array.from({ length: 3 }, () => [
    actor, { method: "tools/call", params: { name: "read_app", arguments: { appId: connectionId } } }, [DEN_MCP_READ_SCOPE],
  ]))
  bridge.dispatch.mock.mockImplementationOnce(async () => ({ content: [textPart("no access")], isError: true }))
  assert.deepEqual(await bridge.call(actor, call("update_app")), unsupported)
  assert.equal(bridge.readArtifactPublication.mock.callCount(), 3)
})

test("artifact writes cannot declare auto-loading tools or inherit them on update", async () => {
  const bridge = fixture()
  const blocked = { status: 403, body: { error: "not_allowed", message: "Artifacts made in a Cloud chat cannot load tools without a click yet." } }
  for (const name of ["create_app", "update_app"]) {
    assert.deepEqual(await bridge.call(actor, call(name, { tools: [{ name: "fixture", loadOnOpen: true }] })), blocked)
  }
  assert.equal(bridge.dispatch.mock.callCount(), 0)
  bridge.readArtifactPublication.mock.mockImplementation(async () => ({ tools: [{ loadOnOpen: true }] }))
  assert.deepEqual(await bridge.call(actor, call("update_app")), blocked)
  assert.equal(bridge.dispatch.mock.callCount(), 1)
  assert.equal((await bridge.call(actor, call("update_app", { tools: [{ name: "fixture", loadOnOpen: false }] }))).status, 200)
})

test("capability search forces marketplace discovery and projects artifacts and saved Workflows only", async () => {
  const bridge = fixture()
  const result = {
    matches: [
      { name: "fixture-workflow", kind: "workflow", summary: "A saved Workflow", path: "private", connectionStatus: "private", schemaDigest: "private" },
      { name: artifactCapability, kind: "mcp_app", summary: "a".repeat(510), mcpApp: { resourceUri, status: "private" } },
      { name: "mcp:fixture:tool", kind: "connection_status", summary: "private" },
      { name: "skill:fixture", kind: "skill", summary: "private" },
    ],
    connectorCatalog: "private", connectionAction: "private", hint: "private",
  }
  const expected = { status: 200, body: { text: JSON.stringify({ matches: [
    { name: "fixture-workflow", kind: "workflow", summary: "A saved Workflow" },
    { name: artifactCapability, kind: "mcp_app", summary: "a".repeat(500), mcpApp: { resourceUri } },
  ] }) } }
  const wire = call("search_capabilities", { query: "fixture", limit: 20, type: "connectors", intent: "connect" })
  bridge.dispatch.mock.mockImplementationOnce(async () => ({ content: [textPart("private")], structuredContent: result,
    _meta: { "openwork/mcpApp": { connectionId, resourceUri, toolName: "open_app", arguments: { input: {} } } },
  }))
  assert.deepEqual(await bridge.call(actor, wire), expected)
  bridge.dispatch.mock.mockImplementationOnce(async () => ({ content: [textPart(JSON.stringify(result))] }))
  assert.deepEqual(await bridge.call(actor, wire), expected)
  assert.deepEqual(bridge.dispatch.mock.calls.map(c => c.arguments[1]), Array.from({ length: 2 }, () => ({
    method: "tools/call", params: { name: "search_capabilities", arguments: { query: "fixture", limit: 10, type: "marketplace", intent: "discover" } },
  })))
})

test("writes recheck the current membership; preparation requests its required MCP write scope", async () => {
  const bridge = fixture()
  bridge.memberIsCurrent.mock.mockImplementationOnce(async () => false)
  assert.deepEqual(await bridge.call(actor, call("create_app")), unsupported)
  assert.equal(bridge.dispatch.mock.callCount(), 0)
  await bridge.call(actor, call("search_capabilities"))
  await bridge.call(actor, call("prepare_app", {}, "plan"))
  await bridge.call(actor, call("create_app"))
  assert.deepEqual(bridge.memberIsCurrent.mock.calls.map(c => c.arguments), [[actor], [actor], [actor]])
  assert.deepEqual(bridge.dispatch.mock.calls.map(c => c.arguments[2]), [[DEN_MCP_READ_SCOPE], [DEN_MCP_READ_SCOPE, DEN_MCP_WRITE_SCOPE], [DEN_MCP_READ_SCOPE, DEN_MCP_WRITE_SCOPE]])
})

test("execute capability forwards only an artifact candidate to the Den artifact-only authorization path", async () => {
  const bridge = fixture()
  for (const name of [null, "skill:build-an-app", "mcp:fixture:write", "postResource", buildMarketplaceCapabilityName(createDenTypeId("plugin"), "not-an-artifact")]) {
    assert.deepEqual(await bridge.call(actor, call("execute_capability", { name })), unavailableCapability)
  }
  assert.equal(bridge.dispatch.mock.callCount(), 0)
  const allowed = call("execute_capability", { name: artifactCapability, arguments: { fixture: 1 } }, "plan")
  assert.deepEqual(await bridge.call(actor, allowed), { status: 200, body: { text: "ok" } })
  assert.deepEqual(bridge.dispatch.mock.calls[0]?.arguments, [actor, { method: "tools/call", params: { name: allowed.name, arguments: allowed.arguments } }, [DEN_MCP_READ_SCOPE], artifactCapability, undefined])
  const denied = fixture({ dispatch: createCloudAgentMcpDispatcher({
    origin: "https://den.example.test", mint: async () => ({ token: "fixture-token", tokenId: "fixture-token-id" }), revoke: async () => {},
    dispatch: async () => Response.json({ private: "upstream body" }, { status: 403 }),
  }) })
  assert.deepEqual(await denied.call(actor, allowed), unavailableCapability)
})

test("maps bounded MCP text, isError and only a validated artifact launch", async () => {
  const bridge = fixture()
  const launch = { connectionId, toolName: "open_app", resourceUri, arguments: { input: { filter: "x" } } }
  bridge.dispatch.mock.mockImplementation(async () => ({
    isError: false,
    content: [textPart("one"), { type: "image", data: "not in response" }, textPart("two"), textPart("a".repeat(48_000))],
    _meta: { "openwork/mcpApp": { ...launch, extra: "not in response", arguments: { ...launch.arguments, extra: "not in response" } }, extra: "not in response" },
    structuredContent: { extra: "not in response" },
  }))
  assert.deepEqual(await bridge.call(actor, call("create_app")), { status: 200, body: {
    text: `one\ntwo\n${"a".repeat(47_992)}`, truncated: true, isError: false, meta: { "openwork/mcpApp": launch },
  } })
  for (const bad of [{ ...launch, toolName: "other" }, { ...launch, arguments: { input: [] } }, { ...launch, connectionId: 3 }, { ...launch, resourceUri: {} }]) {
    bridge.dispatch.mock.mockImplementation(async () => ({ content: [textPart("error")], isError: true, _meta: { "openwork/mcpApp": bad } }))
    assert.deepEqual(await bridge.call(actor, call("create_app")), { status: 200, body: { text: "error", isError: true } })
  }
})

const token = "secret-fixture-value"
const tokenId = "fixture-token-id"
const origin = "https://den.example.test"

test("in-process dispatcher uses Den's MCP HTTP transport for tools/list and tools/call", async () => {
  const server = new McpServer({ name: "fixture", version: "1" })
  server.registerTool("search_capabilities", {}, async () => ({ content: [textPart("fixture result")] }))
  const handler = createAgentMcpHttpHandler(() => server)
  const revoke = mock.fn(async () => {})
  const mcp = createCloudAgentMcpDispatcher({
    origin,
    mint: async (owner, scopes) => {
      assert.deepEqual(owner, actor)
      assert.deepEqual(scopes, [DEN_MCP_READ_SCOPE])
      return { token, tokenId }
    },
    revoke,
    dispatch: async request => {
      assert.equal(request.url, `${origin}/mcp/agent`)
      assert.equal(request.headers.get("authorization"), `Bearer ${token}`)
      return handler.fetch(request)
    },
  })
  const bridge = fixture({ dispatch: mcp })
  try {
    assert.deepEqual((await bridge.manifest(actor)).tools.map(t => t.name), ["search_capabilities"])
    assert.deepEqual(await bridge.call(actor, call("search_capabilities")), { status: 200, body: { text: '{"matches":[]}' } })
  } finally {
    await handler.close()
  }
  assert.deepEqual(revoke.mock.calls.map(c => c.arguments), [[tokenId], [tokenId]])
})

test("an oversized create_app argument returns the real MCP validation error", async t => {
  const server = new McpServer({ name: "fixture", version: "1" })
  const unexpected = mock.fn(() => assert.fail("Invalid arguments reached the app builder service"))
  registerAppBuilderTools({
    server, scopes: new Set([DEN_MCP_READ_SCOPE, DEN_MCP_WRITE_SCOPE]), publicOrigin: origin,
    service: { prepare: unexpected, create: unexpected, read: unexpected, update: unexpected },
    notifyCatalogChanged: unexpected,
  })
  const handler = createAgentMcpHttpHandler(() => server)
  t.after(() => handler.close())
  const bridge = fixture({ dispatch: createCloudAgentMcpDispatcher({ origin,
    mint: async () => ({ token, tokenId }), revoke: async () => {}, dispatch: request => handler.fetch(request),
  }) })
  const result = await bridge.call(actor, call("create_app", {
    title: "Fixture", textFallback: "Fixture", reactSource: "x".repeat(200_001),
  }))
  assert.equal(result.status, 200)
  assert.ok("isError" in result.body && result.body.isError)
  assert.match(result.body.text, /reactSource/)
  assert.match(result.body.text, /Too big: expected string to have <=200000 characters/)
  assert.equal(unexpected.mock.callCount(), 0)
})

test("dispatcher refuses new work while draining, before or during token issuance", async () => {
  let draining = true
  const mint = mock.fn(async () => ({ token, tokenId }))
  const revoke = mock.fn(async () => {})
  const upstream = mock.fn(async () => Response.json({ jsonrpc: "2.0", id: 1, result: { content: [textPart("ok")] } }))
  const bridge = fixture({ dispatch: createCloudAgentMcpDispatcher({ origin, mint, revoke, dispatch: upstream, draining: () => draining }) })
  await assert.rejects(bridge.call(actor, call("read_app")), /Cloud agent MCP dispatch failed/)
  assert.equal(mint.mock.callCount(), 0)
  draining = false
  mint.mock.mockImplementationOnce(async () => {
    draining = true
    return { token, tokenId }
  })
  await assert.rejects(bridge.call(actor, call("read_app")), /Cloud agent MCP dispatch failed/)
  assert.equal(mint.mock.callCount(), 1)
  assert.equal(upstream.mock.callCount(), 0)
  assert.deepEqual(revoke.mock.calls.map(c => c.arguments), [[tokenId]])
})

test("cancelling a Cloud request reaches the in-process MCP request and revokes its token", async () => {
  const controller = new AbortController()
  const mint = mock.fn(async () => ({ token, tokenId }))
  const revoke = mock.fn(async () => {})
  const started = Promise.withResolvers<Request>()
  const bridge = fixture({ dispatch: createCloudAgentMcpDispatcher({ origin, mint, revoke,
    dispatch: request => new Promise((_resolve, reject) => {
      request.signal.addEventListener("abort", () => reject(request.signal.reason), { once: true })
      started.resolve(request)
    }),
  }) })
  const pending = bridge.call(actor, call("read_app"), controller.signal)
  const inner = await started.promise
  assert.equal(inner.signal.aborted, false)
  controller.abort()
  await assert.rejects(pending, /Cloud agent MCP dispatch failed/)
  assert.equal(inner.signal.aborted, true)
  assert.deepEqual(revoke.mock.calls.map(c => c.arguments), [[tokenId]])
  await assert.rejects(bridge.call(actor, call("read_app"), controller.signal))
  assert.equal(mint.mock.callCount(), 1)
})

test("Den's MCP HTTP transport cancels an in-flight server tool", { timeout: 2_000 }, async t => {
  const controller = new AbortController()
  const server = new McpServer({ name: "fixture", version: "1" })
  const started = Promise.withResolvers<AbortSignal>()
  server.registerTool("read_app", { inputSchema: z.object({}) }, async (_args, ctx) => {
    await new Promise<void>(resolve => {
      ctx.mcpReq.signal.addEventListener("abort", () => resolve(), { once: true })
      started.resolve(ctx.mcpReq.signal)
    })
    return { content: [textPart("not delivered")] }
  })
  const handler = createAgentMcpHttpHandler(() => server)
  t.after(async () => { await handler.close() })
  const bridge = fixture({ dispatch: createCloudAgentMcpDispatcher({ origin,
    mint: async () => ({ token, tokenId }), revoke: async () => {}, dispatch: request => handler.fetch(request),
  }) })
  const pending = bridge.call(actor, call("read_app"), controller.signal)
  const inner = await Promise.race([started.promise, pending.then(() => assert.fail("Tool completed before starting"))])
  assert.equal(inner.aborted, false)
  controller.abort()
  assert.equal(inner.aborted, true)
  await assert.rejects(pending, /Cloud agent MCP dispatch failed/)
})

test("dispatcher failures never expose the bearer, RPC errors or upstream response bodies", async () => {
  const sensitive = `private upstream detail and ${token}`
  for (const respond of [
    () => Promise.reject(new Error(sensitive)),
    async () => new Response(sensitive, { status: 502 }),
    async () => Response.json({ jsonrpc: "2.0", id: 1, error: { code: -32603, message: sensitive } }),
    async () => Response.json({ jsonrpc: "2.0", id: 1, result: { content: [textPart(sensitive)] } }),
  ]) {
    const revoke = mock.fn(async () => {})
    const bridge = fixture({ dispatch: createCloudAgentMcpDispatcher({ origin, mint: async () => ({ token, tokenId }), revoke, dispatch: respond }) })
    await assert.rejects(bridge.call(actor, call("search_capabilities")), error => {
      assert.ok(error instanceof Error)
      assert.equal(error.message, "Cloud agent MCP dispatch failed")
      assert.doesNotMatch(String(error.stack), /secret-fixture-value|private upstream detail/)
      assert.equal(error.cause, undefined)
      return true
    })
    assert.deepEqual(revoke.mock.calls.map(c => c.arguments), [[tokenId]])
  }
})

test("internal routes authenticate, cap strict requests and report only the fixed failure code", async t => {
  const [{ Hono }, { cloudAgentToolsUnavailable }] = await Promise.all([import("hono"), import("../src/remote-sessions/cloud-agent-tools.js")])
  const bridge = fixture()
  const warning = mock.fn()
  const unused = () => assert.fail("Unexpected Cloud service call")
  const module = (file: string, exports: Record<string, unknown>) => t.mock.module(new URL(`../src/${file}.ts`, import.meta.url), { exports })
  module("observability/logger", { appLogger: { warn: warning } })
  module("remote-sessions/cloud-agent-tools", { cloudAgentToolCallSchema, cloudAgentToolsUnavailable, denCloudAgentTools: async () => bridge })
  module("remote-sessions/cloud-actor", { authorizeCloudActor: async (headers: Headers) => headers.has("authorization")
    ? { actor } : { status: 401, payload: { error: "unauthorized" } } })
  module("audit/request-capture", { attributeAuditRequest: async () => ({ ok: true }), auditServiceAttribution: () => ({}) })
  module("computers/cloud-chat-dispatch", { ChatComputerFailure: Error, cloudChatComputerCallSchema: z.never(), dispatchChatComputer: unused, listChatComputers: unused })
  module("computers/managed-sandbox", { ManagedSandboxFailure: Error })
  for (const [file, name] of [["cloud-catalog", "cloudChatCatalog"], ["cloud-context", "cloudChatContext"], ["cloud-mcp", "cloudChatMcp"], ["cloud-model", "proxyChatModel"], ["cloud-skills", "cloudChatSkills"], ["work-signal", "signalCloudChatChanged"]]) {
    module(`remote-sessions/${file}`, { [name!]: unused })
  }
  const { registerCloudServices } = await import("../src/routes/remote-sessions/cloud-services.js")
  const app = new Hono()
  registerCloudServices(app)
  const base = "/v1/internal/cloud-chats/agent"
  const headers = { authorization: "Bearer fixture", "content-type": "application/json" }
  const send = (payload: object, moreHeaders = {}) => app.request(`${base}/call`, { method: "POST", headers: { ...headers, ...moreHeaders }, body: JSON.stringify(payload) })
  assert.equal((await app.request(`${base}/manifest`)).status, 401)
  bridge.dispatch.mock.mockImplementationOnce(async () => ({ tools: [fixtureTool("search_capabilities")] }))
  const manifest = await app.request(`${base}/manifest`, { headers })
  assert.equal(manifest.status, 200)
  assert.equal(manifest.headers.get("cache-control"), "no-store")
  for (const [payload, moreHeaders] of [[{ ...call("create_app"), extra: true }, {}], [call("create_app", { source: "x".repeat(256 * 1024) }), {}], [call("create_app", { source: "x".repeat(256 * 1024) }), { "content-length": "2" }]] as const) {
    const response = await send(payload, moreHeaders)
    assert.equal(response.status, 400)
    assert.equal(response.headers.get("cache-control"), "no-store")
    assert.deepEqual(await response.json(), { error: "invalid_agent_tool_request" })
  }
  assert.equal(bridge.dispatch.mock.callCount(), 1)
  const badApproval = await send({ ...call("create_app"), approval: "not an approval" })
  assert.equal(badApproval.status, 403)
  assert.deepEqual(await badApproval.json(), { error: "needs_approval", message: "This change needs your approval first." })
  const noKey = await send({ ...call("create_app"), idempotencyKey: undefined })
  assert.equal(noKey.status, 400)
  assert.deepEqual(await noKey.json(), { error: "invalid_agent_tool_request" })
  const blocked = await send(call("create_app", { public: true }))
  assert.equal(blocked.status, 403)
  assert.equal((await blocked.json()).error, "not_allowed")
  bridge.dispatch.mock.mockImplementationOnce(async () => { throw Object.assign(new Error(token), { code: "private_upstream_field" }) })
  const failed = await send(call("search_capabilities"))
  assert.equal(failed.status, 503)
  assert.equal(failed.headers.get("cache-control"), "no-store")
  assert.deepEqual(await failed.json(), cloudAgentToolsUnavailable.body)
  const expectedWarning = ["cloud_chat_service_failed", { route: `${base}/call`, organization_id: actor.organizationId, error_code: "cloud_agent_tools_unavailable" }]
  assert.deepEqual(warning.mock.calls.map(c => c.arguments), [expectedWarning])
  const drained = createCloudAgentMcpDispatcher({ origin, mint: unused, revoke: unused, dispatch: unused, draining: () => true })
  bridge.dispatch.mock.mockImplementationOnce(drained)
  const unavailable = await send(call("search_capabilities"))
  assert.equal(unavailable.status, 503)
  assert.deepEqual(await unavailable.json(), cloudAgentToolsUnavailable.body)

  const controller = new AbortController()
  let routedSignal: AbortSignal | undefined
  bridge.dispatch.mock.mockImplementationOnce(async (_actor, _rpc, _scopes, _capability, signal) => {
    routedSignal = signal
    controller.abort()
    signal?.throwIfAborted()
  })
  const cancelled = await app.request(`${base}/call`, {
    method: "POST", headers, body: JSON.stringify(call("search_capabilities")), signal: controller.signal,
  })
  assert.equal(cancelled.status, 503)
  assert.equal(routedSignal?.aborted, true)
  assert.deepEqual(warning.mock.calls.map(c => c.arguments), [expectedWarning, expectedWarning, expectedWarning])
})
