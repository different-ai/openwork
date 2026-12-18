import assert from "node:assert/strict"
import { after, test } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { Hono } from "hono"
import { eq } from "@openwork-ee/den-db/drizzle"
import { AutomationRunTable, GatewayRequestLogTable, OAuthAccessTokenTable, TeamMemberTable, TeamTable } from "@openwork-ee/den-db/schema"
import { createDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { gatewayBearerKey } from "@openwork-ee/utils/gateway-bearer-key"
import { bootDen, field, list, startFakeHttpServer, summary, text, type Call } from "./harness.js"
import { gatewayFixtureEnv } from "./gateway-fixture.js"

const original = globalThis.fetch
globalThis.fetch = async (input, init) => {
  if (String(input instanceof Request ? input.url : input) !== "https://models.openworklabs.com/api.json") return original(input, init)
  const model = (id: string) => ({ id, name: id, limit: { context: 100000, output: 1000 } })
  return Response.json({
    openai: { id: "openai", name: "OpenAI", npm: "@ai-sdk/openai", env: ["OPENAI_API_KEY"],
      models: { "gpt-4o": model("gpt-4o"), "gpt-6-luna": model("gpt-6-luna"), "gpt-4o-mini": model("gpt-4o-mini") } },
    "google-vertex": { id: "google-vertex", name: "Vertex", npm: "@ai-sdk/google-vertex", env: ["GOOGLE_VERTEX_PROJECT", "GOOGLE_VERTEX_LOCATION"],
      models: { "gemini-fixture": model("gemini-fixture") } },
  })
}

const turns: { sessionId: string; messageId: string; model: string; baseUrl: string; key: string; resume: string }[] = []
const runner = await startFakeHttpServer((req, raw, res) => {
  const url = new URL(req.url ?? "/", "http://runner")
  const sessionId = url.pathname.split("/")[3]
  res.setHeader("content-type", "application/json")
  if (req.method === "PUT") return void res.writeHead(201).end(JSON.stringify({ id: sessionId, profile: "agent_chat" }))
  if (req.method === "POST" && !sessionId) return void res.writeHead(201).end(JSON.stringify({ id: `session-${turns.length}` }))
  if (req.method === "POST") {
    const body: unknown = JSON.parse(raw)
    const access = field(body, "credentials", "modelAccess")
    turns.push({ sessionId, messageId: text(field(body, "messageId"), "message"), model: text(field(body, "model"), "model"),
      baseUrl: text(field(access, "baseUrl"), "gateway"), key: text(field(access, "apiKey"), "key"), resume: text(field(body, "credentials", "resumeGrant"), "resume") })
    res.writeHead(202).end(JSON.stringify({ state: "accepted", turn: { profile: "agent_chat" } }))
    return
  }
  const turn = turns.findLast(entry => entry.sessionId === sessionId)
  res.end(JSON.stringify({ status: "idle", turns: turn ? [{ messageId: turn.messageId, model: turn.model, status: "completed", error: null }] : [],
    messages: [{ role: "assistant", text: "Done", toolCalls: [] }], finalAssistantText: "Done" }))
})
const den = await bootDen({ env: { ...gatewayFixtureEnv, DEN_DEPLOYMENT: "cloud", DEN_HEADLESS_RUNNER_URL: runner.url, DEN_HEADLESS_RUNNER_POLL_INTERVAL_MS: "50",
  DEN_HEADLESS_RUNNER_TOKEN: "fixture-runner-token-at-least-thirty-two-characters" } })
const { db } = await import("../../src/db.js")
const { client, closeUsageWriteDatabase } = await import("../../../gateway/src/db.js")
const { registerProxyRoutes } = await import("../../../gateway/src/proxy.js")
const { updateRequestLogInDb } = await import("../../../gateway/src/request-log.js")
const { findActiveGatewayKey } = await import("../../../gateway/src/keys.js")
const { countBillingUsersForOrganizations } = await import("../../src/billing-users.js")
const { getOrganizationLimitStatus } = await import("../../src/organization-limits.js")
const { findHeadlessResumeGrant, exchangeHeadlessResumeGrant } = await import("../../src/headless-runner/resume-grants.js")
after(async () => {
  globalThis.fetch = original
  await runner.close()
  await closeUsageWriteDatabase()
  if ("end" in client) await client.end()
  await den.close()
})

const gateway = new Hono()
let providerCalls = 0
const settlements: Promise<boolean>[] = []
registerProxyRoutes(gateway, {
  updateRequestLog: row => {
    const settled = updateRequestLogInDb(row)
    settlements.push(settled)
    return settled
  },
  findActiveInferenceKey: async () => null, assertOrganizationManagedModelsAllowed: async () => {},
  getOpenRouterProviderKey: async () => null, ensureUsableBuckets: async () => ({ ok: true, admittedAt: new Date() }),
  fetch: async (_url, init) => {
    assert.ok(new Headers(init?.headers).get("authorization") === "Bearer fixture-org-key")
    providerCalls++
    return Response.json({ model: "gpt-4o", choices: [{ message: { role: "assistant", content: "Done" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 1000, completion_tokens: 1000, total_tokens: 2000 } })
  },
})

async function ok(request: Promise<Call>) {
  const response = await request
  assert.ok(response.status < 300, summary(response))
  return response.body
}

async function infer(turn: typeof turns[number], expected = 200) {
  const response = await gateway.request(`${turn.baseUrl}/chat/completions`, { method: "POST",
    headers: { authorization: `Bearer ${turn.key}`, "content-type": "application/json" },
    body: JSON.stringify({ model: turn.model, messages: [{ role: "user", content: "Hello" }] }) })
  const body = await response.text()
  assert.equal(response.status, expected, body)
  await Promise.all(settlements)
}

test("a shared routine and standing chat spend the agent's grant, while an ungranted agent uses its caller", async () => {
  const { orgId, owner } = await den.createOrg(await den.signUp("Owner"), "Agent gateway")
  const teammate = await den.newMember(owner, orgId, "Collaborator")
  const admin = den.as(owner, orgId)
  const caller = den.as(teammate, orgId)
  const org = normalizeDenTypeId("organization", orgId)
  await ok(den.setFeature(orgId, "personalAgents", true))
  const create = async (name: string) => {
    const body = await ok(admin("POST", "/v1/personal-agents", { name, brief: "Answer questions." }))
    const path = `/v1/personal-agents/${text(field(body, "agent", "id"), "agent")}`
    await ok(admin("PUT", `${path}/shares/${teammate.memberId}`, { role: "collaborator" }))
    return { path, memberId: text(field(body, "agent", "memberId"), "agent member") }
  }
  const { path, memberId } = await create("Researcher")
  const legacy = await create("Helper")
  assert.equal((await countBillingUsersForOrganizations([org])).get(org), 2)
  assert.equal((await getOrganizationLimitStatus(org, "members")).currentCount, 2)
  const audience = { type: "member", memberId }
  const stage = async (providerId: string, modelId: string, personal = false) => {
    const body = await ok(admin("POST", "/v1/inference-providers", { providerId, name: modelId, modelIds: [modelId],
      ...(personal ? { settings: { project: "fixture-project", location: "global" } } : {}) }))
    const provider = field(body, "inferenceProvider")
    const providerPath = `/v1/inference-providers/${text(field(provider, "id"), "provider")}`
    const modelGroupId = text(list(field(provider, "modelGroups"))[0]?.id, "group")
    const set = await ok(admin("POST", `${providerPath}/credential-sets`, personal
      ? { name: "Sign-in", credentialMode: "member", oauthClientId: "fixture-client", oauthClientSecret: "fixture-client-secret" }
      : { name: "Office", credentialMode: "org", credential: { kind: "api_key", secret: "fixture-org-key" } }))
    const credentialSetId = text(field(set, "credentialSet", "id"), "set")
    return { providerPath, grant: (target: object) => admin("POST", `${providerPath}/access-grants`, { modelGroupId, credentialSetId, audience: target }) }
  }
  const personal = await stage("google-vertex", "gemini-fixture", true)
  const rejected = await personal.grant(audience)
  assert.equal(rejected.status, 400, summary(rejected))
  assert.equal(field(rejected.body, "error"), "agent_requires_org_credentials")
  const corporate = await stage("openai", "gpt-4o")
  const granted = await ok(corporate.grant(audience))
  const grantId = text(field(granted, "accessGrant", "id"), "grant")
  const limits = "/v1/gateway/usage-limit-policies"
  const policy = await ok(admin("POST", limits, { name: "Agent cap", hardLimit: true, limits: [{ timeframe: "day", costUsd: "0.02" }] }))
  await ok(admin("POST", `${limits}/${field(policy, "id")}/assignments`, { memberId }))
  assert.ok(JSON.stringify(await ok(admin("GET", limits))).includes(memberId))
  const usage = () => ok(admin("GET", `/v1/gateway/usage-limits/members/${memberId}`))
  assert.equal(list(field(await usage(), "buckets"))[0]?.usedMicroUsd, 0)
  const usable = await ok(caller("GET", "/v1/inference-providers?scope=usable"))
  assert.equal(list(field(usable, "inferenceProviders")).flatMap(provider => list(provider.models)).length, 0)
  const routine = async (agentPath: string) => {
    const index = turns.length
    await ok(admin("POST", `${agentPath}/routines`, { name: "Review", instructions: "Review the notes.", schedule: { kind: "daily", hour: 10, minute: 0, timezone: "UTC" } }))
    const started = await ok(caller("POST", `${agentPath}/run`, {}))
    const runId = normalizeDenTypeId("automationRun", text(field(started, "run", "id"), "run"))
    for (let attempt = 0; attempt < 100; attempt++) {
      const [stored] = await db.select({ actor: AutomationRunTable.acting_member_id, status: AutomationRunTable.status })
        .from(AutomationRunTable).where(eq(AutomationRunTable.id, runId))
      if (stored?.status === "succeeded") {
        assert.equal(stored.actor, teammate.memberId)
        const turn = turns[index]
        assert.ok(turn)
        return turn
      }
      assert.notEqual(stored?.status, "failed")
      await delay(100)
    }
    return assert.fail("Routine did not finish")
  }
  const run = await routine(path)
  assert.equal((await findActiveGatewayKey(gatewayBearerKey(run.key)))?.org_membership_id, memberId)
  await infer(run)
  const posted = await ok(caller("POST", `${path}/standing-chat`, { clientMessageId: "first", message: "Summarize." }))
  assert.equal(field(posted, "turn", "status"), "running")
  const chat = turns[1]
  assert.ok(chat)
  assert.ok(chat.key === run.key)
  await infer(chat)
  assert.equal(providerCalls, 2)
  const status = await usage()
  assert.equal(field(status, "state"), "blocked")
  assert.ok(Number(list(field(status, "buckets"))[0]?.usedMicroUsd) >= 20000)
  const logs = await db.select({ id: GatewayRequestLogTable.org_membership_id }).from(GatewayRequestLogTable).where(eq(GatewayRequestLogTable.organization_id, org))
  assert.deepEqual(logs.map(row => row.id), [memberId, memberId])
  const report = await ok(admin("GET", "/v1/inference-providers/usage?groupBy=person&days=1"))
  assert.match(JSON.stringify(report), /Agent: Researcher/)
  await infer(chat, 429)
  assert.equal(providerCalls, 2)
  const resumed = await findHeadlessResumeGrant(chat.resume)
  assert.ok(resumed)
  const exchange = () => exchangeHeadlessResumeGrant(resumed, { memberId: teammate.memberId, sessionId: chat.sessionId, messageId: chat.messageId, model: chat.model, modelAccessRequired: true })
  const exchanged = await exchange()
  assert.ok(exchanged.ok, exchanged.ok ? "" : exchanged.error)
  assert.ok(exchanged.modelAccess?.apiKey === chat.key)
  const tokens = await db.select({ scopes: OAuthAccessTokenTable.scopes, userId: OAuthAccessTokenTable.userId })
    .from(OAuthAccessTokenTable).where(eq(OAuthAccessTokenTable.referenceId, org))
  const scoped = tokens.filter(token => token.scopes?.includes("openwork:agent-run:") || token.scopes?.includes("openwork:personal-agent-chat-turn:"))
  assert.ok(scoped.length >= 3)
  assert.ok(scoped.every(token => token.userId === teammate.userId && !token.scopes?.includes(memberId)))
  const teamId = createDenTypeId("team")
  await db.insert(TeamTable).values({ id: teamId, name: "Research", organizationId: org })
  await db.insert(TeamMemberTable).values({ id: createDenTypeId("teamMember"), teamId, orgMembershipId: normalizeDenTypeId("member", memberId) })
  const team = await stage("openai", "gpt-4o-mini")
  await ok(team.grant({ type: "team", teamId }))
  const everyone = await stage("openai", "gpt-6-luna")
  await ok(everyone.grant({ type: "organization" }))
  const available = await gateway.request("/api/v1/models", { headers: { authorization: `Bearer ${run.key}` } })
  assert.equal(available.status, 200)
  assert.deepEqual(list(field(await available.json(), "data")).map(model => model.id), [run.model])
  await ok(caller("POST", `${legacy.path}/standing-chat`, { clientMessageId: "second", message: "Summarize." }))
  const fallback = turns[2]
  assert.ok(fallback)
  assert.equal((await findActiveGatewayKey(gatewayBearerKey(fallback.key)))?.org_membership_id, teammate.memberId)
  assert.ok((await routine(legacy.path)).key === fallback.key)
  await ok(admin("DELETE", `${corporate.providerPath}/access-grants/${grantId}`))
  assert.equal((await exchange()).ok, false)
  await ok(den.setFeature(orgId, "personalAgents", false))
  assert.equal(await findActiveGatewayKey(gatewayBearerKey(run.key)), null)
})
