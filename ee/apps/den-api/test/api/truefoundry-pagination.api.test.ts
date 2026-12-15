import assert from "node:assert/strict"
import { after, test } from "node:test"
import { bootDen, field, isRecord, startFakeHttpServer, summary, text } from "./harness.js"
import { gatewayFixtureEnv } from "./gateway-fixture.js"

const fixtureEmail = "active@example.test"
const active = { id: "active", email: fixtureEmail, active: true }
const inactive = Array.from({ length: 1000 }, (_, i) => ({ id: `inactive-${i}`, email: `inactive-${i}@example.test`, active: false }))
const malformed = { id: "malformed", email: "malformed@example.test", active: "false" }
let rows: Array<typeof active | typeof malformed> = [malformed, ...inactive.slice(1, 100), active]
let denyTokens = false
let timeoutPage = false
const nativeId = "qwen.qwen3-32b-v1:0"
const modelId = `aws-bedrock/${nativeId}`
const rate = { input: 0.15, output: 0.6 }
const healthyCatalog = { "amazon-bedrock": { models: { [nativeId]: { cost: rate, name: "Qwen3 32B" } } } }
let managementRows: unknown[] = []
let publicCatalog: unknown = healthyCatalog
const probes: string[] = []
const upstream = await startFakeHttpServer((req, _raw, res) => {
  const url = new URL(req.url ?? "/", "http://localhost")
  const key = req.headers.authorization
  const json = (body: unknown, status = 200) => {
    res.writeHead(status, { "content-type": "application/json" })
    res.end(JSON.stringify(body))
  }
  assert.equal(req.method, "GET", "provider without assigned members must not write to TrueFoundry")
  switch (url.pathname) {
    case "/api/svc/v1/users": {
      const offset = Number(url.searchParams.get("offset"))
      assert.equal(url.searchParams.get("limit"), "100")
      probes.push(`${key} users ${offset}`)
      if (timeoutPage && offset > 0) return
      return json({ data: rows.slice(offset, offset + 100) })
    }
    case "/api/svc/v1/personal-access-tokens/for-user":
      probes.push(`${key} tokens ${url.searchParams.get("userEmail")}`)
      assert.equal(url.searchParams.get("nameSearchQuery"), "openwork-admin-check")
      return json({ data: [], pagination: { total: 0 } }, denyTokens ? 403 : 200)
    case "/api/llm/models":
      return json({ data: [{ id: modelId }] })
    case "/api/svc/v1/provider-integrations":
      return json({ data: managementRows })
    default:
      return json({}, 404)
  }
})
after(() => upstream.close())
const realFetch = globalThis.fetch
globalThis.fetch = async (input, init) => String(input) === "https://models.openworklabs.com/api.json"
  ? Response.json(publicCatalog)
  : realFetch(input, init)
after(() => { globalThis.fetch = realFetch })
const den = await bootDen({ env: { ...gatewayFixtureEnv, GATEWAY_EGRESS_ALLOWED_ORIGINS: upstream.url } })
after(() => den.close())

function scan(key: string, offsets: number[], token = true) {
  return [...offsets.map((offset) => `Bearer ${key} users ${offset}`), ...(token ? [`Bearer ${key} tokens ${fixtureEmail}`] : [])]
}

const initial = "tfy_vat_initial_fixture"
const replacement = "tfy_vat_replacement_fixture"
const createPath = "/v1/inference-providers/truefoundry"

