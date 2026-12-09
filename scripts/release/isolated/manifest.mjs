import { createHash } from "node:crypto";
import { EE_IMAGES } from "../../../.github/scripts/ee-image-inputs.mjs";
import { isSourceSha, isolatedTagFor, parseIsolatedVersion } from "./identity.mjs";

export const MANIFEST_KIND = "openwork-isolated-release";
export const MANIFEST_SCHEMA_VERSION = 1;

const groups = {
  images: EE_IMAGES.map(({ image }) => `image/${image}`),
  chart: ["chart/openwork-ee"],
  "managed/aws": ["managed/aws/bundle", "managed/aws/template"],
  "managed/gcp": ["managed/gcp/bundle", "managed/gcp/template"],
  // The desktop release uploads archives and standalone updater blockmaps too.
  // AppImage blockmaps are embedded in the image, so they have no separate id.
  "desktop/mac": [
    "arm64-dmg", "arm64-dmg-blockmap", "arm64-zip", "arm64-zip-blockmap",
    "x64-dmg", "x64-dmg-blockmap", "x64-zip", "x64-zip-blockmap", "update-manifest",
  ].map((name) => `desktop/enterprise/mac/${name}`),
  "desktop/win": [
    "x64-exe", "x64-exe-blockmap", "arm64-exe", "arm64-exe-blockmap", "update-manifest",
  ].map((name) => `desktop/enterprise/win/${name}`),
  "desktop/linux": [
    "x64-appimage", "x64-tar-gz", "arm64-appimage", "arm64-tar-gz", "update-manifest-x64", "update-manifest-arm64",
  ].map((name) => `desktop/enterprise/linux/${name}`),
  runtime: ["runtime/opencode-v1", "runtime/opencode-v2"],
};
const groupById = new Map(Object.entries(groups).flatMap(([group, ids]) => ids.map((id) => [id, group])));
const manifestFields = ["schemaVersion", "kind", "version", "tag", "sourceSha", "successor", "components"];
const artifactFields = ["id", "version", "sourceSha", "digest"];
const repositoryArtifactFields = [...artifactFields, "repository"];
const pinFields = ["id", "pin"];
const notApplicableFields = ["id", "notApplicable"];
const digestPattern = /^sha256:[a-f0-9]{64}$/;

export function requiredComponentIds() {
  return [...groupById.keys()].sort();
}

export function componentGroup(id) {
  const group = groupById.get(id);
  if (!group) throw new Error(`Unknown component id: ${String(id)}.`);
  return group;
}

