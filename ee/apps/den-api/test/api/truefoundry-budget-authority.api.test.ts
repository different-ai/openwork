import assert from "node:assert/strict"
import { after, test } from "node:test"
import { Hono } from "hono"
import { gatewayMemberUsageResponseSchema } from "@openwork/types/den/gateway-member-usage"
import { bootDen, field, list, startFakeHttpServer, summary, text } from "./harness.js"
import { gatewayFixtureEnv, memberGatewayKey } from "./gateway-fixture.js"

const adminKey = "tfy_vat_fixture"
const rotatedAdminKey = "tfy_vat_rotated_fixture"
const nonAdminKey = "tfy_vat_non_admin_fixture"
const direct = "private/model"
const route = "routes/auto"
const publicTarget = "azure/deployment"
const inventory = [{ id: direct }, { id: route, owned_by: "virtual-model" }]
const calls: string[] = []
const users = new Set<string>()
const tokens = new Map<string, { id: string, name: string, email: string }>()
const probeKeys: string[] = []
const registrations: unknown[] = []
const upstream = await startFakeHttpServer((req, raw, res) => {
  const url = new URL(req.url ?? "/", "http://localhost")
  const json = (body: unknown, status = 200) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)) }
  const key = req.headers.authorization?.replace(/^Bearer /, "") ?? ""
  const admin = key === adminKey || key === rotatedAdminKey
  const member = tokens.get(key)
  calls.push(`${req.method} ${url.pathname}`)
  switch (calls.at(-1)) {
    case "POST /api/svc/v1/users/register":
      if (!admin) return json({}, 403)
      registrations.push(JSON.parse(raw))
      return json({ message: "Your current plan supports adding 5 users." }, 402)
    case "GET /api/svc/v1/users": {
      if (!admin && key !== nonAdminKey) return json({}, 403)
      const email = url.searchParams.get("query") ?? users.values().next().value
      return json({ data: email && users.has(email) ? [{ id: `user-${email}`, email, active: true }] : [] })
    }
    case "GET /api/svc/v1/personal-access-tokens/for-user":
      probeKeys.push(key)
      if (!admin) return json({}, 403)
      if (!users.has(url.searchParams.get("userEmail") ?? "")) return json({}, 404)
      return json({ data: [], pagination: { total: 0 } })
    case "POST /api/svc/v1/personal-access-tokens/for-user": {
      if (!admin) return json({}, 403)
      const { name, userEmail } = JSON.parse(raw)
      if (!users.has(userEmail)) return json({}, 404)
      const id = `fixture-token-${tokens.size + 1}`
      const token = `tfy_pat_${id}`
      tokens.set(token, { id, name, email: userEmail })
      return json({ token })
    }
    case "GET /api/svc/v1/personal-access-tokens":
      return member ? json({ data: [{ id: member.id, name: member.name }] }) : json({}, 403)
    case "GET /api/llm/models":
      return admin || member ? json({ data: inventory }) : json({}, 403)
    case "GET /api/svc/v1/provider-integrations":
      return admin ? json({ data: [
        { providerAccount: { manifest: { name: "private" } }, manifest: { type: "integration/model/openai", name: "model", model_id: "fixture-native", cost: { metric: "per_1000_tokens", value: { input: 0.0012345, output: 0.0023456 } } } },
        { providerAccount: { manifest: { name: "azure" } }, manifest: { type: "integration/model/azure-openai", name: "deployment", foundation_model: "fixture-public" } },
        { providerAccount: { manifest: { name: "routes" } }, manifest: { type: "integration/model/virtual", name: "auto", routing_config: { type: "latency-based-routing", load_balance_targets: [{ target: direct }, { target: publicTarget }] } } },
      ] }) : json({}, 403)
    case "POST /api/llm/chat/completions": {
      if (!member) return json({}, 403)
      const { model } = JSON.parse(raw)
      assert.ok(model === direct || model === route)
      res.setHeader("x-tfy-resolved-model", direct)
      return json({ model, choices: [], usage: { prompt_tokens: 1000, completion_tokens: 500 } })
    }
    default:
      return json({}, 404)
  }
})
after(() => upstream.close())
const originalFetch = globalThis.fetch
globalThis.fetch = async (input, init) => String(input) === "https://models.openworklabs.com/api.json"
  ? Response.json({ azure: { id: "azure", name: "Azure", models: { "fixture-public": { cost: { input: 30, output: 180 } } } } })
  : originalFetch(input, init)
