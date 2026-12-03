import assert from "node:assert/strict";
import { test } from "@openwork/testkit";
import { configActorForMembership } from "../../ee/apps/den-api/src/config-blobs/actor.ts";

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
