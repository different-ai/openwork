import assert from "node:assert/strict"
import { after, test } from "node:test"
import { eq } from "@openwork-ee/den-db/drizzle"
import {
  ConnectedAccountTable,
  ExternalMcpConnectionAccessGrantTable,
  ExternalMcpConnectionTable,
  GatewayCredentialSetTable,
  GatewayLiteLlmIssuedKeyTable,
  GatewayModelGroupModelTable,
  GatewayModelGroupTable,
  GatewayProviderAccessTable,
  GatewayProviderCredentialTable,
  GatewayProviderModelTable,
  GatewayProviderTable,
  GatewayTrueFoundryUserTable,
  OrgDefaultModelTable,
} from "@openwork-ee/den-db/schema"
import { createDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { ProtocolErrorCode } from "@modelcontextprotocol/server"
import { LITELLM_ADMIN_CREDENTIAL_SUBJECT, LITELLM_OIDC_KEY_SOURCE, LITELLM_PROVIDER_ID, TRUEFOUNDRY_ADMIN_CREDENTIAL_SUBJECT, TRUEFOUNDRY_PROVIDER_ID } from "@openwork-ee/gateway-catalog"
import { DEFAULT_MODEL_EVERYONE_SCOPE } from "@openwork/types/den/default-model"
import { bootDen, field, summary, text } from "./harness.js"

const den = await bootDen({
  env: {
    DEN_DEPLOYMENT: "self_hosted",
    GATEWAY_ENABLED: "true",
    GATEWAY_PUBLIC_BASE_URL: "http://127.0.0.1:8791",
    GATEWAY_PROXY_BASE_URL: "http://127.0.0.1:8791",
    GATEWAY_ADMIN_TOKEN: "test-gateway-admin-token",
  },
})
after(() => den.close())

const { db } = await import("../../src/db.js")
const { countDbQueries, dbQueryCounter } = await import("../../src/observability/db-query-count.js")
const { withRequestReads } = await import("../../src/request-reads.js")
const { setCacheDependenciesForTest } = await import("../../src/cache.js")
const { getOrganizationContextForUser } = await import("../../src/orgs.js")
const { listTeamsForMember } = await import("../../src/member-teams.js")
const {
  listUsableExternalMcpConnections,
  readyExternalMcpConnectionsForMember,
} = await import("../../src/capability-sources/external-mcp-connections.js")
const {
  listAccessibleMarketplaceCapabilityReferences,
  listAccessibleMarketplaceSkillDescriptors,
  listAccessibleMarketplaceSkillSources,
} = await import("../../src/mcp/marketplace-capabilities.js")
const {
  gatewaySummary,
  readGatewaySummaries,
  resolveGatewayMemberDefaultModel,
} = await import("../../src/llm/gateway-matrix.js")
const { liteLlmStatus } = await import("../../src/llm/litellm-settings.js")
const { trueFoundryStatus } = await import("../../src/llm/truefoundry-settings.js")
const { CONNECT_MCP_SERVER_INDEX_URI } = await import("../../src/mcp/connect-mcp-server-index.js")
const { AGENT_SKILL_INDEX_URI, agentResourceFamiliesForRequest } = await import("../../src/mcp/agent.js")
const { AGENT_AUTOMATION_INDEX_URI } = await import("../../src/mcp/automation-index.js")
const { APP_STARTER_RESOURCE_ROOT } = await import("../../src/mcp/app-authoring-starter.js")
const { artifactViewResourceUri } = await import("../../src/artifact-view-resource.js")

async function measureQueries<T>(run: () => Promise<T>): Promise<{ value: T; queries: number }> {
  const counter = { count: 0 }
  const value = await countDbQueries(counter, () => withRequestReads(run))
  return { value, queries: counter.count }
}

async function measureHttpQueries<T>(run: () => Promise<T>): Promise<{ value: T; queries: number }> {
  let queries = 0
  const original = dbQueryCounter.logQuery
  dbQueryCounter.logQuery = (query: string, params: unknown[]) => {
    queries += 1
    original(query, params)
  }
  try {
    const value = await run()
    return { value, queries }
  } finally {
    dbQueryCounter.logQuery = original
  }
}

async function mcpJsonRpc(token: string, body: Record<string, unknown>) {
  const response = await den.request(token, "POST", "/mcp/agent", {
    headers: { accept: "application/json, text/event-stream" },
    body: { jsonrpc: "2.0", id: 1, ...body },
  })
  const raw = response.text
  const jsonLine = raw.startsWith("event:")
    ? raw.split("\n").find((line) => line.startsWith("data:"))?.slice(5).trim() ?? raw
    : raw
  return { status: response.status, body: JSON.parse(jsonLine) as Record<string, unknown> }
}

test("readyExternalMcpConnectionsForMember batches per-member readiness into one query and fails closed on identity change", async () => {
  const { orgId, owner } = await den.createOrg(await den.signUp("MCP Batch Owner"), "MCP Batch Org")
  const organizationId = normalizeDenTypeId("organization", orgId)
  const memberId = normalizeDenTypeId("member", owner.memberId)

  const insertConnection = async (input: {
    name: string
    url: string
    authType: "oauth" | "apikey" | "none"
    credentialMode: "shared" | "per_member"
    accessToken?: string | null
    apiKey?: string | null
    oauthIssuerReviewRequiredAt?: Date | null
  }) => {
    const id = createDenTypeId("externalMcpConnection")
    await db.insert(ExternalMcpConnectionTable).values({
      id,
      organizationId,
      name: input.name,
      url: input.url,
      authType: input.authType,
      credentialMode: input.credentialMode,
      exposeDirectly: true,
      accessToken: input.accessToken ?? null,
      apiKey: input.apiKey ?? null,
      oauthIssuerReviewRequiredAt: input.oauthIssuerReviewRequiredAt ?? null,
      createdByOrgMembershipId: memberId,
    })
    await db.insert(ExternalMcpConnectionAccessGrantTable).values({
      id: createDenTypeId("externalMcpConnectionAccessGrant"),
      organizationId,
      externalMcpConnectionId: id,
      orgWide: true,
      createdByOrgMembershipId: memberId,
    })
    return id
  }

  const readyOauthOne = await insertConnection({ name: "OAuth 1", url: "https://mcp1.example.test/mcp", authType: "oauth", credentialMode: "per_member" })
  const readyOauthTwo = await insertConnection({ name: "OAuth 2", url: "https://mcp2.example.test/mcp", authType: "oauth", credentialMode: "per_member" })
  const unconnectedOauth = await insertConnection({ name: "OAuth 3", url: "https://mcp3.example.test/mcp", authType: "oauth", credentialMode: "per_member" })
  const readyApiKey = await insertConnection({ name: "Key 1", url: "https://mcp4.example.test/mcp", authType: "apikey", credentialMode: "per_member" })
  const rejectedApiKey = await insertConnection({ name: "Key 2", url: "https://mcp5.example.test/mcp", authType: "apikey", credentialMode: "per_member" })
  const mutatedOauth = await insertConnection({ name: "Mutated", url: "https://mcp6.example.test/mcp", authType: "oauth", credentialMode: "per_member" })
  const sharedOauth = await insertConnection({ name: "Shared", url: "https://mcp7.example.test/mcp", authType: "oauth", credentialMode: "shared", accessToken: "shared-tok" })
  const noAuth = await insertConnection({ name: "Public", url: "https://mcp8.example.test/mcp", authType: "none", credentialMode: "shared" })
  const reviewBlocked = await insertConnection({ name: "Review", url: "https://mcp9.example.test/mcp", authType: "none", credentialMode: "shared", oauthIssuerReviewRequiredAt: new Date() })

  for (const [providerId, tokenType, accessToken, health] of [
    [readyOauthOne, "Bearer", "tok-1", null],
    [readyOauthTwo, "Bearer", "tok-2", null],
    [readyApiKey, "api_key", "key-1", null],
    [rejectedApiKey, "api_key", "key-2", { version: 1, status: "reconnect_required", reason: "authorization_rejected", checkedAt: new Date().toISOString() }],
    [mutatedOauth, "Bearer", "tok-6", null],
  ] as const) {
    await db.insert(ConnectedAccountTable).values({
      id: createDenTypeId("connectedAccount"),
      organizationId,
      orgMembershipId: memberId,
      providerId,
      tokenType,
      accessToken,
      credentialHealth: health,
    })
  }

  const usable = await listUsableExternalMcpConnections({ organizationId, orgMembershipId: memberId, teamIds: [] })
  assert.equal(usable.length, 9)

  await db.update(ExternalMcpConnectionTable)
    .set({ url: "https://mutated.example.test/mcp" })
    .where(eq(ExternalMcpConnectionTable.id, mutatedOauth))

  const { value: ready, queries } = await measureQueries(() => readyExternalMcpConnectionsForMember(usable, memberId))
  assert.equal(queries, 1, `expected 1 batched query for 6 per-member connections, got ${queries}`)

  const readyIds = new Set(ready.map((row) => row.id))
  assert.deepEqual(
    readyIds,
    new Set([readyOauthOne, readyOauthTwo, readyApiKey, sharedOauth, noAuth]),
  )
  assert.equal(readyIds.has(unconnectedOauth), false)
  assert.equal(readyIds.has(rejectedApiKey), false)
  assert.equal(readyIds.has(mutatedOauth), false, "stale connection identity must fail closed")
  assert.equal(readyIds.has(reviewBlocked), false)
})

test("POST /mcp/agent resources/read serves only the requested family and marketplace reads deduplicate within a request", async () => {
  const { orgId, owner } = await den.createOrg(await den.signUp("Agent Hot Owner"), "Agent Hot Org")
  const organizationId = normalizeDenTypeId("organization", orgId)
  const memberId = normalizeDenTypeId("member", owner.memberId)

  const created = await den.as(owner, orgId)("POST", "/v1/plugins", {
    name: "Hot Path Skill",
    components: [{
      type: "skill",
      input: { rawSourceText: "---\nname: hot-path-skill\ndescription: Skill for hot-path test.\n---\n\nSkill body." },
    }],
  })
  assert.equal(created.status, 201, summary(created))

  for (let i = 0; i < 4; i += 1) {
    const connId = createDenTypeId("externalMcpConnection")
    await db.insert(ExternalMcpConnectionTable).values({
      id: connId,
      organizationId,
      name: `Direct MCP ${i}`,
      url: `https://direct-${i}.example.test/mcp`,
      authType: "oauth",
      credentialMode: "per_member",
      exposeDirectly: true,
      createdByOrgMembershipId: memberId,
    })
    await db.insert(ExternalMcpConnectionAccessGrantTable).values({
      id: createDenTypeId("externalMcpConnectionAccessGrant"),
      organizationId,
      externalMcpConnectionId: connId,
      orgWide: true,
      createdByOrgMembershipId: memberId,
    })
    await db.insert(ConnectedAccountTable).values({
      id: createDenTypeId("connectedAccount"),
      organizationId,
      orgMembershipId: memberId,
      providerId: connId,
      tokenType: "Bearer",
      accessToken: `tok-${i}`,
    })
  }

  const token = await den.mintMcpToken(owner, orgId)

  assert.deepEqual(agentResourceFamiliesForRequest("resources/list", null), {
    connectMcpServerIndex: true,
    skills: true,
    appStarters: true,
    automations: true,
    generatedArtifactView: true,
  })
  assert.deepEqual(agentResourceFamiliesForRequest("resources/read", AGENT_SKILL_INDEX_URI), {
    connectMcpServerIndex: false,
    skills: true,
    appStarters: false,
    automations: false,
    generatedArtifactView: false,
  })
  assert.deepEqual(agentResourceFamiliesForRequest("resources/read", CONNECT_MCP_SERVER_INDEX_URI), {
    connectMcpServerIndex: true,
    skills: false,
    appStarters: false,
    automations: false,
    generatedArtifactView: false,
  })
  assert.deepEqual(agentResourceFamiliesForRequest("resources/read", `${APP_STARTER_RESOURCE_ROOT}/lookup.json`), {
    connectMcpServerIndex: false,
    skills: false,
    appStarters: true,
    automations: false,
    generatedArtifactView: false,
  })
  assert.deepEqual(agentResourceFamiliesForRequest("resources/read", AGENT_AUTOMATION_INDEX_URI), {
    connectMcpServerIndex: false,
    skills: false,
    appStarters: false,
    automations: true,
    generatedArtifactView: false,
  })
  assert.deepEqual(
    agentResourceFamiliesForRequest("resources/read", artifactViewResourceUri(createDenTypeId("artifactView"), createDenTypeId("artifactViewRevision"))),
    {
      connectMcpServerIndex: false,
      skills: false,
      appStarters: false,
      automations: false,
      generatedArtifactView: true,
    },
  )

  await mcpJsonRpc(token, { method: "resources/list" })
  const listed = await measureHttpQueries(() => mcpJsonRpc(token, { method: "resources/list" }))
  assert.equal(listed.value.status, 200)

  const skillIndex = await measureHttpQueries(() => mcpJsonRpc(token, { method: "resources/read", params: { uri: AGENT_SKILL_INDEX_URI } }))
  assert.equal(skillIndex.value.status, 200)
  const skillContents = field(skillIndex.value.body, "result", "contents")
  assert.ok(Array.isArray(skillContents) && skillContents.length === 1)
  assert.ok(
    skillIndex.queries < listed.queries,
    `resources/read for skill index (${skillIndex.queries}) should execute fewer DB queries than resources/list (${listed.queries})`,
  )

  const serverIndex = await measureHttpQueries(() => mcpJsonRpc(token, { method: "resources/read", params: { uri: CONNECT_MCP_SERVER_INDEX_URI } }))
  assert.equal(serverIndex.value.status, 200)
  const serverContents = field(serverIndex.value.body, "result", "contents")
  assert.ok(Array.isArray(serverContents) && serverContents.length === 1)
  const parsedServers = JSON.parse(String((serverContents[0] as { text?: string }).text ?? "{}")) as { servers?: unknown[] }
  assert.equal(parsedServers.servers?.length, 4)
  assert.ok(
    serverIndex.queries < listed.queries,
    `resources/read for connect MCP index (${serverIndex.queries}) should execute fewer DB queries than resources/list (${listed.queries})`,
  )

  for (let i = 4; i < 8; i += 1) {
    const connId = createDenTypeId("externalMcpConnection")
    await db.insert(ExternalMcpConnectionTable).values({
      id: connId,
      organizationId,
      name: `Direct MCP ${i}`,
      url: `https://direct-${i}.example.test/mcp`,
      authType: "oauth",
      credentialMode: "per_member",
      exposeDirectly: true,
      createdByOrgMembershipId: memberId,
    })
    await db.insert(ExternalMcpConnectionAccessGrantTable).values({
      id: createDenTypeId("externalMcpConnectionAccessGrant"),
      organizationId,
      externalMcpConnectionId: connId,
      orgWide: true,
      createdByOrgMembershipId: memberId,
    })
    await db.insert(ConnectedAccountTable).values({
      id: createDenTypeId("connectedAccount"),
      organizationId,
      orgMembershipId: memberId,
      providerId: connId,
      tokenType: "Bearer",
      accessToken: `tok-${i}`,
    })
  }

  const serverIndexEight = await measureHttpQueries(() => mcpJsonRpc(token, { method: "resources/read", params: { uri: CONNECT_MCP_SERVER_INDEX_URI } }))
  assert.equal(serverIndexEight.value.status, 200)
  const serverContentsEight = field(serverIndexEight.value.body, "result", "contents")
  assert.ok(Array.isArray(serverContentsEight) && serverContentsEight.length === 1)
  const parsedServersEight = JSON.parse(String((serverContentsEight[0] as { text?: string }).text ?? "{}")) as { servers?: unknown[] }
  assert.equal(parsedServersEight.servers?.length, 8)
  assert.equal(
    serverIndexEight.queries,
    serverIndex.queries,
    `expected O(1) DB queries for connect MCP index across 4 vs 8 per-member connections (4=${serverIndex.queries}, 8=${serverIndexEight.queries})`,
  )

  const missing = await measureHttpQueries(() => mcpJsonRpc(token, { method: "resources/read", params: { uri: "openwork://unknown/missing.json" } }))
  assert.equal(missing.value.status, 200)
  assert.equal(
    field(missing.value.body, "error", "code"),
    ProtocolErrorCode.InvalidParams,
    `unknown resource URI must return JSON-RPC InvalidParams (${ProtocolErrorCode.InvalidParams}), got ${JSON.stringify(missing.value.body)}`,
  )
  assert.ok(
    missing.queries <= 6 && missing.queries < listed.queries,
    `resources/read for unknown URI (${missing.queries}) should execute <=6 DB queries and fewer than resources/list (${listed.queries})`,
  )

  const memberIdentity = { orgMembershipId: memberId, teamIds: [] }
  const firstOnly = await measureQueries(() => listAccessibleMarketplaceSkillDescriptors({ organizationId: orgId, member: memberIdentity }))
  const repeatedDescriptorsAndRefs = await measureQueries(async () => {
    const descriptors = await listAccessibleMarketplaceSkillDescriptors({ organizationId: orgId, member: memberIdentity })
    const descriptorsAgain = await listAccessibleMarketplaceSkillDescriptors({ organizationId: orgId, member: memberIdentity })
    const refs = await listAccessibleMarketplaceCapabilityReferences({ organizationId: orgId, member: memberIdentity })
    return { descriptors, descriptorsAgain, refs }
  })
  assert.equal(
    repeatedDescriptorsAndRefs.queries,
    firstOnly.queries,
    `expected 0 extra DB queries when repeating descriptors and capability references within one request (single=${firstOnly.queries}, repeated=${repeatedDescriptorsAndRefs.queries})`,
  )

  const withSources = await measureQueries(async () => {
    const descriptors = await listAccessibleMarketplaceSkillDescriptors({ organizationId: orgId, member: memberIdentity })
    const sources = await listAccessibleMarketplaceSkillSources({ organizationId: orgId, member: memberIdentity })
    const refs = await listAccessibleMarketplaceCapabilityReferences({ organizationId: orgId, member: memberIdentity })
    return { descriptors, sources, refs }
  })
  assert.ok(withSources.value.descriptors.length >= 1)
  assert.ok(withSources.value.sources.size >= 1)
  assert.ok(withSources.value.refs.length >= 1)
  assert.ok(
    withSources.queries <= firstOnly.queries + 4,
    `expected repeated marketplace reads to reuse MemberTable and grant rows (single=${firstOnly.queries}, combined=${withSources.queries})`,
  )
})

test("listTeamsForMember avoids MySQL revision queries on Redis hit when org context seeded revision and reflects team changes immediately", async () => {
  const { orgId, owner } = await den.createOrg(await den.signUp("Teams Cache Owner"), "Teams Cache Org")
  const organizationId = normalizeDenTypeId("organization", orgId)
  const memberId = normalizeDenTypeId("member", owner.memberId)
  const userId = normalizeDenTypeId("user", owner.userId)

  const teamCreate = await den.as(owner, orgId)("POST", "/v1/teams", { name: "Platform", memberIds: [owner.memberId] })
  assert.equal(teamCreate.status, 201, summary(teamCreate))

  const redisStore = new Map<string, string>()
  const restore = setCacheDependenciesForTest({
    redis: {
      get: async (key) => redisStore.get(key) ?? null,
      set: async (key, value) => { redisStore.set(key, value); return "OK" },
      del: async (...keys) => { let removed = 0; for (const key of keys) if (redisStore.delete(key)) removed += 1; return removed },
      sadd: async () => 1,
      smembers: async () => [],
      expire: async () => 1,
      eval: async () => 1,
    },
  })
  try {
    const first = await measureQueries(async () => {
      const ctx = await getOrganizationContextForUser({ userId, organizationId })
      assert.ok(ctx)
      const before = { count: 0 }
      const teams = await countDbQueries(before, () => listTeamsForMember({ organizationId, memberId }))
      return { teams, teamQueries: before.count }
    })
    assert.deepEqual(first.value.teams.map((t) => t.name), ["Platform"])
    assert.equal(first.value.teamQueries, 1, "cache miss should only query teams, reusing seeded revision")

    const second = await measureQueries(async () => {
      const ctx = await getOrganizationContextForUser({ userId, organizationId })
      assert.ok(ctx)
      const before = { count: 0 }
      const teams = await countDbQueries(before, () => listTeamsForMember({ organizationId, memberId }))
      return { teams, teamQueries: before.count }
    })
    assert.deepEqual(second.value.teams.map((t) => t.name), ["Platform"])
    assert.equal(second.value.teamQueries, 0, "Redis cache hit should run 0 MySQL queries")

    const secondTeam = await den.as(owner, orgId)("POST", "/v1/teams", { name: "Security", memberIds: [owner.memberId] })
    assert.equal(secondTeam.status, 201, summary(secondTeam))

    const afterChange = await measureQueries(async () => {
      const ctx = await getOrganizationContextForUser({ userId, organizationId })
      assert.ok(ctx)
      return listTeamsForMember({ organizationId, memberId })
    })
    assert.deepEqual(afterChange.value.map((t) => t.name).sort(), ["Platform", "Security"])
  } finally {
    restore()
  }
})

test("GET /v1/me/desktop-config narrows gateway default model resolution and matches gatewaySummary semantics", async () => {
  const { orgId, owner } = await den.createOrg(await den.signUp("Desktop Config Owner"), "Desktop Config Org")
  const member = await den.newMember(owner, orgId, "Desktop Config Member")
  const organizationId = normalizeDenTypeId("organization", orgId)
  const ownerMemberId = normalizeDenTypeId("member", owner.memberId)
  const memberId = normalizeDenTypeId("member", member.memberId)

  const teamRes = await den.as(owner, orgId)("POST", "/v1/teams", { name: "Core", memberIds: [member.memberId] })
  assert.equal(teamRes.status, 201, summary(teamRes))
  const teamId = normalizeDenTypeId("team", text(field(teamRes.body, "team", "id"), "team id"))

  const providerId = createDenTypeId("inferenceProvider")
  await db.insert(GatewayProviderTable).values({
    id: providerId,
    organization_id: organizationId,
    provider_id: "openai",
    name: "Gateway OpenAI",
    provider_config: { id: "openai", name: "OpenAI", npm: "@ai-sdk/openai", env: ["OPENAI_API_KEY"] },
    settings: {},
    model_ids: ["gpt-5", "gpt-5-mini"],
    status: "active",
    created_by_org_membership_id: ownerMemberId,
  })

  const targetModelRowId = createDenTypeId("inferenceProviderModel")
  const otherModelRowId = createDenTypeId("inferenceProviderModel")
  await db.insert(GatewayProviderModelTable).values([
    { id: targetModelRowId, gateway_provider_id: providerId, model_id: "gpt-5", name: "GPT-5", model_config: { id: "gpt-5", name: "GPT-5" } },
    { id: otherModelRowId, gateway_provider_id: providerId, model_id: "gpt-5-mini", name: "GPT-5 Mini", model_config: { id: "gpt-5-mini", name: "GPT-5 Mini" } },
  ])

  const groupId = createDenTypeId("gatewayModelGroup")
  await db.insert(GatewayModelGroupTable).values({
    id: groupId,
    gateway_provider_id: providerId,
    name: "Default Group",
    status: "active",
  })
  await db.insert(GatewayModelGroupModelTable).values([
    { id: createDenTypeId("gatewayModelGroupModel"), model_group_id: groupId, gateway_provider_model_id: targetModelRowId },
    { id: createDenTypeId("gatewayModelGroupModel"), model_group_id: groupId, gateway_provider_model_id: otherModelRowId },
  ])

  const setId = createDenTypeId("gatewayCredentialSet")
  await db.insert(GatewayCredentialSetTable).values({
    id: setId,
    gateway_provider_id: providerId,
    name: "Org Key",
    credential_mode: "org",
    status: "active",
    created_by_org_membership_id: ownerMemberId,
  })
  await db.insert(GatewayProviderCredentialTable).values({
    id: createDenTypeId("inferenceProviderCredential"),
    gateway_provider_id: providerId,
    credential_set_id: setId,
    organization_id: organizationId,
    subject: "org",
    org_membership_id: null,
    kind: "api_key",
    secret: "sk-test-fixture-value",
    status: "active",
  })
  await db.insert(GatewayProviderAccessTable).values({
    id: createDenTypeId("inferenceProviderAccess"),
    gateway_provider_id: providerId,
    model_group_id: groupId,
    credential_set_id: setId,
    team_id: teamId,
    audience_key: `team:${teamId}`,
  })
  await db.insert(OrgDefaultModelTable).values({
    id: createDenTypeId("orgDefaultModel"),
    organizationId,
    teamId: null,
    scopeKey: DEFAULT_MODEL_EVERYONE_SCOPE,
    providerId,
    modelId: "gpt-5",
    updatedByOrgMemberId: ownerMemberId,
  })

  const [provider] = await db.select().from(GatewayProviderTable).where(eq(GatewayProviderTable.id, providerId))
  assert.ok(provider)

  const fullSummaryMeasured = await measureQueries(() => gatewaySummary(provider, memberId, "", false))
  const expectedAlias = fullSummaryMeasured.value.models.find((model) => model.upstreamModelId === "gpt-5")
  assert.ok(expectedAlias)

  const narrow = await measureQueries(() => resolveGatewayMemberDefaultModel({
    provider,
    memberId,
    teamIds: [teamId],
    modelId: "gpt-5",
    verifiedActiveMember: true,
  }))
  assert.deepEqual(narrow.value, { providerID: providerId, modelID: expectedAlias.id })
  assert.ok(
    narrow.queries <= 4 && narrow.queries < fullSummaryMeasured.queries,
    `expected <=4 narrow queries and strictly fewer than gatewaySummary (narrow=${narrow.queries}, full=${fullSummaryMeasured.queries})`,
  )

  const noGrant = await resolveGatewayMemberDefaultModel({
    provider,
    memberId: ownerMemberId,
    teamIds: [],
    modelId: "gpt-5",
    verifiedActiveMember: true,
  })
  assert.equal(noGrant, null, "member without team grant must not resolve default model")

  const excludedModel = await resolveGatewayMemberDefaultModel({
    provider,
    memberId,
    teamIds: [teamId],
    modelId: "gpt-other",
    verifiedActiveMember: true,
  })
  assert.equal(excludedModel, null)

  const desktopConfig = await measureHttpQueries(() => den.as(member, orgId)("GET", "/v1/me/desktop-config"))
  assert.equal(desktopConfig.value.status, 200, summary(desktopConfig.value))
  assert.deepEqual(field(desktopConfig.value.body, "defaultModel"), {
    providerID: providerId,
    modelID: expectedAlias.id,
    source: "organization",
  })
  assert.ok(
    desktopConfig.queries <= 18,
    `expected GET /v1/me/desktop-config with gateway default model to run <=18 DB queries, got ${desktopConfig.queries}`,
  )
})

test("GET /v1/me/desktop-config honors the self-hosted org rollout and always offers eligible OIDC LiteLLM defaults on Cloud", async () => {
  const { orgId, owner } = await den.createOrg(await den.signUp("OIDC Default Owner"), "OIDC Default Org")
  const member = await den.newMember(owner, orgId, "OIDC Default Member")
  const organizationId = normalizeDenTypeId("organization", orgId)
  const ownerMemberId = normalizeDenTypeId("member", owner.memberId)
  const memberId = normalizeDenTypeId("member", member.memberId)

  const issuer = "https://idp.example.test"
  const scope = "openid offline_access api://gateway/chat"
  const clientId = "oidc-client-id"
  const providerId = createDenTypeId("inferenceProvider")
  const setId = createDenTypeId("gatewayCredentialSet")

  await db.insert(GatewayProviderTable).values({
    id: providerId,
    organization_id: organizationId,
    provider_id: LITELLM_PROVIDER_ID,
    name: "Company SSO LiteLLM",
    provider_config: { id: LITELLM_PROVIDER_ID, name: "LiteLLM", npm: "@ai-sdk/openai-compatible", env: ["LITELLM_API_KEY"] },
    settings: {
      upstreamBaseUrl: "https://litellm-oidc.example.test",
      litellm: {
        version: 1,
        mode: "member",
        keySource: LITELLM_OIDC_KEY_SOURCE,
        oidcIssuer: issuer,
        oidcScope: scope,
        credentialSetId: setId,
        catalog: [{ id: "oidc-model", name: "OIDC Model", config: {} }],
        teams: [],
        groups: {},
        members: {},
        lastSyncedAt: "2026-01-01T00:00:00.000Z",
        lastSyncError: null,
        teamSets: {},
        signInCheck: null,
      },
    },
    model_ids: ["oidc-model"],
    status: "active",
    created_by_org_membership_id: ownerMemberId,
  })

  const modelRowId = createDenTypeId("inferenceProviderModel")
  await db.insert(GatewayProviderModelTable).values({
    id: modelRowId,
    gateway_provider_id: providerId,
    model_id: "oidc-model",
    name: "OIDC Model",
    model_config: { id: "oidc-model", name: "OIDC Model" },
  })

  const groupId = createDenTypeId("gatewayModelGroup")
  await db.insert(GatewayModelGroupTable).values({
    id: groupId,
    gateway_provider_id: providerId,
    name: "OIDC Group",
    status: "active",
  })
  await db.insert(GatewayModelGroupModelTable).values({
    id: createDenTypeId("gatewayModelGroupModel"),
    model_group_id: groupId,
    gateway_provider_model_id: modelRowId,
  })

  await db.insert(GatewayCredentialSetTable).values({
    id: setId,
    gateway_provider_id: providerId,
    name: "OIDC Member Set",
    credential_mode: "member",
    oauth_client_id: clientId,
    oauth_client_secret: "oidc-client-secret",
    status: "active",
    created_by_org_membership_id: ownerMemberId,
  })
  await db.insert(GatewayProviderCredentialTable).values({
    id: createDenTypeId("inferenceProviderCredential"),
    gateway_provider_id: providerId,
    credential_set_id: setId,
    organization_id: organizationId,
    subject: memberId,
    org_membership_id: memberId,
    kind: "oauth_oidc",
    secret: JSON.stringify({
      accessToken: "oidc-access-token",
      refreshToken: "oidc-refresh-token",
      tokenType: "Bearer",
      oidcIdentity: {
        issuer,
        subject: "oidc-user-subject",
        userName: "oidc-user@example.test",
        clientId,
        scope,
        authorizationRevision: "fixture-authorization-revision-0123456789ab",
      },
    }),
    status: "active",
    expires_at: new Date(Date.now() + 60 * 60 * 1000),
  })
  await db.insert(GatewayProviderAccessTable).values({
    id: createDenTypeId("inferenceProviderAccess"),
    gateway_provider_id: providerId,
    model_group_id: groupId,
    credential_set_id: setId,
    audience_key: "organization",
  })
  await db.insert(OrgDefaultModelTable).values({
    id: createDenTypeId("orgDefaultModel"),
    organizationId,
    teamId: null,
    scopeKey: DEFAULT_MODEL_EVERYONE_SCOPE,
    providerId,
    modelId: "oidc-model",
    updatedByOrgMemberId: ownerMemberId,
  })

  const [provider] = await db.select().from(GatewayProviderTable).where(eq(GatewayProviderTable.id, providerId))
  assert.ok(provider)

  const memberCapabilitiesPath = `/v1/admin/organizations/${orgId}/members/${member.memberId}/capabilities`

  assert.equal((await den.setFeature(orgId, "ssoModelSignIn", false)).status, 200)
  const enableForMemberOnly = await den.asPlatformAdmin("PUT", memberCapabilitiesPath, {
    capabilities: { ssoModelSignIn: true },
  })
  assert.equal(enableForMemberOnly.status, 200, summary(enableForMemberOnly))

  const summaryOrgOff = await gatewaySummary(provider, memberId, "", false)
  assert.equal(summaryOrgOff.models.length, 0)
  const configOrgOff = await den.as(member, orgId)("GET", "/v1/me/desktop-config")
  assert.equal(configOrgOff.status, 200, summary(configOrgOff))
  assert.equal(
    field(configOrgOff.body, "defaultModel"),
    undefined,
    "per-member ssoModelSignIn=true must not enable an OIDC LiteLLM default model when org-level ssoModelSignIn is off",
  )

  const { env } = await import("../../src/env.js")
  const deployment = env.features.deployment
  env.features.deployment = "cloud"
  try {
    const cloudSummary = await gatewaySummary(provider, memberId, "", false)
    const alias = cloudSummary.models.find((model) => model.upstreamModelId === "oidc-model")
    assert.ok(alias)
    const config = await den.as(member, orgId)("GET", "/v1/me/desktop-config")
    assert.equal(config.status, 200, summary(config))
    assert.deepEqual(field(config.body, "defaultModel"), {
      providerID: providerId,
      modelID: alias.id,
      source: "organization",
    })
    const ownerConfig = await den.as(owner, orgId)("GET", "/v1/me/desktop-config")
    assert.equal(ownerConfig.status, 200, summary(ownerConfig))
    assert.equal(field(ownerConfig.body, "defaultModel"), undefined)
  } finally {
    env.features.deployment = deployment
  }

  const restoreDefault = await den.asPlatformAdmin("PUT", `/v1/admin/organizations/${orgId}/capabilities`, {
    capabilities: { ssoModelSignIn: null },
  })
  assert.equal(restoreDefault.status, 200, summary(restoreDefault))
  const disableForMemberOnly = await den.asPlatformAdmin("PUT", memberCapabilitiesPath, {
    capabilities: { ssoModelSignIn: false },
  })
  assert.equal(disableForMemberOnly.status, 200, summary(disableForMemberOnly))

  const summaryOrgOn = await gatewaySummary(provider, memberId, "", false)
  const expectedAlias = summaryOrgOn.models.find((model) => model.upstreamModelId === "oidc-model")
  assert.ok(expectedAlias)
  const configOrgOn = await den.as(member, orgId)("GET", "/v1/me/desktop-config")
  assert.equal(configOrgOn.status, 200, summary(configOrgOn))
  assert.deepEqual(
    field(configOrgOn.body, "defaultModel"),
    {
      providerID: providerId,
      modelID: expectedAlias.id,
      source: "organization",
    },
    "per-member ssoModelSignIn=false must not hide an OIDC LiteLLM default model when org-level ssoModelSignIn is on",
  )
})

test("readGatewaySummaries + gatewaySummary batches LiteLLM and TrueFoundry status queries across providers (O(1))", async () => {
  const { orgId, owner } = await den.createOrg(await den.signUp("Gateway Batch Owner"), "Gateway Batch Org")
  const member = await den.newMember(owner, orgId, "Gateway Batch Member")
  const organizationId = normalizeDenTypeId("organization", orgId)
  const ownerMemberId = normalizeDenTypeId("member", owner.memberId)
  const memberId = normalizeDenTypeId("member", member.memberId)

  const insertLiteLlmAndTrueFoundryPair = async (index: number) => {
    const liteLlmId = createDenTypeId("inferenceProvider")
    const liteLlmSetId = createDenTypeId("gatewayCredentialSet")
    await db.insert(GatewayProviderTable).values({
      id: liteLlmId,
      organization_id: organizationId,
      provider_id: LITELLM_PROVIDER_ID,
      name: `LiteLLM ${index}`,
      provider_config: { id: LITELLM_PROVIDER_ID, name: "LiteLLM", npm: "@ai-sdk/openai-compatible", env: ["LITELLM_API_KEY"] },
      settings: {
        upstreamBaseUrl: `https://litellm-${index}.example.test`,
        litellm: {
          version: 1,
          mode: "member",
          keySource: "issued",
          issueStrategy: "per_team",
          mirrorFallback: "per_team",
          credentialSetId: liteLlmSetId,
          catalog: [{ id: `model-${index}`, name: `Model ${index}`, config: {} }],
          teams: [],
          groups: {},
          members: {},
          lastSyncedAt: "2026-01-01T00:00:00.000Z",
          lastSyncError: null,
          teamSets: {},
          signInCheck: null,
        },
      },
      model_ids: [],
      status: "active",
      created_by_org_membership_id: ownerMemberId,
    })
    await db.insert(GatewayCredentialSetTable).values({
      id: liteLlmSetId,
      gateway_provider_id: liteLlmId,
      name: "LiteLLM Member Set",
      credential_mode: "member",
      status: "active",
      created_by_org_membership_id: ownerMemberId,
    })
    await db.insert(GatewayProviderCredentialTable).values({
      id: createDenTypeId("inferenceProviderCredential"),
      gateway_provider_id: liteLlmId,
      credential_set_id: liteLlmSetId,
      organization_id: organizationId,
      subject: LITELLM_ADMIN_CREDENTIAL_SUBJECT,
      org_membership_id: null,
      kind: "api_key",
      secret: `admin-key-${index}`,
      status: "active",
    })
    await db.insert(GatewayLiteLlmIssuedKeyTable).values({
      gateway_provider_id: liteLlmId,
      org_membership_id: memberId,
      slot: "member",
      status: "not_in_litellm",
      checked_at: new Date(),
    })

    const tfId = createDenTypeId("inferenceProvider")
    const tfSetId = createDenTypeId("gatewayCredentialSet")
    await db.insert(GatewayProviderTable).values({
      id: tfId,
      organization_id: organizationId,
      provider_id: TRUEFOUNDRY_PROVIDER_ID,
      name: `TrueFoundry ${index}`,
      provider_config: { id: TRUEFOUNDRY_PROVIDER_ID, name: "TrueFoundry", npm: "@ai-sdk/openai-compatible", env: ["TRUEFOUNDRY_API_KEY"] },
      settings: {
        upstreamBaseUrl: `https://tf-gw-${index}.example.test`,
        truefoundry: {
          version: 1,
          controlPlaneUrl: `https://tf-${index}.example.test`,
          credentialSetId: tfSetId,
          createMissingUsers: false,
          trackUsageCosts: false,
          catalog: [{ id: `tf-model-${index}`, name: `TF Model ${index}`, config: {} }],
          selectedModelIds: null,
          groups: {},
          lastSyncedAt: "2026-01-01T00:00:00.000Z",
          lastSyncError: null,
        },
      },
      model_ids: [],
      status: "active",
      created_by_org_membership_id: ownerMemberId,
    })
    await db.insert(GatewayCredentialSetTable).values({
      id: tfSetId,
      gateway_provider_id: tfId,
      name: "TrueFoundry Member Set",
      credential_mode: "member",
      status: "active",
      created_by_org_membership_id: ownerMemberId,
    })
    await db.insert(GatewayProviderCredentialTable).values({
      id: createDenTypeId("inferenceProviderCredential"),
      gateway_provider_id: tfId,
      credential_set_id: tfSetId,
      organization_id: organizationId,
      subject: TRUEFOUNDRY_ADMIN_CREDENTIAL_SUBJECT,
      org_membership_id: null,
      kind: "api_key",
      secret: `tf-admin-key-${index}`,
      status: "active",
    })
    await db.insert(GatewayTrueFoundryUserTable).values({
      gateway_provider_id: tfId,
      org_membership_id: memberId,
      status: "no_models",
      message: "Assign a model group",
      checked_at: new Date(),
    })
  }

  await insertLiteLlmAndTrueFoundryPair(1)
  const providersOnePair = await db.select().from(GatewayProviderTable).where(eq(GatewayProviderTable.organization_id, organizationId))
  const runBatch = async (providers: typeof providersOnePair, identities: boolean) => {
    const reads = await readGatewaySummaries({ identities, manage: true, memberId: ownerMemberId, organizationId, providers })
    const results = []
    for (const provider of providers) {
      results.push(await gatewaySummary(provider, ownerMemberId, "http://127.0.0.1:8790", true, { managerDetails: identities }, reads))
    }
    return results
  }

  const onePair = await measureQueries(() => runBatch(providersOnePair, true))

  for (let i = 2; i <= 4; i += 1) {
    await insertLiteLlmAndTrueFoundryPair(i)
  }
  const providersFourPairs = await db.select().from(GatewayProviderTable).where(eq(GatewayProviderTable.organization_id, organizationId))
  assert.equal(providersFourPairs.length, 8)

  const fourPairs = await measureQueries(() => runBatch(providersFourPairs, true))
  assert.equal(
    fourPairs.queries,
    onePair.queries,
    `expected O(1) DB queries across 2 vs 8 providers (2 providers=${onePair.queries}, 8 providers=${fourPairs.queries})`,
  )

  for (const provider of providersFourPairs) {
    const batched = fourPairs.value.find((entry) => entry.id === provider.id)
    assert.ok(batched)
    if (provider.provider_id === LITELLM_PROVIDER_ID) {
      assert.deepEqual(batched.litellm, await liteLlmStatus(provider))
    }
    if (provider.provider_id === TRUEFOUNDRY_PROVIDER_ID) {
      assert.deepEqual(batched.truefoundry, await trueFoundryStatus(provider))
    }
  }

  const httpManageable = await den.as(owner, orgId)("GET", "/v1/inference-providers?scope=manageable")
  assert.equal(httpManageable.status, 200, summary(httpManageable))
  const listedProviders = field(httpManageable.body, "inferenceProviders")
  assert.ok(Array.isArray(listedProviders) && listedProviders.length === 8)

  const viewerFourPairs = await measureQueries(() => runBatch(providersFourPairs, false))
  assert.ok(viewerFourPairs.queries < fourPairs.queries, "viewer without identities should skip creator and status member lookups")
  for (const entry of viewerFourPairs.value) {
    if (entry.litellm) {
      assert.equal(entry.litellm.attentionCount, 1)
      assert.deepEqual(entry.litellm.attention, [])
      assert.equal(entry.litellm.baseUrl, null)
    }
    if (entry.truefoundry) {
      assert.equal(entry.truefoundry.attentionCount, 1)
      assert.deepEqual(entry.truefoundry.attention, [])
      assert.equal(entry.truefoundry.controlPlaneUrl, null)
    }
  }
})
