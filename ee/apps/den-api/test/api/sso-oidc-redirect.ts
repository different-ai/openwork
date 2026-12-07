import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { test } from "node:test"
import { bootDen, field, summary, text } from "./harness.js"

export function testOidcRedirect(deployment: "single-origin" | "split-origin") {
  test(`the displayed OIDC redirect matches Better Auth on a ${deployment} deployment`, async (t) => {
    const web = "https://web.example.test"
    const api = deployment === "single-origin" ? web : "https://api.example.test"
    const den = await bootDen({ env: { BETTER_AUTH_URL: web, DEN_BASE_URL: web, DEN_API_PUBLIC_URL: api } })
    t.after(() => den.close())
    const { env } = await import("../../src/env.js")
    assert.equal(env.betterAuthUrl, web)
    assert.equal(env.apiPublicUrl, api)

    const { owner, orgId } = await den.createOrg(await den.signUp("Example Owner"), "Example Workspace")
    const request = den.as(owner, orgId)
    const saved = await request("POST", "/v1/sso/oidc", {
      issuer: "https://idp.example.test",
      domain: "example.test",
      clientId: "example-client",
      clientSecret: randomUUID(),
      skipDiscovery: true,
      authorizationEndpoint: "https://idp.example.test/authorize",
      tokenEndpoint: "https://idp.example.test/token",
      jwksEndpoint: "https://idp.example.test/jwks",
    })
    assert.equal(saved.status, 201, summary(saved))

    const { setSsoDomainTxtLookupForTest } = await import("../../src/sso-domain-verification.js")
    const dnsName = field(saved.body, "connection", "domainVerificationDnsName")
    const dnsValue = text(field(saved.body, "domainVerificationToken"), "DNS verification value")
    setSsoDomainTxtLookupForTest(async (name) => name === dnsName ? [[dnsValue]] : [])
    t.after(() => setSsoDomainTxtLookupForTest(null))
    const verified = await request("POST", "/v1/sso/verify-domain", {})
    assert.equal(verified.status, 204, summary(verified))

    const loaded = await request("GET", "/v1/sso")
    assert.equal(loaded.status, 200, summary(loaded))
    const providerId = text(field(loaded.body, "connection", "providerId"), "provider ID")
    const displayed = field(loaded.body, "connection", "redirectUrl")

    const intent = await request("POST", "/v1/sso/test", {})
    assert.equal(intent.status, 201, summary(intent))
    const intentId = text(field(intent.body, "intentId"), "test intent ID")
    const started = await request("POST", `/v1/sso/test/${encodeURIComponent(intentId)}/start`, {})
    assert.equal(started.status, 200, summary(started))
    const emitted = new URL(text(field(started.body, "url"), "authorization URL")).searchParams.get("redirect_uri")
    assert.equal(emitted, `${web}/api/auth/sso/callback/${encodeURIComponent(providerId)}`)
    assert.equal(text(displayed, "redirect URL"), emitted)
    assert.equal(text(field(saved.body, "connection", "redirectUrl"), "saved redirect URL"), emitted)

    if (deployment === "split-origin") {
      const saml = await request("POST", "/v1/sso/connections/saml", {
        issuer: "https://saml.example.test", domain: "saml.example.test",
        entryPoint: "https://saml.example.test/sso", cert: "idp-test-signing-certificate",
      })
      assert.equal(saml.status, 201, summary(saml))
      const acs = text(field(saml.body, "connection", "acsUrl"), "SAML ACS URL")
      const metadata = new URL(text(field(saml.body, "connection", "metadataUrl"), "SAML metadata URL"))
      const samlId = text(field(saml.body, "connection", "providerId"), "SAML provider id")
      assert.equal(acs, `${web}/api/auth/sso/saml2/sp/acs/${encodeURIComponent(samlId)}`)
      assert.equal(metadata.origin, web)
      const descriptor = await den.request(null, "GET", metadata.href)
      assert.equal(descriptor.status, 200, summary(descriptor))
      assert.ok([...descriptor.text.matchAll(/<(?:[\w-]+:)?AssertionConsumerService\b[^>]*\sLocation="([^"]+)"/g)].some(match => match[1] === acs), "SP metadata must advertise the displayed ACS URL")
    }
  })
}
