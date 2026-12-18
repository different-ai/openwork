import assert from "node:assert/strict"
import { after, test } from "node:test"
import { GatewayUsageBucketTable, SlackAssistantInstallationTable } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { gatewayUsagePeriod } from "@openwork/types/den/gateway-usage-limits"
import {
  preferenceReportSchema, preferenceRuleSchema,
  type Experience, type PreferenceChange, type PreferenceReport,
} from "@openwork/types/den/model-preferences"
import { gatewayFixtureEnv, grantGatewayModels, stubPublicModelCatalog } from "./gateway-fixture.js"
import { bootDen, field, list, startFakeHttpServer, summary, text, type Call, type Member } from "./harness.js"

const restoreCatalog = stubPublicModelCatalog()
const submittedModels: string[] = []
const runner = await startFakeHttpServer((request, raw, response) => {
  const url = new URL(request.url ?? "/", "http://runner")
  response.setHeader("content-type", "application/json")
  if (request.method === "PUT") {
    response.writeHead(201).end(JSON.stringify({ id: url.pathname.split("/")[3], profile: "agent_chat" }))
  } else if (request.method === "POST") {
    submittedModels.push(text(field(JSON.parse(raw), "model"), "dispatched model"))
    response.writeHead(202).end(JSON.stringify({ state: "accepted", turn: { profile: "agent_chat" } }))
  } else {
    response.end(JSON.stringify({ turns: [], messages: [] }))
  }
})
const den = await bootDen({ env: {
  ...gatewayFixtureEnv,
  DEN_DEPLOYMENT: "cloud",
  DEN_HEADLESS_RUNNER_URL: runner.url,
  DEN_HEADLESS_RUNNER_TOKEN: "fixture-runner-token-at-least-thirty-two-characters",
} })
after(async () => { try { await den.close() } finally { await runner.close(); restoreCatalog() } })

const { db } = await import("../../src/db.js")
const { createExternalMcpConnection } = await import("../../src/capability-sources/external-mcp-connections.js")
const { upsertConnectedAccount } = await import("../../src/capability-sources/oauth-credentials.js")
const { slackTurnModel } = await import("../../src/slack-assistant/headless.js")
const { bindSlackOAuthMember } = await import("../../src/slack-assistant/repository.js")

const path = "/v1/org/model-preferences"
const flag = "experienceModelPreferences"
const primaryId = "gpt-6-luna"
const fallbackId = "gpt-fixture-other"
const limitPath = "/v1/gateway/usage-limit-policies"
type Api = ReturnType<typeof den.as>

async function expectStatus(call: Promise<Call>, status: number) {
  const result = await call
  assert.equal(result.status, status, summary(result))
  return result.body
}

async function rules(api: Api) {
  return preferenceRuleSchema.array().parse(field(await expectStatus(api("GET", path), 200), "rules"))
}

function decision(report: PreferenceReport, person: Member, experience: Experience) {
  const row = report.members.find(({ memberId }) => memberId === person.memberId)
  assert.ok(row, `report contains ${person.name}`)
  assert.equal(row.email, person.email)
  const result = row.decisions.find((entry) => entry.experience === experience)
  assert.ok(result, `report explains ${experience} for ${person.name}`)
  return result
}

async function usableModel(api: Api, modelId: string) {
  const body = await expectStatus(api("GET", "/v1/inference-providers?scope=usable"), 200)
  for (const provider of list(field(body, "inferenceProviders"))) {
    const model = list(provider.models).find((entry) => entry.upstreamModelId === modelId)
    if (model) return { alias: text(model.id, "Gateway alias"), choice: { providerId: text(provider.id, "provider ID"), modelId } }
  }
  assert.fail(`no usable Gateway model for ${modelId}`)
}

async function usableAliases(api: Api) {
  const body = await expectStatus(api("GET", "/v1/inference-providers?scope=usable"), 200)
  return list(field(body, "inferenceProviders")).flatMap((provider) => list(provider.models).map((model) => text(model.id, "Gateway alias"))).sort()
}

