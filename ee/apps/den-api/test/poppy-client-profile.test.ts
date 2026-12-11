import assert from "node:assert/strict"
import { test } from "node:test"
import { isPoppyAssertionValid, JWT_BEARER_ASSERTION_TYPE } from "../src/poppy/client-assertion.js"
import { isPoppyClientMetadataValid } from "../src/poppy/client-metadata.js"

const issuer = "https://issuer.example/api/auth"
const clientId = "https://agent.example:9443/client.json"
const metadata = {
  clientId, name: "Example Agent", tokenEndpointAuthMethod: "private_key_jwt", jwksUri: "https://AGENT.example:9443/keys",
  redirectUris: ["https://agent.example:9443/callback", "http://127.0.0.1:4317/reply", "http://[::1]/reply"],
} as const
const client = { ...metadata, redirectUris: [...metadata.redirectUris] }

test("client metadata accepts same-host HTTPS, literal loopback callbacks and a separate HTTPS logo host", () => {
  assert.ok(isPoppyClientMetadataValid(clientId, client))
  assert.ok(isPoppyClientMetadataValid(clientId, { ...client, icon: "https://images.example/icon" }))
})

test("client identity requires a name, asymmetric authentication and only remote keys", () => {
  for (const changes of [{ clientId: clientId.toUpperCase() }, { name: "" }, { name: "  " }, { name: undefined }, { jwks: "{}" }, { jwksUri: undefined }, { tokenEndpointAuthMethod: "none" }, { tokenEndpointAuthMethod: undefined }] as const) {
    assert.equal(isPoppyClientMetadataValid(clientId, { ...client, ...changes }), false)
  }
  for (const uri of ["https://agent.example/keys", "http://agent.example:9443/keys", "https://other.example:9443/keys", "https://user@agent.example:9443/keys", "https://agent.example:9443/keys#", "/keys"]) {
    assert.equal(isPoppyClientMetadataValid(clientId, { ...client, jwksUri: uri }), false, uri)
  }
  assert.equal(isPoppyClientMetadataValid(clientId, { ...client, icon: "http://images.example/icon" }), false)
})

test("every registered callback must qualify, with the HTTPS port bound to the client host", () => {
  assert.equal(isPoppyClientMetadataValid(clientId, { ...client, redirectUris: [] }), false)
  for (const uri of ["https://agent.example/reply", "https://other.example:9443/reply", "http://agent.example:9443/reply", "https://u@agent.example:9443/reply", "https://agent.example:9443/reply#", "net.example.app:/reply", "http://localhost/reply", "http://127.1/reply", "http://[0:0:0:0:0:0:0:1]/reply", "http://127.0.0.1/reply#", "http://u@[::1]/reply"]) {
    assert.equal(isPoppyClientMetadataValid(clientId, { ...client, redirectUris: [...client.redirectUris, uri] }), false, uri)
  }
})

const claims = { iss: clientId, sub: clientId, aud: issuer, iat: 1, exp: 301, jti: "test-assertion" }

test("issuer-only assertions allow the complete five-minute lifetime", () => {
  assert.ok(isPoppyAssertionValid(claims, JWT_BEARER_ASSERTION_TYPE, clientId, issuer))
})

test("assertion claims require a single exact audience, matching identity, bounded numeric interval and nonempty jti", () => {
  for (const fields of [{ aud: [issuer] }, { aud: `${issuer}/oauth2/token` }, { aud: issuer.toUpperCase() }, { iss: undefined }, { sub: undefined }, { sub: issuer }, { iat: undefined }, { iat: "1" }, { exp: "300" }, { exp: 1 }, { exp: 0 }, { exp: 302 }, { jti: "" }, { jti: 123 }]) {
    assert.equal(isPoppyAssertionValid({ ...claims, ...fields }, JWT_BEARER_ASSERTION_TYPE, clientId, issuer), false)
  }
  assert.equal(isPoppyAssertionValid(claims, "other", clientId, issuer), false)
})