test("create, sync and rotation advance to the first eligible user without vendor writes", async (t) => {
  const { orgId, owner } = await den.createOrg(await den.signUp("Pagination Owner"), "Pagination fixture")
  const call = den.as(owner, orgId)
  const input = { controlPlaneUrl: upstream.url, apiKey: initial, createMissingUsers: true }
  const created = await call("POST", createPath, input)
  assert.equal(created.status, 201, summary(created))
  assert.deepEqual(probes.splice(0), scan(initial, [0, 100]))
  const path = `/v1/inference-providers/${text(field(created.body, "inferenceProvider", "id"), "provider ID")}/truefoundry`
  const synced = await call("POST", `${path}/sync`)
  assert.equal(synced.status, 200, summary(synced))
  assert.deepEqual(probes.splice(0), scan(initial, [0, 100]))
  const rotated = await call("PATCH", path, { apiKey: replacement })
  assert.equal(rotated.status, 200, summary(rotated))
  // Rotation currently checks once before persisting and again for sync.
  assert.deepEqual(probes.splice(0), [...scan(replacement, [0, 100]), ...scan(replacement, [0, 100])])

  rows = [active, ...inactive]
  const fast = await call("POST", `${path}/sync`)
  assert.equal(fast.status, 200, summary(fast))
  assert.deepEqual(probes.splice(0), scan(replacement, [0]))

  for (const failure of [
    { name: "empty", rows: [], offsets: [0], code: "admin_check_unavailable", message: /returned no users/ },
    { name: "inactive or malformed", rows: [inactive[0]!, malformed], offsets: [0, 2], code: "admin_check_unavailable", message: /needs an active/ },
    { name: "exhausted", rows: inactive, offsets: Array.from({ length: 10 }, (_, i) => i * 100), code: "admin_check_unavailable", message: /reached the TrueFoundry user page limit/ },
    { name: "forbidden", rows: [...inactive.slice(0, 100), active], offsets: [0, 100], code: "not_admin", message: /can't manage users/ },
    { name: "timeout", rows: [...inactive.slice(0, 100), active], offsets: [0, 100], code: "unreachable", message: /could not reach TrueFoundry/ },
  ]) {
    await t.test(`${failure.name} fails closed in create, sync and rotation`, async (sub) => {
      rows = failure.rows
      denyTokens = failure.name === "forbidden"
      timeoutPage = failure.name === "timeout"
      if (timeoutPage) {
        const nativeTimeout = AbortSignal.timeout
        sub.mock.method(AbortSignal, "timeout", (ms: number) => nativeTimeout(ms === 15_000 ? 500 : ms))
      }
      for (const [method, target, body, key] of [
        ["POST", createPath, input, initial],
        ["POST", `${path}/sync`, undefined, replacement],
        ["PATCH", path, { apiKey: initial }, initial],
      ] as const) {
        const response = await call(method, target, body)
        assert.equal(response.status, 409, summary(response))
        assert.equal(field(response.body, "error"), `truefoundry_${failure.code}`)
        assert.match(response.text, failure.message)
        assert.deepEqual(probes.splice(0), scan(key, failure.offsets, denyTokens))
      }
    })
  }
  rows = [active]
  denyTokens = timeoutPage = false
  const recovered = await call("POST", `${path}/sync`)
  assert.equal(recovered.status, 200, summary(recovered))
  assert.deepEqual(probes.splice(0), scan(replacement, [0]))
})

test("catalog sync persists verified age and quarantines old prices across empty publications", async (t) => {
  const [{ db }, { GatewayProviderTable }, { eq }, { trueFoundryRequestPricing }] = await Promise.all([
    import("../../src/db.js"), import("@openwork-ee/den-db/schema"), import("@openwork-ee/den-db/drizzle"), import("../../../gateway/src/pricing.js"),
  ])
  rows = [active]
  managementRows = [{ providerAccount: { manifest: { name: "aws-bedrock", type: "provider-account/aws-bedrock" } }, manifest: { name: nativeId, model_id: nativeId } }]
  publicCatalog = healthyCatalog
  let now = Date.now()
  t.mock.method(Date, "now", () => now)
  const { orgId, owner } = await den.createOrg(await den.signUp("Catalog Owner"), "Catalog fixture")
  const call = den.as(owner, orgId)
  const created = await call("POST", createPath, { controlPlaneUrl: upstream.url, apiKey: initial, trackUsageCosts: true })
  assert.equal(created.status, 201, summary(created))
  const id = text(field(created.body, "inferenceProvider", "id"), "provider ID")
  const sync = () => call("POST", `/v1/inference-providers/${id}/truefoundry/sync`)
  const read = async () => {
    const [provider] = await db.$primary.select().from(GatewayProviderTable).where(eq(GatewayProviderTable.id, id))
    assert.ok(provider)
    return provider.settings
  }
  const upstreamConfig = (settings: unknown) => {
    const model = field(settings, "truefoundry", "upstream")
    assert.ok(Array.isArray(model))
    return field(model[0], "config")
  }
  const first = upstreamConfig(await read())
  assert.deepEqual(field(first, "cost"), rate)
  const stamp = now
  assert.equal(field(first, "pricingVerifiedAt"), stamp)
  now += 600_001
  publicCatalog = {}
  for (let i = 0; i < 2; i++) {
    const got = await sync()
    assert.equal(got.status, 200, summary(got))
    assert.match(got.text, /Public model pricing could not be refreshed/)
    const saved = upstreamConfig(await read())
    assert.equal(field(saved, "pricingVerifiedAt"), stamp)
    assert.equal(field(saved, "pricingDegraded"), true)
    assert.deepEqual(field(saved, "cost"), rate)
  }
  const settings = await read()
  // Both pinned historical direct writers emitted this same row (see the
  // first-sync matrix in truefoundry-virtual-models.test.ts).
  const legacy = { id: modelId, name: "Qwen3 32B", config: { tool_call: true, modalities: { input: ["text"], output: ["text"] },
    limit: { context: 32768, output: 8192 }, cost: rate, id: modelId, name: "Qwen3 32B" } }
  assert.ok(isRecord(settings.truefoundry))
  await db.update(GatewayProviderTable).set({ settings: { ...settings, truefoundry: { ...settings.truefoundry, upstream: [legacy], catalog: [legacy] } } }).where(eq(GatewayProviderTable.id, id))
  managementRows = []
  for (let pass = 0; pass < 2; pass++) {
    const degraded = await sync()
    assert.equal(degraded.status, 200, summary(degraded))
    const quarantined = await read()
    assert.deepEqual(field(upstreamConfig(quarantined), "legacyPricingEvidence", "cost"), rate)
    assert.equal(trueFoundryRequestPricing(quarantined, modelId, legacy.config).getModelPrice("truefoundry", modelId), null)
    assert.doesNotMatch(degraded.text, /legacyPricingEvidence/)
  }
  publicCatalog = healthyCatalog
  const recovered = await sync()
  assert.equal(recovered.status, 200, summary(recovered))
  const corroborated = upstreamConfig(await read())
  assert.deepEqual(field(corroborated, "cost"), rate)
  assert.equal(field(corroborated, "pricingProvenance"), "legacy_corroborated")
  assert.equal(field(corroborated, "pricingVerifiedAt"), undefined)
})