async function grantSeparateAlias(api: Api, providerId: string, person: Member) {
  const base = `/v1/inference-providers/${providerId}`
  const group = await expectStatus(api("POST", `${base}/model-groups`, { name: "Member fallback", modelIds: [fallbackId] }), 201)
  const credential = await expectStatus(api("POST", `${base}/credential-sets`, {
    name: "Member fallback credential", credentialMode: "org", credential: { kind: "api_key", secret: "fixture-fallback-key" },
  }), 201)
  await expectStatus(api("POST", `${base}/access-grants`, {
    modelGroupId: text(field(group, "modelGroup", "id"), "model group ID"),
    credentialSetId: text(field(credential, "credentialSet", "id"), "credential set ID"),
    audience: { type: "member", memberId: person.memberId },
  }), 201)
}

async function linkSlack(orgId: string, owner: Member) {
  // Arrange an installed Slack connector and verified account without live Slack calls.
  const organizationId = normalizeDenTypeId("organization", orgId)
  const memberId = normalizeDenTypeId("member", owner.memberId)
  const connection = await createExternalMcpConnection({
    organizationId, name: "Slack fixture", url: "https://mcp.slack.com/mcp", authType: "oauth", credentialMode: "per_member",
    createdByOrgMembershipId: memberId, access: { orgWide: true, memberIds: [], teamIds: [] },
  })
  const teamId = "TPREFERENCES"
  await db.insert(SlackAssistantInstallationTable).values({
    connectionId: connection.id, organizationId, enabled: true, teamId, signingSecret: "fixture-slack-signing-key", botToken: "fixture-slack-bot-token",
  })
  await upsertConnectedAccount({ organizationId, orgMembershipId: memberId, providerId: connection.id, accessToken: "fixture-slack-user-token" })
  assert.equal(await bindSlackOAuthMember(connection, memberId, () => async () => ({ ok: true, user_id: "UPREFERENCES", team_id: teamId })), true)
  return { organizationId, memberId, userId: owner.userId }
}

async function exhaustProviderLimit(api: Api, orgId: string, person: Member, providerId: string) {
  const name = "Primary provider cap"
  const created = await expectStatus(api("POST", limitPath, {
    name, providerId, hardLimit: true, limits: [{ timeframe: "day", costUsd: "1" }],
  }), 200)
  const policyId = text(field(created, "id"), "limit policy ID")
  const revision = field(created, "revision")
  assert.ok(typeof revision === "number", "limit policy revision")
  const assigned = await api("POST", `${limitPath}/${policyId}/assignments`, { memberId: person.memberId })
  assert.ok(assigned.status < 300, summary(assigned))
  const status = await expectStatus(api("GET", `/v1/gateway/usage-limits/members/${person.memberId}`), 200)
  const provider = list(field(status, "providers")).find((entry) => entry.providerId === providerId)
  const day = list(provider?.buckets).find((entry) => entry.timeframe === "day")
  const period = gatewayUsagePeriod("day", new Date())
  // Only usage is seeded. Policy creation, assignment and status checks use real routes.
  await db.insert(GatewayUsageBucketTable).values({
    id: text(day?.id, "provider day bucket"), organizationId: normalizeDenTypeId("organization", orgId),
    memberId: normalizeDenTypeId("member", person.memberId), providerScope: providerId, timeframe: "day",
    startAt: period.start, resetAt: period.end, policyId, policyName: name, policyRevision: revision,
    baseAllowanceMicroUsd: 1_000_000, usedMicroUsd: 1_000_000, extensionMicroUsd: 0, unpricedRequests: 0,
    incompleteRequests: 0, historyUnknown: false, extensionUsed: false, hardLimit: true, allowRequestReset: true,
  })
}

