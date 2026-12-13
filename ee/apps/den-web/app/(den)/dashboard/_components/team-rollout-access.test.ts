import assert from "node:assert/strict";
import { test } from "node:test";
import { PERMISSION_KEYS, type PermissionKey } from "@openwork/types/den/permissions";
import { parseOrgContextPayload, type DenOrgContext } from "../../_lib/den-org";
import { rolloutAccess } from "./team-rollout-access";

function orgContext({
  teamRolloutReadiness = true,
  aiGateway = true,
  isOwner = false,
  permissions = ["teams.view", "gateway_providers.view"],
}: {
  teamRolloutReadiness?: boolean;
  aiGateway?: boolean;
  isOwner?: boolean;
  permissions?: readonly PermissionKey[];
} = {}): DenOrgContext {
  const context = parseOrgContextPayload({
    organization: { id: "org-example", name: "Example workspace", slug: "example-workspace" },
    currentMember: { id: "member-example", userId: "user-example", role: isOwner ? "admin" : "member", isOwner, permissions },
    features: { teamRolloutReadiness },
    deploymentCapabilities: { version: 1, aiGateway },
  });
  assert.ok(context);
  return context;
}

test("rollout access is hidden without an organization context", () => {
  assert.equal(rolloutAccess(null), "hidden");
});

test("rollout access is hidden when the team rollout readiness flag is off", () => {
  assert.equal(rolloutAccess(orgContext({ teamRolloutReadiness: false })), "hidden");
});

test("rollout access is hidden when the deployment has no AI Gateway", () => {
  assert.equal(rolloutAccess(orgContext({ aiGateway: false })), "hidden");
});

test("rollout access is locked without teams.view", () => {
  assert.equal(rolloutAccess(orgContext({ permissions: ["gateway_providers.view"] })), "locked");
});

test("rollout access is locked without gateway_providers.view", () => {
  assert.equal(rolloutAccess(orgContext({ permissions: ["teams.view"] })), "locked");
});

test("rollout access is allowed for an owner with the real permission set", () => {
  assert.equal(rolloutAccess(orgContext({ isOwner: true, permissions: PERMISSION_KEYS })), "allowed");
});

test("rollout access is allowed for a non-owner with both view permissions", () => {
  assert.equal(rolloutAccess(orgContext()), "allowed");
});
