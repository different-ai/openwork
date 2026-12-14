import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  LaneError, assignRelease, isSelectable, publishRelease, referencedVersions,
  registerDeployment, resolveDeployment, returnToStable, rollbackDeployment,
} from "./lane.mjs";
import { buildManifest, componentGroup, digestBytes, manifestDigest, requiredComponentIds } from "./manifest.mjs";
import { compareMigrationJournals } from "./migrations.mjs";
import { ConflictError, createFileStore } from "./store.mjs";

const stable = "0.18.76";
const iso1 = "0.18.77-iso.1";
const iso2 = "0.18.77-iso.2";
const awsBundle = "managed/aws/bundle";
const managed = "dep_000001";
const selfDeployed = "dep_000002";
const control = "dep_000003";
const now = "2026-01-01T00:00:00.000Z";
const approval = { requestedBy: "operator-a", approvedBy: "operator-b", reason: "Approved rehearsal" };
const defaults = {
  githubLatest: "v0.18.76",
  imageTags: { latest: stable },
  managedDefaults: { aws: stable, gcp: stable },
  chartVersion: stable,
};

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "isolated-lane-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, "stable.json"), JSON.stringify(defaults, null, 2) + "\n");
  const store = createFileStore(root);
  for (const [id, kind] of [[managed, "managed"], [selfDeployed, "self-deployed"], [control, "managed"]]) {
    registerDeployment(store, { id, kind, runningVersion: stable, now });
  }
  return { root, store };
}

function release(version = iso1, sourceSha = "a".repeat(40)) {
  const pins = {
    "runtime/opencode-v1": "v1.18.33",
    "runtime/opencode-v2": "2.4.3",
  };
  const objects = new Map();
  const components = requiredComponentIds().map((id) => {
    const group = componentGroup(id);
    if (group === "runtime") return { id, pin: pins[id] };
    const bytes = Buffer.from(`object for ${id} at ${version} from ${sourceSha}`);
    objects.set(id, bytes);
    const repository = group === "images" || group === "chart" ? { repository: `registry.example/isolated/${id}` } : {};
    return { id, version, sourceSha, digest: digestBytes(bytes), ...repository };
  });
  return { manifest: buildManifest({ version, sourceSha, components }), objects, stableVersions: [stable] };
}

function code(expected) {
  return (error) => {
    assert.ok(error instanceof LaneError);
    assert.equal(error.code, expected);
    assert.ok(Array.isArray(error.problems));
    return true;
  };
}

function approve(store, action, deploymentId, target) {
  return { ...approval, action, deploymentId, target, revision: store.readDeployment(deploymentId).revision };
}

function assign(store, deploymentId = managed, version = iso1) {
  return assignRelease(store, { deploymentId, version, approval: approve(store, "assign", deploymentId, version), now });
}

function rollback(store, deploymentId = managed) {
  const target = store.readDeployment(deploymentId).lastKnownGood?.version;
  return rollbackDeployment(store, { deploymentId, approval: approve(store, "rollback", deploymentId, target), now });
}

function stableReturn(store, stableVersion, migrationPreflight = {
  ok: true, state: "identical", stableRevision: `v${stableVersion}`, isolatedRevision: `isolated/${iso1}`,
}) {
  return returnToStable(store, {
    deploymentId: managed, stableVersion, migrationPreflight, approval: approve(store, "return", managed, stableVersion), now,
  });
}

function tamper(root, version, id) {
  const objectName = Buffer.from(id).toString("hex");
  writeFileSync(join(root, "releases", version, "objects", objectName, "payload"), "corrupted bytes");
}

