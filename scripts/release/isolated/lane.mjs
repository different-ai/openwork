import { types } from "node:util";
import { compareReleaseVersions, isCanonicalStableVersion, parseIsolatedVersion, validateOrderingWindow } from "./identity.mjs";
import { digestBytes, manifestDigest, serializeManifest, validateManifest, verifyInventory } from "./manifest.mjs";
import { StoreIntegrityError } from "./store.mjs";

export class LaneError extends Error {
  constructor(code, problems) {
    super(problems.join("\n"));
    this.name = "LaneError";
    this.code = code;
    this.problems = problems;
  }
}

function refuse(code, ...problems) {
  throw new LaneError(code, problems);
}

function checkDeploymentId(id) {
  if (typeof id !== "string" || !/^dep_[a-z0-9]{6,32}$/.test(id)) {
    refuse("deployment_id", "Expected an opaque deployment id.");
  }
}

function getDeployment(store, id) {
  checkDeploymentId(id);
  const record = store.readDeployment(id);
  if (!record) refuse("deployment_missing", "Deployment is not registered.");
  return record;
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !types.isProxy(value)
    && [Object.prototype, null].includes(Object.getPrototypeOf(value));
}

function ownData(object, field) {
  const descriptor = Object.getOwnPropertyDescriptor(object, field);
  return descriptor && Object.hasOwn(descriptor, "value") ? descriptor.value : undefined;
}

function checkApproval(approval, { action, deploymentId, target, revision }) {
  if (!isPlainObject(approval)) refuse("approval", "Expected an approval object with own data fields.");
  const approved = Object.fromEntries(["requestedBy", "approvedBy", "reason", "action", "deploymentId", "target", "revision"]
    .map((field) => [field, ownData(approval, field)]));
  const { requestedBy, approvedBy, reason } = approved;
  if (![requestedBy, approvedBy].every((id) => typeof id === "string" && /^[a-z0-9][a-z0-9._-]{1,63}$/.test(id))) {
    refuse("approval", "Requester and approver must be canonical lowercase ids.");
  }
  if (requestedBy === approvedBy) refuse("approval", "Requester and approver must be different.");
  if (typeof reason !== "string" || [...reason.replace(/\s/g, "")].length < 10) {
    refuse("approval", "Approval reason must have at least 10 non-space characters.");
  }
  if (approved.action !== action || approved.deploymentId !== deploymentId || approved.target !== target
      || !Number.isSafeInteger(revision) || approved.revision !== revision) {
    refuse("approval", "Approval must match the action, deployment, target, and current revision.");
  }
  return { requestedBy, approvedBy, reason, revision };
}

function checkTimestamp(now) {
  if (typeof now === "string") {
    const date = new Date(now);
    if (Number.isFinite(date.getTime()) && date.toISOString() === now) return;
  }
  refuse("timestamp", "Expected a canonical ISO timestamp.");
}

function readManifest(store, version) {
  if (!parseIsolatedVersion(version)) refuse("version", "Expected an isolated release version.");
  try {
    return store.readManifest(version);
  } catch (error) {
    if (error instanceof SyntaxError) refuse("manifest", "Stored release manifest is not valid JSON.");
    throw error;
  }
}

function checkedManifestDigest(manifest, version) {
  const validation = validateManifest(manifest);
  if (!validation.ok) throw new LaneError("manifest", validation.problems);
  if (manifest.version !== version) refuse("manifest", "Stored manifest does not match its release version.");
  return manifestDigest(manifest);
}

function getIsolatedRelease(store, version) {
  const manifest = readManifest(store, version);
  if (manifest === null) refuse("not_selectable", "Release has no completed manifest.");
  const digest = checkedManifestDigest(manifest, version);
  return { type: "isolated", version, manifestDigest: digest, manifest };
}

async function checkInventory(store, manifest) {
  const result = await verifyInventory(manifest, ({ id }) => store.readObject(manifest.version, id));
  if (!result.ok) throw new LaneError("inventory", result.problems);
}

