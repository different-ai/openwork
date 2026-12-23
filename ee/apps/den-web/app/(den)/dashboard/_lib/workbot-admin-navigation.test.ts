import assert from "node:assert/strict";
import { test } from "node:test";
import { MessageCircle, Settings } from "lucide-react";
import { getAiGatewayRoute, getOrgAccessFlags, getWorkbotSettingsRoute } from "../../_lib/den-org";
import {
  buildDashboardNavSections,
  flattenNavigationForSearch,
  type BuildDashboardNavSectionsInput,
} from "./dashboard-navigation";

const orgSlug = "example";
const settingsHref = getWorkbotSettingsRoute(orgSlug);
const input: BuildDashboardNavSectionsInput = {
  orgSlug,
  organizationId: "org_example",
  access: getOrgAccessFlags("owner", true),
  capabilities: {
    auditLogs: false,
    installLinks: false,
    mcpConnections: true,
    workflows: false,
    openworkWeb: false,
    cloud: true,
    workbot: true,
  },
  orgMode: "multi_org",
  runtimeConfigLoaded: true,
};

function navigation(overrides: Partial<BuildDashboardNavSectionsInput> = {}) {
  const sections = buildDashboardNavSections({ ...input, ...overrides });
  const items = (label: string) => sections.find((section) => section.label === label)?.items ?? [];
  const search = flattenNavigationForSearch(sections);
  return {
    work: items("Work").filter((item) => item.label === "Workbot"),
    manage: items("Manage"),
    settings: sections.flatMap((section) => section.items).filter((item) => item.href === settingsHref),
    settingsSearch: search.filter((item) => item.href === settingsHref),
  };
}

for (const workbotSettingsInTeams of [false, true]) {
  test(`the admin pane adds one Workbot settings destination beside AI Gateway (Teams editor ${workbotSettingsInTeams ? "on" : "off"})`, () => {
    const nav = navigation({ workbotAdminPane: true, workbotSettingsInTeams });
    const aiGatewayIndex = nav.manage.findIndex((item) => item.href === getAiGatewayRoute(orgSlug));
    assert.notEqual(aiGatewayIndex, -1);
    assert.equal(nav.settings.length, 1);
    const [settings] = nav.settings;
    assert.equal(nav.manage[aiGatewayIndex + 1], settings);
    assert.equal(settings?.label, "Workbot settings");
    assert.equal(settings?.icon, Settings);
    assert.deepEqual(nav.work.map((item) => item.href), ["/workbot?organizationId=org_example"]);

    assert.equal(nav.settingsSearch.length, 1);
    const [searchEntry] = nav.settingsSearch;
    assert.equal(searchEntry?.label, "Workbot settings");
    assert.equal(searchEntry?.section, "Manage");
    assert.ok(searchEntry?.keywords.includes("default model"));
  });
}

test("with the admin pane off or unset, the Manage link keeps its legacy Teams-dependent behavior", () => {
  for (const workbotAdminPane of [undefined, false]) {
    const legacy = navigation({ workbotAdminPane });
    assert.deepEqual(legacy.settings.map(({ label, icon }) => ({ label, icon })), [{ label: "Workbot", icon: MessageCircle }]);
    assert.deepEqual(legacy.settingsSearch.map((item) => item.label), ["Workbot"]);

    const inTeams = navigation({ workbotAdminPane, workbotSettingsInTeams: true });
    assert.deepEqual(inTeams.settings, []);
    assert.deepEqual(inTeams.settingsSearch, []);
    assert.deepEqual(inTeams.work, legacy.work);
  }
});

test("the admin pane preserves the inference permission gate independently of Teams access", () => {
  for (const permission of ["inference.view", "inference.manage"] as const) {
    const access = getOrgAccessFlags("member", false, [permission]);
    const nav = navigation({ access, workbotAdminPane: true });
    assert.equal(nav.settings.length, 1, permission);
    assert.equal(nav.settingsSearch.length, 1, permission);
  }

  for (const permissions of [[], ["teams.view"]] as const) {
    const access = getOrgAccessFlags("member", false, permissions);
    const nav = navigation({ access, workbotAdminPane: true });
    assert.deepEqual(nav.settings, []);
    assert.deepEqual(nav.settingsSearch, []);
    assert.equal(nav.work.length, 1);
  }
});

test("admins can reach Workbot settings even when Workbot is off", () => {
  const nav = navigation({
    workbotAdminPane: true,
    workbotSettingsInTeams: true,
    workbotEntry: { kind: "off", teamsHref: null },
  });
  assert.equal(nav.settings.length, 1);
  assert.equal(nav.settingsSearch.length, 1);
  assert.deepEqual(nav.work, []);
});