test("publish, assign, rollback and return preserve stable defaults and the control byte for byte", async (t) => {
  const { store } = fixture(t);
  const stableFingerprint = store.stableFingerprint();
  const controlFingerprint = store.fingerprintDeployment(control);
  const controlResolution = await resolveDeployment(store, control);
  assert.deepEqual(controlResolution, { type: "stable", version: stable, defaults });
  const assertUnchanged = async () => {
    assert.equal(store.stableFingerprint(), stableFingerprint);
    assert.equal(store.fingerprintDeployment(control), controlFingerprint);
    assert.deepEqual(await resolveDeployment(store, control), controlResolution);
  };
  await publishRelease(store, release());
  await assertUnchanged();
  await assign(store);
  await assertUnchanged();
  await rollback(store);
  await assertUnchanged();
  await assign(store);
  await stableReturn(store, "0.18.77");
  await assertUnchanged();
});

test("managed and self-deployed deployments opt in independently while the control stays stable", async (t) => {
  const { store } = fixture(t);
  const input = release();
  const output = await publishRelease(store, input);
  assert.deepEqual(output, {
    version: iso1, manifestDigest: manifestDigest(input.manifest), objects: { created: input.objects.size, reused: 0 },
  });
  assert.equal(await isSelectable(store, iso1), true);
  const managedRecord = await assign(store);
  const stableTarget = { type: "stable", version: stable };
  const isolatedTarget = { type: "isolated", version: iso1, manifestDigest: output.manifestDigest };
  assert.deepEqual(managedRecord, {
    id: managed, kind: "managed", revision: 2, active: isolatedTarget, lastKnownGood: stableTarget,
    history: [{ at: now, action: "assign", from: stableTarget, to: isolatedTarget, ...approval, revision: 1 }],
  });
  assert.deepEqual(await resolveDeployment(store, managed), { ...isolatedTarget, manifest: input.manifest });
  for (const id of [selfDeployed, control]) {
    assert.deepEqual(await resolveDeployment(store, id), { ...stableTarget, defaults });
  }
  await assign(store, selfDeployed);
  assert.deepEqual(await resolveDeployment(store, selfDeployed), await resolveDeployment(store, managed));
  assert.deepEqual(await resolveDeployment(store, control), { ...stableTarget, defaults });
});

for (const [claim, change, problem] of [
  ["mixed source commits", (components) => { components.find(({ id }) => id === awsBundle).sourceSha = "b".repeat(40); }, /sourceSha must match/],
  ["missing components", (components) => { components.splice(components.findIndex(({ id }) => id === awsBundle), 1); }, /Missing required component/],
  ["a mixed component group", (components) => {
    const index = components.findIndex(({ id }) => id === awsBundle);
    components[index] = { id: awsBundle, notApplicable: "Outside the scope of this release." };
  }, /mixes artifacts and not-applicable entries/],
]) {
  test(`publish refuses ${claim} without writing any release files`, async (t) => {
    const { root, store } = fixture(t);
    const input = release();
    change(input.manifest.components);
    await assert.rejects(publishRelease(store, input), (error) => {
      assert.ok(code("manifest")(error));
      assert.match(error.problems.join("\n"), problem);
      return true;
    });
    assert.ok(!readdirSync(root).includes("releases"));
    assert.equal(await isSelectable(store, iso1), false);
  });
}

test("publish stays unselectable after every interrupted object prefix and reuses the staged objects on retry", async (t) => {
  const input = release();
  const interrupted = new Error("Interrupted during staging");
  for (let k = 0; k <= input.objects.size; k += 1) {
    await t.test(`after ${k} of ${input.objects.size} objects`, async (t) => {
      const { store } = fixture(t);
      const stableFingerprint = store.stableFingerprint();
      const managedFingerprint = store.fingerprintDeployment(managed);
      let count = 0;
      if (k < input.objects.size) {
        await assert.rejects(publishRelease(store, {
          ...input,
          async objects({ id }) {
            if (count === k) throw interrupted;
            count += 1;
            return input.objects.get(id);
          },
        }), (error) => error === interrupted);
      } else {
        // Interrupt at readback when the complete object set is already present.
        await assert.rejects(publishRelease({ ...store, readObject: () => null }, input), code("inventory"));
      }
      assert.equal(await isSelectable(store, iso1), false);
      await assert.rejects(assign(store), code("not_selectable"));
      assert.equal(store.fingerprintDeployment(managed), managedFingerprint);
      assert.equal(store.stableFingerprint(), stableFingerprint);
      const resumed = await publishRelease(store, input);
      assert.deepEqual(resumed.objects, { created: input.objects.size - k, reused: k });
      assert.equal(await isSelectable(store, iso1), true);
      assert.equal(store.stableFingerprint(), stableFingerprint);
    });
  }
});

