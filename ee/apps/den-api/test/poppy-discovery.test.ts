import assert from "node:assert/strict"
import { test } from "node:test"
import { buildPoppyDocument, buildPoppyProtectedResourceMetadata, withPoppyProtectedResources, type PoppyConfig } from "../src/poppy/discovery.js"
import { poppyDomainSchema, poppyDomainSetting, poppyLogoUriSchema, poppyLogoUriSetting, poppyNameSetting } from "../src/poppy/organization.js"

const config: PoppyConfig = {
  name: "Example",
  domain: "company.example.com:8443",
  issuer: "https://app.example.com/api/auth",
  mcpResources: { mcp: "https://api.example.com/mcp", agent: "https://api.example.com/mcp/agent", admin: "https://api.example.com/mcp" },
}

test("the document omits an unconfigured logo and lists just the public agent API", () => {
  const doc = buildPoppyDocument(config)
  assert.deepEqual(doc.organization, { name: "Example", domain: "company.example.com:8443" })
  assert.deepEqual(doc.apis.map(({ url }) => url), [config.mcpResources.agent])
  assert.deepEqual(Object.keys(doc).sort(), ["apis", "auth", "organization", "protocol_version"])
})

test("the company resource has no path and names the configured issuer", () => {
  assert.deepEqual(buildPoppyProtectedResourceMetadata(config), {
    resource: "https://company.example.com:8443",
    authorization_servers: [config.issuer],
    scopes_supported: ["mcp:read", "mcp:write", "offline_access"],
    bearer_methods_supported: ["header"],
  })
})

test("adding public resources does not mutate the issuer's original metadata", () => {
  const metadata = Object.freeze({ issuer: config.issuer })
  assert.equal(withPoppyProtectedResources(metadata, null), metadata)
  assert.deepEqual(withPoppyProtectedResources(metadata, config), {
    ...metadata,
    protected_resources: ["https://company.example.com:8443", config.mcpResources.mcp, config.mcpResources.agent],
  })
})

test("a distinct admin resource is included after the other MCP resources", () => {
  const mcpResources = { ...config.mcpResources, admin: "https://api.example.com/mcp/admin" }
  assert.deepEqual(withPoppyProtectedResources({}, { ...config, mcpResources }), {
    protected_resources: ["https://company.example.com:8443", mcpResources.mcp, mcpResources.agent, mcpResources.admin],
  })
})

test("the domain must be a bare lowercase hostname with an optional port", () => {
  for (const value of ["example.com", "company.example.com:8443"]) assert.equal(poppyDomainSchema.parse(value), value)
  for (const value of ["", "Example.com", "https://example.com", "example.com/", "example.com/poppy", "example.com?x", "example.com#x", "name@example.com", "example..com", "example.com:65536"]) {
    assert.equal(poppyDomainSchema.safeParse(value).success, false, value)
  }
})

test("the logo must be a public HTTPS URL", () => {
  const value = "https://assets.example.com/mark.svg?v=2"
  assert.equal(poppyLogoUriSchema.parse(value), value)
  for (const invalid of ["", "/mark.svg", "http://example.com/mark.svg", "https:mark.svg", "https:///mark.svg", "https://name@example.com/mark.svg"]) {
    assert.equal(poppyLogoUriSchema.safeParse(invalid).success, false, invalid)
  }
})

test("a blank setting counts as unset, and an invalid one is still refused", () => {
  for (const blank of [undefined, "", "  "]) {
    assert.equal(poppyDomainSetting.parse(blank), undefined)
    assert.equal(poppyLogoUriSetting.parse(blank), undefined)
    assert.equal(poppyNameSetting.parse(blank), "OpenWork")
  }
  assert.equal(poppyNameSetting.parse(" Example "), "Example")
  assert.equal(poppyDomainSetting.safeParse("https://example.com").success, false)
  assert.equal(poppyLogoUriSetting.safeParse("http://example.com/mark.svg").success, false)
})

test("admitted Personal Agent client IDs are exact HTTPS metadata document URLs, and none by default", async () => {
  const { poppyClientIdsSetting } = await import("../src/poppy/client-ids.js")
  assert.deepEqual(poppyClientIdsSetting.parse(undefined), [])
  assert.deepEqual(poppyClientIdsSetting.parse("  "), [])
  assert.deepEqual(
    poppyClientIdsSetting.parse("https://agent.example/agent.json, https://other.example/poppy/agent.json"),
    ["https://agent.example/agent.json", "https://other.example/poppy/agent.json"],
  )
  for (const invalid of ["http://agent.example/agent.json", "https://agent.example", "https://agent.example/agent.json#key", "https://user@agent.example/agent.json", "https://AGENT.example/agent.json", "agent.example/agent.json"]) {
    assert.equal(poppyClientIdsSetting.safeParse(invalid).success, false, invalid)
  }
})