async function verifyPinnedRelease(store, active) {
  let release;
  try {
    release = getIsolatedRelease(store, active.version);
  } catch (error) {
    if (error instanceof LaneError) throw new LaneError("manifest_conflict", error.problems);
    if (error instanceof StoreIntegrityError) refuse("manifest_conflict", "Stored manifest path failed integrity checks.");
    throw error;
  }
  if (release.manifestDigest !== active.manifestDigest) {
    refuse("manifest_conflict", "Stored manifest digest no longer matches the selected release.");
  }
  await checkInventory(store, release.manifest);
  return release;
}

function transition(store, record, { action, active, lastKnownGood, approval, now, lastKnownGoodKept }) {
  const entry = { at: now, action, from: record.active, to: active, ...approval };
  if (lastKnownGoodKept) entry.lastKnownGoodKept = true;
  return store.writeDeployment(record.id, {
    ...record,
    active,
    lastKnownGood,
    history: [...record.history, entry],
  }, { expectedRevision: record.revision });
}

export function registerDeployment(store, { id, kind, runningVersion, now }) {
  checkTimestamp(now);
  checkDeploymentId(id);
  if (kind !== "managed" && kind !== "self-deployed") {
    refuse("deployment_kind", "Expected a managed or self-deployed deployment.");
  }
  if (!isCanonicalStableVersion(runningVersion)) refuse("version", "Expected a canonical stable version.");
  if (store.readDeployment(id) !== null) refuse("deployment_exists", "Deployment is already registered.");
  return store.writeDeployment(id, {
    id,
    kind,
    active: { type: "stable", version: runningVersion },
    lastKnownGood: null,
    history: [],
  }, { expectedRevision: null });
}

export async function publishRelease(store, { manifest, objects, stableVersions }) {
  const validation = validateManifest(manifest);
  if (!validation.ok) throw new LaneError("manifest", validation.problems);
  // Snapshot the approved manifest before calling an asynchronous object source.
  const release = JSON.parse(serializeManifest(manifest));
  const { version } = release;
  const ordering = validateOrderingWindow({ version, stableVersions });
  if (!ordering.ok) throw new LaneError("ordering", ordering.problems);
  const digest = manifestDigest(release);
  const existing = readManifest(store, version);
  if (existing !== null && checkedManifestDigest(existing, version) !== digest) {
    refuse("manifest_conflict", "Version already has a different manifest.");
  }
  if (!(objects instanceof Map) && typeof objects !== "function") {
    refuse("inventory", "Expected an artifact map or object source.");
  }
  const counts = { created: 0, reused: 0 };
  for (const component of release.components) {
    if (!Object.hasOwn(component, "digest")) continue;
    const { id } = component;
    const bytes = objects instanceof Map ? objects.get(id) : await objects({ ...component });
    if (!(bytes instanceof Uint8Array)) refuse("inventory", `Expected bytes for artifact: ${id}.`);
    const staged = Buffer.from(bytes);
    if (digestBytes(staged) !== component.digest) refuse("inventory", `Digest mismatch for artifact: ${id}.`);
    counts[store.putObject(version, id, staged)] += 1;
  }
  await checkInventory(store, release);
  store.writeManifest(version, release);
  return { version, manifestDigest: digest, objects: counts };
}

export async function isSelectable(store, version) {
  try {
    const { manifest } = getIsolatedRelease(store, version);
    await checkInventory(store, manifest);
    return true;
  } catch (error) {
    if (error instanceof LaneError) return false;
    throw error;
  }
}