test("a bad supplied object preserves the original bytes and tampering blocks assignment without changing its deployment", async (t) => {
  const { root, store } = fixture(t);
  const input = release();
  await publishRelease(store, input);
  const replacement = new Map(input.objects).set(awsBundle, Buffer.from("different bytes"));
  await assert.rejects(publishRelease(store, { ...input, objects: replacement }), code("inventory"));
  assert.deepEqual(store.readObject(iso1, awsBundle), input.objects.get(awsBundle));
  tamper(root, iso1, awsBundle);
  assert.equal(await isSelectable(store, iso1), false);
  const before = store.fingerprintDeployment(managed);
  await assert.rejects(assign(store), (error) => {
    assert.ok(code("inventory")(error));
    assert.deepEqual(error.problems, [`Digest mismatch for artifact: ${awsBundle}.`]);
    return true;
  });
  assert.equal(store.fingerprintDeployment(managed), before);
  assert.equal((await resolveDeployment(store, managed)).version, stable);
});

test("a completed version reuses an identical manifest and refuses another before reading any supplied objects", async (t) => {
  const { store } = fixture(t);
  const input = release();
  await publishRelease(store, input);
  assert.deepEqual((await publishRelease(store, input)).objects, { created: 0, reused: input.objects.size });
  await assert.rejects(publishRelease(store, {
    ...release(iso1, "b".repeat(40)),
    objects: () => assert.fail("A conflicting manifest must be refused before staging."),
  }), code("manifest_conflict"));
  assert.deepEqual(store.readManifest(iso1), input.manifest);
});

test("assignment requires independent canonical approvers, a substantive reason and bound own data fields", async (t) => {
  const { store } = fixture(t);
  await publishRelease(store, release());
  const before = store.fingerprintDeployment(managed);
  const valid = approve(store, "assign", managed, iso1);
  for (const badApproval of [
    { ...valid, approvedBy: undefined },
    { ...valid, approvedBy: ` ${valid.requestedBy} ` },
    { ...valid, approvedBy: valid.requestedBy },
    { ...valid, requestedBy: "Operator-a" },
    { ...valid, reason: " 1234 56789 " },
    { ...valid, action: "rollback" },
    { ...valid, deploymentId: control },
    { ...valid, target: iso2 },
    { ...valid, revision: 0 },
    Object.create(valid),
    { ...valid, get reason() { assert.fail("Approval accessors must not run."); } },
  ]) {
    await assert.rejects(assignRelease(store, { deploymentId: managed, version: iso1, approval: badApproval, now }), code("approval"));
    assert.equal(store.fingerprintDeployment(managed), before);
  }
});

test("assignment cannot downgrade stable and publish cannot target an already released base", async (t) => {
  const { root, store } = fixture(t);
  const input = release();
  await assert.rejects(publishRelease(store, { ...input, stableVersions: [stable, "0.18.77"] }), code("ordering"));
  assert.ok(!readdirSync(root).includes("releases"));
  await publishRelease(store, input);
  for (const [id, runningVersion] of [["dep_000004", "0.18.77"], ["dep_000005", "0.18.78"]]) {
    registerDeployment(store, { id, kind: "managed", runningVersion, now });
    const before = store.fingerprintDeployment(id);
    await assert.rejects(assign(store, id), code("ordering"));
    assert.equal(store.fingerprintDeployment(id), before);
  }
});

test("forward isolated upgrades retain only the preceding release as last known good", async (t) => {
  const { store } = fixture(t);
  await publishRelease(store, release());
  await publishRelease(store, release(iso2));
  const first = await assign(store);
  assert.deepEqual(first.lastKnownGood, { type: "stable", version: stable });
  const second = await assign(store, managed, iso2);
  assert.deepEqual(second.lastKnownGood, first.active);
  assert.equal(second.active.version, iso2);
  assert.deepEqual(referencedVersions(store, [managed, control]), [iso1, iso2]);
});

