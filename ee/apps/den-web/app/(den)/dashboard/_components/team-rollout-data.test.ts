import assert from "node:assert/strict";
import { test } from "node:test";
import { loadTeamRollout, parseRolloutContext } from "./team-rollout-data";

const orgId = "org-example";
const memberId = "member-example";
const userId = "user-example";
const member = {
  id: memberId,
  userId,
  inviteId: null,
  role: "member",
  effectiveRole: "member",
  adminTeams: [],
  createdAt: null,
  joinedAt: "2026-01-01T12:00:00.000Z",
  isOwner: false,
  openworkWeb: true,
  user: { id: userId, email: "member@example.test", name: "Example member", image: null },
};
const team = {
  id: "team-example",
  name: "Example team",
  createdAt: null,
  updatedAt: null,
  memberIds: [memberId],
  managedByScim: false,
  grantsOrganizationAdmin: false,
};
const otherTeam = { ...team, id: "team-other", name: "Other team" };
const payload = {
  organization: { id: orgId, slug: "example", name: "Example workspace" },
  currentMember: { id: memberId, userId, role: "member", permissions: ["teams.view", "gateway_providers.view"] },
  members: [member],
  teams: [otherTeam, team],
  features: { teamRolloutReadiness: true },
  deploymentCapabilities: { version: 1, aiGateway: true },
};

function parse(input: unknown) {
  return parseRolloutContext(input, orgId, team.id, memberId);
}

test("both reads pin the org, bypass caches, and stop on denial or cancellation", async () => {
  const original = globalThis.fetch;
  const calls: string[] = [];
  let org = payload;
  let providers: unknown[] = [];
  const request = new AbortController();
  const check = () => loadTeamRollout(orgId, team.id, memberId, request.signal);
  try {
    globalThis.fetch = async (input, options) => {
      assert.equal(options?.method, "GET");
      assert.equal(options?.cache, "no-store");
      assert.equal(new Headers(options?.headers).get("x-openwork-org-id"), orgId);
      const url = new URL(String(input), "http://localhost");
      calls.push(url.pathname + url.search);
      return Response.json(url.pathname.endsWith("/org") ? org : { inferenceProviders: providers });
    };
    assert.deepEqual((await check()).providers, []);
    assert.deepEqual(calls, ["/v1/org", "/v1/inference-providers?scope=manageable"]);
    providers = [{}];
    await assert.rejects(check());
    org = { ...payload, features: { teamRolloutReadiness: false } };
    await assert.rejects(check());
    assert.equal(calls.length, 5);
    request.abort();
    await assert.rejects(check());
    assert.equal(calls.length, 5);
  } finally {
    globalThis.fetch = original;
  }
});

test("rollout context returns the requested team and the parsed rosters", () => {
  assert.deepEqual(parse(payload), { team, members: [member], teams: [otherTeam, team] });
});

for (const [reason, changes] of Object.entries({
  "wrong organization": { organization: { ...payload.organization, id: "org-other" } },
  "wrong current member": { currentMember: { ...payload.currentMember, id: "member-other" } },
  "requested team missing": { teams: [otherTeam] },
  "malformed members list": { members: {} },
  "malformed teams list": { teams: {} },
  "missing team membership list": { teams: [{ ...team, memberIds: undefined }] },
  "duplicate team": { teams: [team, team] },
  "duplicate membership": { members: [member, member] },
  "missing permissions on an admin": { currentMember: { ...payload.currentMember, role: "admin", permissions: undefined } },
  "rollout feature disabled": { features: { teamRolloutReadiness: false } },
  "AI Gateway disabled": { deploymentCapabilities: { version: 1, aiGateway: false } },
  "teams.view missing": { currentMember: { ...payload.currentMember, permissions: ["gateway_providers.view"] } },
  "gateway_providers.view missing": { currentMember: { ...payload.currentMember, permissions: ["teams.view"] } },
})) {
  test(`rollout context rejects ${reason}`, () => {
    assert.throws(() => parse({ ...payload, ...changes }));
  });
}
