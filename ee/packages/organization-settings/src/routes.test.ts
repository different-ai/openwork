import assert from "node:assert/strict"
import { readdirSync } from "node:fs"
import test from "node:test"
import { readComputerFilters, writeComputerFilters } from "../../../apps/den-web/app/(den)/dashboard/_features/computers/computers-format"
import { readInventoryFilters, writeInventoryFilters } from "../../../apps/den-web/app/(den)/dashboard/_features/computers/inventory-format"
import { organizationAccess } from "./access"
import { pagePatterns } from "./pages"
import { aliases, canonical, destination, hosted, matchPath, privateFields } from "./routes"

function fixture(permissions: string[], enabled = true, navigation = false) {
  return organizationAccess({
    organization: { id: "org_test", name: "Example Studio", slug: "studio" },
    currentMember: { id: "member", userId: "account", role: "member", isOwner: false, permissions },
    capabilities: { auditLogs: true, mcpConnections: true },
    features: { organizationSetting: enabled, orgSettingsNavigation: navigation },
  })
}

const base = "https://den.example.test/dashboard/"

test("Den admin routes have an explicit interactive, alias or hosted destination", () => {
  const dir = new URL("../../../apps/den-web/app/(den)/dashboard/", import.meta.url)
  const routes = readdirSync(dir, { recursive: true, encoding: "utf-8" })
    .map(name => name.replaceAll("\\", "/"))
    .filter(name => /^(\(admin\)|audit-logs|auth-security|cloud-coding|scim|sso)\/(.*\/)?page\.tsx$/.test(name))
    .map(name => name.replace(/^\(admin\)\//, "").replace(/\/page\.tsx$/, ""))
  assert.equal(pagePatterns.length, 70)
  assert.equal(aliases.size, 16)
  assert.equal(hosted.size, 5)
  assert.deepEqual([...pagePatterns, ...aliases.keys(), ...hosted].sort(), routes.sort())
})

for (const pattern of pagePatterns) {
  test("Match " + pattern, () => {
    const url = new URL(pattern.replace(/\[\w+\]/g, "example_1"), base)
    assert.equal(destination(url)?.page, pattern)
    assert.equal(matchPath(url.pathname.slice(11) + "/unknown/invalid/route", pagePatterns), null)
  })
}

for (const [pattern, target] of aliases) {
  test("Replace " + pattern + " with " + target, () => {
    const access = fixture(["organization.update"])
    assert.ok(access)
    const before = new URL(pattern.replace(/\[\w+\]/g, "example_1") + "?state=hidden&token=hidden", base)
    const after = canonical(before, access.context)
    assert.equal(after, "/dashboard/" + target.replace("[scopeId]", "example_1"))
    assert.ok(after && destination(new URL(after, base)))
  })
}

test("Members and connector aliases preserve only validated inputs", () => {
  const access = fixture(["organization.update"])
  assert.ok(access)
  const route = (href: string) => canonical(new URL(href, base), access.context)
  assert.equal(route("members?tab=roles&editTeam=team_1"), "/dashboard/members/teams?editTeam=team_1")
  assert.equal(route("mcp-connections?quickAdd=mail"), "/dashboard/mcp-connections/new/mail")
  assert.equal(route("sso?tab=scim&setup=1&state=hidden"), "/dashboard/auth-security?tab=sso&setup=1")
  assert.equal(route("billing?returnTo=https://example.test&session_id=hidden"), "/dashboard/billing")
  assert.equal(route("permissions/a%2Fb"), null)
  assert.equal(route("onboarding"), null)
  assert.equal(route("billing/stripe/checking?session_id=hidden"), null)
})

for (const navigation of [false, true]) {
  test("Host rollout is independent of Den navigation " + navigation, () => {
    assert.equal(fixture(["organization.update"], false, navigation), null)
    assert.equal(fixture([], true, navigation), null)
    const access = fixture(["billing.view"], true, navigation)
    assert.ok(access)
    assert.equal(access.allowed("/dashboard/billing"), true)
    assert.equal(access.allowed("/dashboard/agents"), false)
    assert.equal(access.allowed("/dashboard/audit-logs"), false)
    assert.equal(access.allowed("/dashboard/permissions"), false)
    const pages = access.sections.flatMap(section => section.items.flatMap(row => row.children ?? [row]))
    assert.ok(pages.some(item => item.label === "Billing"))
    assert.ok(pages.every(item => !/switch|create organization|join/i.test(item.label)))
  })
}

test("Mismatched organization hints never silently retarget a link", () => {
  const access = fixture(["organization.update"])
  assert.ok(access)
  for (const hint of ["organizationId", "orgId", "org"]) {
    assert.equal(canonical(new URL("members?" + hint + "=another", base), access.context), null)
    assert.equal(canonical(new URL("members?" + hint + "=org_test", base), access.context), "/dashboard/members")
  }
})

test("Connector resumes without publishing its private fields", () => {
  const access = fixture(["organization.update"])
  assert.ok(access)
  assert.equal(canonical(new URL("mcp-connections/new/custom?connection=abc&url=https://local.invalid&name=My+tool", base), access.context),
    "/dashboard/mcp-connections/new/custom?connection=abc")
  assert.equal(canonical(new URL("plugins?name=private&teamId=t1", base), access.context), "/dashboard/plugins?teamId=t1")
})

test("organization mode is independent of the member's Web seat", () => {
  const raw = {
    organization: { id: "org_test", name: "Example Studio", slug: "studio" },
    currentMember: { id: "member", userId: "account", role: "member", isOwner: false, permissions: ["organization.update"] },
    features: { organizationSetting: true },
  }
  assert.equal(organizationAccess({ ...raw, orgMode: "multi_org", capabilities: { cloud: false } })?.orgMode, "multi_org")
  assert.equal(organizationAccess({ ...raw, orgMode: "single_org", capabilities: { cloud: true } })?.orgMode, "single_org")
  const gateway = organizationAccess({ ...raw, publicApiUrl: "https://api.example.test" })
  assert.equal(gateway?.publicApiUrl, "https://api.example.test")
  assert.equal(organizationAccess(raw)?.publicApiUrl, undefined)
  const deploymentCapabilities = { version: 1, aiGateway: true, deployment: "cloud" }
  assert.equal(organizationAccess({ ...raw, deploymentCapabilities })?.orgMode, "multi_org")
  assert.equal(organizationAccess({ ...raw, capabilities: { cloud: true } })?.orgMode, "single_org")
})

test("an older response cannot grant missing permissions or paid controls", () => {
  const access = fixture(["organization.update"])
  assert.ok(access)
  assert.equal(organizationAccess({ ...access.context, currentMember: { ...access.context.currentMember, permissions: null } }), null)
  assert.equal(access.context.capabilities.workflows, false)
  assert.equal(access.context.entitlements.sso, false)
  assert.equal(access.context.entitlements.orgControls, false)
  assert.equal(access.context.entitlements.desktopPolicies, false)
  const licensed = organizationAccess({ ...access.context, entitlements: { sso: true, scim: true, orgControls: "yes" } })
  assert.equal(licensed?.context.entitlements.sso, true)
  assert.equal(licensed?.context.entitlements.scim, true)
  assert.equal(licensed?.context.entitlements.orgControls, false)
  assert.equal(licensed?.context.entitlements.analytics, false)
})

test("Library analytics links preserve drilldowns only within analytics", () => {
  const access = fixture(["organization.update"])
  assert.ok(access)
  const route = (href: string) => canonical(new URL(href, base), access.context)
  assert.equal(route("analytics/library?view=skills&item=cob_1&days=7"), "/dashboard/analytics/library?view=skills&item=cob_1&days=7")
  assert.equal(route("analytics/library?member=om_1&view=connectors"), "/dashboard/analytics/library?member=om_1&view=connectors")
  assert.equal(route("analytics/library?item=cob_1&item=cob_2&member=https://example.test"), "/dashboard/analytics/library")
  assert.equal(route("plugins?item=cob_1&member=om_1"), "/dashboard/plugins")
})

test("Both Computers views retain their filters without putting search text in history", () => {
  const access = fixture(["organization.update"])
  assert.ok(access)
  const search = "Design team"
  const restore = (query: string, expected: string) => {
    const url = new URL("computers?" + query, base)
    const path = canonical(url, access.context)
    assert.equal(path, "/dashboard/computers?" + expected)
    const params = new URL(path, base).searchParams
    for (const [key, value] of Object.entries(privateFields(url))) params.set(key, value)
    return params
  }
  const devices = readComputerFilters(new URLSearchParams("availability=online&instancePage=2&device=dev_1&stale=include"))
  devices.search = search
  const deviceQuery = restore(writeComputerFilters(devices), "availability=online&instancePage=2&device=dev_1&stale=include")
  assert.deepEqual(readComputerFilters(deviceQuery), devices)
  const inventory = readInventoryFilters(new URLSearchParams("tab=attention&older=include&page=2&computer=desktop:dev_1"))
  inventory.search = search
  const inventoryQuery = restore(writeInventoryFilters(new URLSearchParams(), inventory).toString(), "tab=attention&older=include&page=2&computer=desktop%3Adev_1")
  assert.deepEqual(readInventoryFilters(inventoryQuery), inventory)
  assert.equal(canonical(new URL("plugins?device=dev_1&availability=online", base), access.context), "/dashboard/plugins")
  assert.deepEqual(privateFields(new URL("plugins?search=private", base)), {})
})

test("Billing preserves the originating administration page for plan upgrades", () => {
  const access = fixture(["organization.update"])
  assert.ok(access)
  const billing = (returnTo: string) => {
    const url = new URL("billing?plan=enterprise", base)
    url.searchParams.set("returnTo", returnTo)
    return canonical(url, access.context)
  }
  for (const page of ["members", "billing", "ai-gateway", "auth-security", "sso", "scim", "org-settings", "brand-appearance", "analytics", "analytics/workflow-runs", "audit-logs", "desktop-policies", "desktop-policies/new", "desktop-policies/pol_1"]) {
    const path = "/dashboard/" + page
    assert.equal(billing(path), "/dashboard/billing?plan=enterprise&returnTo=" + encodeURIComponent(path))
  }
  for (const path of ["//example.test/dashboard/members", "/dashboard/billing?session_id=value", "/dashboard/desktop-policies/..", "/dashboard/onboarding", "/dashboard/desktop-policies/pol_1#section", "/dashboard/analytics?orgId=other"]) {
    assert.equal(billing(path), "/dashboard/billing?plan=enterprise")
  }
})