test("rollback restores an isolated release for only the selected deployment and cannot ping-pong", async (t) => {
  const { store } = fixture(t);
  await publishRelease(store, release());
  await publishRelease(store, release(iso2));
  const first = await assign(store);
  const second = await assign(store, managed, iso2);
  await assign(store, selfDeployed);
  const others = [store.fingerprintDeployment(selfDeployed), store.fingerprintDeployment(control), store.stableFingerprint()];
  const restored = await rollback(store);
  assert.deepEqual(restored.active, first.active);
  assert.deepEqual(restored.history.at(-1), { at: now, action: "rollback", from: second.active, to: first.active, ...approval, revision: second.revision });
  assert.equal(restored.lastKnownGood, null);
  assert.deepEqual(referencedVersions(store, [managed, selfDeployed]), [iso1]);
  await assert.rejects(rollback(store), code("no_last_known_good"));
  assert.deepEqual([store.fingerprintDeployment(selfDeployed), store.fingerprintDeployment(control), store.stableFingerprint()], others);
});

test("rollback refuses an isolated target whose inventory changed after it was last known good", async (t) => {
  const { root, store } = fixture(t);
  await publishRelease(store, release());
  await assign(store);
  await stableReturn(store, "0.18.77");
  tamper(root, iso1, awsBundle);
  const before = store.fingerprintDeployment(managed);
  await assert.rejects(rollback(store), code("inventory"));
  assert.equal(store.fingerprintDeployment(managed), before);
});

test("return rejects isolated-ahead migration history and stable versions below the successor", async (t) => {
  const { store } = fixture(t);
  await publishRelease(store, release());
  await assign(store);
  const before = store.fingerprintDeployment(managed);
  await assert.rejects(stableReturn(store, "0.18.77", { ok: false, state: "isolated-ahead" }), code("migration_history"));
  const failing = compareMigrationJournals({ isolated: [{ idx: 1, tag: "first", when: 1 }], stable: [] });
  await assert.rejects(stableReturn(store, "0.18.77", failing), (error) => {
    assert.ok(code("migration_history")(error));
    assert.deepEqual(error.problems, failing.problems);
    return true;
  });
  await assert.rejects(stableReturn(store, stable), code("ordering"));
  assert.equal(store.fingerprintDeployment(managed), before);
});

for (const version of ["0.18.77", "0.18.78"]) {
  test(`return to ${version} resolves stable and protects the isolated last known good version`, async (t) => {
    const { store } = fixture(t);
    await publishRelease(store, release());
    const before = await assign(store);
    const returned = await stableReturn(store, version);
    const active = { type: "stable", version };
    assert.deepEqual(returned.active, active);
    assert.deepEqual(returned.lastKnownGood, before.active);
    assert.deepEqual(returned.history.at(-1), { at: now, action: "return", from: before.active, to: active, ...approval, revision: before.revision });
    assert.deepEqual(await resolveDeployment(store, managed), { ...active, defaults });
    assert.deepEqual(referencedVersions(store, [control, managed]), [iso1]);
  });
}

test("only one of two assignments computed from the same deployment revision can win", async (t) => {
  const { store } = fixture(t);
  await publishRelease(store, release());
  await publishRelease(store, release(iso2));
  const outcomes = await Promise.allSettled([assign(store), assign(store, managed, iso2)]);
  const winners = outcomes.filter(({ status }) => status === "fulfilled");
  const losers = outcomes.filter(({ status }) => status === "rejected");
  assert.equal(winners.length, 1);
  assert.equal(losers.length, 1);
  assert.ok(losers[0].reason instanceof ConflictError);
  const record = store.readDeployment(managed);
  assert.deepEqual(record, winners[0].value);
  assert.equal(record.history.length, 1);
  assert.equal(record.revision, 2);
});

