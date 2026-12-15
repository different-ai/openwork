import assert from "node:assert/strict"
import { test } from "node:test"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { createCloudChatMcp } from "../src/remote-sessions/cloud-mcp.js"
import type { ExternalCapabilityMatch } from "../src/mcp/external-capabilities.js"

const suffix = "00000000000000000000000001"
const actor = {
  organizationId: normalizeDenTypeId("organization", `org_${suffix}`),
  userId: normalizeDenTypeId("user", `usr_${suffix}`),
  memberId: normalizeDenTypeId("member", `om_${suffix}`),
}
const connectionId = normalizeDenTypeId("externalMcpConnection", `emc_${suffix}`)
const otherConnection = normalizeDenTypeId("externalMcpConnection", "emc_00000000000000000000000002")
const member = { userId: actor.userId, orgMembershipId: actor.memberId, teamIds: [] }
const connection = { id: connectionId, kind: "external_mcp", credentialMode: "per_member", url: "https://mcp.linear.app/mcp" } satisfies Awaited<ReturnType<Parameters<typeof createCloudChatMcp>[0]["listConnections"]>>[number]
const input = { action: "call", name: `mcp:${connection.id}:list_issues`, schemaDigest: `sha256:${"1".repeat(64)}`, arguments: { limit: 1 } }
const request = (body: unknown) => new Request("http://localhost/v1/internal/cloud-chats/mcp", { method: "POST", body: JSON.stringify(body) })
const dependencies: Parameters<typeof createCloudChatMcp>[0] = {
  resolveMember: async (value) => { assert.deepEqual(value, actor); return member },
  listConnections: async (value) => { assert.equal(value.orgMembershipId, actor.memberId); return [connection] },
  search: async () => assert.fail("unexpected search"),
  execute: async () => assert.fail("unexpected invocation"),
  redirectUriBase: () => "https://den.test",
  parseName: (name) => {
    const [kind, connectionId, toolName] = name.split(":")
    return kind === "mcp" && connectionId && toolName ? { connectionId, toolName } : null
  },
}

test("discovery exposes only member-granted reviewed read tools and no provider metadata", async () => {
  const match = {
    name: input.name, schemaDigest: input.schemaDigest, readOnly: true, summary: "List issues", argumentsSchema: { type: "object" },
    path: connection.url, method: "MCP", score: 1, hasBody: true, pathParams: [], queryParams: [], invocation: { argumentsField: "body" },
  } satisfies ExternalCapabilityMatch
  const mcp = createCloudChatMcp({ ...dependencies, search: async ({ scopes, member: scopedMember }) => {
    assert.equal(scopedMember, member)
    assert.equal(scopes?.has("mcp:write"), false)
    return [match, { ...match, readOnly: false }, { ...match, kind: "mcp_app" },
      { ...match, name: `mcp:${connectionId}:execute_script` }, { ...match, name: `mcp:${otherConnection}:list_issues` }]
  } })
  const response = await mcp(actor, request({ action: "search", query: "linear issues" }))
  assert.deepEqual(await response.json(), { matches: [{ name: match.name, summary: match.summary, schemaDigest: match.schemaDigest, argumentsSchema: match.argumentsSchema }] })
})

test("rejects spoofed actor fields, mismatched members, unknown connectors, and unsafe operations before dispatch", async () => {
  const mcp = createCloudChatMcp(dependencies)
  const wrongMember = createCloudChatMcp({ ...dependencies, resolveMember: async () => ({ ...member, userId: "different" }) })
  assert.equal((await wrongMember(actor, request(input))).status, 403)
  assert.equal((await mcp(actor, request({ ...input, userId: "different" }))).status, 400)
  assert.equal((await mcp(actor, request({ ...input, name: `mcp:${connectionId}:execute_script` }))).status, 403)
  assert.equal((await mcp(actor, request({ ...input, name: `mcp:${otherConnection}:list_issues` }))).status, 403)
  assert.equal((await mcp(actor, request({ ...input, name: "remote-session:send" }))).status, 400)
  assert.equal((await mcp(actor, request({ ...input, arguments: { query: "x".repeat(32 * 1024) } }))).status, 400)
})

test("passes strict read and schema controls, and does not bypass a Den approval", async () => {
  const mcp = createCloudChatMcp({ ...dependencies, execute: async (call) => {
    assert.equal(call.organizationId, actor.organizationId)
    assert.equal(call.member, member)
    assert.equal(call.browserApprovalUserId, actor.userId)
    assert.equal(call.scopes.has("mcp:write"), false)
    assert.equal(call.requireReadOnly, true)
    assert.equal(call.refuseDestructive, true)
    assert.equal(call.requireSchemaMatch, true)
    assert.deepEqual(call.args, input.arguments)
    return { ok: false, error: "needs_approval", message: "Approve in OpenWork first" }
  } })
  const response = await mcp(actor, request(input))
  assert.equal(response.status, 403)
  assert.deepEqual(await response.json(), { error: "needs_approval", message: "Approve in OpenWork first" })
})

test("returns only bounded plain text from a successful provider result", async () => {
  const mcp = createCloudChatMcp({ ...dependencies, execute: async () => ({
    ok: true, result: { content: [{ type: "text", text: "b".repeat(25_000) }], _meta: { ignored: true } },
  }) })
  const response = await mcp(actor, request(input))
  assert.deepEqual(await response.json(), { text: "b".repeat(24_000), truncated: true })
})
