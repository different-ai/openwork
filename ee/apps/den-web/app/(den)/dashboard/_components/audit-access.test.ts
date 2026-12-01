import assert from "node:assert/strict";
import { test } from "node:test";
import { mapFeatures } from "@openwork/features";
import { parseDeploymentCapabilities } from "@openwork/types/den/deployment-capabilities";
import type { PermissionKey } from "@openwork/types/den/permissions";
import type { DenOrgContext } from "../../_lib/den-org";
import { AuditReadError, isAuditAccessError } from "./audit-logs-data";
import { getAuditAccess } from "./audit-logs-screen";

function makeOrgContext(overrides: {
  auditCapability?: boolean;
  auditEntitlement?: boolean;
  isOwner?: boolean;
  permissions?: PermissionKey[];
} = {}): DenOrgContext {
  return {
    organization: {
      id: "org_1",
      name: "Acme",
      slug: "acme",
      logo: null,
      allowedEmailDomains: [],
      metadata: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      owner: null,
    },
    currentMember: {
      id: "om_1",
      userId: "usr_1",
      role: overrides.isOwner === false ? "member" : "owner",
      directRole: overrides.isOwner === false ? "member" : "owner",
      adminTeams: [],
      createdAt: "2026-01-01T00:00:00.000Z",
      isOwner: overrides.isOwner ?? true,
      permissions: overrides.permissions ?? (overrides.isOwner === false ? [] : ["audit.view", "audit.manage"]),
    },
    currentMemberTeams: [],
    members: [],
    invitations: [],
    teams: [],
    canManageDeploymentServices: false,
    deploymentCapabilities: parseDeploymentCapabilities(undefined),
    entitlements: {
      sso: false,
      desktopPolicies: false,
      orgControls: false,
      analytics: false,
      auditLogs: overrides.auditEntitlement ?? false,
      scim: false,
    },
    features: mapFeatures(() => false),
    capabilities: {
      auditLogs: overrides.auditCapability ?? true,
      installLinks: true,
      mcpConnections: true,
      appMcpServers: false,
      workflows: true,
      openworkWeb: false,
      cloud: false,
      workbot: false,
    },
    authMethods: { sso: false, scim: false },
  };
}

test("getAuditAccess returns enterprise_required for admins on non-enterprise plans", () => {
  const result = getAuditAccess({
    orgId: "org_1",
    orgContext: makeOrgContext({ auditCapability: true, auditEntitlement: false, isOwner: true }),
    orgBusy: false,
    orgError: null,
    mutationBusy: null,
  });
  assert.equal(result, "enterprise_required");
});

test("getAuditAccess returns allowed for admins on enterprise plans", () => {
  const result = getAuditAccess({
    orgId: "org_1",
    orgContext: makeOrgContext({ auditCapability: true, auditEntitlement: true, isOwner: true }),
    orgBusy: false,
    orgError: null,
    mutationBusy: null,
  });
  assert.equal(result, "allowed");
});

test("getAuditAccess returns locked for members without audit.view even on enterprise plans", () => {
  const result = getAuditAccess({
    orgId: "org_1",
    orgContext: makeOrgContext({ auditCapability: true, auditEntitlement: true, isOwner: false, permissions: [] }),
    orgBusy: false,
    orgError: null,
    mutationBusy: null,
  });
  assert.equal(result, "locked");
});

test("isAuditAccessError treats 402 enterprise_plan_required as an access error", () => {
  assert.equal(isAuditAccessError(new AuditReadError(402, "enterprise_plan_required")), true);
  assert.equal(isAuditAccessError(new AuditReadError(500, "audit_unavailable")), false);
});
