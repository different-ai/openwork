import assert from "node:assert/strict"
import { after, test } from "node:test"
import { createGatewayModelAlias } from "@openwork-ee/gateway-catalog"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import type { PreferenceResolverDeps } from "../src/model-preferences/resolve.js"

process.env.DATABASE_URL = "mysql://unit@unit.invalid/desktop_model_preferences"
process.env.BETTER_AUTH_URL = "http://unit.invalid"
process.env.BETTER_AUTH_SECRET = "synthetic-desktop-model-preferences-test-secret"
process.env.DEN_DB_ENCRYPTION_KEY = "synthetic-desktop-model-preferences-test-encryption-key"
process.env.OPENWORK_DEV_MODE = "1"
process.env.GATEWAY_ENABLED = "true"
process.env.GATEWAY_PROXY_BASE_URL = "http://proxy.example.test"
process.env.GATEWAY_PUBLIC_BASE_URL = "https://gateway.example.test"

const { desktopConfigDefaultModel } = await import("../src/default-model.js")
const { resolveExperiencePreference } = await import("../src/model-preferences/resolve.js")
after(async () => {
  const { client, readClient } = await import("../src/db.js")
  if (readClient && "getConnection" in readClient) await readClient.end()
  if ("getConnection" in client) await client.end()
})

const actor = {
  organizationId: createDenTypeId("organization"),
  memberId: createDenTypeId("member"),
  userId: createDenTypeId("user"),
}
const team = { id: createDenTypeId("team"), name: "Example Team" }
const input = { ...actor, teams: [team], verifiedActiveMember: true }
const unavailable = { providerId: createDenTypeId("inferenceProvider"), modelId: "no-grant" }
const choice = { providerId: createDenTypeId("inferenceProvider"), modelId: "upstream-model" }
const alias = createGatewayModelAlias({
  modelGroupId: createDenTypeId("gatewayModelGroup"),
  credentialSetId: createDenTypeId("gatewayCredentialSet"),
  gatewayProviderModelId: createDenTypeId("inferenceProviderModel"),
})
const legacy = { providerID: "openwork", modelID: "legacy", source: "organization" as const }

function resolver(overrides: Partial<PreferenceResolverDeps> = {}): typeof resolveExperiencePreference {
  return (requestedActor, experience) => {
    assert.deepEqual(requestedActor, actor)
    assert.equal(experience, "desktop")
    return resolveExperiencePreference(requestedActor, experience, {
      preferencesEnabled: async () => true,
      readRules: async () => [{ experience: "desktop", teamId: team.id, models: [unavailable, choice] }],
      preferenceMember: async () => ({ ...actor, email: "member@example.test", teams: [team] }),
      preferenceCandidates: async (_member, _experience, models) => models.map((model) => model.providerId === unavailable.providerId
        ? { ...model, alias: null, reason: "no_grant" }
        : { ...model, alias }),
      preferenceSpend: async () => ({ state: "ok", buckets: [] }),
      markUsed: () => {},
      ...overrides,
    })
  }
}

test("desktop config uses the selected provider instance and member alias, not the upstream model ID", async () => {
  const read = async () => assert.fail("a selected preference must not read the old default")
  assert.deepEqual(await desktopConfigDefaultModel(input, read, resolver()), {
    providerID: choice.providerId, modelID: alias, source: "team", teamName: team.name,
  })
  assert.deepEqual(await desktopConfigDefaultModel(input, read, resolver({
    readRules: async () => [{ experience: "desktop", teamId: null, models: [choice] }],
  })), { providerID: choice.providerId, modelID: alias, source: "organization" })
})

test("desktop config preserves the legacy default with rollout off or no desktop preference", async () => {
  const read: NonNullable<Parameters<typeof desktopConfigDefaultModel>[1]> = async (args) => {
    assert.deepEqual(args, {
      organizationId: actor.organizationId, memberId: actor.memberId, teams: [team], verifiedActiveMember: true,
    })
    return legacy
  }
  assert.deepEqual(await desktopConfigDefaultModel(input, read, resolver({
    preferencesEnabled: async () => false,
    readRules: async () => assert.fail("the rollout is off"),
  })), legacy)
  assert.deepEqual(await desktopConfigDefaultModel(input, read, resolver({
    readRules: async () => [{ experience: "workbot", teamId: null, models: [choice] }],
  })), legacy)
})

test("desktop config never reads the old default on blocked or unverified preferences", async () => {
  let legacyReads = 0
  const read = async () => { legacyReads++; return legacy }
  for (const state of ["blocked", "unverified"] as const) {
    assert.equal(await desktopConfigDefaultModel(input, read, resolver({
      preferenceSpend: async () => ({ state, buckets: [] }),
    })), null)
  }
  assert.equal(legacyReads, 0)
})
