import assert from "node:assert/strict"
import { test } from "node:test"
import { eq } from "@openwork-ee/den-db/drizzle"
import { GatewayCredentialSetTable, GatewayProviderTable, SandboxOrganizationTable } from "@openwork-ee/den-db/schema"
import { createDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { extensionDigest, extensionRelease } from "@openwork/types/extensions"
import { bootDen, field, list, summary, text } from "./harness.js"
import { gatewayFixtureEnv, grantGatewayModels, stubPublicModelCatalog } from "./gateway-fixture.js"

test("an assigned customer OpenAI route works without operator files and fails closed on revocation", async t => {
  const modelId = "gpt-6.3-astra"
  t.after(stubPublicModelCatalog({ [modelId]: {
    id: modelId, name: "Fixture Astra", reasoning: true, tool_call: true, limit: { context: 100000, output: 1000 },
  } }))
  const den = await bootDen({ env: { ...gatewayFixtureEnv, DEN_DEPLOYMENT: "cloud", OPENWORK_DISABLE_PERSISTENT: "false" } })
  t.after(() => den.close())
  delete process.env.OPENWORK_PERSISTENT_ROUTES_FILE
  const { db } = await import("../../src/db.js")
  const { authorizePersistent } = await import("../../../gateway/src/persistent-authorization.js")
  const { client } = await import("../../../gateway/src/db.js")
  t.after(async () => { if ("end" in client) await client.end() })
  const { owner, orgId } = await den.createOrg(await den.signUp("Model Owner"), "Behavior lab")
  const assigned = await den.newMember(owner, orgId, "Assigned")
  const excluded = await den.newMember(owner, orgId, "Excluded")
  const admin = den.as(owner, orgId)
  const user = den.as(assigned, orgId)
  const aliases = await grantGatewayModels(den, owner, orgId, [assigned, excluded], [modelId])
  const inventory = await admin("GET", "/v1/inference-providers?scope=manageable")
  const provider = list(field(inventory.body, "inferenceProviders")).find(p => p.providerId === "openai")
  const grant = list(provider?.accessGrants).find(g => field(g.audience, "memberId") === assigned.memberId)
  const modelRoute = {
    gatewayProviderId: text(provider?.id, "provider"), modelGroupId: text(grant?.modelGroupId, "group"),
    credentialSetId: text(grant?.credentialSetId, "set"), modelId, endpoint: "https://api.openai.com/v1/responses",
  }
  const id = "astral"
  const release = extensionRelease.parse({
    id, name: "Long reasoning", version: "1.0.0", format: 1, permissions: [], requiredPermissions: [], modelRoute,
    behaviors: [{ id: "persistent", label: "Persistent", protocol: "openai.responses", capability: "persistent-reasoning",
      persistent: { deadline: "24h", clock: true, sleepUntilWake: true } }],
    behaviorPermissions: ["models.request.modify", "sessions.schedule"],
    variants: [{ id: "persistent", behavior: "openai.responses.persistent", model: modelId, deadline: "24h" }],
  })
  const approvedDigest = await extensionDigest(release)
  const audience = { mode: "members", members: [assigned.memberId] }
  const install = { organizationId: orgId, release, id, expectedRevision: 0, approvedDigest, audience }
  const base = "/v1/org/extensions"
  const catalog = base + "/behaviors"
  assert.equal((await den.setFeature(orgId, "openworkModules", true)).status, 200)
  const other = await den.createOrg(await den.signUp("Other Owner"), "Other team")
  assert.equal((await den.setFeature(other.orgId, "openworkModules", true)).status, 200)
  const foreign = await den.as(other.owner, other.orgId)("PUT", base, {
    ...install, organizationId: other.orgId, audience: { mode: "everyone" },
  })
  assert.equal(field(foreign.body, "error"), "invalid_model_route", summary(foreign))
  const providerId = normalizeDenTypeId("inferenceProvider", modelRoute.gatewayProviderId)
  const routeKey = eq(GatewayProviderTable.id, providerId)
  await db.update(GatewayProviderTable).set({ settings: { upstreamBaseUrl: "https://proxy.example/v1" } }).where(routeKey)
  const proxied = await admin("PUT", base, install)
  assert.equal(field(proxied.body, "error"), "invalid_model_route", summary(proxied))
  await db.update(GatewayProviderTable).set({ settings: {} }).where(routeKey)
  const applied = await admin("PUT", base, install)
  assert.equal(applied.status, 200, summary(applied))
  const plan = { id: "concise", label: "Concise", protocol: "openai.responses", maxOutputTokens: 1200 }
  const request = extensionRelease.parse({
    id: "review-tools", version: "1.0.0", name: "Review tools", format: 1,
    permissions: [], requiredPermissions: [], behaviorPermissions: ["models.request.modify"], behaviors: [plan],
  })
  const another = await admin("PUT", base, {
    ...install, release: request, id: request.id, approvedDigest: await extensionDigest(request),
  })
  assert.equal(another.status, 200, summary(another))
  const result = await user("GET", catalog)
  assert.equal(result.status, 200, summary(result))
  const [behavior] = list(field(result.body, "behaviors"))
  assert.deepEqual(behavior?.plan, plan, summary(result))
  assert.deepEqual(behavior?.gateways, [{ providerID: modelRoute.gatewayProviderId, modelID: aliases[modelId] }])
  assert.equal(field((await den.as(excluded, orgId)("GET", catalog)).body, "behaviors"), undefined)
  const approved = field(result.body, "persistent")
  assert.equal(field(approved, "gatewayOnly"), true, summary(result))
  assert.deepEqual(field(approved, "gateways"), [{ providerID: modelRoute.gatewayProviderId, modelID: aliases[modelId] }])
  assert.equal(field(approved, "modelRoute"), undefined)
  assert.equal(field((await admin("GET", catalog)).body, "persistent"), undefined)
  assert.equal(field((await den.as(excluded, orgId)("GET", catalog)).body, "persistent"), undefined)
  const pin = { id, revision: 1, digest: approvedDigest }
  const input = { ...modelRoute, organizationId: orgId, orgMembershipId: assigned.memberId, grantId: text(grant?.id, "grant"), pin }
  assert.equal(await authorizePersistent(input), true)
  for (const alternate of [
    { credentialSetId: createDenTypeId("gatewayCredentialSet") }, { gatewayProviderId: createDenTypeId("inferenceProvider") },
    { modelGroupId: createDenTypeId("gatewayModelGroup") }, { endpoint: "https://proxy.example/v1/responses" },
    { pin: { ...pin, revision: 2 } }, { orgMembershipId: excluded.memberId }, { organizationId: other.orgId },
  ]) assert.equal(await authorizePersistent({ ...input, ...alternate }), false)
  process.env.OPENWORK_DISABLE_PERSISTENT = "true"
  assert.equal(await authorizePersistent(input), false)
  const killed = await user("GET", catalog)
  assert.equal(field(killed.body, "persistent"), undefined)
  assert.deepEqual(list(field(killed.body, "behaviors"))[0]?.plan, plan)
  process.env.OPENWORK_DISABLE_PERSISTENT = "false"

  const sponsoredSetId = normalizeDenTypeId("gatewayCredentialSet", modelRoute.credentialSetId)
  const sandboxId = createDenTypeId("sandboxOrganization")
  await db.insert(SandboxOrganizationTable).values({
    id: sandboxId, organizationId: normalizeDenTypeId("organization", orgId), sponsoredSetId, memberLimit: 5,
    joinToken: "test-model-route", createdByUserId: normalizeDenTypeId("user", owner.userId), expiresAt: new Date(Date.now() + 60000),
  })
  assert.equal(await authorizePersistent(input), false)
  await db.delete(SandboxOrganizationTable).where(eq(SandboxOrganizationTable.id, sandboxId))
  assert.equal(await authorizePersistent(input), true)
  await db.update(GatewayCredentialSetTable).set({ status: "disabled" }).where(eq(GatewayCredentialSetTable.id, sponsoredSetId))
  assert.equal(await authorizePersistent(input), false)
  const assignment = base + "/" + id + "/audience"
  const edit = { organizationId: orgId, approvedDigest, expectedRevision: 1, expectedAudienceRevision: 1 }
  assert.equal((await admin("PUT", assignment, { ...edit, audience: { mode: "everyone" } })).status, 400)
  assert.equal((await admin("PUT", assignment, { ...edit, audience: { mode: "members", members: [] } })).status, 200)
  await db.update(GatewayCredentialSetTable).set({ status: "active" }).where(eq(GatewayCredentialSetTable.id, sponsoredSetId))
  assert.equal(await authorizePersistent(input), false)
})
