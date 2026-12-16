import assert from "node:assert/strict"
import { test } from "node:test"
import { register } from "./okta-callbacks.mjs"

const web = "https://work.example.test"
const tenant = "https://fixture.okta.com"
const sso = `0oa${"a".repeat(17)}`
const model = `0oa${"b".repeat(17)}`
const env = {
  DEN_WEB_URL: web, APPROVED_DEN_ORIGIN: web, DEN_API_URL: "https://api.work.example.test",
  OKTA_ORIGIN: tenant, OKTA_ORG_URL: tenant, SSO_CLIENT_ID: sso, MODEL_CLIENT_ID: model, DEN_ORG_SLUG: "default",
}

test("registers the discovered callback and the model callback once, preserving existing redirects", async () => {
  const apps = new Map([sso, model].map(id => [id, {
    id, status: "ACTIVE", credentials: { masked: true },
    settings: { oauthClient: { redirect_uris: ["https://previous.example.test/return"] } },
  }]))
  let writes = 0
  const callback = `${web}/api/auth/sso/callback/generated-id`
  const get = async (url, options) => {
    if (url.startsWith(`${web}/api/auth/sso-options?`)) return { providers: [{ providerId: "generated-id" }] }
    if (url === `${web}/api/auth/sign-in/sso`) return { url: `${tenant}/oauth2/v1/authorize?client_id=${sso}&redirect_uri=${callback}` }
    const app = apps.get(url.split("/").pop())
    if (options.method === "PUT") {
      const body = JSON.parse(options.body)
      assert.equal(body.credentials, undefined)
      app.settings = body.settings
      writes++
    }
    return structuredClone(app)
  }
  for (let i = 0; i < 2; i++) await register(env, get, async () => "fixture")
  assert.equal(writes, 2)
  for (const [id, app] of apps) assert.deepEqual(app.settings.oauthClient.redirect_uris, [
    "https://previous.example.test/return", id === sso ? callback : `${env.DEN_API_URL}/v1/inference-providers/oauth/callback`,
  ])
})

test("rejects a different tenant, deployment or ambiguous provider before accessing Okta", async () => {
  const noToken = () => assert.fail("unexpected Okta request")
  for (const change of [{ OKTA_ORIGIN: "https://other.okta.com" }, { DEN_WEB_URL: "https://other.example.test" }, {}]) {
    await assert.rejects(register({ ...env, ...change }, async () => ({ providers: [{}, {}] }), noToken),
      /tenant|origin|one enabled/)
  }
})

test("stops on a mismatched callback or a write that did not persist", async () => {
  let writes = 0
  let target = "https://other.example.test"
  const get = async (url, options) => {
    if (url.startsWith(`${web}/api/auth/sso-options?`)) return { providers: [{ providerId: "company" }] }
    if (url === `${web}/api/auth/sign-in/sso`) return {
      url: `${tenant}/oauth2/v1/authorize?client_id=${sso}&redirect_uri=${target}/api/auth/sso/callback/company`,
    }
    assert.ok(url.endsWith(`/${sso}`))
    if (options.method === "PUT") writes++
    return { id: sso, status: "ACTIVE", settings: { oauthClient: { redirect_uris: [] } } }
  }
  await assert.rejects(register(env, get, () => assert.fail("unexpected token request")), /callback mismatch/)
  target = web
  await assert.rejects(register(env, get, async () => "fixture"), /verification failed/)
  assert.equal(writes, 1)
})
