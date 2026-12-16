import assert from "node:assert/strict"
import { test } from "node:test"
import { generateKeyPair, SignJWT } from "jose"
import { verifyBootstrapIdentity } from "../src/bootstrap-oidc.js"

test("bootstrap trusts only a fresh signed subject for this issuer and client", async () => {
  const pin = { issuer: "https://idp.example.test", clientId: "organization", subject: "pilot" }
  const email = "owner@example.test"
  const { publicKey, privateKey } = await generateKeyPair("RS256")
  const key = async () => publicKey
  const sign = (claims: Record<string, unknown>) => new SignJWT({
    sub: pin.subject, iss: pin.issuer, aud: pin.clientId, ...claims,
  }).setProtectedHeader({ alg: "RS256" }).setIssuedAt().setExpirationTime("2m").sign(privateKey)
  assert.equal(await verifyBootstrapIdentity(pin, await sign({}), email, key), true)
  assert.equal(await verifyBootstrapIdentity(pin, await sign({ email }), email, key), true)
  for (const claims of [{ sub: "another" }, { iss: "https://other.example.test" }, { aud: "model" }, { email: "other@example.test" }]) {
    assert.equal(await verifyBootstrapIdentity(pin, await sign(claims), email, key), false)
  }
  const other = await generateKeyPair("RS256")
  assert.equal(await verifyBootstrapIdentity(pin, await sign({}), email, async () => other.publicKey), false)
})
