import { createHash } from "node:crypto";
import { types } from "node:util";
import { EE_IMAGES } from "../../../.github/scripts/ee-image-inputs.mjs";
import { isCanonicalStableVersion, isSourceSha, isolatedTagFor, parseIsolatedVersion } from "./identity.mjs";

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
const pinPattern = /^v?(\d+\.\d+\.\d+)(?:-[a-zA-Z0-9]+(?:\.[a-zA-Z0-9]+)*)?$/;
const maxProblems = 50;

export function requiredComponentIds() {
  return [...groupById.keys()].sort();
}

export function componentGroup(id) {
  const group = groupById.get(id);
  if (!group) throw new Error(`Unknown component id: ${String(id)}.`);
  return group;
}

function readRecord(value, label, report) {
  if (value === null || typeof value !== "object" || types.isProxy(value) || Array.isArray(value)
      || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    report(`${label} must be a plain object.`);
    return null;
  }
  const record = Object.create(null);
  for (const field of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, field);
    if (typeof field !== "string" || !descriptor.enumerable || !Object.hasOwn(descriptor, "value")) {
      report(`${label} field ${String(field)} must be an enumerable string-keyed data property.`);
    } else {
      record[field] = descriptor.value;
    }
  }
  return record;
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

function checkFields(record, allowed, label, report) {
  for (const field of Object.keys(record)) {
    if (!allowed.includes(field)) report(`${label} has unknown field ${field}.`);
  }
}

export function validateManifest(manifest) {
  const problems = [];
  let problemCount = 0;
  const report = (problem) => {
    problemCount += 1;
    if (problems.length < maxProblems) problems.push(problem);
  };
  const record = readRecord(manifest, "Manifest", report);
  if (!record) return { ok: false, problems };

  checkFields(record, manifestFields, "Manifest", report);
  if (record.kind !== MANIFEST_KIND) report(`Manifest kind must be ${MANIFEST_KIND}.`);
  if (record.schemaVersion !== MANIFEST_SCHEMA_VERSION) {
    report(`Manifest schemaVersion must be ${MANIFEST_SCHEMA_VERSION}.`);
  }
  const version = parseIsolatedVersion(record.version);
  if (!version) {
    report("Manifest version must be an isolated version (X.Y.Z-iso.N).");
  } else {
    if (record.tag !== isolatedTagFor(record.version)) report("Manifest tag must match its version.");
    if (record.successor !== version.base) report("Manifest successor must match its version's stable base.");
  }
  if (!isSourceSha(record.sourceSha)) report("Manifest sourceSha must be 40 lowercase hex characters.");
  const components = !types.isProxy(record.components) && Array.isArray(record.components) ? record.components : [];
  if (components !== record.components) report("Manifest components must be an array.");

  const seenIds = new Set();
  const seenRepositories = new Map();
  const artifactGroups = new Set();
  const notApplicableGroups = new Set();
  for (let index = 0; index < components.length; index += 1) {
    const entry = Object.getOwnPropertyDescriptor(components, index);
    const indexLabel = `Component at index ${index}`;
    if (!entry || !Object.hasOwn(entry, "value")) {
      report(`${indexLabel} must be an own data entry.`);
      continue;
    }
    const component = readRecord(entry.value, indexLabel, report);
    if (!component) continue;
    const { id } = component;
    const group = groupById.get(id);
    const label = typeof id === "string" ? `Component ${id}` : indexLabel;
    if (!group) report(`${label} has an unknown component id.`);
    if (typeof id === "string") {
      if (seenIds.has(id)) report(`Duplicate component id: ${id}.`);
      seenIds.add(id);
    }

    const form = componentForm(component);
    checkFields(component, componentFields(form, group), label, report);
    if (form === "pin") {
      if (group !== "runtime") report(`${label} may not use a runtime pin.`);
      const pin = typeof component.pin === "string" ? pinPattern.exec(component.pin) : null;
      if (!pin || !isCanonicalStableVersion(pin[1])) {
        report(`${label} pin must be an exact version (v optional, X.Y.Z with optional prerelease).`);
      }
    } else if (form === "notApplicable") {
      if (group === "runtime") report(`${label} may not be marked notApplicable.`);
      if (typeof component.notApplicable !== "string" || component.notApplicable.trim().length < 10) {
        report(`${label} notApplicable reason must be at least 10 characters.`);
      }
      if (group) notApplicableGroups.add(group);
    } else {
      if (group === "runtime") report(`${label} must use a runtime pin.`);
      if (group && group !== "runtime") artifactGroups.add(group);
      if (component.version !== record.version || !Object.hasOwn(component, "version")) {
        report(`${label} version must match the manifest version.`);
      }
      if (component.sourceSha !== record.sourceSha || !Object.hasOwn(component, "sourceSha")) {
        report(`${label} sourceSha must match the manifest sourceSha.`);
      }
      if (typeof component.digest !== "string" || !digestPattern.test(component.digest)) {
        report(`${label} digest must be sha256: followed by 64 lowercase hex characters.`);
      }
      if (Object.hasOwn(component, "repository")) {
        if (typeof component.repository !== "string") {
          report(`${label} repository must be a string.`);
        } else if (group === "images" || group === "chart") {
          const repository = component.repository.toLowerCase().replace(/\/+$/, "");
          if (seenRepositories.has(repository)) {
            report(`${label} has a duplicate repository shared with ${seenRepositories.get(repository)}: ${component.repository}.`);
          } else {
            seenRepositories.set(repository, id);
          }
        }
      }
    }
  }

  for (const id of requiredComponentIds()) {
    if (!seenIds.has(id)) report(`Missing required component id: ${id}.`);
  }
  for (const group of artifactGroups) {
    if (notApplicableGroups.has(group)) report(`Group ${group} mixes artifacts and not-applicable entries.`);
  }
  if (artifactGroups.has("images") !== artifactGroups.has("chart")) {
    report("Images and chart artifacts must be included together.");
  }
  if (artifactGroups.size === 0) report("Manifest must include at least one artifact.");
  if (problemCount > maxProblems) {
    problems[maxProblems - 1] = `${problemCount - maxProblems + 1} more problems omitted.`;
  }
  return { ok: problemCount === 0, problems };
}

function assertValid(manifest) {
  const { ok, problems } = validateManifest(manifest);
  if (!ok) throw new Error(`Invalid isolated release manifest:\n- ${problems.join("\n- ")}`);
}

function orderedFields(record, fields) {
  return Object.fromEntries(fields.filter((field) => Object.hasOwn(record, field)).map((field) => [field, record[field]]));
}

function canonicalManifest(manifest) {
  const components = Array.from({ length: manifest.components.length }, (_, index) => manifest.components[index])
    .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    .map((component) => orderedFields(component, componentFields(componentForm(component), componentGroup(component.id))));
  return {
    schemaVersion: manifest.schemaVersion,
    kind: manifest.kind,
    version: manifest.version,
    tag: manifest.tag,
    sourceSha: manifest.sourceSha,
    successor: manifest.successor,
    components,
  };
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
    else if (!types.isUint8Array(bytes)) problems.push(`Expected bytes for artifact: ${id}.`);
    else if (digestBytes(bytes) !== digest) problems.push(`Digest mismatch for artifact: ${id}.`);
  }
  return { ok: problems.length === 0, problems };
}
