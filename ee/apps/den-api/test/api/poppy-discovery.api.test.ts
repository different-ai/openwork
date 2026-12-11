import assert from "node:assert/strict"
import { test } from "node:test"
import { bootDen, isRecord, strings } from "./harness.js"

const company = "company.example.com"
const web = "https://app.example.com"
const api = "https://api.example.com"
const documentPath = "/.well-known/poppy.json"
const resourcePath = "/.well-known/poppy/oauth-protected-resource"
const issuerPaths = ["/.well-known/oauth-authorization-server", "/.well-known/oauth-authorization-server/api/auth", "/api/auth/.well-known/oauth-authorization-server"]

test("public Poppy discovery follows the deployment rollout", async (t) => {
  const den = await bootDen({ env: {
    DEN_DEPLOYMENT: "cloud",
    BETTER_AUTH_URL: web,
    DEN_BASE_URL: web,
    DEN_API_PUBLIC_URL: api,
    DEN_POPPY_ORGANIZATION_DOMAIN: company,
    DEN_POPPY_ORGANIZATION_NAME: "Example Company",
    DEN_POPPY_ORGANIZATION_LOGO_URI: `https://${company}/mark.svg`,
  } })
  t.after(() => den.close())

  async function getJson(url: string) {
    const response = await den.request(null, "GET", url)
    assert.equal(response.status, 200, url)
    assert.match(response.headers.get("content-type") ?? "", /^application\/json\b/)
    assert.ok(isRecord(response.body))
    return response.body
  }
  async function assertNotPublished() {
    for (const path of [documentPath, resourcePath]) {
      const response = await den.request(null, "GET", api + path)
      assert.equal(response.status, 404)
      assert.deepEqual(response.body, { error: "not_found" })
    }
    for (const path of issuerPaths) assert.ok(!("protected_resources" in await getJson(web + path)))
  }

  await t.test("both documents and the issuer addition are absent by default", assertNotPublished)
  const before = await Promise.all(issuerPaths.map((path) => getJson(web + path)))
  assert.equal((await den.asPlatformAdmin("PUT", "/v1/admin/features/poppyDiscovery", { enabled: true })).status, 200)

  await t.test("the company and all three issuer aliases agree with public MCP discovery", async () => {
    const urls = await Promise.all(["mcp", "mcp/agent", "mcp/admin"].map(async (path) => (await getJson(`${api}/.well-known/oauth-protected-resource/${path}`)).resource))
    const doc = await getJson(api + documentPath)
    assert.deepEqual(doc, {
      protocol_version: "1.0",
      organization: { name: "Example Company", domain: company, logo_uri: `https://${company}/mark.svg` },
      auth: {
        scopes: {
          "mcp:read": "Find and read the skills, workflows, and connections your OpenWork organization gives you. Not enough on its own to use tools from connected services",
          "mcp:write": "Use tools from your connected services and run workflows, including actions that change something, such as sending a message. Needed for most tasks",
          offline_access: "Stay connected so you don't have to sign in again each time",
        },
        scope_hints: {
          "mcp:read": { changes: "none", personal_data: true },
          "mcp:write": { changes: "irreversible", personal_data: true },
        },
      },
      apis: [{ type: "mcp", url: `${api}/mcp/agent`, description: "Your OpenWork organization's skills, workflows, and connected services, such as Google Workspace, Microsoft 365, and MCP servers, through search_capabilities and execute_capability" }],
    })
    assert.deepEqual(await getJson(web + documentPath), doc)
    const protectedResource = await getJson(api + resourcePath)
    for (const [i, path] of issuerPaths.entries()) {
      const { protected_resources, ...unchanged } = await getJson(web + path)
      assert.deepEqual(unchanged, before[i])
      assert.ok(Array.isArray(protected_resources))
      assert.equal(protected_resources.length, new Set(protected_resources).size)
      assert.deepEqual(protected_resources, [`https://${company}`, ...new Set(urls)])
      assert.equal(unchanged.issuer, `${web}/api/auth`)
      assert.ok(unchanged.revocation_endpoint)
      assert.ok(strings(unchanged.grant_types_supported).includes("refresh_token"))
      for (const alg of ["ES256", "PS384"]) assert.ok(strings(unchanged.token_endpoint_auth_signing_alg_values_supported).includes(alg))
      assert.deepEqual(protectedResource, {
        resource: `https://${company}`,
        authorization_servers: [unchanged.issuer],
        scopes_supported: ["mcp:read", "mcp:write", "offline_access"],
        bearer_methods_supported: ["header"],
      })
    }
    assert.ok(!("protected_resources" in await getJson(`${web}/.well-known/openid-configuration`)))
  })

  await t.test("an enabled rollout publishes nothing without a company domain", async (t) => {
    const { env } = await import("../../src/env.js")
    const { domain } = env.poppy
    t.after(() => { env.poppy.domain = domain })
    env.poppy.domain = undefined
    await assertNotPublished()
  })

  await t.test("the deployment kill switch withdraws discovery", async () => {
    assert.equal((await den.asPlatformAdmin("PUT", "/v1/admin/features/poppyDiscovery", { killed: true })).status, 200)
    await assertNotPublished()
  })
})
