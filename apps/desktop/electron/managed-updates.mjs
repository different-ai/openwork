import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { lstat, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

export const MANAGED_UPDATE_POLICY_KEY = "OpenWorkUpdateMode";
export const MANAGED_UPDATE_MODE_MANAGED = "managed";
export const MANAGED_UPDATES_REASON = "managed";
export const MANAGED_UPDATES_MESSAGE = "Updates are managed by your IT team";

export const MACOS_MANAGED_UPDATE_DOMAIN = "com.differentai.openwork";
export const MACOS_MANAGED_UPDATE_PREFERENCE_KEY = MANAGED_UPDATE_POLICY_KEY;
export const MACOS_MANAGED_UPDATE_MODE_MANAGED = MANAGED_UPDATE_MODE_MANAGED;

export const WINDOWS_MANAGED_UPDATE_REGISTRY_PATHS = Object.freeze([
  "HKLM\\SOFTWARE\\Policies\\OpenWork",
  "HKCU\\SOFTWARE\\Policies\\OpenWork",
]);

export const LINUX_MANAGED_UPDATE_POLICY_PATH = "/etc/openwork/policies.json";

const SAFE_USERNAME_PATTERN = /^[A-Za-z0-9._-]+$/;
const LINUX_POLICY_MAX_BYTES = 64 * 1024;
const GROUP_OR_OTHER_WRITE_MASK = 0o022;

/** @typedef {{ managed: boolean, mode: "managed" | "in_app" | "self", source: string | null }} ManagedUpdatePolicy */
/** @typedef {(file: string, args: string[], options: { timeout: number, windowsHide?: boolean }) => Promise<{ stdout: string }>} CommandExec */
/** @typedef {{ isFile: () => boolean, isDirectory: () => boolean, uid: number, mode: number, size: number }} FileStatLike */

function resolveCurrentUsername() {
  try {
    return os.userInfo().username;
  } catch {
    return "";
  }
}

/**
 * Ordered machine-level and MDM preference plists on macOS.
 * Never includes user-writable ~/Library/Preferences so user settings cannot
 * enable or disable IT-managed updates.
 *
 * @param {{
 *   domain?: string,
 *   username?: string | null,
 *   managedPreferencesDir?: string,
 *   machinePreferencesDir?: string,
 * }} [options]
 * @returns {string[]}
 */
export function macosManagedPreferencePaths({
  domain = MACOS_MANAGED_UPDATE_DOMAIN,
  username = resolveCurrentUsername(),
  managedPreferencesDir = "/Library/Managed Preferences",
  machinePreferencesDir = "/Library/Preferences",
} = {}) {
  const filename = `${domain}.plist`;
  const paths = [path.posix.join(managedPreferencesDir, filename)];
  if (typeof username === "string" && SAFE_USERNAME_PATTERN.test(username) && username !== "." && username !== "..") {
    paths.push(path.posix.join(managedPreferencesDir, username, filename));
  }
  paths.push(path.posix.join(machinePreferencesDir, filename));
  return paths;
}

/**
 * @param {string} plistPath
 * @param {CommandExec} execPlist
 * @returns {Promise<string | null>}
 */
async function readPlistRawValue(plistPath, execPlist) {
  try {
    const { stdout } = await execPlist(
      "/usr/bin/plutil",
      ["-extract", MANAGED_UPDATE_POLICY_KEY, "raw", "-o", "-", plistPath],
      { timeout: 2_000 },
    );
    const trimmed = String(stdout ?? "").trim();
    return trimmed || null;
  } catch {
    return null;
  }
}

/**
 * Reads the machine-level macOS managed update preference.
 *
 * @param {{
 *   platform?: string,
 *   domain?: string,
 *   username?: string | null,
 *   managedPreferencesDir?: string,
 *   machinePreferencesDir?: string,
 *   fileExists?: (filePath: string) => boolean,
 *   execPlist?: CommandExec,
 * }} [options]
 * @returns {Promise<ManagedUpdatePolicy>}
 */
export async function readMacosManagedUpdatePolicy({
  platform = process.platform,
  domain = MACOS_MANAGED_UPDATE_DOMAIN,
  username,
  managedPreferencesDir,
  machinePreferencesDir,
  fileExists = existsSync,
  execPlist = run,
} = {}) {
  if (platform !== "darwin") {
    return { managed: false, mode: "self", source: null };
  }

  const candidatePaths = macosManagedPreferencePaths({
    domain,
    ...(username !== undefined ? { username } : {}),
    ...(managedPreferencesDir !== undefined ? { managedPreferencesDir } : {}),
    ...(machinePreferencesDir !== undefined ? { machinePreferencesDir } : {}),
  });

  for (const plistPath of candidatePaths) {
    if (!fileExists(plistPath)) continue;
    const rawValue = await readPlistRawValue(plistPath, execPlist);
    if (rawValue === null) continue;
    if (rawValue.toLowerCase() === MANAGED_UPDATE_MODE_MANAGED) {
      return { managed: true, mode: "managed", source: plistPath };
    }
    if (rawValue.toLowerCase() === "in_app") return { managed: false, mode: "in_app", source: plistPath };
    return { managed: false, mode: "self", source: plistPath };
  }

  return { managed: false, mode: "self", source: null };
}

/**
 * Parses `reg.exe query <key> /v <valueName>` output.
 * Only `REG_SZ` string values produce a non-null `value`.
 *
 * @param {string} stdout
 * @param {string} [valueName]
 * @returns {{ present: boolean, type: string | null, value: string | null }}
 */
export function parseWindowsRegistryPolicyOutput(stdout, valueName = MANAGED_UPDATE_POLICY_KEY) {
  const expectedName = valueName.toLowerCase();
  for (const line of String(stdout ?? "").split(/\r?\n/)) {
    const match = line.match(/^\s*([^\s]+)\s+(REG_[A-Z0-9_]+)(?:\s+(.*))?$/i);
    if (!match) continue;
    if (match[1].toLowerCase() !== expectedName) continue;
    const type = match[2].toUpperCase();
    const data = (match[3] ?? "").trim();
    if (type !== "REG_SZ") {
      return { present: true, type, value: null };
    }
    if (!data) {
      return { present: false, type, value: null };
    }
    return { present: true, type, value: data };
  }
  return { present: false, type: null, value: null };
}

/**
 * Reads Windows Group Policy / Intune managed update policy from the registry.
 * HKLM wins over HKCU; standard users cannot write to either Policies hive.
 *
 * @param {{
 *   platform?: string,
 *   registryPaths?: readonly string[],
 *   env?: Record<string, string | undefined>,
 *   execReg?: CommandExec,
 * }} [options]
 * @returns {Promise<ManagedUpdatePolicy>}
 */
export async function readWindowsManagedUpdatePolicy({
  platform = process.platform,
  registryPaths = WINDOWS_MANAGED_UPDATE_REGISTRY_PATHS,
  env = process.env,
  execReg = run,
} = {}) {
  if (platform !== "win32") {
    return { managed: false, mode: "self", source: null };
  }

  const regExe = path.win32.join(env.SystemRoot || "C:\\Windows", "System32", "reg.exe");

  for (const registryPath of registryPaths) {
    let stdout;
    try {
      const result = await execReg(
        regExe,
        ["query", registryPath, "/v", MANAGED_UPDATE_POLICY_KEY, "/reg:64"],
        { timeout: 2_000, windowsHide: true },
      );
      stdout = result?.stdout ?? "";
    } catch {
      continue;
    }

    const parsed = parseWindowsRegistryPolicyOutput(stdout, MANAGED_UPDATE_POLICY_KEY);
    if (!parsed.present) continue;
    if (parsed.value && parsed.value.toLowerCase() === MANAGED_UPDATE_MODE_MANAGED) {
      return { managed: true, mode: "managed", source: registryPath };
    }
    if (parsed.value?.toLowerCase() === "in_app") return { managed: false, mode: "in_app", source: registryPath };
    return { managed: false, mode: "self", source: registryPath };
  }

  return { managed: false, mode: "self", source: null };
}

/**
 * Reads the root-owned Linux system policy file (/etc/openwork/policies.json).
 * Ignores the file and logs a warning unless both the file and its parent
 * directory are owned by root and not writable by group or others.
 *
 * @param {{
 *   platform?: string,
 *   policyPath?: string,
 *   lstatPath?: (filePath: string) => Promise<FileStatLike>,
 *   readTextFile?: (filePath: string, encoding: "utf8") => Promise<string>,
 *   warn?: (message: string, details?: unknown) => void,
 * }} [options]
 * @returns {Promise<ManagedUpdatePolicy>}
 */
export async function readLinuxManagedUpdatePolicy({
  platform = process.platform,
  policyPath = LINUX_MANAGED_UPDATE_POLICY_PATH,
  lstatPath = lstat,
  readTextFile = readFile,
  warn = (message, details) => console.warn(message, details ?? ""),
} = {}) {
  if (platform !== "linux") {
    return { managed: false, mode: "self", source: null };
  }

  /** @type {FileStatLike} */
  let fileStats;
  try {
    fileStats = await lstatPath(policyPath);
  } catch (error) {
    const code = /** @type {{ code?: string }} */ (error)?.code;
    if (code !== "ENOENT" && code !== "ENOTDIR") {
      warn(`[managed-updates] ignoring unreadable Linux policy file ${policyPath}`, code ?? error);
    }
    return { managed: false, mode: "self", source: null };
  }

  if (!fileStats.isFile()) {
    warn(`[managed-updates] ignoring Linux policy file ${policyPath}: must be a regular file`);
    return { managed: false, mode: "self", source: null };
  }
  if (fileStats.uid !== 0) {
    warn(`[managed-updates] ignoring Linux policy file ${policyPath}: must be owned by root`);
    return { managed: false, mode: "self", source: null };
  }
  if ((fileStats.mode & GROUP_OR_OTHER_WRITE_MASK) !== 0) {
    warn(`[managed-updates] ignoring Linux policy file ${policyPath}: must not be writable by group or others`);
    return { managed: false, mode: "self", source: null };
  }

  const parentDir = path.posix.dirname(policyPath);
  try {
    const parentStats = await lstatPath(parentDir);
    if (!parentStats.isDirectory() || parentStats.uid !== 0 || (parentStats.mode & GROUP_OR_OTHER_WRITE_MASK) !== 0) {
      warn(`[managed-updates] ignoring Linux policy file ${policyPath}: parent directory ${parentDir} must be owned by root and not writable by group or others`);
      return { managed: false, mode: "self", source: null };
    }
  } catch (error) {
    warn(`[managed-updates] ignoring Linux policy file ${policyPath}: could not verify parent directory ${parentDir}`, error);
    return { managed: false, mode: "self", source: null };
  }

  if (fileStats.size > LINUX_POLICY_MAX_BYTES) {
    warn(`[managed-updates] ignoring Linux policy file ${policyPath}: exceeds ${LINUX_POLICY_MAX_BYTES} bytes`);
    return { managed: false, mode: "self", source: null };
  }

  let parsed;
  try {
    parsed = JSON.parse(await readTextFile(policyPath, "utf8"));
  } catch (error) {
    warn(`[managed-updates] ignoring malformed Linux policy file ${policyPath}`, error);
    return { managed: false, mode: "self", source: null };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    warn(`[managed-updates] ignoring Linux policy file ${policyPath}: expected a JSON object`);
    return { managed: false, mode: "self", source: null };
  }

  const rawValue = parsed[MANAGED_UPDATE_POLICY_KEY];
  if (rawValue === undefined) {
    return { managed: false, mode: "self", source: null };
  }
  if (typeof rawValue !== "string") {
    warn(`[managed-updates] ignoring non-string ${MANAGED_UPDATE_POLICY_KEY} in ${policyPath}`);
    return { managed: false, mode: "self", source: policyPath };
  }
  const normalized = rawValue.trim().toLowerCase();
  if (!normalized) {
    return { managed: false, mode: "self", source: null };
  }
  if (normalized === MANAGED_UPDATE_MODE_MANAGED) {
    return { managed: true, mode: "managed", source: policyPath };
  }
  if (normalized === "in_app") return { managed: false, mode: "in_app", source: policyPath };
  return { managed: false, mode: "self", source: policyPath };
}

/**
 * Cross-platform IT-managed update policy reader.
 * Runs locally and offline with no network or Den dependency.
 *
 * @param {{
 *   platform?: string,
 *   domain?: string,
 *   env?: Record<string, string | undefined>,
 * }} [options]
 * @returns {Promise<ManagedUpdatePolicy>}
 */
export async function readManagedUpdatePolicy({
  platform = process.platform,
  domain = MACOS_MANAGED_UPDATE_DOMAIN,
  env = process.env,
} = {}) {
  if (platform === "darwin") {
    return readMacosManagedUpdatePolicy({ platform, domain });
  }
  if (platform === "win32") {
    return readWindowsManagedUpdatePolicy({ platform, env });
  }
  if (platform === "linux") {
    return readLinuxManagedUpdatePolicy({ platform });
  }
  return { managed: false, mode: "self", source: null };
}
