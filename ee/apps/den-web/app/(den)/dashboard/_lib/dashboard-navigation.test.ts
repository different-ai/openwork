import assert from "node:assert/strict";
import { test } from "node:test";
import {
  getApiKeysRoute,
  getAuthSecurityRoute,
  getBillingRoute,
  getConfigRoute,
  getDiagnosticsRoute,
  getMarketplacesRoute,
  getOrgAccessFlags,
  getOrgSettingsRoute,
  getPermissionsRoute,
  getToolTesterRoute,
} from "../../_lib/den-org";
import { paletteFilter } from "./palette-filter";
import { flattenNavigationForSearch, buildDashboardNavSections, type BuildDashboardNavSectionsInput } from "./dashboard-navigation";

const orgSlug = "example";
const input: BuildDashboardNavSectionsInput = {
  orgSlug,
  // Can see Roles through Settings but not through the Members area.
  access: getOrgAccessFlags("member", false, [
    "billing.view", "permissions.view", "sso.view", "api_keys.view",
    "organization.update", "connections.manage", "connections.view",
  ]),
  capabilities: { auditLogs: false, installLinks: false, mcpConnections: true, appMcpServers: false, workflows: false, openworkWeb: false, cloud: true, workbot: false },
  orgMode: "multi_org",
  runtimeConfigLoaded: true,
};

const general = { href: getOrgSettingsRoute(orgSlug), label: "General" };
const diagnostics = { href: getDiagnosticsRoute(orgSlug), label: "Diagnostics" };
const billing = { href: getBillingRoute(orgSlug), label: "Billing" };
const apiKeys = { href: getApiKeysRoute(orgSlug), label: "API Keys" };
const roles = { href: getPermissionsRoute(orgSlug), label: "Roles" };
const authSecurity = { href: getAuthSecurityRoute(orgSlug), label: "Auth & Security" };
const advanced = { href: getMarketplacesRoute(orgSlug), label: "Advanced" };
const config = { href: getConfigRoute(orgSlug), label: "Config" };
const toolTester = { href: getToolTesterRoute(orgSlug), label: "Tool Tester" };

function settingsGroup(overrides: Partial<BuildDashboardNavSectionsInput> = {}) {
  return buildDashboardNavSections({ ...input, ...overrides })
    .find(({ label }) => label === "Organization")?.items.find(({ label }) => label === "Settings");
}

test("the flag reorders the existing Settings links", () => {
  const settings = settingsGroup({ orgSettingsNavigation: true });
  assert.equal(settings?.href, general.href);
  assert.deepEqual(settings?.children, [general, billing, roles, authSecurity, apiKeys, config, toolTester, diagnostics, advanced]);
});

test("Control map follows General only when enabled and permitted in either layout", () => {
  for (const orgSettingsNavigation of [false, true]) {
    const options = { orgSettingsNavigation, capabilitiesView: true };
    assert.deepEqual(settingsGroup(options)?.children?.slice(0, 2).map(item => item.label), ["General", "Control map"]);
    const access = getOrgAccessFlags("member", false, ["api_keys.view"]);
    assert.equal(settingsGroup({ ...options, access })?.children?.some(item => item.label === "Control map"), false);
  }
});

test("Settings keeps the legacy order when the flag is omitted or off", () => {
  const legacy = [general, diagnostics, billing, apiKeys, roles, authSecurity, advanced, config, toolTester];
  assert.deepEqual(settingsGroup()?.children, legacy);
  assert.deepEqual(settingsGroup({ orgSettingsNavigation: false })?.children, legacy);
});

test("Settings reordering preserves permission and capability filtering", () => {
  const overrides = {
    access: getOrgAccessFlags("member", false, ["permissions.view", "teams.view", "scim.view", "api_keys.view", "connections.manage"]),
    capabilities: { ...input.capabilities, mcpConnections: false },
  };
  // The Members area already provides Roles, and Tool Tester requires the MCP capability.
  assert.deepEqual(settingsGroup(overrides)?.children, [general, apiKeys, authSecurity, advanced]);
  assert.deepEqual(settingsGroup({ ...overrides, orgSettingsNavigation: true })?.children, [general, authSecurity, apiKeys, advanced]);
  assert.equal(settingsGroup({ access: getOrgAccessFlags("member", false, []), orgSettingsNavigation: true }), undefined);
});

test("seat assignment finds Members only when available", () => {
  const matches = (access: typeof input.access) => flattenNavigationForSearch(buildDashboardNavSections({ ...input, access }))
    .filter(item => paletteFilter(item.label, "seat assignment", item.keywords) > 0)
    .map(item => item.href);
  assert.ok(matches(getOrgAccessFlags("owner", true)).includes("/dashboard/members"));
  assert.ok(!matches(getOrgAccessFlags("member", false, [])).includes("/dashboard/members"));
});
