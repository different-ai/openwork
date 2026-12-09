import assert from "node:assert/strict";
import test from "node:test";
import { EE_IMAGES } from "../../../.github/scripts/ee-image-inputs.mjs";
import constants from "../../../constants.json" with { type: "json" };
import {
  MANIFEST_KIND,
  MANIFEST_SCHEMA_VERSION,
  buildManifest,
  componentGroup,
  digestBytes,
  manifestDigest,
  requiredComponentIds,
  serializeManifest,
  validateManifest,
  verifyInventory,
} from "./manifest.mjs";

const version = "3.4.5-iso.2";
const sourceSha = "a".repeat(40);
const chartId = "chart/openwork-ee";
const awsBundleId = "managed/aws/bundle";
const runtimeId = "runtime/opencode-v1";
const bytesFor = (id) => Buffer.from(`object for ${id}`);
const pins = {
  [runtimeId]: constants.opencodeVersion,
  "runtime/opencode-v2": constants.opencodeV2Version,
};

function artifact(id) {
  return { id, version, sourceSha, digest: digestBytes(bytesFor(id)) };
}

function notApplicable(id) {
  return { id, notApplicable: "Outside the scope of this release." };
}

function componentsFor(groups) {
  return requiredComponentIds().map((id) => {
    const group = componentGroup(id);
    if (group === "runtime") return { id, pin: pins[id] };
    return groups.includes(group) ? artifact(id) : notApplicable(id);
  });
}

function fixture(groups = ["images", "chart", "managed/aws"]) {
  return buildManifest({ version, sourceSha, components: componentsFor(groups) });
}

function find(manifest, id = chartId) {
  return manifest.components.find((component) => component.id === id);
}

function replace(manifest, id, replacement) {
  const index = manifest.components.findIndex((component) => component.id === id);
  assert.notEqual(index, -1);
  manifest.components[index] = replacement;
}

function rejects(manifest, expected) {
  const result = validateManifest(manifest);
  assert.equal(result.ok, false);
  assert.match(result.problems.join("\n"), expected);
}

const idsByGroup = {
  images: EE_IMAGES.map(({ image }) => `image/${image}`),
  chart: [chartId],
  "managed/aws": [awsBundleId, "managed/aws/template"],
  "managed/gcp": ["managed/gcp/bundle", "managed/gcp/template"],
  "desktop/mac": [
    "arm64-dmg", "arm64-zip", "arm64-dmg-blockmap", "arm64-zip-blockmap",
    "x64-dmg", "x64-zip", "x64-dmg-blockmap", "x64-zip-blockmap", "update-manifest",
  ].map((name) => `desktop/enterprise/mac/${name}`),
  "desktop/win": [
    "x64-exe", "arm64-exe", "x64-exe-blockmap", "arm64-exe-blockmap", "update-manifest",
  ].map((name) => `desktop/enterprise/win/${name}`),
  "desktop/linux": [
    "x64-appimage", "arm64-appimage", "x64-tar-gz", "arm64-tar-gz", "update-manifest-x64", "update-manifest-arm64",
  ].map((name) => `desktop/enterprise/linux/${name}`),
  runtime: Object.keys(pins),
};

test("lists the full inventory, including every EE image, in sorted order", () => {
  assert.deepEqual(requiredComponentIds(), Object.values(idsByGroup).flat().sort());
  for (const [group, ids] of Object.entries(idsByGroup)) {
    for (const id of ids) assert.equal(componentGroup(id), group);
  }
  assert.throws(() => componentGroup("image/unlisted"), /Unknown component id/);
});

test("builds a complete manifest for one version and source commit", () => {
  const components = componentsFor(Object.keys(idsByGroup)).reverse();
  const manifest = buildManifest({ version, sourceSha, components });
  assert.deepEqual(manifest, {
    schemaVersion: MANIFEST_SCHEMA_VERSION,
    kind: MANIFEST_KIND,
    version,
    tag: "isolated/3.4.5-iso.2",
    sourceSha,
    successor: "3.4.5",
    components: components.toReversed(),
  });
  assert.notEqual(manifest.components[0], components.at(-1));
  assert.deepEqual(validateManifest(manifest), { ok: true, problems: [] });
});