after(() => { globalThis.fetch = originalFetch })
const den = await bootDen({ env: { ...gatewayFixtureEnv, GATEWAY_EGRESS_ALLOWED_ORIGINS: upstream.url } })
after(() => den.close())
const [{ client }, { registerProxyRoutes }, { updateRequestLogInDb }, gatewayDb, { createInferenceEgressFetch }, { checkGatewayUsage }] = await Promise.all([
  import("../../src/db.js"), import("../../../gateway/src/proxy.js"), import("../../../gateway/src/request-log.js"),
  import("../../../gateway/src/db.js"), import("@openwork-ee/gateway-upstreams"), import("../../../gateway/src/usage-limits.js"),
])
after(async () => { await gatewayDb.closeUsageWriteDatabase(); if ("end" in gatewayDb.client) await gatewayDb.client.end() })

function assertNoPricingInternals(value: unknown) {
  assert.doesNotMatch(JSON.stringify(value), /privatePricing|pricingVerifiedAt|pricingIdentity|pricingProvenance|pricingTargets|0\.0012345|1\.2345/)
}

test("default hard limits, explicit budget delegation, and private settlement stay separate", async () => {
  const { orgId, owner } = await den.createOrg(await den.signUp("Fixture Owner"), "Fixture workspace")
  const caller = await den.newMember(owner, orgId, "Fixture Member")
  users.add(caller.email)
  const admin = den.as(owner, orgId)
  const member = den.as(caller, orgId)
  const created = await admin("POST", "/v1/inference-providers/truefoundry", {
    controlPlaneUrl: upstream.url, apiKey: adminKey, trackUsageCosts: true, memberIds: [caller.memberId],
  })
  assert.equal(created.status, 201, summary(created))
  const id = text(field(created.body, "inferenceProvider", "id"), "provider ID")
  const path = `/v1/inference-providers/${id}`
  assert.equal(field(created.body, "inferenceProvider", "truefoundry", "budgetAuthority"), "openwork")
  assert.equal(field(created.body, "sync", "tokensCreated"), 1)
  assertNoPricingInternals(created.body)
  const [rows] = await client.execute("SELECT settings FROM gateway_providers WHERE id = ?", [id]) as unknown as [Array<{ settings: unknown }>]
  const saved = list(field(rows[0]?.settings, "truefoundry", "upstream"))
  assert.equal(field(saved.find((entry) => entry.id === direct), "config", "privatePricing", "cost", "input"), 1.2345)

  const usable = await member("GET", "/v1/inference-providers?scope=usable")
  const connect = await member("GET", `${path}/connect`)
  const models = await admin("GET", `${path}/models`)
  const usageBefore = await member("GET", "/v1/gateway/usage/me")
  for (const result of [usable, connect, models, usageBefore]) {
    assert.equal(result.status, 200, summary(result))
    assertNoPricingInternals(result.body)
  }
  const usableModels = list(field(connect.body, "inferenceProvider", "models"))
  assert.equal(field(usableModels.find((entry) => entry.upstreamModelId === direct), "config", "cost"), undefined)
  const alias = (model: string) => text(usableModels.find((entry) => entry.upstreamModelId === model)?.id, model)
  const policy = await admin("POST", "/v1/gateway/usage-limit-policies", { name: "Hard day", hardLimit: true, limits: [{ timeframe: "day", costUsd: "0.001" }] })
  assert.equal(policy.status, 200, summary(policy))
  const assignment = await admin("POST", `/v1/gateway/usage-limit-policies/${text(field(policy.body, "id"), "policy ID")}/assignments`, { memberId: caller.memberId })
  assert.ok(assignment.status < 300, summary(assignment))

  const key = await memberGatewayKey(orgId, caller)
  const gateway = new Hono()
  const recorded: Array<{ cost: unknown; source: unknown }> = []
  let admissions = 0
  let completedLogs = 0
  registerProxyRoutes(gateway, {
    fetch: createInferenceEgressFetch(), findActiveInferenceKey: async () => null,
    assertOrganizationManagedModelsAllowed: async () => {}, getOpenRouterProviderKey: async () => null,
    ensureUsableBuckets: async () => { throw new Error("Unexpected managed allowance") },
    reporter: { request: () => {}, handledError: () => {} },
    gateway: { checkUsage: async (input) => { admissions++; return checkGatewayUsage(input) } },
    updateRequestLog: async (row) => {
      const written = await updateRequestLogInDb(row)
      completedLogs++
      if (row.outcome === "ok") recorded.push({ cost: row.cost_micro_usd, source: row.metadata?.cost_source })
      return written
    },
  })
  const origin = `https://gateway.example.invalid/api/v1/providers/${id}`
  const headers = { authorization: `Bearer ${key}`, "content-type": "application/json" }
  const listed = await gateway.request(`${origin}/models`, { headers })
  assert.equal(listed.status, 200)
  assertNoPricingInternals(await listed.json())
  const request = (model: string) => gateway.request(`${origin}/chat/completions`, { method: "POST", headers, body: JSON.stringify({ model: alias(model), messages: [{ role: "user", content: "Hello" }] }) })
  assert.equal((await request(route)).status, 503)
  assert.equal(calls.filter((call) => call.endsWith("chat/completions")).length, 0)
  const directResponse = await request(direct)
  assert.equal(directResponse.status, 200, await directResponse.clone().text())
  await directResponse.text()
  for (let pass = 0; pass < 50 && recorded.length < 1; pass++) await new Promise((resolve) => setTimeout(resolve, 10))
  assert.deepEqual(recorded, [{ cost: 2407, source: "provider_manifest" }])
  const blocked = await request(direct)
  assert.equal(blocked.status, 429)
  assert.equal(blocked.headers.get("x-openwork-error-code"), "openwork_gateway_usage_limit_exceeded")
  assert.equal(admissions, 3)

  const beforeSwitch = calls.length
  const policyPath = `${path}/truefoundry/budget-authority`
  assert.equal((await admin("PATCH", policyPath, { budgetAuthority: "provider" })).status, 400)
  assert.equal((await member("PATCH", policyPath, { budgetAuthority: "provider", acknowledgeOpenWorkBypass: true })).status, 403)
  const switched = await admin("PATCH", policyPath, { budgetAuthority: "provider", acknowledgeOpenWorkBypass: true })
  assert.equal(switched.status, 200, summary(switched))
  assert.equal(field(switched.body, "inferenceProvider", "truefoundry", "budgetAuthority"), "provider")
  assert.deepEqual(field(switched.body, "inferenceProvider", "truefoundry", "activeOpenWorkLimits"), { provider: false, organization: true })
  assert.equal(field(switched.body, "inferenceProvider", "truefoundry", "trackUsageCosts"), true)
  assert.equal(calls.length, beforeSwitch, "budget authority changes must not contact the provider or resync member credentials")
  const routed = await request(route)
  assert.equal(routed.status, 200, await routed.clone().text())
  await routed.text()
  for (let pass = 0; pass < 50 && recorded.length < 2; pass++) await new Promise((resolve) => setTimeout(resolve, 10))
  assert.deepEqual(recorded[1], { cost: 2407, source: "provider_manifest" })
  assert.equal(admissions, 3)
  const beforeUsage = calls.length
  const usageAfter = await member("GET", "/v1/gateway/usage/me")
  assert.equal(usageAfter.status, 200, summary(usageAfter))
  assertNoPricingInternals(usageAfter.body)
  const overview = gatewayMemberUsageResponseSchema.parse(usageAfter.body)
  assert.deepEqual(overview.providerManagedBudgets, [{ id, name: "TrueFoundry" }])
  assert.equal(overview.models.find((model) => model.upstreamModelId === direct)?.price, null)
  assert.equal(calls.length, beforeUsage, "member usage does not contact TrueFoundry")
  assert.equal((await admin("PATCH", policyPath, { budgetAuthority: "openwork" })).status, 200)
  const costPath = `${path}/truefoundry`
  const beforeCostToggle = calls.length
  const refusedToggle = await admin("PATCH", costPath, { trackUsageCosts: false })
  assert.equal(refusedToggle.status, 409, summary(refusedToggle))
  const disabled = await admin("PATCH", costPath, { trackUsageCosts: false, acknowledgeOpenWorkBypass: true })
  assert.equal(disabled.status, 200, summary(disabled))
  assert.equal(field(disabled.body, "sync"), null)
  assert.equal(field(disabled.body, "inferenceProvider", "truefoundry", "trackUsageCosts"), false)
  const reenabled = await admin("PATCH", costPath, { trackUsageCosts: true })
  assert.equal(reenabled.status, 200, summary(reenabled))
  assert.equal(field(reenabled.body, "sync"), null)
  assert.equal(calls.length, beforeCostToggle, "tracking-only changes do not contact the provider")
  const defaultInput = { controlPlaneUrl: upstream.url, apiKey: adminKey, name: "Default fixture connection" }
  const refusedDefault = await admin("POST", "/v1/inference-providers/truefoundry", defaultInput)
  assert.equal(refusedDefault.status, 409, summary(refusedDefault))
  assert.equal(field(refusedDefault.body, "error"), "openwork_limit_bypass_requires_acknowledgement")
  const acceptedDefault = await admin("POST", "/v1/inference-providers/truefoundry", { ...defaultInput, acknowledgeOpenWorkBypass: true })
  assert.equal(acceptedDefault.status, 201, summary(acceptedDefault))
  assert.equal(field(acceptedDefault.body, "inferenceProvider", "truefoundry", "trackUsageCosts"), false)
  const createInput = { controlPlaneUrl: upstream.url, apiKey: adminKey, budgetAuthority: "provider", name: "Second fixture connection" }
  const refusedCreation = await admin("POST", "/v1/inference-providers/truefoundry", createInput)
  assert.equal(refusedCreation.status, 409, summary(refusedCreation))
  const acknowledged = await admin("POST", "/v1/inference-providers/truefoundry", { ...createInput, acknowledgeOpenWorkBypass: true })
  assert.equal(acknowledged.status, 201, summary(acknowledged))
  const completedBefore = completedLogs
  const blockedAgain = await request(direct)
  assert.equal(blockedAgain.status, 429)
  await blockedAgain.text()
  for (let pass = 0; pass < 50 && completedLogs <= completedBefore; pass++) await new Promise((resolve) => setTimeout(resolve, 10))
  assert.ok(completedLogs > completedBefore)
})

