import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildManifest, componentGroup, digestBytes, requiredComponentIds } from "./manifest.mjs";
import { ConflictError, StoreIntegrityError, createFileStore } from "./store.mjs";

const version = "0.18.77-iso.1";
const id = "dep_123abc";
const objectId = "managed/aws/bundle";
const bytes = Buffer.from("fixture bytes");

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "isolated-store-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return { root, store: createFileStore(root) };
}

function manifestFixture() {
  const sourceSha = "a".repeat(40);
  const pins = {
    "runtime/opencode-v1": "v1.18.33",
    "runtime/opencode-v2": "2.4.6",
  };
  const components = requiredComponentIds().map((id) => {
    const group = componentGroup(id);
    if (group === "runtime") return { id, pin: pins[id] };
    if (group === "managed/aws") return { id, version, sourceSha, digest: digestBytes(bytes) };
    return { id, notApplicable: "Outside the scope of this release." };
  });
  return buildManifest({ version, sourceSha, components });
}

function assertNoTemporaryFiles(root) {
  assert.ok(readdirSync(root, { recursive: true }).every((path) => !/(^|\/)\.tmp-|\.lock(?:\/|$)/.test(path)));
}

test("object writes are create-only and atomic, with no temporary files left behind", (t) => {
  const { root, store } = fixture(t);
  assert.equal(store.readObject(version, objectId), null);
  assert.equal(store.putObject(version, objectId, bytes), "created");
  assert.equal(store.putObject(version, objectId, Uint8Array.from(bytes)), "reused");
  assert.throws(() => store.putObject(version, objectId, Buffer.from("different")), ConflictError);
  assert.deepEqual(store.readObject(version, objectId), bytes);
  for (const otherId of ["managed/Aws/bundle", "managed-aws/bundle"]) {
    assert.equal(store.putObject(version, otherId, Buffer.from(otherId)), "created");
    assert.deepEqual(store.readObject(version, otherId), Buffer.from(otherId));
  }
  assert.deepEqual(store.readObject(version, objectId), bytes);
  assertNoTemporaryFiles(root);
});

test("manifest writes compare canonical bytes and cannot overwrite an existing manifest", (t) => {
  const { root, store } = fixture(t);
  assert.equal(store.readManifest(version), null);
  const manifest = manifestFixture();
  assert.equal(store.writeManifest(version, manifest), "created");
  const reordered = { ...manifest, components: manifest.components.toReversed() };
  assert.equal(store.writeManifest(version, reordered), "reused");
  writeFileSync(join(root, "releases", version, "manifest", "payload"), JSON.stringify(reordered));
  assert.equal(store.writeManifest(version, manifest), "reused");
  const different = structuredClone(manifest);
  different.components.find(({ id }) => id === objectId).digest = digestBytes(Buffer.from("different"));
  assert.throws(() => store.writeManifest(version, different), ConflictError);
  assert.throws(() => store.writeManifest("0.18.77-iso.2", manifest), /must match/);
  assert.deepEqual(store.readManifest(version), reordered);
  assertNoTemporaryFiles(root);
});

test("deployment compare-and-swap increments revision and refuses stale or duplicate writes", (t) => {
  const { root, store } = fixture(t);
  const record = { id, active: { type: "stable", version: "0.18.76" } };
  assert.equal(store.readDeployment(id), null);
  assert.equal(store.fingerprintDeployment(id), store.stableFingerprint());
  const first = store.writeDeployment(id, record, { expectedRevision: null });
  assert.deepEqual(first, { ...record, revision: 1 });
  const firstFingerprint = store.fingerprintDeployment(id);
  assert.match(firstFingerprint, /^sha256:[a-f0-9]{64}$/);
  assert.throws(() => store.writeDeployment(id, record, { expectedRevision: null }), ConflictError);
  assert.equal(store.fingerprintDeployment(id), firstFingerprint);
  const second = store.writeDeployment(id, first, { expectedRevision: 1 });
  assert.deepEqual(second, { ...record, revision: 2 });
  assert.throws(() => store.writeDeployment(id, first, { expectedRevision: 1 }), ConflictError);
  assert.deepEqual(store.readDeployment(id), second);
  assert.notEqual(store.fingerprintDeployment(id), firstFingerprint);
  assertNoTemporaryFiles(root);
});

