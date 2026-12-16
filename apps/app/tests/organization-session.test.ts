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

test("public version checks omit credentials, scoped files and confirmed removal keep the required method", async () => {
  const transport = spyOn(globalThis, "fetch").mockImplementation(async () => new Response("sample"))
  await client.requestOrganization(orgId, "/health")
  expect(new Headers(transport.mock.calls[0]?.[1]?.headers).has("Authorization")).toBe(false)
  await client.requestOrganization(orgId, "/v1/me/library")
  expect(new Headers(transport.mock.calls[1]?.[1]?.headers).get("x-openwork-org-id")).toBe(orgId)
  const path = "/v1/config-blobs/export?areas=skills%2Cautomations"
  const file = await client.requestOrganization(orgId, path, { headers: { Accept: "application/zip, application/json" } })
  expect(transport.mock.calls[2]?.[0]).toBe(settings.apiBaseUrl + path)
  expect(new Headers(transport.mock.calls[2]?.[1]?.headers).get("Accept")).toBe("application/zip, application/json")
  expect(await file.text()).toBe("sample")
  await client.requestOrganization(orgId, "/v1/org", { method: "DELETE" })
  expect(transport.mock.calls[3]?.[1]?.method).toBe("DELETE")
  await expect(client.requestOrganization(orgId, "/health", { method: "POST" })).rejects.toThrow()
  await expect(client.requestOrganization(orgId, "/v1/me/library", { method: "DELETE" })).rejects.toThrow()
})

test("agent permission requests include every capability and preserve audit correlation", async () => {
  const transport = spyOn(globalThis, "fetch").mockImplementation(async () => new Response(null, { status: 204 }))
  await client.requestOrganization(orgId, "/v1/agent-permissions/everyone", {
    method: "PUT", headers: { "X-OpenWork-Audit-Correlation": "request", "Authorization": "unchecked" }, body: "{}",
  })
  const headers = new Headers(transport.mock.calls[0]?.[1]?.headers)
  expect(headers.get("authorization")).toBe("Bearer test-session")
  expect(headers.get("x-openwork-audit-correlation")).toBe("request")
  for (const name of ["Browser-Upload-Permissions", "File-Send-Permissions", "Sandbox-Only", "Sandbox-Modes",
    "Mcp-Skill-Permissions", "Private-Value-Permissions", "Private-Value-Layers"]) {
    expect(headers.get("X-OpenWork-" + name)).toBe("1")
  }
})

test("a concurrent full directory cannot replace the settings mode", async () => {
  spyOn(globalThis, "fetch").mockImplementation(async url => Response.json(String(url).includes("view=settings")
    ? { ...context, orgMode: "multi_org" }
    : { ...context, view: undefined, members: [], invitations: [], teams: [] }))
  const [directory, access] = await Promise.all([
    client.readOrganization({ organizationId: orgId, representation: "full" }),
    client.readOrganization({ organizationId: orgId, representation: "settings" }),
  ])
  expect(directory.members).toEqual([])
  expect(access.orgMode).toBe("multi_org")
  expect(access.members).toBeUndefined()
})

test("the organization transport reports a typed deadline for tool writes", async () => {
  const fetch = spyOn(globalThis, "fetch").mockImplementation(() => new Promise<Response>(() => {}))
  await expect(client.requestOrganization(orgId, "/v1/mcp-connections/test/tools/call", { method: "POST" }, 10))
    .rejects.toMatchObject({ name: "TimeoutError" })
  expect(fetch).toHaveBeenCalledTimes(1)
})
