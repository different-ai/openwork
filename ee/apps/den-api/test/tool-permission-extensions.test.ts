import assert from "node:assert/strict"
import { beforeEach, mock, test } from "node:test"
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import type { ExtensionPolicy } from "@openwork/types/extension-points"
import { Hono } from "hono"
import type { RequestIdVariables } from "hono/request-id"
import { personalAgentRunScope } from "../src/mcp/workbot-turn-limits.js"
import type { ToolPermissionFacts } from "../src/tool-permissions/dispatch.js"
import { evaluateToolPermission } from "../src/tool-permissions/evaluate.js"

const organizationId = createDenTypeId("organization")
const memberId = createDenTypeId("member")
const userId = createDenTypeId("user")
const agentId = createDenTypeId("personalAgent")
const connectionId = createDenTypeId("externalMcpConnection")
const member = { orgMembershipId: memberId, teamIds: [], userId }
const connection = {
  id: connectionId, organizationId, name: "Notes", kind: "external_mcp", exposeDirectly: true,
  authType: "none", credentialMode: "shared", url: "https://provider.example.test/mcp", updatedAt: new Date(),
  requestHeaders: { "x-private": "private connection metadata" },
}
const read = { name: "read_note", title: "Private title", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } }
const write = { ...read, name: "remove_note", annotations: { readOnlyHint: true, destructiveHint: true } }
const args = { note: "private argument", policy: "pass", agentId: "untrusted" }
const origin = "https://den.example.test"
const scopes = new Set(["mcp:read", "mcp:write"])
const agentScopes = new Set([...scopes, personalAgentRunScope(createDenTypeId("automationRun"))])
const result = { content: [{ type: "text", text: "provider response" }] }
const provider = mock.fn(async (_call: { toolName: string; args: unknown }) => result)
const grant = mock.fn(async () => true)
const features = { deployment: "cloud" }
const claim = mock.fn(async (_key: { memberId: string; toolName: string; context: { kind: string } }) => ({ status: "pending", id: "approval" }))
const claimConnector = mock.fn(async () => false)
const agent = { agentId, memberId, userId, agentName: "Notes agent", neverConnectionIds: [], legacyConnectorAccess: true, paused: false }
const execution = mock.fn(async () => agent)
const rules = mock.fn(async (): Promise<{ kind: string; toolName: string; rule: string }[]> => [])
const unused = () => assert.fail("Unexpected dependency call")

