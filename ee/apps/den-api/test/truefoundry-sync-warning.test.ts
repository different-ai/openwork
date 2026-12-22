import assert from "node:assert/strict"
import { after, test } from "node:test"
import { GatewayCredentialSetTable, GatewayModelGroupTable, GatewayProviderCredentialTable, GatewayProviderModelTable, GatewayProviderTable } from "@openwork-ee/den-db/schema"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import type { GatewayProvider, GatewayTx } from "../src/llm/gateway-matrix.js"
import { createTrueFoundryClient, planTrueFoundryCatalog } from "../src/llm/truefoundry.js"

process.env.DATABASE_URL ??= "mysql://fixture:fixture@127.0.0.1:1/fixture"
process.env.BETTER_AUTH_URL ??= "http://unit.test"
process.env.BETTER_AUTH_SECRET ??= "synthetic-sync-unit-test-secret-0000"
process.env.DEN_DB_ENCRYPTION_KEY ??= "synthetic-sync-unit-test-encryption-key"
process.env.OPENWORK_DEV_MODE ??= "1"
const { client: databaseClient, readClient } = await import("../src/db.js")
after(async () => {
  if ("getConnection" in databaseClient) await databaseClient.end()
  if (readClient && readClient !== databaseClient && "getConnection" in readClient) await readClient.end()
})
const { applyTrueFoundryCatalog, emptyTrueFoundrySettings, trueFoundryStatus } = await import("../src/llm/truefoundry-sync.js")

test("a cold-start discovery 403 prices an exact first-party model and persists an admin-visible warning without failing sync", async () => {
  const controlPlaneUrl = "https://control.example.com"
  const gatewayBaseUrl = "https://gateway.example.com/v1"
  const directId = "openai-main/gpt-4o"
  const unverifiedId = "routes/gpt-4o"
  const client = createTrueFoundryClient({ controlPlaneUrl, gatewayBaseUrl }, async (input) => {
    const path = new URL(String(input)).pathname
    if (path === "/api/svc/v1/users") return Response.json({ data: [{ id: "fixture-user", email: "member@example.invalid" }] })
    if (path === "/api/svc/v1/personal-access-tokens/for-user") return Response.json({ data: [], pagination: { total: 0 } })
    if (path.endsWith("/models")) return Response.json({ data: [{ id: directId }, { id: unverifiedId }] })
    assert.equal(path, "/api/svc/v1/provider-integrations")
    return Response.json({ message: "fixture upstream details not safe for rendering" }, { status: 403 })
  })
  const cost = { input: 2.50, output: 10 }
  const plan = await planTrueFoundryCatalog(client, "fixture-admin-key", async () => [{
    id: "openai", name: "OpenAI", npm: null, env: [], api: null, doc: null, config: {},
    models: [{ id: "gpt-4o", name: "GPT-4o", config: { cost } }],
  }])
  const setId = createDenTypeId("gatewayCredentialSet")
  const adminCredential = { id: createDenTypeId("inferenceProviderCredential"), secret: "fixture-admin-key" }
  const now = new Date("2026-11-30T12:00:00Z")
  const provider: GatewayProvider = {
    id: createDenTypeId("inferenceProvider"), organization_id: createDenTypeId("organization"), created_by_org_membership_id: createDenTypeId("member"),
    provider_id: "truefoundry", name: "TrueFoundry", model_ids: [], pinned_model_ids: [], provider_config: {},
    settings: { upstreamBaseUrl: gatewayBaseUrl, truefoundry: emptyTrueFoundrySettings(controlPlaneUrl, setId, { createMissingUsers: false, trackUsageCosts: true }) },
    credential_mode: "member", oauth_client_id: null, oauth_client_secret: null, status: "active", created_at: now, updated_at: now,
  }
  const modelWrites: unknown[] = []
  let persisted: Record<string, unknown> = {}
  const tx = {
    select: () => ({ from: (table: unknown) => ({ where: () => {
      const rows = table === GatewayProviderTable ? [provider]
        : table === GatewayCredentialSetTable ? [{ id: setId, credential_mode: "member" }]
        : table === GatewayProviderCredentialTable ? [{ ...adminCredential, status: "active", kind: "api_key" }] : []
      return Object.assign(Promise.resolve(rows), { for: () => Promise.resolve(rows) })
    } }) }),
    insert: (table: unknown) => ({ values: async (row: unknown) => {
      assert.ok(table === GatewayProviderModelTable || table === GatewayModelGroupTable)
      if (table === GatewayProviderModelTable) modelWrites.push(row)
    } }),
    update: (table: unknown) => ({ set: (row: { settings: Record<string, unknown> }) => ({ where: async () => {
      assert.ok(table === GatewayProviderTable)
      persisted = row.settings
    } }) }),
  } as unknown as GatewayTx
  await applyTrueFoundryCatalog(tx, provider, { setId, adminCredential, ...plan })
  const status = await trueFoundryStatus({ ...provider, settings: persisted }, false, { hasAdminKey: true, userRows: [], activeOpenWorkLimits: { provider: false, organization: false } })
  assert.ok(status?.lastSyncedAt)
  assert.equal(status.lastSyncError, null)
  assert.equal(status.discoveryWarning, "TrueFoundry denied model integration reads (403). Ask your tenant admin to restore read access for this virtual account, then click Sync.")
  assert.deepEqual(status.availableModels.map(({ id }) => id), [directId, unverifiedId])
  assert.deepEqual(plan.catalog[0]?.config.cost, cost)
  assert.equal(plan.catalog[0]?.config.pricingProvenance, "first_party")
  assert.equal(plan.catalog[1]?.config.cost, undefined)
  assert.equal(modelWrites.length, 2)
})

test("discovery 503 offers retry guidance without exposing the upstream response", async () => {
  const client = createTrueFoundryClient({ controlPlaneUrl: "https://control.example.test", gatewayBaseUrl: "https://gateway.example.test/v1" }, async (input) => {
    const path = new URL(String(input)).pathname
    if (path === "/api/svc/v1/users") return Response.json({ data: [{ id: "fixture-user", email: "member@example.test" }] })
    if (path === "/api/svc/v1/personal-access-tokens/for-user") return Response.json({ data: [], pagination: { total: 0 } })
    if (path.endsWith("/models")) return Response.json({ data: [{ id: "virtual/unpriced" }] })
    assert.equal(path, "/api/svc/v1/provider-integrations")
    return Response.json({ message: "private upstream details" }, { status: 503 })
  })
  const { discoveryWarning } = await planTrueFoundryCatalog(client, "fixture-admin-key", async () => [{
    id: "openai", name: "OpenAI", npm: null, env: [], api: null, doc: null, config: {},
    models: [{ id: "gpt-4o", name: "GPT-4o", config: { cost: { input: 1, output: 2 } } }],
  }])
  assert.equal(discoveryWarning, "TrueFoundry model integration discovery unavailable (HTTP 503). Try Sync again.")
})
