import assert from "node:assert/strict"
import { after, test } from "node:test"
import { gatewayFixtureEnv } from "./gateway-fixture.js"
import { bootDen, field, summary, text } from "./harness.js"

const realFetch = globalThis.fetch
const model = "anthropic.claude-fixture"
let forwarded = false
globalThis.fetch = async (input, init) => {
  const url = input instanceof Request ? input.url : String(input)
  if (url.endsWith("/api/v1/provider-tests")) {
    forwarded = true
    return Response.json({ ok: true, model, status: 200, code: null, message: null })
  }
  if (url !== "https://models.openworklabs.com/api.json") return realFetch(input, init)
  return Response.json({ "amazon-bedrock": {
    id: "amazon-bedrock", name: "Bedrock", npm: "@ai-sdk/amazon-bedrock", env: ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY"],
    models: { [model]: { id: model, name: "Fixture model", limit: { context: 100000, output: 1000 } } },
  } })
}
const den = await bootDen({ env: { ...gatewayFixtureEnv, DEN_DEPLOYMENT: "self_hosted", DEN_FEATURE_BEDROCK_GUARDRAILS: "" } })
after(async () => { globalThis.fetch = realFetch; await den.close() })

const path = "/v1/inference-providers"
const settings = { region: "us-east-1", guardrailIdentifier: "fixture123", guardrailVersion: "DRAFT" }
const create = { name: "Bedrock fixture", providerId: "amazon-bedrock", modelIds: [], settings }

test("self-hosted guardrails are on by default and an explicit opt-out blocks policy changes and tests", async () => {
  const org = await den.createOrg(await den.signUp("Guardrail owner"), "Self-hosted guardrail workspace")
  const owner = den.as(org.owner, org.orgId)
  const context = await owner("GET", "/v1/org")
  assert.equal(context.status, 200, summary(context))
  assert.equal(field(context.body, "features", "bedrockGuardrails"), true)

  const created = await owner("POST", path, create)
  assert.equal(created.status, 201, summary(created))
  const providerPath = `${path}/${text(field(created.body, "inferenceProvider", "id"), "provider id")}`
  const input = { providerId: create.providerId, model, settings, credential: { kind: "aws_keys", secret: JSON.stringify({ accessKeyId: "fixture-access", secretAccessKey: "fixture-secret" }) } }
  const tested = await owner("POST", `${path}/test-connection`, input)
  assert.equal(tested.status, 200, summary(tested))
  assert.equal(forwarded, true)

  assert.equal((await den.setFeature(org.orgId, "bedrockGuardrails", false)).status, 200)
  assert.equal(field((await owner("GET", "/v1/org")).body, "features", "bedrockGuardrails"), false)
  const blocked = await owner("POST", path, create)
  assert.equal(blocked.status, 403, summary(blocked))
  assert.equal(field(blocked.body, "error"), "feature_disabled")
  forwarded = false
  const blockedTest = await owner("POST", `${path}/test-connection`, input)
  assert.equal(blockedTest.status, 403, summary(blockedTest))
  assert.equal(field(blockedTest.body, "error"), "feature_disabled")
  assert.equal(forwarded, false)

  const renamed = await owner("PATCH", providerPath, { name: "Renamed provider", settings: { region: settings.region } })
  assert.equal(renamed.status, 200, summary(renamed))
  assert.deepEqual(field(renamed.body, "inferenceProvider", "settings"), settings)
  const blockedClear = await owner("PATCH", providerPath, { settings: { guardrailIdentifier: "", guardrailVersion: "" } })
  assert.equal(blockedClear.status, 403, summary(blockedClear))
  assert.equal(field(blockedClear.body, "error"), "feature_disabled")
})
