import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import { after, test } from "node:test"
import { bootDen, field, list, startFakeHttpServer, summary, text } from "./harness.js"
import { gatewayFixtureEnv, stubPublicModelCatalog } from "./gateway-fixture.js"

const restore = stubPublicModelCatalog()
const SECRET_NAME = "OPENWORK_IMPORT_OIDC_CLIENT_SECRET"
const firstSecret = randomBytes(24).toString("hex")
const rotatedSecret = randomBytes(24).toString("hex")
const CLIENT = "0oa-fixture-client"

const idp = await startFakeHttpServer(async (request, _body, response) => {
  const path = (request.url ?? "/").split("?")[0]
  response.setHeader("content-type", "application/json")
  if (path === "/oauth2/default/.well-known/openid-configuration") {
    response.end(JSON.stringify({ issuer: ISSUER, authorization_endpoint: `${ISSUER}/v1/authorize`, token_endpoint: `${ISSUER}/v1/token`, jwks_uri: `${ISSUER}/v1/keys`, response_types_supported: ["code"], code_challenge_methods_supported: ["S256"] }))
    return
  }
  response.statusCode = 404
  response.end(JSON.stringify({ error: "not_found" }))
})
const ISSUER = `${idp.url}/oauth2/default`

const den = await bootDen({ env: {
  ...gatewayFixtureEnv, DEN_DEPLOYMENT: "self_hosted", DEN_ORG_MODE: "multi_org",
  GATEWAY_EGRESS_ALLOWED_ORIGINS: idp.url, DEN_FEATURE_SSO_MODEL_SIGN_IN: "true",
  DEN_CONFIG_BLOB_SECRET_ENV_ALLOWLIST: SECRET_NAME, [SECRET_NAME]: firstSecret,
} })
after(async () => { restore(); await den.close(); await idp.close() })
const { runConfigBlobWorkerOnce } = await import("../../src/config-blobs/worker.js")
const { db } = await import("../../src/db.js")
const { GatewayCredentialSetTable } = await import("@openwork-ee/den-db/schema")
const owner = await den.signUp("Provider Owner")

const tenant = "11111111-2222-4333-8444-555555555555"
const client = "66666666-7777-4888-8999-aaaaaaaaaaaa"

function provider(mode: "entra" | "oidc", scope: string, tenantId: string) {
  return {
    name: `LiteLLM ${mode}`,
    spec: {
      providerId: "litellm",
      status: "active",
      settings: { upstreamBaseUrl: "https://litellm.example.test/v1" },
      litellm: mode === "entra" ? { mode: "member", keySource: mode, issueStrategy: null, mirrorFallback: null, entraScope: scope } : { mode: "member", keySource: mode, issueStrategy: null, mirrorFallback: null, oidcIssuer: ISSUER, oidcScope: scope },
      modelIds: [],
      pinnedModelIds: [],
      models: [{ id: "model-1", modelId: "gpt-fixture", name: "gpt-fixture" }],
      modelGroups: [{ id: "group-1", name: "All LiteLLM models", description: "Every model on this provider's list.", status: "active", models: ["gpt-fixture"] }],
      credentialSets: [{
        id: "set-1", name: mode === "entra" ? "Microsoft sign-in" : "Company sign-in", credentialMode: "member", status: "active", credentialKind: null,
        oauthClientId: mode === "entra" ? client : CLIENT, oauthClientSecret: { $secret: "ai-gateway.providers/company-litellm/sign-in", env: SECRET_NAME }, oauthTenantId: mode === "entra" ? tenantId : null, awsSso: null,
      }],
      access: [{ id: "grant-1", modelGroup: "group-1", credentialSet: "set-1", audience: "organization" }],
    },
  }
}

async function apply(api: ReturnType<typeof den.as>, item: ReturnType<typeof provider>) {
  const blob = { format: "openwork.config-blob", formatVersion: 1, scope: ["ai-gateway.providers"], areas: {
    "ai-gateway": { providers: { specVersion: 1, items: [item] } },
  } }
  const root = "/v1/config-blobs/change-requests"
  const submitted = await api("POST", root, { blob, mode: "merge" })
  assert.ok(submitted.status < 300, summary(submitted))
  const path = `${root}/${text(field(submitted.body, "changeRequest", "id"), "request")}`
  await runConfigBlobWorkerOnce()
  const plan = await api("GET", `${path}/plan`)
  const queued = await api("POST", `${path}/apply`, { planHash: field(plan.body, "plan", "planHash") })
  assert.ok(queued.status < 300, summary(queued))
  await runConfigBlobWorkerOnce()
  const result = await api("GET", path)
  assert.equal(field(result.body, "changeRequest", "status"), "applied", JSON.stringify(field(result.body, "changeRequest", "errors")))
}

for (const mode of ["entra", "oidc"] as const) {
  test(`imports and updates LiteLLM ${mode} scope and client secret without exporting the secret`, async () => {
    const org = await den.createOrg(owner, `Provider ${mode}`)
    const api = den.as(owner, org.orgId)
    for (const rotated of [false, true]) {
      const scope = (mode === "entra" ? `api://${client}/` : "") + (rotated ? "second" : "first")
      const tenantId = rotated ? tenant.replace("1111", "aaaa") : tenant
      const item = provider(mode, scope, tenantId)
      process.env[SECRET_NAME] = rotated ? rotatedSecret : firstSecret
      await apply(api, item)
      const exported = await api("GET", "/v1/config-blobs/export?areas=ai-gateway.providers")
      const saved = list(field(exported.body, "areas", "ai-gateway", "providers", "items")).find(row => row.name === item.name)
      assert.equal(field(saved, "spec", "litellm", mode === "entra" ? "entraScope" : "oidcScope"), scope)
      const sets = await db.select().from(GatewayCredentialSetTable)
      const set = sets.find(row => row.oauth_client_id === item.spec.credentialSets[0].oauthClientId)
      assert.equal(set?.oauth_tenant_id, mode === "entra" ? tenantId : null)
      assert.ok(set?.oauth_client_secret === process.env[SECRET_NAME])
      assert.ok(!exported.text.includes(firstSecret) && !exported.text.includes(rotatedSecret))
    }
  })
}