test("ordered preferences persist without granting access; Workbot and Slack resolve independently and hard spend stops a turn", async () => {
  const { orgId, owner } = await den.createOrg(await den.signUp("Preferences Owner"), "Model preferences")
  const member = await den.newMember(owner, orgId, "Fallback Member")
  const api = den.as(owner, orgId)
  const teammate = den.as(member, orgId)
  const teamId = await den.createTeam(owner, orgId, "Fallback Team", [member.memberId])
  await grantGatewayModels(den, owner, orgId, [owner], [primaryId])
  await grantGatewayModels(den, owner, orgId, [owner], [fallbackId])
  const primary = await usableModel(api, primaryId)
  const fallback = await usableModel(api, fallbackId)
  await grantSeparateAlias(api, fallback.choice.providerId, member)
  const memberFallback = await usableModel(teammate, fallbackId)
  assert.notEqual(memberFallback.alias, fallback.alias)
  const usableBefore = await usableAliases(teammate)
  assert.ok(!usableBefore.includes(primary.alias))
  const token = await den.mintMcpToken(member, orgId)
  const ownerToken = await den.mintMcpToken(owner, orgId)
  const workbotSession = (bearer: string) => expectStatus(den.request(bearer, "GET", "/v1/workbot/session"), 200)
  const slackActor = await linkSlack(orgId, owner)

  const legacy = "/v1/org/workbot-settings"
  await expectStatus(api("PUT", legacy, { model: fallback.alias }), 200)
  assert.equal(field(await workbotSession(ownerToken), "model"), fallback.alias)
  assert.deepEqual(await expectStatus(api("GET", path), 404), { error: "feature_disabled", feature: flag })
  await expectStatus(den.setFeature(orgId, flag, true), 200)

  const workbot: PreferenceChange = { experience: "workbot", teamIds: [], models: [primaryId, fallbackId] }
  const preview = preferenceReportSchema.parse(await expectStatus(api("POST", `${path}/preview`, workbot), 200))
  assert.equal(preview.saved, false)
  assert.deepEqual(decision(preview, owner, "workbot").selected, primary.choice)
  const memberDecision = decision(preview, member, "workbot")
  assert.equal(memberDecision.status, "selected")
  assert.deepEqual(memberDecision.selected, fallback.choice)
  assert.deepEqual(memberDecision.skipped.map(({ modelId }) => modelId), [primaryId])
  assert.deepEqual(await rules(api), [], "preview must not persist the proposed rules")
  const saved = preferenceReportSchema.parse(await expectStatus(api("PUT", path, workbot), 200))
  assert.deepEqual(saved, { ...preview, saved: true })
  const workbotRule = { experience: "workbot", teamId: null, models: [primary.choice, fallback.choice] }
  assert.deepEqual(await rules(api), [workbotRule], "persist catalog IDs in the requested order, not member aliases")
  assert.equal(field(await workbotSession(ownerToken), "model"), primary.alias)
  assert.equal(field(await workbotSession(token), "model"), memberFallback.alias)
  const turn = await den.request(token, "POST", "/v1/workbot/run-token", { body: {} })
  assert.equal(turn.status, 200, "Workbot can actually authorize the member's fallback")
  assert.ok(field(turn.body, "token"))
  assert.equal(new URL(text(field(turn.body, "modelAccess", "baseUrl"), "fallback Gateway URL")).pathname.split("/").includes(fallback.choice.providerId), true)

  const teamChange = { ...workbot, teamIds: [teamId], models: [primaryId] }
  const refusedStrict = await expectStatus(api("PUT", path, teamChange), 409)
  assert.equal(field(refusedStrict, "error"), "blocked_members")
  const strictReport = preferenceReportSchema.parse(field(refusedStrict, "report"))
  assert.deepEqual(strictReport.members.map((row) => row.memberId), [member.memberId])
  assert.equal(decision(strictReport, member, "workbot").source, "team")
  assert.equal(decision(strictReport, member, "workbot").reason, "no_usable_model")
  assert.deepEqual(await rules(api), [workbotRule], "an unacknowledged strict override is not saved")
  await expectStatus(api("PUT", path, { ...teamChange, allowBlocked: true }), 200)
  const blocked = await expectStatus(den.request(token, "POST", "/v1/workbot/run-token", { body: {} }), 403)
  assert.equal(field(blocked, "token"), undefined, "a team override must not silently use the organization fallback")
  await expectStatus(api("PUT", path, { ...teamChange, models: [] }), 200)
  assert.equal(field(await workbotSession(token), "model"), memberFallback.alias, "reset restores inheritance")
  assert.deepEqual(await usableAliases(teammate), usableBefore, "preferences do not grant models")
  const explained = preferenceReportSchema.parse(await expectStatus(api("GET", `${path}/members/${member.memberId}?experience=workbot`), 200))
  assert.deepEqual(explained.members.map(({ memberId }) => memberId), [member.memberId])
  assert.deepEqual(decision(explained, member, "workbot"), memberDecision)

  const slack: PreferenceChange = { experience: "slack", teamIds: [], models: [`${fallback.choice.providerId}/${fallbackId}`] }
  const slackSave = preferenceReportSchema.parse(await expectStatus(api("PUT", path, slack), 200))
  assert.deepEqual(decision(slackSave, owner, "slack").selected, fallback.choice)
  assert.equal(decision(slackSave, member, "slack").status, "setup", "Slack eligibility requires a linked account even when Workbot works")
  const slackRule = { experience: "slack", teamId: null, models: [fallback.choice] }
  assert.deepEqual(await rules(api), [workbotRule, slackRule])
  assert.equal(field(await expectStatus(api("GET", legacy), 200), "model"), fallback.alias, "saving preferences leaves legacy settings intact")
  await expectStatus(api("PUT", legacy, { model: primary.alias }), 200)
  assert.equal(await slackTurnModel(slackActor, null), fallback.alias, "Slack uses its preference even when the shared legacy choice differs")
  assert.equal(field(await workbotSession(ownerToken), "model"), primary.alias)
  await expectStatus(api("PUT", legacy, { model: fallback.alias }), 200)

  await exhaustProviderLimit(api, orgId, owner, primary.choice.providerId)
  const validated = preferenceReportSchema.parse(await expectStatus(api("GET", `${path}/validate?experience=workbot`), 200))
  const exhausted = decision(validated, owner, "workbot")
  assert.equal(exhausted.status, "blocked")
  assert.equal(exhausted.reason, "budget_exhausted")
  assert.equal(exhausted.spend?.state, "blocked")
  assert.deepEqual(decision(validated, member, "workbot").selected, fallback.choice, "usage is scoped to the member")
  const rejected = await expectStatus(den.request(ownerToken, "POST", "/v1/workbot/run-token", { body: {} }), 403)
  assert.equal(field(rejected, "error"), "workbot_turn_access_denied")
  assert.match(text(field(rejected, "message"), "budget refusal"), /spending limit/)
  assert.equal(field(rejected, "token"), undefined, "hard limits cannot trigger automatic fallback to the other provider")
  assert.equal(field(rejected, "modelAccess"), undefined)
  assert.equal(await slackTurnModel(slackActor, null), fallback.alias, "another experience's selected provider is unaffected")
  const refusedSpend = await expectStatus(api("PUT", path, workbot), 409)
  assert.equal(field(refusedSpend, "error"), "blocked_members")
  assert.equal(decision(preferenceReportSchema.parse(field(refusedSpend, "report")), owner, "workbot").reason, "budget_exhausted")

  assert.equal(field(await expectStatus(api("GET", legacy), 200), "model"), fallback.alias, "the legacy setting is not rewritten")
  await expectStatus(den.setFeature(orgId, flag, false), 200)
  await expectStatus(api("GET", path), 404)
  assert.equal(field(await workbotSession(ownerToken), "model"), fallback.alias, "turning the rollout off restores legacy resolution")
  await expectStatus(den.setFeature(orgId, flag, true), 200)
  assert.deepEqual(await rules(api), [workbotRule, slackRule], "turning the rollout off did not erase policy")
})

