import { afterEach, expect, mock, spyOn, test } from "bun:test"
import { createDenClient, getOrganizationFeatureContext } from "../src/app/lib/den"

const orgId = "org_01j00000000000000000000000"
const settings = { baseUrl: "https://den.example.test", apiBaseUrl: "https://api.example.test", activeOrgId: orgId, authToken: "test-session" }
const client = createDenClient({ ...settings, token: settings.authToken })
const context = {
  view: "settings",
  organization: { id: orgId, name: "Sample", slug: "sample" },
  currentMember: { id: "member", role: "admin", userId: "user", isOwner: false, permissions: ["organization.update"] },
  features: { organizationSetting: true },
  deploymentCapabilities: { deployment: "cloud" },
  capabilities: { openworkWeb: false },
}

afterEach(() => mock.restore())

test("concurrent features, deployment, Web eligibility and settings share one scoped context read", async () => {
  const transport = spyOn(globalThis, "fetch").mockImplementation(async () => Response.json(context))
  const [features, deployment, eligibility, snapshot] = await Promise.all([
    client.getOrgFeatures(orgId),
    createDenClient({ ...settings, token: settings.authToken }).getOrgDeployment(orgId),
    client.getOpenWorkWebAccess(orgId),
    client.readOrganization({ organizationId: orgId, representation: "settings" }),
  ])
  expect(transport).toHaveBeenCalledTimes(1)
  expect(transport.mock.calls[0]?.[0]).toBe(settings.apiBaseUrl + "/v1/org?view=settings")
  expect(features).toEqual(context.features)
  expect(deployment).toBe("cloud")
  expect(eligibility.hasAccess).toBe(false)
  expect(getOrganizationFeatureContext(features, settings)).toEqual(snapshot)
  expect(getOrganizationFeatureContext(features, { ...settings, authToken: "new-session" })).toBeNull()
  expect(getOrganizationFeatureContext(features, { ...settings, apiBaseUrl: "https://other.example.test" })).toBeNull()
})

test("legacy full data is projected for feature reads without retaining the directory", async () => {
  const legacy = { ...context, view: undefined, members: [{ id: "other" }], teams: [], invitations: [], organization: { ...context.organization, owner: {} } }
  spyOn(globalThis, "fetch").mockImplementation(async () => Response.json(legacy))
  const features = await client.getOrgFeatures(orgId)
  const projected = getOrganizationFeatureContext(features, settings)
  expect(projected?.organization.id).toBe(orgId)
  expect(projected?.organization).not.toHaveProperty("owner")
  expect(projected).not.toHaveProperty("members")
  expect(projected).not.toHaveProperty("invitations")
  expect(projected).not.toHaveProperty("teams")
  expect((await client.readOrganization({ organizationId: orgId, representation: "full" })).members).toEqual(legacy.members)
})

test("malformed or mismatched identities fail closed and denial never downgrades to unscoped reads", async () => {
  const transport = spyOn(globalThis, "fetch").mockImplementation(async () => Response.json(context))
  await expect(client.readOrganization({ organizationId: "org_bad", representation: "settings" })).rejects.toThrow()
  expect(transport).not.toHaveBeenCalled()
  await expect(client.readOrganization({ organizationId: orgId.replace(/0$/, "1"), representation: "settings" })).rejects.toThrow()
  transport.mockImplementation(async () => Response.json({ error: "forbidden" }, { status: 403 }))
  await expect(client.readOrganization({ organizationId: orgId, representation: "settings" })).rejects.toMatchObject({ status: 403 })
  expect(transport).toHaveBeenCalledTimes(2)
})

test("scoped transport binds credentials, handles binary and empty bodies and rejects switching", async () => {
  const transport = spyOn(globalThis, "fetch").mockImplementation(async () => new Response(null, { status: 204 }))
  const body = new FormData()
  body.append("logo", new Blob(["bytes"]))
  const upload = await client.requestOrganization(orgId, "/v1/org/brand-assets", { method: "POST", body })
  expect(upload.status).toBe(204)
  const init = transport.mock.calls[0]?.[1]
  const headers = new Headers(init?.headers)
  expect(init?.body).toBe(body)
  expect(init?.cache).toBe("no-store")
  expect(init?.redirect).toBe("error")
  expect(headers.get("authorization")).toBe("Bearer test-session")
  expect(headers.get("x-openwork-org-id")).toBe(orgId)
  expect(headers.get("x-openwork-legacy-org-id")).toBe(orgId)
  for (const path of ["/v1/me/active-organization", "/v1/admin/features", "https://other.example.test", "/v1/org/../admin", "/v1/org/%2e%2e/admin", "/v1/orgs", "/v1/org"]) {
    await expect(client.requestOrganization(orgId, path, { method: "POST" })).rejects.toThrow()
  }
  await expect(client.requestOrganization(orgId, "/v1/org", { headers: { "X-OpenWork-Org-Id": "other" } })).rejects.toThrow()
  expect(transport).toHaveBeenCalledTimes(1)
})

test("Billing summaries opt out of portal creation and strip both legacy URLs", async () => {
  const transport = spyOn(globalThis, "fetch").mockImplementation(async () =>
    Response.json({ billing: { stripe: { portalUrl: "sensitive", web: { portalUrl: "sensitive" } }, seats: 5 } }))
  const result = await client.requestOrganization(orgId, "/v1/billing")
  expect(transport.mock.calls[0]?.[0]).toBe(settings.apiBaseUrl + "/v1/billing?includePortalUrl=false")
  expect(await result.json()).toEqual({ billing: { stripe: { portalUrl: null, web: { portalUrl: null } }, seats: 5 } })
})
