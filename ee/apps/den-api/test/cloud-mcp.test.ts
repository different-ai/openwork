import assert from "node:assert/strict"
import { test } from "node:test"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { createCloudChatMcp } from "../src/remote-sessions/cloud-mcp.js"
import { createCloudNativeReads } from "../src/remote-sessions/cloud-native.js"
import { buildMcpCatalog } from "../src/mcp/catalog.js"
import { buildOperationId } from "../src/openapi.js"
import { agentReadAllowlist } from "../src/mcp/agent-read-sources.js"
import type { ExternalCapabilityMatch } from "../src/mcp/external-capabilities.js"

const suffix = "00000000000000000000000001"
const actor = {
  organizationId: normalizeDenTypeId("organization", `org_${suffix}`),
  userId: normalizeDenTypeId("user", `usr_${suffix}`),
  memberId: normalizeDenTypeId("member", `om_${suffix}`),
}
const connectionId = normalizeDenTypeId("externalMcpConnection", `emc_${suffix}`)
const otherConnectionId = normalizeDenTypeId("externalMcpConnection", "emc_00000000000000000000000002")
const nativeConnectionId = normalizeDenTypeId("externalMcpConnection", "emc_00000000000000000000000003")
const insecureConnectionId = normalizeDenTypeId("externalMcpConnection", "emc_00000000000000000000000004")
const missingConnectionId = normalizeDenTypeId("externalMcpConnection", "emc_00000000000000000000000005")
const member = { userId: actor.userId, orgMembershipId: actor.memberId, teamIds: [] }
const connection = { id: connectionId, kind: "external_mcp", credentialMode: "per_member", url: "https://personal.test/mcp" }
const sharedConnection = { id: otherConnectionId, kind: "external_mcp", credentialMode: "shared", url: "https://shared.test:8443/mcp" }
const input = { action: "call", name: `mcp:${connection.id}:get_entries`, schemaDigest: `sha256:${"1".repeat(64)}`, arguments: { limit: 1 } }
const request = (body: unknown) => new Request("http://localhost/v1/internal/cloud-chats/mcp", { method: "POST", body: JSON.stringify(body) })
const dependencies: Parameters<typeof createCloudChatMcp>[0] = {
  resolveMember: async (value) => { assert.deepEqual(value, actor); return member },
  listConnections: async (value) => {
    assert.equal(value.organizationId, actor.organizationId)
    assert.equal(value.orgMembershipId, actor.memberId)
    assert.equal(value.teamIds, member.teamIds)
    return [connection, sharedConnection]
  },
  search: async () => assert.fail("unexpected search"),
  mayDiscover: async () => true,
  execute: async () => assert.fail("unexpected invocation"),
  redirectUriBase: () => "https://den.test",
  parseName: (name) => {
    const [kind, connectionId, toolName] = name.split(":")
    return kind === "mcp" && connectionId && toolName ? { connectionId, toolName } : null
  },
}

const match = {
  name: input.name, schemaDigest: input.schemaDigest, readOnly: true, summary: "Get entries", argumentsSchema: { type: "object" },
  path: connection.url, method: "MCP", score: 1, hasBody: true, pathParams: [], queryParams: [], invocation: { argumentsField: "body" },
} satisfies ExternalCapabilityMatch

const sharedMatch = { ...match, name: `mcp:${otherConnectionId}:get_entries`, path: sharedConnection.url }

