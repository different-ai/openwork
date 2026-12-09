import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { parseIsolatedVersion } from "./identity.mjs";
import { digestBytes, serializeManifest } from "./manifest.mjs";

const absentFingerprint = "absent";

export class ConflictError extends Error {
  constructor(message) {
    super(message);
    this.name = "ConflictError";
  }
}

export class StoreIntegrityError extends Error {
  constructor(message) {
    super(message);
    this.name = "StoreIntegrityError";
  }
}

function checkPath(root, target, type) {
  const segments = relative(root, target).split(sep).filter(Boolean);
  let path = root;
  for (let i = 0; i <= segments.length; i += 1) {
    let stat;
    try {
      stat = lstatSync(path);
    } catch (error) {
      if (error.code === "ENOENT") return false;
      throw error;
    }
    if (stat.isSymbolicLink()) throw new StoreIntegrityError(`Symbolic links are not allowed: ${path}`);
    const expected = i === segments.length ? type : "directory";
    if (!(expected === "directory" ? stat.isDirectory() : stat.isFile())) {
      throw new StoreIntegrityError(`Expected a regular ${expected}: ${path}`);
    }
    if (i < segments.length) path = join(path, segments[i]);
  }
  return true;
}

function readBytes(root, file) {
  if (!checkPath(root, file, "file")) return null;
  return readFileSync(file);
}

function readJson(root, file) {
  const bytes = readBytes(root, file);
  return bytes === null ? null : JSON.parse(bytes.toString("utf8"));
}

function readDeploymentRecord(root, file, id) {
  const bytes = readBytes(root, file);
  if (bytes === null) return null;
  const record = JSON.parse(bytes.toString("utf8"));
  if (record?.id !== id) throw new StoreIntegrityError("Stored deployment id does not match its path.");
  return record;
}

function fingerprint(root, file) {
  const bytes = readBytes(root, file);
  return bytes === null ? absentFingerprint : digestBytes(bytes);
}

function objectName(id) {
  if (typeof id !== "string" || !id.split("/").every((segment) =>
    /^[a-zA-Z0-9._-]+$/.test(segment) && segment !== "." && segment !== "..")) {
    throw new TypeError("Invalid component id.");
  }
  // Hex preserves distinct ids on case-insensitive filesystems, even with slashes.
  return Buffer.from(id).toString("hex");
}

function createOnly(root, slot, bytes, normalizeStored = (stored) => stored) {
  const payload = join(slot, "payload");
  function reuse() {
    const stored = readBytes(root, payload);
    if (stored !== null && normalizeStored(stored).equals(bytes)) return "reused";
    throw new ConflictError("Stored bytes differ from the attempted write.");
  }
  if (checkPath(root, slot, "directory")) return reuse();

  const parent = dirname(slot);
  mkdirSync(parent, { recursive: true });
  const temporary = join(parent, `.tmp-${randomUUID()}`);
  checkPath(root, temporary, "directory");
  mkdirSync(temporary);
  try {
    const staged = join(temporary, "payload");
    checkPath(root, staged, "file");
    writeFileSync(staged, bytes, { flag: "wx" });
    // Renaming a file can overwrite a concurrent writer. Renaming a directory
    // containing the completed file cannot replace an existing nonempty slot.
    if (checkPath(root, slot, "directory")) return reuse();
    try {
      renameSync(temporary, slot);
      return "created";
    } catch (error) {
      if (error.code !== "EEXIST" && error.code !== "ENOTEMPTY") throw error;
      return reuse();
    }
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

function swapDeployment(root, file, id, record, expectedRevision) {
  checkPath(root, file, "file");
  const lock = `${file}.lock`;
  checkPath(root, lock, "directory");
  mkdirSync(dirname(file), { recursive: true });
  try {
    mkdirSync(lock);
  } catch (error) {
    if (error.code === "EEXIST") throw new ConflictError("Another writer holds the deployment lock.");
    throw error;
  }
  try {
    const current = readDeploymentRecord(root, file, id);
    if ((current === null ? null : current.revision) !== expectedRevision) {
      throw new ConflictError("Deployment revision changed.");
    }
    const next = { ...record, id, revision: (expectedRevision ?? 0) + 1 };
    const temporary = join(lock, "next.json");
    checkPath(root, temporary, "file");
    writeFileSync(temporary, JSON.stringify(next, null, 2) + "\n", { flag: "wx" });
    checkPath(root, file, "file");
    renameSync(temporary, file);
    return next;
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

/**
 * Use with trusted root ancestors and no outside filesystem writers. Path checks
 * do not guard against concurrent path replacement; hard links cannot be detected reliably.
 * To clear an orphaned lock, confirm no writer is running for that deployment,
 * then remove only its `deployments/<id>.json.lock` directory (including any staged file).
 */
export function createFileStore(rootDirectory) {
  const stableFile = join(rootDirectory, "stable.json");
  const root = dirname(stableFile);
  function releaseDirectory(version) {
    if (!parseIsolatedVersion(version)) throw new TypeError("Expected an isolated release version.");
    return join(root, "releases", version);
  }
  function objectSlot(version, id) {
    return join(releaseDirectory(version), "objects", objectName(id));
  }
  function manifestSlot(version) {
    return join(releaseDirectory(version), "manifest");
  }
  function deploymentFile(id) {
    if (typeof id !== "string" || !/^dep_[a-z0-9]{6,32}$/.test(id)) {
      throw new TypeError("Expected an opaque deployment id.");
    }
    return join(root, "deployments", `${id}.json`);
  }

  return {
    putObject(version, componentId, bytes) {
      const slot = objectSlot(version, componentId);
      if (!(bytes instanceof Uint8Array)) throw new TypeError("Expected artifact bytes.");
      return createOnly(root, slot, Buffer.from(bytes));
    },
    readObject(version, componentId) {
      return readBytes(root, join(objectSlot(version, componentId), "payload"));
    },
    writeManifest(version, manifest) {
      const slot = manifestSlot(version);
      if (manifest?.version !== version) throw new TypeError("Manifest version must match its storage version.");
      return createOnly(root, slot, Buffer.from(serializeManifest(manifest)), (stored) =>
        Buffer.from(serializeManifest(JSON.parse(stored.toString("utf8")))));
    },
    readManifest(version) {
      return readJson(root, join(manifestSlot(version), "payload"));
    },
    readDeployment(id) {
      return readDeploymentRecord(root, deploymentFile(id), id);
    },
    writeDeployment(id, record, { expectedRevision }) {
      return swapDeployment(root, deploymentFile(id), id, record, expectedRevision);
    },
    readStableDefaults() {
      return readJson(root, stableFile);
    },
    stableFingerprint() {
      return fingerprint(root, stableFile);
    },
    fingerprintDeployment(id) {
      return fingerprint(root, deploymentFile(id));
    },
  };
}