test("desktop and a shared agent use the caller's fallback, independently of the owner's Workbot model", async () => {
  const { orgId, owner } = await den.createOrg(await den.signUp("Chat Admin"), "Chat defaults")
  const guest = await den.newMember(owner, orgId, "Chat Collaborator")
  const admin = den.as(owner, orgId)
  const asGuest = den.as(guest, orgId)
  await expectStatus(den.setFeature(orgId, flag, true), 200)
  await expectStatus(den.setFeature(orgId, "personalAgents", true), 200)
  const primary = await grantGatewayModels(den, owner, orgId, [owner], [primaryId])
  const fallback = await grantGatewayModels(den, owner, orgId, [guest], [fallbackId])
  await expectStatus(admin("PUT", "/v1/org/workbot-settings", { model: primary[primaryId] }), 200)
  for (const experience of ["desktop", "agent-chat"] as const) {
    const result = await expectStatus(admin("PUT", path, { experience, teamIds: [], models: [primaryId, fallbackId] }), 200)
    assert.equal(decision(preferenceReportSchema.parse(result), guest, experience).selected?.modelId, fallbackId)
  }
  const desktop = await expectStatus(asGuest("GET", "/v1/me/desktop-config"), 200)
  assert.equal(field(desktop, "defaultModel", "modelID"), fallback[fallbackId])
  const created = await expectStatus(admin("POST", "/v1/personal-agents", { name: "Shared helper", brief: "Answer questions." }), 201)
  const agent = `/v1/personal-agents/${text(field(created, "agent", "id"), "agent ID")}`
  await expectStatus(admin("PUT", `${agent}/shares/${guest.memberId}`, { role: "collaborator" }), 200)
  const before = submittedModels.length
  const budget = agent.replace("/v1/", "/v1/org/") + "/budget"
  await expectStatus(admin("PUT", budget, { monthlyBudgetMicros: 0 }), 200)
  const capped = await expectStatus(asGuest("POST", `${agent}/standing-chat`, { clientMessageId: "capped", message: "Help me." }), 202)
  assert.equal(field(capped, "turn", "error"), "personal_agent_chat_budget_exhausted")
  assert.equal(submittedModels.length, before)
  await expectStatus(admin("PUT", budget, { monthlyBudgetMicros: null }), 200)
  await expectStatus(asGuest("POST", `${agent}/standing-chat`, { clientMessageId: "first", message: "Help me." }), 202)
  assert.deepEqual(submittedModels.slice(before), [fallback[fallbackId]])
})

