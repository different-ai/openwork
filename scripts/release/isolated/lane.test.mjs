import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import constants from "../../../constants.json" with { type: "json" };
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
    "runtime/opencode-v1": constants.opencodeVersion,
    "runtime/opencode-v2": constants.opencodeV2Version,
  };
  const objects = new Map();
  const components = requiredComponentIds().map((id) => {
    if (componentGroup(id) === "runtime") return { id, pin: pins[id] };
    const bytes = Buffer.from(`object for ${id} at ${version} from ${sourceSha}`);
    objects.set(id, bytes);
    return { id, version, sourceSha, digest: digestBytes(bytes) };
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

function assign(store, deploymentId = managed, version = iso1) {
  return assignRelease(store, { deploymentId, version, approval, now });
}

function stableReturn(store, stableVersion, migrationPreflight = compareMigrationJournals({ isolated: [], stable: [] })) {
  return returnToStable(store, { deploymentId: managed, stableVersion, migrationPreflight, approval, now });
}

function tamper(root, version, id) {
  const objectName = Buffer.from(id).toString("hex");
  writeFileSync(join(root, "releases", version, "objects", objectName, "payload"), "corrupted bytes");
}

test("publish, assign, rollback and return preserve stable defaults and the control byte for byte", async (t) => {
  const { store } = fixture(t);
  const stableFingerprint = store.stableFingerprint();
  const controlFingerprint = store.fingerprintDeployment(control);
  const controlResolution = resolveDeployment(store, control);
  assert.deepEqual(controlResolution, { type: "stable", version: stable, defaults });
  const assertUnchanged = () => {
    assert.equal(store.stableFingerprint(), stableFingerprint);
    assert.equal(store.fingerprintDeployment(control), controlFingerprint);
    assert.deepEqual(resolveDeployment(store, control), controlResolution);
  };
  await publishRelease(store, release());
  assertUnchanged();
  await assign(store);
  assertUnchanged();
  await rollbackDeployment(store, { deploymentId: managed, approval, now });
  assertUnchanged();
  await assign(store);
  stableReturn(store, "0.18.77");
  assertUnchanged();
});

test("managed and self-deployed deployments opt in independently while the control stays stable", async (t) => {
  const { store } = fixture(t);
  const input = release();
  const output = await publishRelease(store, input);
  assert.deepEqual(output, {
    version: iso1, manifestDigest: manifestDigest(input.manifest), objects: { created: input.objects.size, reused: 0 },
  });
  assert.equal(isSelectable(store, iso1), true);
  const managedRecord = await assign(store);
  const stableTarget = { type: "stable", version: stable };
  const isolatedTarget = { type: "isolated", version: iso1, manifestDigest: output.manifestDigest };
  assert.deepEqual(managedRecord, {
    id: managed, kind: "managed", revision: 2, active: isolatedTarget, lastKnownGood: stableTarget,
    history: [{ at: now, action: "assign", from: stableTarget, to: isolatedTarget, ...approval }],
  });
  assert.deepEqual(resolveDeployment(store, managed), { ...isolatedTarget, manifest: input.manifest });
  for (const id of [selfDeployed, control]) {
    assert.deepEqual(resolveDeployment(store, id), { ...stableTarget, defaults });
  }
  await assign(store, selfDeployed);
  assert.deepEqual(resolveDeployment(store, selfDeployed), resolveDeployment(store, managed));
  assert.deepEqual(resolveDeployment(store, control), { ...stableTarget, defaults });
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
    assert.equal(isSelectable(store, iso1), false);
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
      assert.equal(isSelectable(store, iso1), false);
      await assert.rejects(assign(store), code("not_selectable"));
      assert.equal(store.fingerprintDeployment(managed), managedFingerprint);
      assert.equal(store.stableFingerprint(), stableFingerprint);
      const resumed = await publishRelease(store, input);
      assert.deepEqual(resumed.objects, { created: input.objects.size - k, reused: k });
      assert.equal(isSelectable(store, iso1), true);
      assert.equal(store.stableFingerprint(), stableFingerprint);
    });
  }
});