test("registration refuses non-opaque ids and duplicate deployments", (t) => {
  const { store } = fixture(t);
  const register = (id) => registerDeployment(store, { id, kind: "managed", runningVersion: stable, now });
  assert.throws(() => register("named-prod"), code("deployment_id"));
  const before = store.fingerprintDeployment(managed);
  assert.throws(() => register(managed), code("deployment_exists"));
  assert.equal(store.fingerprintDeployment(managed), before);
});

test("a hand-written valid manifest without its objects is not selectable", async (t) => {
  const { root, store } = fixture(t);
  const dir = join(root, "releases", iso1, "manifest");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "payload"), JSON.stringify(release().manifest));
  assert.equal(await isSelectable(store, iso1), false);
  await assert.rejects(assign(store), code("inventory"));
});

test("a bad object is not staged and the same manifest can be published on retry", async (t) => {
  const { store } = fixture(t);
  const input = release();
  const objects = new Map(input.objects).set(awsBundle, Buffer.from("bad bytes"));
  await assert.rejects(publishRelease(store, { ...input, objects }), code("inventory"));
  assert.equal(store.readObject(iso1, awsBundle), null);
  assert.equal(await isSelectable(store, iso1), false);
  await publishRelease(store, input);
  assert.deepEqual(store.readObject(iso1, awsBundle), input.objects.get(awsBundle));
  assert.equal(await isSelectable(store, iso1), true);
});

test("assignment refuses the same or a lower isolated version without writing", async (t) => {
  const { store } = fixture(t);
  await publishRelease(store, release());
  await publishRelease(store, release(iso2));
  await assign(store, managed, iso2);
  const fingerprint = store.fingerprintDeployment(managed);
  for (const version of [iso1, iso2]) {
    await assert.rejects(assign(store, managed, version), code("ordering"));
    assert.equal(store.fingerprintDeployment(managed), fingerprint);
  }
});

test("a stale approval cannot be replayed even after rollback makes the target eligible again", async (t) => {
  const { store } = fixture(t);
  await publishRelease(store, release());
  const request = { deploymentId: managed, version: iso1, approval: approve(store, "assign", managed, iso1), now };
  await assignRelease(store, request);
  await rollback(store);
  const before = store.fingerprintDeployment(managed);
  await assert.rejects(assignRelease(store, request), code("approval"));
  assert.equal(store.fingerprintDeployment(managed), before);
  await assign(store);
});

test("rollback refuses an approval for another target without a write", async (t) => {
  const { store } = fixture(t);
  await publishRelease(store, release());
  await assign(store);
  const before = store.fingerprintDeployment(managed);
  await assert.rejects(rollbackDeployment(store, {
    deploymentId: managed, approval: approve(store, "rollback", managed, iso1), now,
  }), code("approval"));
  assert.equal(store.fingerprintDeployment(managed), before);
});

test("return refuses an approval for another action without a write", async (t) => {
  const { store } = fixture(t);
  await publishRelease(store, release());
  await assign(store);
  const before = store.fingerprintDeployment(managed);
  const stableVersion = "0.18.77";
  await assert.rejects(returnToStable(store, {
    deploymentId: managed, stableVersion, now, approval: approve(store, "assign", managed, stableVersion),
    migrationPreflight: { ok: true, state: "identical", stableRevision: `v${stableVersion}`, isolatedRevision: `isolated/${iso1}` },
  }), code("approval"));
  assert.equal(store.fingerprintDeployment(managed), before);
});