test("build reports every validation problem at once", () => {
  const invalidComponents = componentsFor(["managed/aws"]).filter(({ id }) => id !== awsBundleId);
  assert.throws(
    () => buildManifest({ version: "3.4.5", sourceSha: "not-a-sha", components: invalidComponents }),
    (error) => {
      assert.match(error.message, /version must be an isolated version/);
      assert.match(error.message, /sourceSha must be 40 lowercase hex/);
      assert.match(error.message, /Missing required component id: managed\/aws\/bundle/);
      assert.match(error.message, /sourceSha must match the manifest/);
      assert.match(error.message, /version must match the manifest/);
      return true;
    },
  );
});

for (const [field, invalid, expected] of [
  ["kind", "other", /Manifest kind/],
  ["schemaVersion", 2, /Manifest schemaVersion/],
  ["version", "3.4.5", /Manifest version must be an isolated version/],
  ["tag", "v3.4.5-iso.2", /Manifest tag must match/],
  ["successor", "3.4.6", /Manifest successor must match/],
  ["sourceSha", "A".repeat(40), /Manifest sourceSha must be 40 lowercase hex/],
  ["sourceSha", "a".repeat(39), /Manifest sourceSha must be 40 lowercase hex/],
  ["components", {}, /Manifest components must be an array/],
  ["extra", true, /Manifest has unknown field extra/],
]) {
  test(`rejects invalid manifest ${field}: ${JSON.stringify(invalid)}`, () => {
    rejects({ ...fixture(), [field]: invalid }, expected);
  });
}

test("rejects missing, unknown and duplicate component ids", () => {
  const manifest = fixture();
  manifest.components = manifest.components.filter(({ id }) => id !== chartId);
  manifest.components.push(artifact("chart/unlisted"), artifact(awsBundleId));
  rejects(manifest, /Missing required component id: chart\/openwork-ee/);
  rejects(manifest, /Component chart\/unlisted has an unknown component id/);
  rejects(manifest, /Duplicate component id: managed\/aws\/bundle/);
});

for (const [field, invalid, expected] of [
  ["version", "3.4.5-iso.3", /version must match the manifest/],
  ["sourceSha", "b".repeat(40), /sourceSha must match the manifest/],
  ["digest", "sha256:" + "F".repeat(64), /digest must be sha256:/],
  ["digest", "sha256:" + "f".repeat(63), /digest must be sha256:/],
  ["digest", "sha256:" + "f".repeat(64) + "\n", /digest must be sha256:/],
  ["digest", "sha512:" + "f".repeat(64), /digest must be sha256:/],
  ["repository", 42, /repository must be a string/],
  ["extra", true, /has unknown field extra/],
]) {
  test(`rejects invalid artifact ${field}: ${JSON.stringify(invalid)}`, () => {
    const manifest = fixture();
    find(manifest)[field] = invalid;
    rejects(manifest, expected);
  });
}

test("accepts repositories on images and chart artifacts only", () => {
  const manifest = fixture();
  find(manifest, idsByGroup.images[0]).repository = "registry.example/image";
  find(manifest).repository = "registry.example/chart";
  assert.deepEqual(validateManifest(manifest), { ok: true, problems: [] });
  find(manifest, awsBundleId).repository = "registry.example/bundle";
  rejects(manifest, /Component managed\/aws\/bundle has unknown field repository/);
});

test("rejects unknown fields on pins and not-applicable entries", () => {
  const manifest = fixture();
  find(manifest, runtimeId).digest = artifact(runtimeId).digest;
  find(manifest, "managed/gcp/template").pin = "2.0.0";
  rejects(manifest, /Component runtime\/opencode-v1 has unknown field digest/);
  rejects(manifest, /Component managed\/gcp\/template has unknown field notApplicable/);
});