test("preference administration requires permissions and scopes member, team and model lookups to the selected organization", async () => {
  const first = await den.createOrg(await den.signUp("First Preferences Admin"), "First preferences tenant")
  const second = await den.createOrg(await den.signUp("Second Preferences Admin"), "Second preferences tenant")
  const api = den.as(first.owner, first.orgId)
  const other = den.as(second.owner, second.orgId)
  const viewer = await den.newMember(first.owner, first.orgId, "Model Viewer")
  const limited = await den.newMember(first.owner, first.orgId, "Limited Model Manager")
  const viewerTeam = await den.createTeam(first.owner, first.orgId, "Model Viewers", [viewer.memberId])
  const limitedTeam = await den.createTeam(first.owner, first.orgId, "Model Managers", [limited.memberId])
  for (const [teamId, key] of [[viewerTeam, "inference.view"], [limitedTeam, "inference.manage"]]) {
    await expectStatus(api("POST", "/v1/permissions/sets", { teamId, permissions: [{ key, status: "allow" }] }), 201)
  }
  await expectStatus(den.setFeature(first.orgId, flag, true), 200)
  await expectStatus(den.setFeature(second.orgId, flag, true), 200)
  const reset = { experience: "desktop", teamIds: [], models: [], allowBlocked: true }
  const viewerApi = den.as(viewer, first.orgId)
  assert.deepEqual(await rules(viewerApi), [])
  for (const restricted of [viewerApi, den.as(limited, first.orgId)]) {
    await expectStatus(restricted("POST", `${path}/preview`, reset), 403)
    await expectStatus(restricted("PUT", path, reset), 403)
    await expectStatus(restricted("GET", `${path}/validate?experience=desktop`), 403)
    await expectStatus(restricted("GET", `${path}/members/${first.owner.memberId}?experience=desktop`), 403)
  }
  await expectStatus(den.request(null, "GET", path, { orgId: first.orgId }), 401)
  await expectStatus(den.as(second.owner, first.orgId)("GET", path), 404)

  await grantGatewayModels(den, first.owner, first.orgId, [first.owner, viewer, limited], [primaryId])
  const { choice } = await usableModel(api, primaryId)
  const localChange = { experience: "desktop", teamIds: [], models: [primaryId] }
  await expectStatus(api("PUT", path, localChange), 200)
  const isolated = await expectStatus(other("GET", `${path}/members/${first.owner.memberId}?experience=desktop`), 404)
  assert.equal(field(isolated, "error"), "member_not_found")
  const foreignTeam = await den.createTeam(second.owner, second.orgId, "Other Tenant Team", [second.owner.memberId])
  const team = await expectStatus(api("PUT", path, { ...localChange, teamIds: [foreignTeam] }), 404)
  assert.equal(field(team, "error"), "team_not_found")
  const foreignModel = await expectStatus(other("POST", `${path}/preview`, { ...localChange, models: [`${choice.providerId}/${primaryId}`] }), 400)
  assert.equal(field(foreignModel, "error"), "unknown_model")
  assert.deepEqual(await rules(other), [])
  assert.deepEqual(await rules(api), [{ experience: "desktop", teamId: null, models: [choice] }])
})