test("return requires a plain passing preflight bound to both exact revisions", async (t) => {
  const { store } = fixture(t);
  const input = release();
  await publishRelease(store, input);
  await assign(store);
  const before = store.fingerprintDeployment(managed);
  const valid = { ok: true, state: "stable-ahead", stableRevision: "v0.18.77", isolatedRevision: input.manifest.sourceSha };
  const { state, ...withoutState } = valid;
  for (const wrong of [
    { ...valid, ok: "yes" }, { ...valid, ok: 1 }, { ok: true }, withoutState,
    { ok: true, state: "divergent" }, { ...valid, state: "divergent" },
    { ...valid, stableRevision: "v0.18.78" }, { ...valid, isolatedRevision: `isolated/${iso2}` },
    { ...valid, isolatedRevision: "b".repeat(40) }, Object.create(valid),
  ]) {
    await assert.rejects(stableReturn(store, "0.18.77", wrong), code("migration_history"));
    assert.equal(store.fingerprintDeployment(managed), before);
  }
  assert.equal((await stableReturn(store, "0.18.77", valid)).active.version, "0.18.77");
});

test("a replacement manifest cannot resolve with the pinned digest or serve as a rollback target", async (t) => {
  const { root, store } = fixture(t);
  const input = release();
  await publishRelease(store, input);
  await publishRelease(store, release(iso2));
  await assign(store);
  await assign(store, managed, iso2);
  await assign(store, selfDeployed);
  const path = join(root, "releases", iso1, "manifest", "payload");
  const replacement = structuredClone(input.manifest);
  replacement.components.find(({ id }) => id === "runtime/opencode-v2").pin = "2.4.4";
  writeFileSync(path, JSON.stringify(replacement));
  assert.notEqual(manifestDigest(replacement), manifestDigest(input.manifest));
  assert.equal(await isSelectable(store, iso1), true);
  await assert.rejects(resolveDeployment(store, selfDeployed), code("manifest_conflict"));
  const before = store.fingerprintDeployment(managed);
  await assert.rejects(rollback(store), code("manifest_conflict"));
  assert.equal(store.fingerprintDeployment(managed), before);
});

test("a corrupted active release cannot resolve or displace the earlier stable rollback target", async (t) => {
  const { root, store } = fixture(t);
  await publishRelease(store, release());
  await publishRelease(store, release(iso2));
  const first = await assign(store);
  tamper(root, iso1, awsBundle);
  assert.equal(await isSelectable(store, iso1), false);
  await assert.rejects(resolveDeployment(store, managed), code("inventory"));
  const before = store.fingerprintDeployment(managed);
  await assert.rejects(stableReturn(store, "0.18.77"), code("inventory"));
  assert.equal(store.fingerprintDeployment(managed), before);
  const upgraded = await assign(store, managed, iso2);
  assert.deepEqual(upgraded.lastKnownGood, first.lastKnownGood);
  assert.equal(upgraded.history.at(-1).lastKnownGoodKept, true);
  assert.deepEqual((await rollback(store)).active, { type: "stable", version: stable });
});

test("registration and each transition refuse missing or noncanonical timestamps", async (t) => {
  const { store } = fixture(t);
  const id = "dep_000004";
  const unregistered = store.fingerprintDeployment(id);
  await publishRelease(store, release());
  for (const invalid of [undefined, "invalid", "2026-01-01T00:00:00Z", new Date(now)]) {
    assert.throws(() => registerDeployment(store, { id, kind: "managed", runningVersion: stable, now: invalid }), code("timestamp"));
    assert.equal(store.fingerprintDeployment(id), unregistered);
    const before = store.fingerprintDeployment(managed);
    await assert.rejects(assignRelease(store, {
      deploymentId: managed, version: iso1, approval: approve(store, "assign", managed, iso1), now: invalid,
    }), code("timestamp"));
    assert.equal(store.fingerprintDeployment(managed), before);
  }
  await assign(store);
  const before = store.fingerprintDeployment(managed);
  await assert.rejects(rollbackDeployment(store, { deploymentId: managed, approval: approve(store, "rollback", managed, stable) }), code("timestamp"));
  const stableVersion = "0.18.77";
  await assert.rejects(returnToStable(store, {
    deploymentId: managed, stableVersion, approval: approve(store, "return", managed, stableVersion),
    migrationPreflight: { ok: true, state: "identical", stableRevision: `v${stableVersion}`, isolatedRevision: `isolated/${iso1}` },
  }), code("timestamp"));
  assert.equal(store.fingerprintDeployment(managed), before);
});