// Keep real grant/scope checks, dispatch, rule evaluation and MCP transport; replace persistence and network boundaries.
function stub(file: string, exports: Record<string, unknown>) {
  mock.module(new URL(`../src/${file}.ts`, import.meta.url), { exports })
}
stub("db", { db: {} })
stub("env", { env: { features, webUrl: origin } })
stub("cache", { cache: {} })
stub("features", { organizationFeatureEnabled: async () => true, cachedOrganizationFeatureEnabled: unused, cachedOrganizationFeatureContext: unused })
stub("feature-usage", { markFeaturesUsed: unused })
stub("member-teams", { listTeamsForMember: async () => [] })
stub("orgs", { listTeamsForMember: unused })
stub("capability-usage", { observeConnectorCall: (_use: unknown, _kind: string, call: () => Promise<unknown>) => call() })
stub("personal-agents/access", { activePersonalAgentMember: unused, personalAgentAccess: unused, personalAgentPeople: unused, personOrUnknown: unused })
stub("personal-agents/events", { personalAgentRequestEventDetail: unused, recordPersonalAgentEvent: unused })
stub("personal-agents/shared-logins", { personalAgentCredentialMember: async () => memberId })
stub("personal-agents/permissions-dispatch", {
  ...await import("../src/personal-agents/permissions-dispatch.js"), personalAgentExecutionContext: execution,
})
stub("tool-permissions/evaluate", { evaluateToolPermission, loadApplicableToolPermissionRules: rules })
const operator = mock.fn((): "pass" | "ask" | "deny" => "pass")
stub("tool-permissions/extensions", { operatorToolPolicies: [{ version: 1, id: "operator", evaluate: operator }] })
stub("tool-permissions/rules", {
  readSubjectToolPolicy: async () => ({ connections: {}, tools: {} }), readSubjectToolPolicies: async () => new Map(),
})
stub("tool-permissions/approvals", {
  agentApprovalContext: () => ({ kind: "agent", id: agentId }), approvedAgentConnectorTools: unused,
  claimAgentConnectorToolApproval: claimConnector, claimOrRequestToolApproval: claim,
})
stub("capability-sources/external-mcp-connections", {
  getExternalMcpConnection: async () => connection, memberCanUseExternalMcpConnection: grant,
  listUsableExternalMcpConnections: unused, externalMcpConnectionReadyForMember: unused,
})
stub("capability-sources/native-provider-connections", { listNativeProviderUsableEntries: unused })
stub("capability-sources/oauth-credentials", { getConnectedAccount: unused, getConnectedAccountForListing: unused })
stub("capability-sources/enterprise-mcp-client-adapter", {
  describeExternalMcpServer: async () => ({ capabilities: { tools: {} } }),
  listExternalMcpTools: async () => [read, write],
  callExternalMcpTool: provider, callExternalMcpToolRaw: provider,
  callListedExternalMcpTool: async (call: Parameters<typeof provider>[0] & { beforeCall: (tools: typeof read[]) => Promise<void> }) => {
    await call.beforeCall([read, write])
    return provider(call)
  },
  listExternalMcpResources: unused, listExternalMcpResourceTemplates: unused, readExternalMcpResource: unused,
})
stub("middleware/index", { tokenRoute: (_context: unknown, next: () => Promise<void>) => next() })
stub("capability-sources/generic-oauth", { resolvePublicOrigin: () => origin })
stub("mcp/app-server", { handleMcpAppServerRequest: unused, isMcpAppServerId: () => false })
stub("mcp/app-site", { appSiteResponse: unused, wantsAppSite: () => false })
stub("mcp/auth", { getMcpResourceContext: unused, verifyMcpRequest: unused, thirdPartyMcpUserId: () => undefined })

const { createToolPermissionPolicy, toolPermissionRefusal } = await import("../src/tool-permissions/dispatch.js")
const { executeExternalCapability } = await import("../src/mcp/external-capabilities.js")
const { EXTERNAL_CONNECTION_PROXY_ROUTE_DEPS, registerExternalConnectionProxyRoutes } = await import("../src/mcp/external-connection-proxy.js")

beforeEach(() => {
  features.deployment = "cloud"
  for (const fn of [provider, grant, claim, claimConnector, execution, rules]) fn.mock.resetCalls()
})

function policy(evaluate: ExtensionPolicy<ToolPermissionFacts>["evaluate"], timeoutMs?: number) {
  return createToolPermissionPolicy([{ id: "fixture", version: 1, evaluate }], { timeoutMs })
}

function call(overrides: Partial<Parameters<typeof executeExternalCapability>[0]> = {}) {
  return executeExternalCapability({
    organizationId, member, connectionId, toolName: read.name, scopes, args, redirectUriBase: origin, usageSource: "agent", ...overrides,
  })
}

test("a build policy also applies without route injection and a local rule cannot relax it", async () => {
  operator.mock.mockImplementationOnce(() => "deny")
  assert.partialDeepStrictEqual(await call({ usageSource: "app" }), { ok: false, error: "policy_blocked" })
  operator.mock.mockImplementationOnce(() => "ask")
  assert.partialDeepStrictEqual(await call({ externalToolPolicy: policy(() => "pass") }), { ok: false, error: "needs_approval" })
  operator.mock.mockImplementationOnce(() => "ask")
  assert.partialDeepStrictEqual(await call({ externalToolPolicy: policy(() => "deny") }), { ok: false, error: "policy_blocked" })
  assert.equal(claim.mock.callCount(), 1)
  assert.equal(provider.mock.callCount(), 0)
})