test("object conflicts preserve the original bytes and tampering blocks assignment without changing its deployment", async (t) => {
  const { root, store } = fixture(t);
  const input = release();
  await publishRelease(store, input);
  const replacement = new Map(input.objects).set(awsBundle, Buffer.from("different bytes"));
  await assert.rejects(publishRelease(store, { ...input, objects: replacement }), ConflictError);
  assert.deepEqual(store.readObject(iso1, awsBundle), input.objects.get(awsBundle));
  tamper(root, iso1, awsBundle);
  assert.equal(isSelectable(store, iso1), true);
  const before = store.fingerprintDeployment(managed);
  await assert.rejects(assign(store), (error) => {
    assert.ok(code("inventory")(error));
    assert.deepEqual(error.problems, [`Digest mismatch for artifact: ${awsBundle}.`]);
    return true;
  });
  assert.equal(store.fingerprintDeployment(managed), before);
  assert.equal(resolveDeployment(store, managed).version, stable);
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

test("assignment requires an independent approver and a nonempty reason", async (t) => {
  const { store } = fixture(t);
  await publishRelease(store, release());
  const before = store.fingerprintDeployment(managed);
  for (const badApproval of [
    { ...approval, approvedBy: undefined },
    { ...approval, approvedBy: ` ${approval.requestedBy} ` },
    { ...approval, reason: " " },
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
  const restored = await rollbackDeployment(store, { deploymentId: managed, approval, now });
  assert.deepEqual(restored.active, first.active);
  assert.deepEqual(restored.history.at(-1), { at: now, action: "rollback", from: second.active, to: first.active, ...approval });
  assert.equal(restored.lastKnownGood, null);
  assert.deepEqual(referencedVersions(store, [managed, selfDeployed]), [iso1]);
  await assert.rejects(rollbackDeployment(store, { deploymentId: managed, approval, now }), code("no_last_known_good"));
  assert.deepEqual([store.fingerprintDeployment(selfDeployed), store.fingerprintDeployment(control), store.stableFingerprint()], others);
});

test("rollback refuses an isolated target whose inventory changed after it was last known good", async (t) => {
  const { root, store } = fixture(t);
  await publishRelease(store, release());
  await assign(store);
  stableReturn(store, "0.18.77");
  tamper(root, iso1, awsBundle);
  const before = store.fingerprintDeployment(managed);
  await assert.rejects(rollbackDeployment(store, { deploymentId: managed, approval, now }), code("inventory"));
  assert.equal(store.fingerprintDeployment(managed), before);
});

test("return rejects isolated-ahead migration history and stable versions below the successor", async (t) => {
  const { store } = fixture(t);
  await publishRelease(store, release());
  await assign(store);
  const before = store.fingerprintDeployment(managed);
  assert.throws(() => stableReturn(store, "0.18.77", { ok: false, state: "isolated-ahead" }), code("migration_history"));
  const failing = compareMigrationJournals({ isolated: [{ idx: 1, tag: "first", when: 1 }], stable: [] });
  assert.throws(() => stableReturn(store, "0.18.77", failing), (error) => {
    assert.ok(code("migration_history")(error));
    assert.deepEqual(error.problems, failing.problems);
    return true;
  });
  assert.throws(() => stableReturn(store, stable), code("ordering"));
  assert.equal(store.fingerprintDeployment(managed), before);
});

for (const version of ["0.18.77", "0.18.78"]) {
  test(`return to ${version} resolves stable and protects the isolated last known good version`, async (t) => {
    const { store } = fixture(t);
    await publishRelease(store, release());
    const before = await assign(store);
    const returned = stableReturn(store, version);
    const active = { type: "stable", version };
    assert.deepEqual(returned.active, active);
    assert.deepEqual(returned.lastKnownGood, before.active);
    assert.deepEqual(returned.history.at(-1), { at: now, action: "return", from: before.active, to: active, ...approval });
    assert.deepEqual(resolveDeployment(store, managed), { ...active, defaults });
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