function isRecord(value) {
  if (value === null || typeof value !== "object") return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function componentForm(component) {
  if (Object.hasOwn(component, "pin")) return "pin";
  if (Object.hasOwn(component, "notApplicable")) return "notApplicable";
  return "artifact";
}

function componentFields(form, group) {
  if (form === "pin") return pinFields;
  if (form === "notApplicable") return notApplicableFields;
  return group === "images" || group === "chart" ? repositoryArtifactFields : artifactFields;
}

function checkFields(record, allowed, label, problems) {
  for (const field of Reflect.ownKeys(record)) {
    if (!allowed.includes(field)) problems.push(`${label} has unknown field ${String(field)}.`);
  }
}

export function validateManifest(manifest) {
  const problems = [];
  if (!isRecord(manifest)) return { ok: false, problems: ["Manifest must be an object."] };

  checkFields(manifest, manifestFields, "Manifest", problems);
  if (manifest.kind !== MANIFEST_KIND) problems.push(`Manifest kind must be ${MANIFEST_KIND}.`);
  if (manifest.schemaVersion !== MANIFEST_SCHEMA_VERSION) {
    problems.push(`Manifest schemaVersion must be ${MANIFEST_SCHEMA_VERSION}.`);
  }
  const version = parseIsolatedVersion(manifest.version);
  if (!version) {
    problems.push("Manifest version must be an isolated version (X.Y.Z-iso.N).");
  } else {
    if (manifest.tag !== isolatedTagFor(manifest.version)) problems.push("Manifest tag must match its version.");
    if (manifest.successor !== version.base) problems.push("Manifest successor must match its version's stable base.");
  }
  if (!isSourceSha(manifest.sourceSha)) problems.push("Manifest sourceSha must be 40 lowercase hex characters.");
  if (!Array.isArray(manifest.components)) problems.push("Manifest components must be an array.");

  const seenIds = new Set();
  const artifactGroups = new Set();
  const notApplicableGroups = new Set();
  for (const [index, component] of (Array.isArray(manifest.components) ? manifest.components : []).entries()) {
    if (!isRecord(component)) {
      problems.push(`Component at index ${index} must be an object.`);
      continue;
    }
    const { id } = component;
    const group = groupById.get(id);
    const label = typeof id === "string" ? `Component ${id}` : `Component at index ${index}`;
    if (!group) problems.push(`${label} has an unknown component id.`);
    if (typeof id === "string") {
      if (seenIds.has(id)) problems.push(`Duplicate component id: ${id}.`);
      seenIds.add(id);
    }

    const form = componentForm(component);
    checkFields(component, componentFields(form, group), label, problems);
    if (form === "pin") {
      if (group !== "runtime") problems.push(`${label} may not use a runtime pin.`);
      if (typeof component.pin !== "string" || component.pin.trim().length === 0) {
        problems.push(`${label} pin must be a non-empty version string.`);
      }
    } else if (form === "notApplicable") {
      if (group === "runtime") problems.push(`${label} may not be marked notApplicable.`);
      if (typeof component.notApplicable !== "string" || component.notApplicable.trim().length < 10) {
        problems.push(`${label} notApplicable reason must be at least 10 characters.`);
      }
      if (group) notApplicableGroups.add(group);
    } else {
      if (group === "runtime") problems.push(`${label} must use a runtime pin.`);
      if (group && group !== "runtime") artifactGroups.add(group);
      if (component.version !== manifest.version || !Object.hasOwn(component, "version")) {
        problems.push(`${label} version must match the manifest version.`);
      }
      if (component.sourceSha !== manifest.sourceSha || !Object.hasOwn(component, "sourceSha")) {
        problems.push(`${label} sourceSha must match the manifest sourceSha.`);
      }
      if (typeof component.digest !== "string" || !digestPattern.test(component.digest)) {
        problems.push(`${label} digest must be sha256: followed by 64 lowercase hex characters.`);
      }
      if (Object.hasOwn(component, "repository") && typeof component.repository !== "string") {
        problems.push(`${label} repository must be a string.`);
      }
    }
  }

  for (const id of requiredComponentIds()) {
    if (!seenIds.has(id)) problems.push(`Missing required component id: ${id}.`);
  }
  for (const group of artifactGroups) {
    if (notApplicableGroups.has(group)) problems.push(`Group ${group} mixes artifacts and not-applicable entries.`);
  }
  if (artifactGroups.has("images") !== artifactGroups.has("chart")) {
    problems.push("Images and chart artifacts must be included together.");
  }
  if (artifactGroups.size === 0) problems.push("Manifest must include at least one artifact.");
  return { ok: problems.length === 0, problems };
}

function assertValid(manifest) {
  const { ok, problems } = validateManifest(manifest);
  if (!ok) throw new Error(`Invalid isolated release manifest:\n- ${problems.join("\n- ")}`);
}

function orderedFields(record, fields) {
  return Object.fromEntries(fields.filter((field) => Object.hasOwn(record, field)).map((field) => [field, record[field]]));
}

function canonicalManifest(manifest) {
  const components = [...manifest.components]
    .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    .map((component) => orderedFields(component, componentFields(componentForm(component), componentGroup(component.id))));
  return orderedFields({ ...manifest, components }, manifestFields);
}

export function buildManifest({ version, sourceSha, components }) {
  const isolated = parseIsolatedVersion(version);
  const manifest = {
    schemaVersion: MANIFEST_SCHEMA_VERSION,
    kind: MANIFEST_KIND,
    version,
    tag: isolated ? isolatedTagFor(version) : null,
    sourceSha,
    successor: isolated?.base ?? null,
    components,
  };
  assertValid(manifest);
  return canonicalManifest(manifest);
}

export function serializeManifest(manifest) {
  assertValid(manifest);
  return JSON.stringify(canonicalManifest(manifest), null, 2) + "\n";
}

export function digestBytes(bytes) {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

export function manifestDigest(manifest) {
  return digestBytes(serializeManifest(manifest));
}

export async function verifyInventory(manifest, readObject) {
  const validation = validateManifest(manifest);
  if (!validation.ok) return validation;

  const problems = [];
  for (const component of canonicalManifest(manifest).components) {
    if (componentForm(component) !== "artifact") continue;
    const { id, digest } = component;
    let bytes;
    try {
      bytes = await readObject(component);
    } catch {
      problems.push(`Cannot read artifact: ${id}.`);
      continue;
    }
    if (bytes === null) problems.push(`Missing artifact: ${id}.`);
    else if (!(bytes instanceof Uint8Array)) problems.push(`Expected bytes for artifact: ${id}.`);
    else if (digestBytes(bytes) !== digest) problems.push(`Digest mismatch for artifact: ${id}.`);
  }
  return { ok: problems.length === 0, problems };
}