test("passing rules preserve provider arguments and results, even on cached tools", async () => {
  assert.deepEqual(await call(), { ok: true, result })
  const seen: ToolPermissionFacts[] = []
  const externalToolPolicy = policy(facts => {
    seen.push(facts)
    return "pass"
  })
  assert.deepEqual(await call({ externalToolPolicy }), { ok: true, result })
  assert.deepEqual(seen, [{ organizationId, connectionId, toolName: read.name, agentId: null, readOnly: true, destructive: false }])
  assert.ok(Object.isFrozen(seen[0]))
  assert.deepEqual(provider.mock.calls.map(({ arguments: [input] }) => input.args), [args, args])
  assert.equal(claim.mock.callCount(), 0)
})

test("membership, grants, scopes, paused agents and host blocks are checked before a passing policy", async () => {
  const evaluate = mock.fn((): "pass" => "pass")
  const externalToolPolicy = policy(evaluate)
  assert.partialDeepStrictEqual(await call({ externalToolPolicy, member: null }), { ok: false, error: "forbidden" })
  grant.mock.mockImplementationOnce(async () => false)
  assert.partialDeepStrictEqual(await call({ externalToolPolicy }), { ok: false, error: "forbidden" })
  assert.partialDeepStrictEqual(await call({ externalToolPolicy, scopes: new Set(["mcp:read"]) }), { ok: false, error: "insufficient_mcp_scope" })
  execution.mock.mockImplementationOnce(async () => ({ ...agent, paused: true }))
  assert.partialDeepStrictEqual(await call({ externalToolPolicy, scopes: agentScopes }), { ok: false, error: "policy_blocked" })
  rules.mock.mockImplementationOnce(async () => [{ kind: "organization", toolName: "*", rule: "block" }])
  assert.partialDeepStrictEqual(await call({ externalToolPolicy }), { ok: false, error: "policy_blocked" })
  assert.equal(evaluate.mock.callCount(), 0)
  assert.equal(claim.mock.callCount(), 0)
  assert.equal(provider.mock.callCount(), 0)
})

test("an added ask uses the existing browser approval and only a claimed approval runs the tool", async () => {
  const input = { externalToolPolicy: policy(() => "ask"), browserApprovalUserId: userId }
  assert.partialDeepStrictEqual(await call(input), {
    ok: false, error: "needs_approval", approvalUrl: `${origin}/tool-approvals?org=${organizationId}&id=approval`, sameArgumentsRetryable: false,
  })
  assert.partialDeepStrictEqual(claim.mock.calls[0].arguments[0], { memberId, toolName: read.name, context: { kind: "chat" } })
  assert.equal(provider.mock.callCount(), 0)
  claim.mock.mockImplementationOnce(async () => ({ status: "claimed", id: "approval" }))
  assert.deepEqual(await call(input), { ok: true, result })
  assert.equal(provider.mock.callCount(), 1)
})

test("pass cannot clear a host ask; an agent write still asks and uses the verified agent identity", async () => {
  const seen: ToolPermissionFacts[] = []
  const externalToolPolicy = policy(facts => {
    seen.push(facts)
    return "pass"
  })
  rules.mock.mockImplementationOnce(async () => [{ kind: "organization", toolName: "*", rule: "ask" }])
  assert.partialDeepStrictEqual(await call({ externalToolPolicy }), { ok: false, error: "needs_approval" })
  assert.partialDeepStrictEqual(await call({ externalToolPolicy, scopes: agentScopes, toolName: write.name }), { ok: false, error: "needs_approval" })
  assert.deepEqual(seen[1], { organizationId, connectionId, toolName: write.name, agentId, readOnly: false, destructive: true })
  assert.deepEqual(claim.mock.calls.map(({ arguments: [key] }) => key.context.kind), ["chat", "agent"])
  assert.equal(provider.mock.callCount(), 0)
})

test("agent record denials survive ask, and record grants cannot waive ask", async () => {
  const input = { connection, tool: read, scopes: agentScopes, actingMemberId: memberId, policy: policy(() => "ask") }
  const denied = await toolPermissionRefusal({ ...input, recordPermission: async () => ({ kind: "refuse", message: "Record unavailable" }) })
  assert.equal(denied?.message, "Record unavailable")
  assert.equal(claim.mock.callCount(), 0)
  const approval = await toolPermissionRefusal({ ...input, recordPermission: async () => ({ kind: "allow", permissionIds: [], records: [] }) })
  assert.equal(approval?.error, "needs_approval")
  assert.equal(claim.mock.callCount(), 1)
})