test("rejects runtime artifacts, runtime absences and non-runtime pins", () => {
  const manifest = fixture();
  replace(manifest, runtimeId, artifact(runtimeId));
  replace(manifest, "runtime/opencode-v2", notApplicable("runtime/opencode-v2"));
  replace(manifest, chartId, { id: chartId, pin: "1.0.0" });
  rejects(manifest, /runtime\/opencode-v1 must use a runtime pin/);
  rejects(manifest, /runtime\/opencode-v2 may not be marked notApplicable/);
  rejects(manifest, /chart\/openwork-ee may not use a runtime pin/);
});

test("rejects empty pins and short not-applicable reasons", () => {
  const manifest = fixture();
  find(manifest, runtimeId).pin = "  ";
  find(manifest, "managed/gcp/template").notApplicable = " too short  ";
  rejects(manifest, /pin must be a non-empty version string/);
  rejects(manifest, /notApplicable reason must be at least 10 characters/);
});

test("rejects a partial component group", () => {
  const manifest = fixture();
  replace(manifest, awsBundleId, notApplicable(awsBundleId));
  rejects(manifest, /Group managed\/aws mixes artifacts and not-applicable entries/);
});

for (const group of ["images", "chart"]) {
  test(`rejects ${group} artifacts without the other`, () => {
    const manifest = fixture();
    manifest.components = componentsFor([group]);
    rejects(manifest, /Images and chart artifacts must be included together/);
  });
}

test("rejects a manifest with no artifacts", () => {
  const manifest = fixture();
  manifest.components = componentsFor([]);
  rejects(manifest, /Manifest must include at least one artifact/);
});

test("serializes and hashes consistently regardless of input key and component order", () => {
  const reorder = (record) => Object.fromEntries(Object.entries(record).reverse());
  const manifest = fixture();
  find(manifest).repository = "registry.example/chart";
  const reordered = reorder({ ...manifest, components: manifest.components.toReversed().map(reorder) });
  const serialized = serializeManifest(manifest);
  assert.equal(serialized, serializeManifest(reordered));
  assert.ok(serialized.endsWith("\n"));
  assert.deepEqual(JSON.parse(serialized), manifest);
  assert.equal(manifestDigest(manifest), manifestDigest(reordered));
  assert.equal(manifestDigest(manifest), digestBytes(Buffer.from(serialized)));
  find(reordered).digest = digestBytes(Buffer.from("different"));
  assert.notEqual(manifestDigest(manifest), manifestDigest(reordered));
  assert.equal(digestBytes(Buffer.from("abc")), "sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});

test("verifies all artifact bytes while skipping pins and not-applicable entries", async () => {
  const read = [];
  const manifest = fixture();
  const result = await verifyInventory(manifest, async ({ id }) => {
    read.push(id);
    return id === chartId ? Uint8Array.from(bytesFor(id)) : bytesFor(id);
  });
  assert.deepEqual(result, { ok: true, problems: [] });
  assert.deepEqual(read, manifest.components.filter(({ digest }) => digest).map(({ id }) => id));
});

test("reports both missing and tampered artifact bytes", async () => {
  const result = await verifyInventory(fixture(), ({ id }) => {
    if (id === chartId) return null;
    if (id === awsBundleId) return Buffer.from("tampered");
    return bytesFor(id);
  });
  assert.deepEqual(result, {
    ok: false,
    problems: ["Missing artifact: chart/openwork-ee.", "Digest mismatch for artifact: managed/aws/bundle."],
  });
});

test("validates the manifest before attempting any object reads", async () => {
  const manifest = { ...fixture(), sourceSha: "bad" };
  let reads = 0;
  const result = await verifyInventory(manifest, () => { reads += 1; });
  assert.deepEqual(result, validateManifest(manifest));
  assert.equal(reads, 0);
});
