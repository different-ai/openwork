import assert from "node:assert/strict";
import { test } from "node:test";
import type { DenOrgMember, DenOrgTeam } from "../../_lib/den-org";
import type { GatewayAccessProvider } from "./gateway-subject-access-data";
import { checkTeamRollout, forProvider } from "./team-rollout";

const timestamp = "2026-01-01T00:00:00.000Z";

type Audience = GatewayAccessProvider["accessGrants"][number]["audience"];

function member(id: string, name: string): DenOrgMember {
  const userId = `user-${id}`;
  return {
    id,
    userId,
    inviteId: null,
    role: "member",
    effectiveRole: "member",
    adminTeams: [],
    createdAt: timestamp,
    joinedAt: timestamp,
    isOwner: false,
    openworkWeb: false,
    user: { id: userId, name, email: `${id}@example.test`, image: null },
  };
}

function team(id: string, memberIds: string[]): DenOrgTeam {
  return {
    id,
    name: `Example ${id}`,
    createdAt: timestamp,
    updatedAt: timestamp,
    memberIds,
    managedByScim: false,
    grantsOrganizationAdmin: false,
  };
}

function provider(...audiences: Audience[]): GatewayAccessProvider {
  return {
    id: "provider-example",
    providerId: "openai",
    name: "Example provider",
    status: "active",
    modelIds: ["model-example"],
    credentialMode: "org",
    updatedAt: null,
    providerConfig: {},
    catalogWarning: null,
    settings: {},
    access: null,
    credentials: null,
    oauthClientId: null,
    hasOauthClientSecret: false,
    oauthCallbackUrl: null,
    authorizationRequests: [],
    litellm: null,
    truefoundry: null,
    custom: null,
    models: [{ id: "model-example", name: "Example model", config: {} }],
    credentialStatus: "ready",
    modelGroups: [{ id: "group-example", name: "Example group", description: null, status: "active", modelIds: ["model-example"] }],
    credentialSets: [{ id: "credential-example", name: "Example credential", credentialMode: "org", configured: true, credentialStatus: "ready", status: "active" }],
    accessGrants: audiences.map((audience, index) => ({
      id: `grant-${index}`,
      modelGroupId: "group-example",
      credentialSetId: "credential-example",
      audience,
    })),
  };
}

function memberStatuses(rows: ReturnType<typeof checkTeamRollout>) {
  return rows.map(({ memberId, status }) => [memberId, status]).sort(([left], [right]) => left.localeCompare(right));
}

test("direct grants assign only their recipients, and nonmembers are excluded", () => {
  const direct = member("member-direct", "Direct recipient");
  const unassigned = member("member-unassigned", "Unassigned member");
  const outside = member("member-outside", "Outside the team");
  const target = team("target", [direct.id, unassigned.id]);
  const rows = checkTeamRollout(target, [unassigned, outside, direct], [target], [provider(
    { type: "member", memberId: direct.id },
    { type: "member", memberId: outside.id },
  )]);

  assert.deepEqual(memberStatuses(rows), [[direct.id, "assigned"], [unassigned.id, "unassigned"]]);
  assert.equal(rows.find((row) => row.memberId === direct.id)?.name, direct.user.name);
});

test("a grant to the selected team assigns its joined members", () => {
  const first = member("member-first", "First member");
  const second = member("member-second", "Second member");
  const target = team("target", [first.id, second.id]);

  const rows = checkTeamRollout(target, [first, second], [target], [provider({ type: "team", teamId: target.id })]);

  assert.deepEqual(memberStatuses(rows), [[first.id, "assigned"], [second.id, "assigned"]]);
});

test("another team's grant assigns only members who also belong to that team", () => {
  const shared = member("member-shared", "Shared member");
  const targetOnly = member("member-target", "Target-only member");
  const otherOnly = member("member-other", "Other-team member");
  const target = team("target", [shared.id, targetOnly.id]);
  const other = team("other", [otherOnly.id, shared.id]);

  const rows = checkTeamRollout(target, [shared, targetOnly, otherOnly], [target, other], [provider({ type: "team", teamId: other.id })]);

  assert.deepEqual(memberStatuses(rows), [[shared.id, "assigned"], [targetOnly.id, "unassigned"]]);
});

test("Everyone assigns joined team members but an explicit pending invite stays invited", () => {
  const joined = member("member-joined", "Joined member");
  const pending = member("member-pending", "Invited member");
  const invited: DenOrgMember = {
    ...pending,
    userId: null,
    inviteId: "invite-example",
    joinedAt: null,
    user: { ...pending.user, id: pending.id },
  };
  const target = team("target", [joined.id, invited.id]);

  const rows = checkTeamRollout(target, [joined, invited], [target], [provider({ type: "organization" })]);

  assert.deepEqual(memberStatuses(rows), [[joined.id, "assigned"], [invited.id, "invited"]]);
});

test("a grant to one provider does not count toward another provider's rollout", () => {
  const joined = member("member-joined", "Joined member");
  const target = team("target", [joined.id, "missing"]);
  const first = provider({ type: "member", memberId: joined.id });
  const second = { ...provider(), id: "second", name: "Other provider" };
  const rows = checkTeamRollout(target, [joined], [target], [first, second]);
  assert.deepEqual(forProvider(rows, second.id).map((row) => row.status), ["unassigned", "unknown"]);
  assert.deepEqual(forProvider(rows, first.id).map((row) => row.status), ["assigned", "unknown"]);
  assert.equal(forProvider(rows, "")[0].status, "assigned");
});

test("overlapping grants and repeated member references produce one row per member", () => {
  const joined = member("member-joined", "Joined member");
  const target = team("target", [joined.id, joined.id]);
  const rows = checkTeamRollout(target, [joined], [target], [provider(
    { type: "organization" },
    { type: "team", teamId: target.id },
    { type: "member", memberId: joined.id },
  )]);

  assert.deepEqual(memberStatuses(rows), [[joined.id, "assigned"]]);
});