test("a full tenant can create, sync and rotate a provider for an existing member", async () => {
  const { orgId, owner } = await den.createOrg(await den.signUp("Seat Fixture Owner"), "Seat fixture workspace")
  const existing = await den.newMember(owner, orgId, "Existing Member")
  users.add(existing.email)
  const admin = den.as(owner, orgId)
  const createPath = "/v1/inference-providers/truefoundry"
  const input = { controlPlaneUrl: upstream.url, apiKey: adminKey, trackUsageCosts: true, memberIds: [existing.memberId] }
  const beforeRegistration = registrations.length

  for (const createMissingUsers of [false, true]) {
    const created = await admin("POST", createPath, { ...input, createMissingUsers, name: `Seat fixture ${createMissingUsers}` })
    assert.equal(created.status, 201, summary(created))
    assert.equal(field(created.body, "sync", "tokensCreated"), 1)
    assert.equal(field(created.body, "sync", "errors"), 0)
    const id = text(field(created.body, "inferenceProvider", "id"), "provider ID")
    const path = `/v1/inference-providers/${id}/truefoundry`

    const synced = await admin("POST", `${path}/sync`)
    assert.equal(synced.status, 200, summary(synced))
    assert.equal(field(synced.body, "sync", "people"), 1)
    assert.equal(field(synced.body, "sync", "tokensCreated"), 0)
    assert.equal(field(synced.body, "sync", "errors"), 0)

    const beforeRotation = probeKeys.length
    const rotated = await admin("PATCH", path, { apiKey: rotatedAdminKey })
    assert.equal(rotated.status, 200, summary(rotated))
    assert.equal(field(rotated.body, "sync", "tokensCreated"), 0)
    assert.equal(field(rotated.body, "sync", "errors"), 0)
    const rotationProbes = probeKeys.slice(beforeRotation)
    assert.ok(rotationProbes.length > 0)
    assert.ok(rotationProbes.every((key) => key === rotatedAdminKey))

    const beforeDenied = calls.length
    const denied = await admin("PATCH", path, { apiKey: nonAdminKey })
    assert.equal(denied.status, 409, summary(denied))
    assert.equal(field(denied.body, "error"), "truefoundry_not_admin")
    assert.deepEqual(calls.slice(beforeDenied), ["GET /api/svc/v1/users", "GET /api/svc/v1/personal-access-tokens/for-user"])
    const afterDenied = await admin("POST", `${path}/sync`)
    assert.equal(afterDenied.status, 200, summary(afterDenied))
    assert.equal(probeKeys.at(-1), rotatedAdminKey)
  }
  const beforeDenied = calls.length
  const denied = await admin("POST", createPath, { ...input, apiKey: nonAdminKey })
  assert.equal(denied.status, 409, summary(denied))
  assert.equal(field(denied.body, "error"), "truefoundry_not_admin")
  assert.deepEqual(calls.slice(beforeDenied), ["GET /api/svc/v1/users", "GET /api/svc/v1/personal-access-tokens/for-user"])
  assert.equal(registrations.length, beforeRegistration)
})

