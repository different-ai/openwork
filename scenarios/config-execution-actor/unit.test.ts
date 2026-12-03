import assert from "node:assert/strict";
import { test } from "@openwork/testkit";
import { configActorForMembership } from "../../ee/apps/den-api/src/config-blobs/actor.ts";
import { createClaimedChangeRequestApplier } from "../../ee/apps/den-api/src/config-blobs/apply-claim.ts";

const active = { id: "member_fixture", userId: "user_fixture", removedAt: null };
const former = { ...active, removedAt: new Date(0) };
const actor = { memberId: active.id, userId: active.userId };

test("only active, claimed memberships resolve as Config Blobs execution actors", () => {
  assert.deepEqual(configActorForMembership(active, "execution"), actor);
  assert.equal(configActorForMembership(former, "execution"), null);
  assert.equal(configActorForMembership({ ...active, userId: null }, "execution"), null);
  assert.equal(configActorForMembership(undefined, "execution"), null);
});

test("historical identity lookup retains former members but not unclaimed memberships", () => {
  assert.deepEqual(configActorForMembership(former, "identity"), actor);
  assert.equal(configActorForMembership({ ...former, userId: null }, "identity"), null);
});

function noOpApply(membership: typeof active | typeof former) {
  const approval = { memberId: active.id, at: new Date().toISOString() };
  const claim = {
    id: "request_fixture",
    leaseOwner: "worker_fixture",
    organizationId: "organization_fixture",
    planHash: "hash_fixture",
    approvedPlanHash: "hash_fixture",
    approvals: [{ ...approval, memberId: "member_earlier" }, approval],
    plan: { areas: [] },
  };
  const memberLookups: string[][] = [];
  const releases: unknown[] = [];
  const executions: unknown[] = [];
  const apply = createClaimedChangeRequestApplier<typeof claim>({
    getSettings: async () => ({ requireSecondApprover: true }),
    loadMembership: async (organizationId, memberId) => {
      memberLookups.push([organizationId, memberId]);
      return memberId === membership.id ? membership : undefined;
    },
    releaseClaim: async (released, patch) => {
      releases.push({ claim: released, patch });
      return true;
    },
    applyAsActor: async (applying, approved, runsAs) => {
      executions.push({ claim: applying, approval: approved, actor: runsAs });
      return "applied";
    },
  });
  return { run: () => apply(claim), approval, claim, memberLookups, releases, executions };
}

test("claimed no-op apply fails before execution when the last approver is no longer active", async () => {
  const fixture = noOpApply(former);

  assert.equal(await fixture.run(), "failed");
  assert.deepEqual(fixture.memberLookups, [[fixture.claim.organizationId, active.id]]);
  assert.deepEqual(fixture.releases, [{
    claim: fixture.claim,
    patch: {
      status: "failed",
      errors: ["The person who approved this change is no longer a member of the organization."],
      secretInputs: null,
    },
  }]);
  assert.deepEqual(fixture.executions, []);
});

test("claimed no-op apply hands off to execution as the active last approver", async () => {
  const fixture = noOpApply(active);

  assert.equal(await fixture.run(), "applied");
  assert.deepEqual(fixture.memberLookups, [[fixture.claim.organizationId, active.id]]);
  assert.deepEqual(fixture.executions, [{ claim: fixture.claim, approval: fixture.approval, actor }]);
  assert.deepEqual(fixture.releases, []);
});
