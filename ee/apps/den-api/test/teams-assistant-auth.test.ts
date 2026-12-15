import assert from "node:assert/strict"
import { test } from "node:test"
import { exportJWK, generateKeyPair, SignJWT, type JWTPayload } from "jose"
import { validTeamsServiceUrl, verifyTeamsRequest } from "../src/teams-assistant/auth.js"

const serviceUrl = "https://smba.trafficmanager.net/emea/"
const appId = "00000000-0000-4000-8000-000000000001"

test("allows only HTTPS service URLs on the public Bot Framework hosts", () => {
  for (const url of [serviceUrl, "https://smba.trafficmanager.net/teams", "https://API.botframework.com:443/teams/"]) {
    assert.equal(validTeamsServiceUrl(url), true, url)
  }
  for (const url of [
    "",
    "http://smba.trafficmanager.net/teams/",
    "https://elsewhere.trafficmanager.net/teams/",
    "https://smba.trafficmanager.net.example.test/teams/",
    "https://example.test/smba.trafficmanager.net/teams/",
    "https://directline.botframework.com/teams/",
    "https://smba.infra.gcc.teams.microsoft.com/teams/",
    "https://smba.trafficmanager.net:8443/teams/",
    "https://user:password@smba.trafficmanager.net/teams/",
    "https://@smba.trafficmanager.net/teams/",
    "https://smba.trafficmanager.net@127.0.0.1/teams/",
    "https://%73mba.trafficmanager.net/teams/",
    "https://smba.trafficmanager.net\\teams/",
    "https://smba.trafficmanager.net/teams/?query=1",
    "https://smba.trafficmanager.net/teams/#fragment",
    " https://smba.trafficmanager.net/teams/",
  ]) {
    assert.equal(validTeamsServiceUrl(url), false, url)
  }
})

test("verifies Microsoft Teams Connector JWTs against the fixed, cached key endpoint", async (t) => {
  const teams = await generateKeyPair("RS256", { extractable: true })
  const otherChannel = await generateKeyPair("RS256", { extractable: true })
  const unendorsed = await generateKeyPair("RS256", { extractable: true })
  const jwks = {
    keys: [
      { ...await exportJWK(teams.publicKey), kid: "teams", use: "sig", endorsements: ["msteams", "skype"] },
      { ...await exportJWK(otherChannel.publicKey), kid: "other", use: "sig", endorsements: ["directlinespeech"] },
      { ...await exportJWK(unendorsed.publicKey), kid: "unendorsed", use: "sig" },
    ],
  }
  let fetchCount = 0
  t.mock.method(globalThis, "fetch", async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    assert.equal(String(input), "https://login.botframework.com/v1/.well-known/keys")
    assert.equal(init?.redirect, "error")
    fetchCount += 1
    // Fail closed if Microsoft keys are unavailable, then recover on retry.
    return fetchCount === 1 ? new Response(null, { status: 503 }) : Response.json(jwks)
  })

  const now = Math.floor(Date.now() / 1000)
  const claims: JWTPayload = {
    aud: appId,
    iss: "https://api.botframework.com",
    nbf: now - 60,
    exp: now + 3600,
    serviceurl: serviceUrl,
  }
  const sign = (overrides: JWTPayload = {}, kid: string | null = "teams", key = teams.privateKey) =>
    new SignJWT({ ...claims, ...overrides })
      .setProtectedHeader({ alg: "RS256", ...(kid !== null ? { kid } : {}) })
      .sign(key)
  const valid = await sign()

  assert.equal(await verifyTeamsRequest(undefined, serviceUrl, appId), false)
  assert.equal(await verifyTeamsRequest(`Basic ${valid}`, serviceUrl, appId), false)
  assert.equal(await verifyTeamsRequest(`Bearer ${valid}\n`, serviceUrl, appId), false)
  assert.equal(await verifyTeamsRequest(`Bearer ${valid}`, serviceUrl, ""), false)
  assert.equal(await verifyTeamsRequest(`Bearer ${valid}`, "https://example.test/", appId), false)
  assert.equal(fetchCount, 0)

  assert.equal(await verifyTeamsRequest(`Bearer ${valid}`, serviceUrl, appId), false)
  assert.equal(await verifyTeamsRequest(`Bearer ${valid}`, serviceUrl, appId), true)
  assert.equal(await verifyTeamsRequest(`bearer ${valid}`, serviceUrl, appId), true)
  assert.equal(await verifyTeamsRequest(`Bearer ${valid}`, serviceUrl.slice(0, -1), appId), false)

  const invalid = {
    "wrong issuer": await sign({ iss: "https://login.microsoftonline.com/example/v2.0" }),
    "wrong audience": await sign({ aud: "someone-else" }),
    "non-scalar audience": await sign({ aud: [appId, "someone-else"] }),
    "missing expiration": await sign({ exp: undefined }),
    expired: await sign({ exp: now - 600 }),
    "not yet valid": await sign({ nbf: now + 600 }),
    "missing service URL claim": await sign({ serviceurl: undefined }),
    "wrong service URL": await sign({ serviceurl: "https://example.test/" }),
    "other channel's key": await sign({}, "other", otherChannel.privateKey),
    "key without endorsements": await sign({}, "unendorsed", unendorsed.privateKey),
    "wrong signature": await sign({}, "teams", otherChannel.privateKey),
    "unknown key ID": await sign({}, "unknown"),
    "missing key ID": await sign({}, null),
    "symmetric algorithm": await new SignJWT(claims)
      .setProtectedHeader({ alg: "HS256", kid: "teams" })
      .sign(new Uint8Array(32)),
  }
  for (const [reason, token] of Object.entries(invalid)) {
    assert.equal(await verifyTeamsRequest(`Bearer ${token}`, serviceUrl, appId), false, reason)
  }
  assert.equal(fetchCount, 2)
})