test("discovery uses only granted external connections and exposes allowed reads without provider metadata", async () => {
  const mcp = createCloudChatMcp({
    ...dependencies,
    listConnections: async () => [connection, sharedConnection,
      { ...sharedConnection, url: "https://shared.test:8080/mcp" },
      { ...sharedConnection, url: "https://user@shared.test:8443/mcp" },
      { id: nativeConnectionId, kind: "native_provider", url: "https://native.test/mcp" },
      { id: insecureConnectionId, kind: "external_mcp", url: "http://insecure.test/mcp" }],
    search: async ({ scopes, member: scopedMember }, connections) => {
      assert.equal(scopedMember, member)
      assert.deepEqual([...scopes ?? []], ["mcp:read"])
      assert.deepEqual(connections, [connection, sharedConnection])
      return [match, sharedMatch, { ...match, readOnly: false }, { ...match, kind: "mcp_app" },
        { ...match, annotations: { destructiveHint: true } }, { ...match, name: `mcp:${connectionId}:denied_tool` },
        { ...match, name: `mcp:${nativeConnectionId}:get_entries` }, { ...match, name: `mcp:${insecureConnectionId}:get_entries` },
        { ...match, name: `mcp:${missingConnectionId}:get_entries` }]
    },
    mayDiscover: async ({ organizationId, member: scopedMember, toolName }) => {
      assert.equal(organizationId, actor.organizationId)
      assert.equal(scopedMember, member)
      return toolName !== "denied_tool"
    },
  })
  const response = await mcp(actor, request({ action: "search", query: "entries" }))
  assert.deepEqual(await response.json(), { matches: [match, sharedMatch].map(({ name, summary, schemaDigest, argumentsSchema, readOnly }) =>
    ({ name, summary, schemaDigest, argumentsSchema, readOnly })) })
})

test("rejects spoofed actor fields, mismatched members, and unknown connectors before dispatch", async () => {
  const mcp = createCloudChatMcp(dependencies)
  const wrongMember = createCloudChatMcp({ ...dependencies, resolveMember: async () => ({ ...member, userId: "different" }) })
  assert.equal((await wrongMember(actor, request(input))).status, 403)
  assert.equal((await mcp(actor, request({ ...input, userId: "different" }))).status, 400)
  assert.equal((await mcp(actor, request({ ...input, name: `mcp:${missingConnectionId}:get_entries` }))).status, 403)
  assert.equal((await mcp(actor, request({ ...input, name: "remote-session:send" }))).status, 400)
  assert.equal((await mcp(actor, request({ ...input, arguments: { query: "x".repeat(32 * 1024) } }))).status, 400)
})

test("search does not authorize a read after the member's connector grant is revoked", async () => {
  let granted = true
  const mcp = createCloudChatMcp({ ...dependencies, listConnections: async () => granted ? [connection] : [], search: async () => [match] })
  assert.equal((await (await mcp(actor, request({ action: "search", query: "entries" }))).json()).matches.length, 1)
  granted = false
  assert.equal((await mcp(actor, request(input))).status, 403)
})

test("passes strict read and schema controls for either credential mode and relays Den's approval requirement", async () => {
  const mcp = createCloudChatMcp({ ...dependencies, execute: async (call) => {
    assert.equal(call.organizationId, actor.organizationId)
    assert.equal(call.member, member)
    assert.equal(call.browserApprovalUserId, actor.userId)
    assert.equal(call.usageSource, "agent")
    assert.equal(call.scopes.has("mcp:write"), false)
    assert.deepEqual(agentReadAllowlist(call.scopes)?.connectionIds, new Set([call.connectionId]))
    assert.deepEqual(agentReadAllowlist(call.scopes)?.tools, new Map([[call.connectionId, new Set([call.toolName])]]))
    assert.equal(call.requireReadOnly, true)
    assert.equal(call.refuseDestructive, true)
    assert.equal(call.requireSchemaMatch, true)
    assert.deepEqual(call.args, input.arguments)
    return { ok: false, error: "needs_approval", message: "Approve in OpenWork first", approvalUrl: "https://den.test/tool-approvals" }
  } })
  for (const name of [match.name, sharedMatch.name]) {
    const response = await mcp(actor, request({ ...input, name }))
    assert.equal(response.status, 403)
    assert.deepEqual(await response.json(), { error: "needs_approval", message: "Approve in OpenWork first", approvalUrl: "https://den.test/tool-approvals" })
  }
})

test("a provider annotation change, schema drift, or policy denial is not retried or elevated", async () => {
  for (const reason of ["provider_not_read_only", "provider_destructive", "provider_schema_changed", undefined] as const) {
    let dispatches = 0
    const mcp = createCloudChatMcp({ ...dependencies, execute: async () => {
      dispatches++
      return { ok: false, error: "policy_blocked", reason, message: "Denied" }
    } })
    const response = await mcp(actor, request(input))
    assert.equal(response.status, 403)
    assert.deepEqual(await response.json(), { error: "policy_blocked" })
    assert.equal(dispatches, 1)
  }
})

