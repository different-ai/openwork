import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseIsolatedVersion } from "./identity.mjs";
import { digestBytes, serializeManifest } from "./manifest.mjs";

const absentFingerprint = "absent";

export class ConflictError extends Error {
  constructor(message) {
    super(message);
    this.name = "ConflictError";
  }
}

function readBytes(file) {
  try {
    return readFileSync(file);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

function readJson(file) {
  const bytes = readBytes(file);
  return bytes === null ? null : JSON.parse(bytes.toString("utf8"));
}

function fingerprint(file) {
  const bytes = readBytes(file);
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

function createOnly(slot, bytes, normalize = (stored) => stored) {
  const parent = dirname(slot);
  mkdirSync(parent, { recursive: true });
  const temporary = join(parent, `.tmp-${randomUUID()}`);
  mkdirSync(temporary);
  try {
    writeFileSync(join(temporary, "payload"), bytes);
    // Renaming a file can overwrite a concurrent writer. Renaming a directory
    // containing the completed file cannot replace an existing nonempty slot.
    try {
      renameSync(temporary, slot);
      return "created";
    } catch (error) {
      if (error.code !== "EEXIST" && error.code !== "ENOTEMPTY") throw error;
      const stored = readBytes(join(slot, "payload"));
      if (stored !== null && normalize(stored).equals(bytes)) return "reused";
      throw new ConflictError("Stored bytes differ from the attempted write.");
    }
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

function swapDeployment(file, record, expectedRevision) {
  const parent = dirname(file);
  mkdirSync(parent, { recursive: true });
  const lock = `${file}.lock`;
  try {
    mkdirSync(lock);
  } catch (error) {
    if (error.code === "EEXIST") throw new ConflictError("Another writer holds the deployment lock.");
    throw error;
  }
  try {
    const current = readJson(file);
    if ((current === null ? null : current.revision) !== expectedRevision) {
      throw new ConflictError("Deployment revision changed.");
    }
    const next = { ...record, revision: (expectedRevision ?? 0) + 1 };
    const temporary = join(lock, "next.json");
    writeFileSync(temporary, JSON.stringify(next, null, 2) + "\n");
    renameSync(temporary, file);
    return next;
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

export function createFileStore(rootDirectory) {
  const stableFile = join(rootDirectory, "stable.json");
  function releaseDirectory(version) {
    if (!parseIsolatedVersion(version)) throw new TypeError("Expected an isolated release version.");
    return join(rootDirectory, "releases", version);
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
    return join(rootDirectory, "deployments", `${id}.json`);
  }

  return {
    putObject(version, componentId, bytes) {
      const slot = objectSlot(version, componentId);
      if (!(bytes instanceof Uint8Array)) throw new TypeError("Expected artifact bytes.");
      return createOnly(slot, Buffer.from(bytes));
    },
    readObject(version, componentId) {
      return readBytes(join(objectSlot(version, componentId), "payload"));
    },
    writeManifest(version, manifest) {
      const slot = manifestSlot(version);
      if (manifest?.version !== version) throw new TypeError("Manifest version must match its storage version.");
      return createOnly(slot, Buffer.from(serializeManifest(manifest)), (stored) =>
        Buffer.from(serializeManifest(JSON.parse(stored.toString("utf8")))));
    },
    readManifest(version) {
      return readJson(join(manifestSlot(version), "payload"));
    },
    readDeployment(id) {
      return readJson(deploymentFile(id));
    },
    writeDeployment(id, record, { expectedRevision }) {
      return swapDeployment(deploymentFile(id), record, expectedRevision);
    },
    readStableDefaults() {
      return readJson(stableFile);
    },
    stableFingerprint() {
      return fingerprint(stableFile);
    },
    fingerprintDeployment(id) {
      return fingerprint(deploymentFile(id));
    },
  };
}
