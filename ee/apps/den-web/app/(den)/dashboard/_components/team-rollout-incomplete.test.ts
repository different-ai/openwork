import assert from "node:assert/strict";
import { test } from "node:test";
import type { DenOrgMember, DenOrgTeam } from "../../_lib/den-org";
import type { GatewayAccessProvider } from "./gateway-subject-access-data";
import { checkTeamRollout } from "./team-rollout";

const member: DenOrgMember = {
  id: "member", userId: "user", inviteId: null, role: "member", effectiveRole: "member",
  adminTeams: [], createdAt: null, joinedAt: "2026-01-01T00:00:00Z", isOwner: false,
  openworkWeb: false, user: { id: "user", name: "Example", email: "example@example.invalid", image: null },
};

const team: DenOrgTeam = {
  id: "team", name: "Team", createdAt: null, updatedAt: null, memberIds: [member.id],
  managedByScim: false, grantsOrganizationAdmin: false,
};

function provider(): GatewayAccessProvider {
  return {
    id: "provider", providerId: "openai", name: "Provider", status: "active", modelIds: ["model"],
    credentialMode: "org", updatedAt: null, providerConfig: {}, catalogWarning: null,
    settings: {}, access: null, credentials: null, oauthClientId: null,
    hasOauthClientSecret: false, oauthCallbackUrl: null, authorizationRequests: [],
    litellm: null, truefoundry: null, custom: null, credentialStatus: "ready",
    models: [{ id: "model", name: "Model", config: {} }],
    modelGroups: [{ id: "group", name: "Group", description: null, status: "active", modelIds: ["model"] }],
    credentialSets: [{ id: "set", name: "Set", credentialMode: "org", configured: true, credentialStatus: "ready", status: "active" }],
    accessGrants: [{ id: "grant", modelGroupId: "group", credentialSetId: "set", audience: { type: "organization" } }],
  };
}

test("Keeps a missing roster row unknown even with an Everyone grant", () => {
  const target = { ...team, memberIds: [member.id, "missing"] };
  const rows = checkTeamRollout(target, [member], [target], [provider()]);
  assert.equal(rows.length, 2);
  assert.equal(rows.find((row) => row.memberId === member.id)?.status, "assigned");
  assert.equal(rows.find((row) => row.memberId === "missing")?.status, "unknown");
});

test("A null join date without an invitation leaves the member unknown", () => {
  const rows = checkTeamRollout(team, [{ ...member, joinedAt: null }], [team], [provider()]);
  assert.deepEqual(rows.map(({ memberId, status }) => [memberId, status]), [[member.id, "unknown"]]);
});

test("a malformed join timestamp never counts as joined", () => {
  const rows = checkTeamRollout(team, [{ ...member, joinedAt: "not a date" }], [team], [provider()]);
  assert.equal(rows[0].status, "unknown");
});

test("An empty team roster stays empty even with an Everyone grant", () => {
  const empty = { ...team, memberIds: [] };
  assert.deepEqual(checkTeamRollout(empty, [member], [empty], [provider()]), []);
});

test("An empty organization roster does not confirm an assignment for a listed team member", () => {
  const rows = checkTeamRollout(team, [], [team], [provider()]);
  assert.deepEqual(rows.map(({ memberId, status }) => [memberId, status]), [[member.id, "unknown"]]);
});

const unusableGrants: Record<string, (p: GatewayAccessProvider) => void> = {
  "a dangling credential set": (p) => { p.credentialSets[0].id = "other-set"; },
  "a dangling model group": (p) => { p.modelGroups[0].id = "other-group"; },
  "a disabled provider": (p) => { p.status = "disabled"; },
  "a disabled credential set": (p) => { p.credentialSets[0].status = "disabled"; },
  "a disabled model group": (p) => { p.modelGroups[0].status = "disabled"; },
  "an empty model group": (p) => { p.modelGroups[0].modelIds = []; },
};

for (const [label, change] of Object.entries(unusableGrants)) {
  test(`A grant with ${label} does not count as assigned`, () => {
    const p = provider();
    change(p);
    const rows = checkTeamRollout(team, [member], [team], [p]);
    assert.deepEqual(rows.map((row) => row.memberId), [member.id]);
    assert.ok(rows.every((row) => row.status === "unassigned" || row.status === "unknown"));
  });
}

test("Rollout rows omit provider settings and credential details", () => {
  const p = provider();
  const endpoint = "https://private.example.invalid";
  const subject = "private-subject-marker";
  p.providerConfig = { baseUrl: endpoint };
  p.credentials = [{
    credentialSetId: "set", subject, orgMembershipId: member.id, memberName: member.user.name,
    memberEmail: member.user.email, kind: "api_key", status: "active", expiresAt: null,
  }];
  const rows = checkTeamRollout(team, [member], [team], [p]);
  assert.deepEqual(rows.map(({ memberId, name, status }) => [memberId, name, status]), [[member.id, member.user.name, "assigned"]]);
  const output = JSON.stringify(rows);
  for (const detail of [endpoint, subject, member.user.email]) {
    assert.ok(!output.includes(detail));
  }
});
