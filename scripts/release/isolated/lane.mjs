import { compareReleaseVersions, isCanonicalStableVersion, parseIsolatedVersion, validateOrderingWindow } from "./identity.mjs";
import { manifestDigest, serializeManifest, validateManifest, verifyInventory } from "./manifest.mjs";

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

function checkApproval(approval) {
  const problems = [];
  const clean = Object.fromEntries(["requestedBy", "approvedBy", "reason"].map((field) => {
    const value = typeof approval?.[field] === "string" ? approval[field].trim() : "";
    if (!value) problems.push(`Approval requires ${field}.`);
    return [field, value];
  }));
  if (clean.requestedBy && clean.requestedBy === clean.approvedBy) {
    problems.push("Requester and approver must be different.");
  }
  if (problems.length) throw new LaneError("approval", problems);
  return clean;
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

function getIsolatedRelease(store, version, expectedDigest) {
  const manifest = readManifest(store, version);
  if (manifest === null) refuse("not_selectable", "Release has no completed manifest.");
  const digest = checkedManifestDigest(manifest, version);
  if (expectedDigest !== undefined && digest !== expectedDigest) {
    refuse("manifest_conflict", "Stored manifest digest no longer matches the selected release.");
  }
  return { type: "isolated", version, manifestDigest: digest, manifest };
}

async function checkInventory(store, manifest) {
  const result = await verifyInventory(manifest, ({ id }) => store.readObject(manifest.version, id));
  if (!result.ok) throw new LaneError("inventory", result.problems);
}

function transition(store, record, { action, active, lastKnownGood, approval, now }) {
  const entry = { at: now, action, from: record.active, to: active, ...approval };
  return store.writeDeployment(record.id, {
    ...record,
    active,
    lastKnownGood,
    history: [...record.history, entry],
  }, { expectedRevision: record.revision });
}

export function registerDeployment(store, { id, kind, runningVersion }) {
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
  const ordering = validateOrderingWindow({ version: manifest?.version, stableVersions });
  if (!validation.ok) throw new LaneError("manifest", [...validation.problems, ...ordering.problems]);
  if (!ordering.ok) throw new LaneError("ordering", ordering.problems);

  // Snapshot the approved manifest before calling an asynchronous object source.
  const release = JSON.parse(serializeManifest(manifest));
  const { version } = release;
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
    counts[store.putObject(version, id, bytes)] += 1;
  }
  await checkInventory(store, release);
  store.writeManifest(version, release);
  return { version, manifestDigest: digest, objects: counts };
}

export function isSelectable(store, version) {
  return readManifest(store, version) !== null;
}

export async function assignRelease(store, { deploymentId, version, approval, now }) {
  const record = getDeployment(store, deploymentId);
  const approved = checkApproval(approval);
  const { manifest, ...active } = getIsolatedRelease(store, version);
  if (compareReleaseVersions(record.active.version, version) >= 0) {
    refuse("ordering", "Isolated release must sort above the deployment's active version.");
  }
  await checkInventory(store, manifest);
  return transition(store, record, { action: "assign", active, lastKnownGood: record.active, approval: approved, now });
}

export async function rollbackDeployment(store, { deploymentId, approval, now }) {
  const record = getDeployment(store, deploymentId);
  const approved = checkApproval(approval);
  const active = record.lastKnownGood;
  if (active === null) refuse("no_last_known_good", "Deployment has no last known good release.");
  if (active.type === "isolated") {
    const { manifest } = getIsolatedRelease(store, active.version, active.manifestDigest);
    await checkInventory(store, manifest);
  }
  return transition(store, record, { action: "rollback", active, lastKnownGood: null, approval: approved, now });
}

export function returnToStable(store, { deploymentId, stableVersion, migrationPreflight, approval, now }) {
  const record = getDeployment(store, deploymentId);
  if (record.active.type !== "isolated") refuse("not_isolated", "Deployment is not on an isolated release.");
  if (!isCanonicalStableVersion(stableVersion)) refuse("version", "Expected a canonical stable version.");
  const successor = parseIsolatedVersion(record.active.version).base;
  if (compareReleaseVersions(stableVersion, successor) < 0) {
    refuse("ordering", "Stable release must be at or above the isolated release's successor.");
  }
  if (migrationPreflight === null || typeof migrationPreflight !== "object" || migrationPreflight.ok !== true) {
    const problems = Array.isArray(migrationPreflight?.problems)
      ? migrationPreflight.problems
      : ["Migration preflight did not pass."];
    throw new LaneError("migration_history", problems);
  }
  const approved = checkApproval(approval);
  const active = { type: "stable", version: stableVersion };
  return transition(store, record, { action: "return", active, lastKnownGood: record.active, approval: approved, now });
}

export function resolveDeployment(store, deploymentId) {
  const { active } = getDeployment(store, deploymentId);
  if (active.type === "stable") return { ...active, defaults: store.readStableDefaults() };
  return getIsolatedRelease(store, active.version, active.manifestDigest);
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
