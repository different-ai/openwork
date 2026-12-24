import assert from "node:assert/strict";
import { test } from "node:test";
import { getOrgAccessFlags, getSecretsRoute } from "../../_lib/den-org";
import { canOpenAdminRoute } from "./admin-route-access";
import { buildDashboardNavSections, type BuildDashboardNavSectionsInput } from "./dashboard-navigation";

const input: BuildDashboardNavSectionsInput = {
  orgSlug: "acme",
  access: getOrgAccessFlags("admin", false),
  capabilities: {
    auditLogs: false,
    installLinks: false,
    mcpConnections: true,
    appMcpServers: false,
    workflows: false,
    openworkWeb: false,
    cloud: true,
    workbot: false,
  },
  orgMode: "multi_org",
  runtimeConfigLoaded: true,
};

test("Secrets sits under Organization beside Teams and Settings when orgSecrets is on", () => {
  const sectionsOn = buildDashboardNavSections({ ...input, orgSecrets: true });
  const manageItems = sectionsOn.find((section) => section.label === "Manage")?.items ?? [];
  const orgItems = sectionsOn.find((section) => section.label === "Organization")?.items ?? [];

  assert.equal(
    manageItems.some((item) => item.label === "Secrets"),
    false,
    "Secrets is never placed under Manage",
  );
  const rolesIdx = orgItems.findIndex((item) => item.label === "Roles");
  const secretsIdx = orgItems.findIndex((item) => item.label === "Secrets");
  assert.notEqual(secretsIdx, -1);
  assert.ok(secretsIdx > rolesIdx);
  assert.equal(orgItems[secretsIdx]?.href, getSecretsRoute("acme"));

  const sectionsOff = buildDashboardNavSections({ ...input, orgSecrets: false });
  const orgItemsOff = sectionsOff.find((section) => section.label === "Organization")?.items ?? [];
  assert.equal(orgItemsOff.some((item) => item.label === "Secrets"), false);
});

test("Secrets requires connections.view permission", () => {
  const memberAccess = getOrgAccessFlags("member", false, []);
  assert.equal(canOpenAdminRoute(getSecretsRoute(), memberAccess), false);
  const sections = buildDashboardNavSections({ ...input, access: memberAccess, orgSecrets: true });
  const orgItems = sections.find((section) => section.label === "Organization")?.items ?? [];
  assert.equal(orgItems.some((item) => item.label === "Secrets"), false);
});