export async function assignRelease(store, { deploymentId, version, approval, now }) {
  checkTimestamp(now);
  const record = getDeployment(store, deploymentId);
  const approved = checkApproval(approval, { action: "assign", deploymentId, target: version, revision: record.revision });
  const { manifest, ...active } = getIsolatedRelease(store, version);
  if (compareReleaseVersions(record.active.version, version) >= 0) {
    refuse("ordering", "Isolated release must sort above the deployment's active version.");
  }
  await checkInventory(store, manifest);
  let lastKnownGood = record.active;
  let lastKnownGoodKept = false;
  if (record.active.type === "isolated") {
    try {
      await verifyPinnedRelease(store, record.active);
    } catch (error) {
      if (!(error instanceof LaneError)) throw error;
      lastKnownGood = record.lastKnownGood;
      lastKnownGoodKept = true;
    }
  }
  return transition(store, record, { action: "assign", active, lastKnownGood, approval: approved, now, lastKnownGoodKept });
}

export async function rollbackDeployment(store, { deploymentId, approval, now }) {
  checkTimestamp(now);
  const record = getDeployment(store, deploymentId);
  const active = record.lastKnownGood;
  if (active === null) refuse("no_last_known_good", "Deployment has no last known good release.");
  const approved = checkApproval(approval, { action: "rollback", deploymentId, target: active.version, revision: record.revision });
  if (active.type === "isolated") await verifyPinnedRelease(store, active);
  return transition(store, record, { action: "rollback", active, lastKnownGood: null, approval: approved, now });
}

export async function returnToStable(store, { deploymentId, stableVersion, migrationPreflight, approval, now }) {
  checkTimestamp(now);
  const record = getDeployment(store, deploymentId);
  if (record.active.type !== "isolated") refuse("not_isolated", "Deployment is not on an isolated release.");
  if (!isCanonicalStableVersion(stableVersion)) refuse("version", "Expected a canonical stable version.");
  const isolatedVersion = parseIsolatedVersion(record.active.version);
  if (!isolatedVersion) refuse("manifest_conflict", "Invalid pinned isolated version.");
  if (compareReleaseVersions(stableVersion, isolatedVersion.base) < 0) {
    refuse("ordering", "Stable release must be at or above the isolated release's successor.");
  }
  const approved = checkApproval(approval, { action: "return", deploymentId, target: stableVersion, revision: record.revision });
  if (!isPlainObject(migrationPreflight)) refuse("migration_history", "Expected a plain migration preflight object.");
  const preflight = Object.fromEntries(["ok", "state", "stableRevision", "isolatedRevision", "problems"]
    .map((field) => [field, ownData(migrationPreflight, field)]));
  if (preflight.ok !== true || !["identical", "stable-ahead"].includes(preflight.state)
      || preflight.stableRevision !== `v${stableVersion}`) {
    const problems = !types.isProxy(preflight.problems) && Array.isArray(preflight.problems)
      ? Object.getOwnPropertyNames(preflight.problems)
        .filter((field) => /^(0|[1-9][0-9]*)$/.test(field))
        .map((field) => ownData(preflight.problems, field)).filter((value) => typeof value === "string")
      : [];
    if (problems.length) throw new LaneError("migration_history", problems);
    refuse("migration_history", "Migration preflight did not pass for this stable revision.");
  }
  const { manifest } = await verifyPinnedRelease(store, record.active);
  if (preflight.isolatedRevision !== manifest.sourceSha && preflight.isolatedRevision !== `isolated/${record.active.version}`) {
    refuse("migration_history", "Migration preflight does not match the active isolated revision.");
  }
  const active = { type: "stable", version: stableVersion };
  return transition(store, record, { action: "return", active, lastKnownGood: record.active, approval: approved, now });
}

export async function resolveDeployment(store, deploymentId) {
  const { active } = getDeployment(store, deploymentId);
  if (active.type === "stable") return { ...active, defaults: store.readStableDefaults() };
  return verifyPinnedRelease(store, active);
}

export function referencedVersions(store, deploymentIds) {
  const versions = new Set();
  for (const id of deploymentIds) {
    checkDeploymentId(id);
    const record = store.readDeployment(id);
    for (const target of [record?.active, record?.lastKnownGood]) {
      if (target?.type === "isolated") versions.add(target.version);
    }
  }
  return [...versions].sort(compareReleaseVersions);
}