test("unsafe component ids, non-isolated versions and non-opaque ids cannot access the filesystem", (t) => {
  const { root, store } = fixture(t);
  for (const invalid of [
    "../escape", "image/../escape", "image/./name", ["", "absolute"].join("/"),
    "image\\escape", "image//name", "image/", "", ["C:", "name"].join("/"),
  ]) {
    assert.throws(() => store.putObject(version, invalid, bytes), /Invalid component id/);
    assert.throws(() => store.readObject(version, invalid), /Invalid component id/);
  }
  for (const invalid of ["../0.18.77-iso.1", "0.18.77", "0.18.77-iso.01"]) {
    assert.throws(() => store.putObject(invalid, objectId, bytes), /isolated release version/);
    assert.throws(() => store.readManifest(invalid), /isolated release version/);
  }
  for (const invalid of ["named-prod", "dep_../../escape", "dep_ABC123", "dep_short"]) {
    assert.throws(() => store.readDeployment(invalid), /opaque deployment id/);
    assert.throws(() => store.writeDeployment(invalid, {}, { expectedRevision: null }), /opaque deployment id/);
    assert.throws(() => store.fingerprintDeployment(invalid), /opaque deployment id/);
  }
  assert.deepEqual(readdirSync(root), []);
});

test("stable defaults can only be read and fingerprinted by raw bytes", (t) => {
  const { root, store } = fixture(t);
  assert.deepEqual(Object.keys(store).sort(), [
    "fingerprintDeployment", "putObject", "readDeployment", "readManifest", "readObject", "readStableDefaults",
    "stableFingerprint", "writeDeployment", "writeManifest",
  ]);
  assert.equal(store.writeStableDefaults, undefined);
  assert.equal(store.readStableDefaults(), null);
  const absence = store.stableFingerprint();
  assert.equal(store.stableFingerprint(), absence);
  const path = join(root, "stable.json");
  const raw = '{ "chartVersion": "0.18.76" }\n';
  writeFileSync(path, raw);
  assert.deepEqual(store.readStableDefaults(), { chartVersion: "0.18.76" });
  assert.equal(store.stableFingerprint(), digestBytes(raw));
  writeFileSync(path, raw.trim());
  assert.equal(store.stableFingerprint(), digestBytes(raw.trim()));
});

const controlId = "dep_control";

function seedDefaults(root, store) {
  writeFileSync(join(root, "stable.json"), '{"chartVersion":"0.18.76"}\n');
  return store.stableFingerprint();
}

test("an orphaned lock blocks only its deployment's writers and never exposes staged data", (t) => {
  const { root, store } = fixture(t);
  const committed = store.writeDeployment(id, { id, label: "committed" }, { expectedRevision: null });
  const fingerprint = store.fingerprintDeployment(id);
  const lock = join(root, "deployments", `${id}.json.lock`);
  mkdirSync(lock);
  writeFileSync(join(lock, "next.json"), JSON.stringify({ id, revision: 2, label: "staged" }));
  assert.throws(() => store.writeDeployment(id, committed, { expectedRevision: 1 }), ConflictError);
  assert.deepEqual(store.readDeployment(id), committed);
  assert.equal(store.fingerprintDeployment(id), fingerprint);
  const other = store.writeDeployment(controlId, { id: controlId }, { expectedRevision: null });
  assert.deepEqual(store.readDeployment(controlId), other);
  rmSync(lock, { recursive: true });
  assert.equal(store.writeDeployment(id, committed, { expectedRevision: 1 }).revision, 2);
});

