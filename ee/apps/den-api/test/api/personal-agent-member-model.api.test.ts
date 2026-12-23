import assert from "node:assert/strict"
import { after, test } from "node:test"
import { and, eq, isNull } from "@openwork-ee/den-db/drizzle"
import { ConfigObjectAccessGrantTable, ConnectedAccountTable, ExternalMcpConnectionAccessGrantTable, MemberTable } from "@openwork-ee/den-db/schema"
import { createDenTypeId, isDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import {
  personalAgentChatTurnResponseSchema,
  personalAgentDetailSchema,
  personalAgentToolCatalogSchema,
} from "@openwork/types/den/personal-agents"
import { bootDen, field, startFakeHttpServer, startFakeMcpServer, summary, text } from "./harness.js"
import { gatewayFixtureEnv, grantGatewayModels, stubPublicModelCatalog } from "./gateway-fixture.js"

const restoreCatalog = stubPublicModelCatalog()
const turns: { session: string; id: string; token: string; status: "running" | "completed" }[] = []
const runner = await startFakeHttpServer((request, raw, response) => {
  const url = new URL(request.url ?? "/", "http://runner")
  const session = url.pathname.split("/")[3] ?? ""
  response.setHeader("content-type", "application/json")
  if (request.method === "PUT") {
    response.writeHead(201).end(JSON.stringify({ id: session, profile: "agent_chat" }))
    return
  }
  if (request.method === "POST") {
    const body: unknown = JSON.parse(raw)
    turns.push({
      session,
      id: text(field(body, "messageId"), "turn id"),
      token: text(field(body, "credentials", "agentChatToken"), "chat token"),
      status: "running",
    })
    response.writeHead(202).end(JSON.stringify({ state: "accepted", turn: { profile: "agent_chat" } }))
    return
  }
  const messageId = url.searchParams.get("messageId")
  const matching = turns.filter((entry) => entry.session === session && (!messageId || entry.id === messageId))
  response.end(JSON.stringify({
    turns: matching.map((entry) => ({ messageId: entry.id, status: entry.status, error: null })),
    messages: [],
    finalAssistantText: "Done",
  }))
})

const seenAuthHeaders: string[] = []
const apiKeyMcp = await startFakeHttpServer((request, raw, response) => {
  seenAuthHeaders.push(String(request.headers.authorization ?? ""))
  const body: unknown = JSON.parse(raw || "{}")
  const method = field(body, "method")
  const id = field(body, "id")
  response.setHeader("content-type", "application/json")
  if (method === "initialize") {
    response.end(JSON.stringify({
      jsonrpc: "2.0",
      id,
      result: { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "keyed", version: "1.0.0" } },
    }))
    return
  }
  if (method === "notifications/initialized") {
    response.writeHead(202).end()
    return
  }
  if (method === "tools/list") {
    response.end(JSON.stringify({
      jsonrpc: "2.0",
      id,
      result: { tools: [{ name: "whoami", description: "Check caller token", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } }] },
    }))
    return
  }
  response.end(JSON.stringify({
    jsonrpc: "2.0",
    id,
    result: { content: [{ type: "text", text: String(request.headers.authorization ?? "missing") }] },
  }))
})

const tracker = await startFakeMcpServer({
  tools: [{ name: "list_tickets", description: "List tickets", annotations: { readOnlyHint: true }, text: "1 ticket" }],
})

const den = await bootDen({
  env: {
    ...gatewayFixtureEnv,
    DEN_DEPLOYMENT: "cloud",
    DEN_HEADLESS_RUNNER_URL: runner.url,
    DEN_HEADLESS_RUNNER_TOKEN: "fixture-runner-token-at-least-thirty-two-characters",
  },
})
const { countBillingUsers } = await import("../../src/billing-users.js")
const { cache } = await import("../../src/cache.js")
const { db } = await import("../../src/db.js")
const { getOrganizationLimitStatus } = await import("../../src/organization-limits.js")

after(async () => {
  await den.close()
  await tracker.close()
  await apiKeyMcp.close()
  await runner.close()
  restoreCatalog()
})

function callChat(token: string, name: string, args: object) {
  return den.request(token, "POST", "/mcp/agent-chat", {
    headers: { accept: "application/json, text/event-stream" },
    body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
  })
}

function chatResult(response: Awaited<ReturnType<typeof callChat>>) {
  const line = response.text.split("\n").find((entry) => entry.startsWith("data:"))
  const envelope: unknown = line ? JSON.parse(line.slice(5)) : response.body
  return field(envelope, "result")
}