test("deny wins before consuming an agent's one-time connector grant", async () => {
  rules.mock.mockImplementationOnce(async () => [{ kind: "agent", toolName: "*", rule: "ask" }])
  const externalToolPolicy = createToolPermissionPolicy([
    { id: "first", version: 1, evaluate: () => "ask" },
    { id: "veto", version: 1, evaluate: () => "deny" },
  ])
  assert.partialDeepStrictEqual(await call({ scopes: agentScopes, externalToolPolicy }), { ok: false, error: "policy_blocked" })
  assert.equal(claimConnector.mock.callCount(), 0)
  assert.equal(claim.mock.callCount(), 0)
  assert.equal(provider.mock.callCount(), 0)
})

test("failure and timeout fail closed without leaking details on the live listed-tool path", async () => {
  for (const externalToolPolicy of [
    policy(() => { throw new Error("private policy detail") }),
    policy(() => new Promise<never>(() => {}), 10),
  ]) {
    const refusal = await call({ externalToolPolicy, requireReadOnly: true })
    assert.partialDeepStrictEqual(refusal, { ok: false, error: "policy_blocked", retryable: false, sameArgumentsRetryable: false })
    assert.doesNotMatch(JSON.stringify(refusal), /private/)
  }
  assert.equal(provider.mock.callCount(), 0)
  assert.equal(claim.mock.callCount(), 0)
})

test("cancelling a cloud write during evaluation aborts policy before dispatch", async () => {
  const controller = new AbortController()
  let cancelled = false
  const externalToolPolicy = policy((_facts, signal) => {
    controller.abort()
    cancelled = signal.aborted
    return "pass"
  })
  const refusal = await call({
    toolName: write.name, externalToolPolicy,
    cloudWrite: { signal: controller.signal, resolveMember: async () => member, matchesTarget: () => true },
  })
  assert.equal(cancelled, true)
  assert.partialDeepStrictEqual(refusal, { ok: false, error: "policy_blocked" })
  assert.equal(provider.mock.callCount(), 0)
})

test("without ordinary approvals the default still runs, but an injected ask cannot run", async () => {
  features.deployment = "self-hosted"
  assert.deepEqual(await call(), { ok: true, result })
  assert.partialDeepStrictEqual(await call({ externalToolPolicy: policy(() => "ask") }), { ok: false, error: "policy_blocked" })
  assert.equal(provider.mock.callCount(), 1)
  assert.equal(claim.mock.callCount(), 0)
  assert.equal(rules.mock.callCount(), 0)
})

for (const mode of ["direct", "app", "execute_capability"]) {
  test(`the connection proxy enforces registered policy on ${mode} calls`, async t => {
    const app = new Hono<{ Variables: RequestIdVariables & Record<string, unknown> }>()
    const grantedScopes = mode === "direct" ? scopes : new Set([...scopes, "mcp:app-host"])
    registerExternalConnectionProxyRoutes(app, {
      ...EXTERNAL_CONNECTION_PROXY_ROUTE_DEPS,
      verify: async () => ({ userId, organizationId, scopes: grantedScopes, payload: {} }),
      member: async () => member,
      externalToolPolicy: policy(facts => facts.destructive ? "deny" : "pass"),
    })
    const url = new URL(`${origin}/mcp/agent/connections/${connectionId}`)
    const client = new Client({ name: "tool-permission-test", version: "1" })
    t.after(() => client.close())
    await client.connect(new StreamableHTTPClientTransport(url, { fetch: async (input, init) => app.fetch(new Request(input, init)) }))
    const invoke = (name: string) => client.callTool(mode === "execute_capability"
      ? { name: mode, arguments: { name, body: args } }
      : { name, arguments: args })
    const denied = await invoke(write.name)
    assert.equal(denied.isError, true)
    assert.match(JSON.stringify(denied.content), /policy_blocked/)
    assert.equal(provider.mock.callCount(), 0)
    const allowed = await invoke(read.name)
    assert.deepEqual(allowed.content, result.content)
    assert.deepEqual(provider.mock.calls.map(({ arguments: [input] }) => input.toolName), [read.name])
  })
}