test("stable.json linked to a deployment is refused and stable defaults stay untouched", (t) => {
  const { root, store } = fixture(t);
  const stableFingerprint = seedDefaults(root, store);
  const committed = store.writeDeployment(id, { id }, { expectedRevision: null });
  const stable = join(root, "stable.json");
  const original = join(root, "original-stable.json");
  renameSync(stable, original);
  symlinkSync(join("deployments", `${id}.json`), stable, "junction");
  assert.throws(() => store.readStableDefaults(), StoreIntegrityError);
  assert.throws(() => store.stableFingerprint(), StoreIntegrityError);
  assert.deepEqual(store.readDeployment(id), committed);
  assert.equal(digestBytes(readFileSync(original)), stableFingerprint);
  rmSync(stable);
  renameSync(original, stable);
  assert.equal(store.stableFingerprint(), stableFingerprint);
});

test("a deployment record linked to another is refused for reads and CAS", (t) => {
  const { root, store } = fixture(t);
  const stableFingerprint = seedDefaults(root, store);
  store.writeDeployment(controlId, { id: controlId }, { expectedRevision: null });
  const controlFingerprint = store.fingerprintDeployment(controlId);
  symlinkSync(`${controlId}.json`, join(root, "deployments", `${id}.json`), "junction");
  assert.throws(() => store.readDeployment(id), StoreIntegrityError);
  assert.throws(() => store.fingerprintDeployment(id), StoreIntegrityError);
  assert.throws(() => store.writeDeployment(id, { id }, { expectedRevision: 1 }), StoreIntegrityError);
  assert.equal(store.fingerprintDeployment(controlId), controlFingerprint);
  assert.equal(store.stableFingerprint(), stableFingerprint);
});

test("a releases directory linked elsewhere is refused for manifest and object reads and writes", (t) => {
  const { root, store } = fixture(t);
  const stableFingerprint = seedDefaults(root, store);
  const other = join(root, "other");
  mkdirSync(other);
  symlinkSync("other", join(root, "releases"), "junction");
  assert.throws(() => store.readManifest(version), StoreIntegrityError);
  assert.throws(() => store.writeManifest(version, manifestFixture()), StoreIntegrityError);
  assert.throws(() => store.readObject(version, objectId), StoreIntegrityError);
  assert.throws(() => store.putObject(version, objectId, bytes), StoreIntegrityError);
  assert.deepEqual(readdirSync(other), []);
  assert.equal(store.stableFingerprint(), stableFingerprint);
});

test("the store root itself may not be a symlink, even with a trailing separator", (t) => {
  const { root, store } = fixture(t);
  const stableFingerprint = seedDefaults(root, store);
  const link = join(root, "linked-root");
  symlinkSync(".", link, "junction");
  const linkedStore = createFileStore(`${link}/`);
  assert.throws(() => linkedStore.readStableDefaults(), StoreIntegrityError);
  assert.throws(() => linkedStore.writeDeployment(id, { id }, { expectedRevision: null }), StoreIntegrityError);
  assert.equal(store.stableFingerprint(), stableFingerprint);
});

test("a non-file target and a deployment record with the wrong stored id are refused", (t) => {
  const { root, store } = fixture(t);
  const path = join(root, "deployments", `${id}.json`);
  mkdirSync(path, { recursive: true });
  assert.throws(() => store.readDeployment(id), StoreIntegrityError);
  assert.throws(() => store.writeDeployment(id, { id }, { expectedRevision: null }), StoreIntegrityError);
  rmSync(path, { recursive: true });
  writeFileSync(path, JSON.stringify({ id: controlId, revision: 1 }));
  const before = store.fingerprintDeployment(id);
  assert.throws(() => store.readDeployment(id), StoreIntegrityError);
  assert.throws(() => store.writeDeployment(id, { id }, { expectedRevision: 1 }), StoreIntegrityError);
  assert.equal(store.fingerprintDeployment(id), before);
});