function chatPayload(response: Awaited<ReturnType<typeof callChat>>): unknown {
  const content = field(chatResult(response), "content")
  return JSON.parse(text(field(Array.isArray(content) ? content[0] : null, "text"), response.text))
}

test("an agent is backed by a sponsored member row without adding billed seats or org-wide inheritance, and shares skills and connectors through member grants", async () => {
  const { orgId, owner } = await den.createOrg(await den.signUp("Ada Sponsor", "ada@acme.test"), "Sponsored agent org")
  const milo = await den.newMember(owner, orgId, "Milo Teammate")
  const asAda = den.as(owner, orgId)
  const asMilo = den.as(milo, orgId)
  await grantGatewayModels(den, owner, orgId, [owner, milo])
  assert.equal((await den.setFeature(orgId, "personalAgents", true)).status, 200)

  const normalizedOrgId = normalizeDenTypeId("organization", orgId)
  const seatsBefore = await countBillingUsers(normalizedOrgId)
  const directoryBefore = await cache.org.members(normalizedOrgId)
  assert.equal(seatsBefore, 2)
  assert.equal(directoryBefore.length, 2)

  const orgWideSkillName = `org-playbook-${den.stamp}`
  const orgWidePlugin = await asAda("POST", "/v1/plugins", {
    name: orgWideSkillName,
    components: [{ type: "skill", input: { rawSourceText: `---\nname: ${orgWideSkillName}\ndescription: Org playbook for triage.\n---\n\nFollow the org playbook.` } }],
  })
  assert.equal(orgWidePlugin.status, 201, summary(orgWidePlugin))
  const orgPluginId = text(field(orgWidePlugin.body, "item", "id"), "org plugin id")
  assert.equal((await asAda("POST", `/v1/plugins/${orgPluginId}/access`, { orgWide: true, role: "viewer" })).status, 201)

  const adaSkillName = `ada-notes-${den.stamp}`
  const adaPlugin = await asAda("POST", "/v1/plugins", {
    name: adaSkillName,
    components: [{ type: "skill", input: { rawSourceText: `---\nname: ${adaSkillName}\ndescription: Ada private notes guide.\n---\n\nUse Ada private format.` } }],
  })
  assert.equal(adaPlugin.status, 201, summary(adaPlugin))
  const adaPluginId = text(field(adaPlugin.body, "item", "id"), "ada plugin id")

  const miloSkillName = `milo-secret-${den.stamp}`
  const miloPlugin = await asMilo("POST", "/v1/plugins", {
    name: miloSkillName,
    components: [{ type: "skill", input: { rawSourceText: `---\nname: ${miloSkillName}\ndescription: Milo secret checklist.\n---\n\nSecret Milo steps.` } }],
  })
  assert.equal(miloPlugin.status, 201, summary(miloPlugin))
  const miloPluginId = text(field(miloPlugin.body, "item", "id"), "milo plugin id")

  const trackerConn = await asAda("POST", "/v1/mcp-connections", {
    name: "Issue tracker",
    url: `${tracker.url}/mcp`,
    authType: "none",
    credentialMode: "shared",
    access: { orgWide: true, memberIds: [], teamIds: [] },
  })
  assert.equal(trackerConn.status, 200, summary(trackerConn))
  const trackerId = text(field(trackerConn.body, "id"), "tracker id")

  const keyedConn = await asAda("POST", "/v1/mcp-connections", {
    name: "Keyed service",
    url: `${apiKeyMcp.url}/mcp`,
    authType: "apikey",
    credentialMode: "per_member",
    access: { orgWide: true, memberIds: [], teamIds: [] },
  })
  assert.equal(keyedConn.status, 200, summary(keyedConn))
  const keyedId = text(field(keyedConn.body, "id"), "keyed id")
  assert.equal((await asAda("PUT", `/v1/mcp-connections/${keyedId}/my-credential`, { apiKey: "ada-personal-key" })).status, 200)

  const created = await asAda("POST", "/v1/personal-agents", {
    name: "Release helper",
    brief: "Help Ada prepare releases.",
    connectorNames: ["Issue tracker"],
  })
  assert.equal(created.status, 201, summary(created))
  const detail = personalAgentDetailSchema.parse(created.body)
  const agentId = detail.agent.id
  const agentMemberId = detail.agent.memberId
  assert.ok(agentMemberId && isDenTypeId("member", agentMemberId))

  const [memberRow] = await db.$primary
    .select()
    .from(MemberTable)
    .where(eq(MemberTable.id, normalizeDenTypeId("member", agentMemberId)))
    .limit(1)
  assert.equal(memberRow?.sponsorMemberId, owner.memberId)
  assert.equal(memberRow?.userId, null)
  assert.equal(memberRow?.joinedAt, null)
  assert.equal(memberRow?.openworkWeb, false)
  assert.equal(await countBillingUsers(normalizedOrgId), 2)
  assert.equal((await getOrganizationLimitStatus(normalizedOrgId, "members")).currentCount, 2)
  await cache.org.deleteMembers(normalizedOrgId)
  assert.equal((await cache.org.members(normalizedOrgId)).length, 2)

  const [connGrant] = await db.$primary
    .select()
    .from(ExternalMcpConnectionAccessGrantTable)
    .where(and(
      eq(ExternalMcpConnectionAccessGrantTable.organizationId, normalizedOrgId),
      eq(ExternalMcpConnectionAccessGrantTable.orgMembershipId, normalizeDenTypeId("member", agentMemberId)),
    ))
  assert.equal(connGrant?.externalMcpConnectionId, trackerId)
  assert.equal(connGrant?.sourceKey, "agent")

  const path = `/v1/personal-agents/${agentId}`
  const initialTools = personalAgentToolCatalogSchema.parse((await asAda("GET", `${path}/tools`)).body)
  const orgPlaybookEntry = initialTools.skills.find((skill) => skill.title === orgWideSkillName)
  const adaNotesEntry = initialTools.skills.find((skill) => skill.title === adaSkillName)
  assert.ok(orgPlaybookEntry && !orgPlaybookEntry.granted)
  assert.ok(adaNotesEntry && !adaNotesEntry.granted)
  assert.equal(initialTools.skills.some((skill) => skill.title === miloSkillName), false)

  const startTurn = async (clientMessageId: string) => {
    const prior = turns.length
    const posted = await asAda("POST", `${path}/standing-chat`, { clientMessageId, message: "Check skills." })
    assert.equal(posted.status, 202, summary(posted))
    const id = personalAgentChatTurnResponseSchema.parse(posted.body).turn.id
    const entry = turns.slice(prior).find((item) => item.id === id)
    assert.ok(entry)
    return entry
  }
  const finishTurn = async (entry: { id: string; status: "running" | "completed" }) => {
    entry.status = "completed"
    await asAda("GET", `${path}/standing-chat`)
  }

  const t1 = await startTurn("turn-1")
  const searchBefore = chatPayload(await callChat(t1.token, "search_capabilities", { query: "playbook notes skills" }))
  assert.equal(field(searchBefore, "skills"), undefined)
  const blockedRead = await callChat(t1.token, "execute_capability", { name: orgPlaybookEntry.capability })
  assert.equal(field(chatResult(blockedRead), "isError"), true)
  await finishTurn(t1)

  const toggleOrgPlaybook = await asAda("PUT", `${path}/skills/${orgPlaybookEntry.id}`, { granted: true })
  assert.equal(toggleOrgPlaybook.status, 200, summary(toggleOrgPlaybook))
  const afterToggle = personalAgentToolCatalogSchema.parse(toggleOrgPlaybook.body)
  assert.equal(afterToggle.skills.find((skill) => skill.id === orgPlaybookEntry.id)?.granted, true)
  assert.equal(afterToggle.skills.find((skill) => skill.id === adaNotesEntry.id)?.granted, false)

  const [grantRow] = await db.$primary
    .select()
    .from(ConfigObjectAccessGrantTable)
    .where(and(
      eq(ConfigObjectAccessGrantTable.organizationId, normalizedOrgId),
      eq(ConfigObjectAccessGrantTable.orgMembershipId, normalizeDenTypeId("member", agentMemberId)),
      isNull(ConfigObjectAccessGrantTable.removedAt),
    ))
  assert.equal(grantRow?.configObjectId, orgPlaybookEntry.id)

  assert.equal((await asAda("POST", `/v1/plugins/${adaPluginId}/access`, { orgMembershipId: agentMemberId, role: "viewer" })).status, 201)
  assert.equal((await asMilo("POST", `/v1/plugins/${miloPluginId}/access`, { orgMembershipId: agentMemberId, role: "viewer" })).status, 201)

  const t2 = await startTurn("turn-2")
  const searchAfter = chatPayload(await callChat(t2.token, "search_capabilities", { query: "skills" }))
  const grantedNames = (Array.isArray(field(searchAfter, "skills")) ? field(searchAfter, "skills") : [])
  assert.ok(Array.isArray(grantedNames))
  const listedCaps = grantedNames.map((entry) => text(field(entry, "name"), "skill cap"))
  assert.ok(listedCaps.includes(orgPlaybookEntry.capability))
  assert.ok(listedCaps.includes(adaNotesEntry.capability))
  assert.equal(listedCaps.some((cap) => cap.includes(miloPluginId)), false)
  const readAllowed = await callChat(t2.token, "execute_capability", { name: orgPlaybookEntry.capability })
  assert.equal(field(chatResult(readAllowed), "isError"), false, readAllowed.text)
  assert.match(readAllowed.text, /Follow the org playbook/)
  await finishTurn(t2)

  const exportPersonal = await asAda("GET", "/v1/me/personal-skills/export")
  assert.equal(exportPersonal.status, 200, summary(exportPersonal))
  const exported = field(exportPersonal.body, "skills")
  assert.ok(Array.isArray(exported) && exported.some((item) => String(field(item, "source") ?? "").includes(adaSkillName)))

  await db.insert(ConnectedAccountTable).values({
    id: createDenTypeId("connectedAccount"),
    organizationId: normalizedOrgId,
    orgMembershipId: normalizeDenTypeId("member", agentMemberId),
    providerId: keyedId,
    externalAccountId: "agent-bot-account",
    accessToken: "agent-dedicated-bot-key",
    tokenType: "api_key",
    connectedAt: new Date(),
  })
  assert.equal((await asAda("PATCH", path, {
    toolPolicy: { connections: { [trackerId]: "block", [keyedId]: "allow" }, tools: {} },
  })).status, 200)

  const activeGrants = await db.$primary
    .select({ connectionId: ExternalMcpConnectionAccessGrantTable.externalMcpConnectionId })
    .from(ExternalMcpConnectionAccessGrantTable)
    .where(and(
      eq(ExternalMcpConnectionAccessGrantTable.organizationId, normalizedOrgId),
      eq(ExternalMcpConnectionAccessGrantTable.orgMembershipId, normalizeDenTypeId("member", agentMemberId)),
    ))
  assert.deepEqual(activeGrants.map((row) => row.connectionId), [keyedId])

  seenAuthHeaders.length = 0
  const t3 = await startTurn("turn-3")
  const keyedCall = await callChat(t3.token, "execute_capability", { name: `mcp:${keyedId}:whoami`, body: {} })
  assert.equal(field(chatResult(keyedCall), "isError"), false, keyedCall.text)
  assert.match(keyedCall.text, /Bearer agent-dedicated-bot-key/)
  await finishTurn(t3)

  assert.equal((await asAda("PUT", `${path}/shares/${milo.memberId}`, { role: "collaborator" })).status, 200)
  const miloCopyRes = await asMilo("POST", `${path}/duplicate`)
  assert.equal(miloCopyRes.status, 201, summary(miloCopyRes))
  const miloCopy = personalAgentDetailSchema.parse(miloCopyRes.body)
  assert.equal(miloCopy.agent.name, "Release helper copy")
  assert.equal(miloCopy.agent.ownerMemberId, milo.memberId)
  assert.notEqual(miloCopy.agent.memberId, agentMemberId)
  const miloCopyCatalog = personalAgentToolCatalogSchema.parse((await asMilo("GET", `/v1/personal-agents/${miloCopy.agent.id}/tools`)).body)
  assert.equal(miloCopyCatalog.skills.find((skill) => skill.id === orgPlaybookEntry.id)?.granted, true)
  assert.equal(miloCopyCatalog.skills.some((skill) => skill.id === adaNotesEntry.id), false)
  assert.equal((await getOrganizationLimitStatus(normalizedOrgId, "members")).currentCount, 2)

  assert.equal((await asAda("DELETE", path)).status, 200)
  const [archivedMember] = await db.$primary
    .select({ removedAt: MemberTable.removedAt })
    .from(MemberTable)
    .where(eq(MemberTable.id, normalizeDenTypeId("member", agentMemberId)))
  assert.notEqual(archivedMember?.removedAt, null)
})