test("a Cloud chat member assertion or caller-supplied approval never grants write access", async () => {
  const mcp = createCloudChatMcp(dependencies)
  const invoke = { ...input, name: `mcp:${otherConnectionId}:update_entry`, action: "invoke" }
  const result = await mcp(actor, request(invoke))
  assert.equal(result.status, 403)
  assert.equal((await result.json()).error, "insufficient_mcp_scope")
  assert.equal((await mcp(actor, request({ ...invoke, approved: true, scopes: ["mcp:write"] }))).status, 400)
})

test("routes canonical Google native reads through their own grants and denies native invoke", async () => {
  const calendarPath = "/v1/capabilities/google-workspace/calendar-events"
  const mailPath = "/v1/capabilities/google-workspace/gmail-messages"
  const catalog = buildMcpCatalog({ paths: Object.fromEntries([calendarPath, mailPath].map((path) =>
    [path, { get: { operationId: buildOperationId("GET", path), "x-mcp": true } }])) })
  const calendarName = "native:google-workspace:getCapabilitiesGoogleWorkspaceCalendarEvents"
  const mailName = "native:google-workspace:getCapabilitiesGoogleWorkspaceGmailMessages"
  let blocked = false
  let reads = 0
  const native = createCloudNativeReads({
    resolveMember: dependencies.resolveMember,
    listConnections: async () => [{ id: "google-workspace", name: "Google Workspace", nativeProviderKey: "google-workspace",
      connectedForMe: true, authType: "oauth", credentialMode: "per_member" }],
    catalog: async () => catalog,
    featureGranted: async () => true,
    discoveryAllowed: async () => !blocked,
    permissionRefusal: async ({ toolName }) => {
      assert.equal(toolName, "getCapabilitiesGoogleWorkspaceCalendarEvents")
      return blocked ? { error: "policy_blocked", message: "Denied", retryable: false, sameArgumentsRetryable: false } : null
    },
    read: async () => { reads++; return { kind: "ok", data: { events: [] } } },
    now: Date.now,
  })
  const mcp = createCloudChatMcp({ ...dependencies, listConnections: async () => [], native })
  const search = async (query: string) => (await (await mcp(actor, request({ action: "search", query }))).json()).matches
  const [calendar] = await search("calendar")
  assert.equal(calendar.name, calendarName)
  assert.equal((await search("Gmail"))[0].name, mailName)
  assert.equal(calendar.readOnly, true)
  assert.equal(calendar.argumentsSchema.additionalProperties, false)
  const mixed = createCloudChatMcp({ ...dependencies, search: async () => [match], native })
  const response = await mixed(actor, request({ action: "search", query: "calendar" }))
  assert.deepEqual((await response.json()).matches.map((entry: { name: string }) => entry.name), [match.name, calendarName])
  const call = { action: "call", name: calendar.name, schemaDigest: calendar.schemaDigest,
    arguments: { timeMin: "2026-12-01T00:00:00Z", timeMax: "2026-12-02T00:00:00Z" } }
  assert.equal((await mcp(actor, request({ ...call, action: "invoke" }))).status, 400)
  assert.equal((await mcp(actor, request({ ...call, schemaDigest: "invalid" }))).status, 400)
  assert.equal((await mcp(actor, request(call))).status, 200)
  blocked = true
  assert.deepEqual(await search("calendar"), [])
  const denied = await mcp(actor, request(call))
  assert.equal(denied.status, 403)
  assert.equal((await denied.json()).error, "policy_blocked")
  assert.equal(reads, 1)
})

test("returns only bounded plain text from a successful provider result", async () => {
  const mcp = createCloudChatMcp({ ...dependencies, execute: async () => ({
    ok: true, result: { content: [{ type: "text", text: "b".repeat(25_000) }], _meta: { ignored: true } },
  }) })
  const response = await mcp(actor, request(input))
  assert.deepEqual(await response.json(), { text: "b".repeat(24_000), truncated: true })
})