test("a full tenant provisions existing members and reports missing members separately", async () => {
  const { orgId, owner } = await den.createOrg(await den.signUp("Mixed Seat Owner"), "Mixed seat fixture workspace")
  const existing = await den.newMember(owner, orgId, "Mixed Existing Member")
  const missing = await den.newMember(owner, orgId, "Missing Member")
  users.add(existing.email)
  const admin = den.as(owner, orgId)
  const createPath = "/v1/inference-providers/truefoundry"
  const input = { controlPlaneUrl: upstream.url, apiKey: adminKey, trackUsageCosts: true }
  const beforeRegistration = registrations.length

  const skipped = await admin("POST", createPath, { ...input, createMissingUsers: false, memberIds: [missing.memberId] })
  assert.equal(skipped.status, 201, summary(skipped))
  assert.equal(field(skipped.body, "sync", "notInTrueFoundry"), 1)
  assert.equal(field(skipped.body, "sync", "tokensCreated"), 0)
  assert.equal(field(skipped.body, "sync", "errors"), 0)
  assert.equal(registrations.length, beforeRegistration)

  const mixed = await admin("POST", createPath, { ...input, createMissingUsers: true, memberIds: [existing.memberId, missing.memberId], name: "Mixed seat fixture" })
  assert.equal(mixed.status, 201, summary(mixed))
  assert.equal(field(mixed.body, "sync", "people"), 1)
  assert.equal(field(mixed.body, "sync", "tokensCreated"), 1)
  assert.equal(field(mixed.body, "sync", "usersCreated"), 0)
  assert.equal(field(mixed.body, "sync", "errors"), 1)
  assert.equal([...tokens.values()].filter((token) => token.email === existing.email).length, 1)
  assert.ok(![...tokens.values()].some((token) => token.email === missing.email))
  const attention = list(field(mixed.body, "inferenceProvider", "truefoundry", "attention"))
  const failure = attention.find((entry) => entry.memberId === missing.memberId)
  assert.equal(failure?.reason, "error")
  assert.equal(failure?.message, "TrueFoundry has reached its user limit. Free a seat or upgrade your TrueFoundry plan, then sync again.")
  assert.deepEqual(registrations.slice(beforeRegistration), [{ email: missing.email, sendInviteEmail: false, skipIfUserExists: true }])
})
