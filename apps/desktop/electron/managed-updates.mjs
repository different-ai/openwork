import { execFile } from "node:child_process";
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

/** @typedef {{ managed: boolean, mode: "managed" | "in_app" | "self", source: string | null, policyReadError?: "timeout" | "unreadable" }} ManagedUpdatePolicy */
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

function policyReadBlocked(source, reason, warn = console.warn, timedOut = false) {
  warn(`[managed-updates] blocking updates: ${reason} (${source})`);
  return /** @type {ManagedUpdatePolicy} */ ({ managed: true, mode: "managed", source, policyReadError: timedOut ? "timeout" : "unreadable" });
}

function commandDiagnostic(error) {
  return `${error?.stdout ?? ""}\n${error?.stderr ?? ""}`;
}

async function policyFileExists(file) {
  try {
    await lstat(file);
    return true;
  } catch (error) {
    if (error?.code === "ENOENT") return false;
    throw error;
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
 *   fileExists?: (filePath: string) => boolean | Promise<boolean>,
 *   warn?: (message: string) => void,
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
  fileExists = policyFileExists,
  warn = console.warn,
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
    let rawValue;
    try {
      if (!(await fileExists(plistPath))) continue;
      const { stdout } = await execPlist("/usr/bin/plutil", ["-extract", MANAGED_UPDATE_POLICY_KEY, "raw", "-o", "-", plistPath], { timeout: 2_000 });
      rawValue = stdout.trim();
    } catch (error) {
      if (error?.code === 1 && !error.killed && !error.signal
          && /No value at that key path or invalid key path: OpenWorkUpdateMode(?:\r?\n|$)/.test(commandDiagnostic(error))) continue;
      const timedOut = error?.killed === true && error.signal === "SIGTERM";
      return policyReadBlocked(plistPath, timedOut ? "macOS update preference read timed out" : "could not read the macOS update preference", warn, timedOut);
    }
    if (rawValue.toLowerCase() === MANAGED_UPDATE_MODE_MANAGED) {
      return { managed: true, mode: "managed", source: plistPath };
    }
    if (rawValue.toLowerCase() === "in_app") return { managed: false, mode: "in_app", source: plistPath };
    return { managed: false, mode: "self", source: plistPath };
  }

  return { managed: false, mode: "self", source: null };
}

const WINDOWS_REGISTRY_QUERY_TIMEOUT_MS = 1_500;
const WINDOWS_REGISTRY_READ_TIMEOUT_MS = 6_000;

function parseRegistryListing(stdout, registryPath) {
  const expanded = registryPath.replace(/^HKLM(?=\\|$)/i, "HKEY_LOCAL_MACHINE").replace(/^HKCU(?=\\|$)/i, "HKEY_CURRENT_USER").toLowerCase();
  const lines = stdout.replace(/^\uFEFF/, "").split(/\r?\n/).filter(line => line.trim());
  // reg.exe can omit the queried key when listing only subkeys (or no entries).
  if (lines[0]?.trim().toLowerCase() === expanded) lines.shift();
  const children = new Set();
  let policy = null;
  for (const line of lines) {
    const value = /^\s+(.+?)\s{2,}(REG_[A-Z0-9_]+)(?:\s{2,}(.*))?$/.exec(line);
    if (value) {
      if (value[1].trim().toLowerCase() !== MANAGED_UPDATE_POLICY_KEY.toLowerCase()) continue;
      if (policy) throw new Error("duplicate update policy value");
      policy = { kind: value[2], mode: value[3]?.trim().toLowerCase() ?? "" };
      continue;
    }
    const key = line.trim().toLowerCase();
    const child = key.slice(expanded.length + 1);
    if (!key.startsWith(`${expanded}\\`) || !child || child.includes("\\")) throw new Error("unexpected registry listing row");
    children.add(child);
  }
  return { children, policy };
}

async function listWindowsRegistry(regExe, registryPath, execReg, deadline) {
  for (let attempt = 0; ; attempt++) {
    const remaining = Math.floor(deadline - performance.now());
    if (remaining <= 0) throw new Error("Windows registry read timed out");
    try {
      const { stdout } = await execReg(regExe, ["query", registryPath, "/reg:64"], {
        timeout: Math.min(WINDOWS_REGISTRY_QUERY_TIMEOUT_MS, remaining), windowsHide: true,
      });
      return parseRegistryListing(stdout, registryPath);
    } catch (error) {
      if (attempt !== 0 || error?.killed !== true || error.signal !== "SIGTERM") throw error;
    }
  }
}

async function queryWindowsRegistry(regExe, registryPath, execReg, deadline) {
  try {
    return await listWindowsRegistry(regExe, registryPath, execReg, deadline);
  } catch (error) {
    const parentEnd = registryPath.lastIndexOf("\\");
    // Exit 1 is ambiguous. Only a successful ancestor listing can prove absence.
    if (error?.code !== 1 || error.killed || error.signal || parentEnd < 0) throw error;
    const parent = await queryWindowsRegistry(regExe, registryPath.slice(0, parentEnd), execReg, deadline);
    if (parent?.children.has(registryPath.slice(parentEnd + 1).toLowerCase())) throw error;
    return null;
  }
}

/**
 * Reads Windows Group Policy / Intune managed update policy from the 64-bit registry view.
 * HKLM wins over HKCU.
 *
 * @param {{
 *   platform?: string,
 *   registryPaths?: readonly string[],
 *   env?: Record<string, string | undefined>,
 *   execReg?: CommandExec,
 *   warn?: (message: string) => void,
 * }} [options]
 * @returns {Promise<ManagedUpdatePolicy>}
 */
export async function readWindowsManagedUpdatePolicy({
  platform = process.platform,
  registryPaths = WINDOWS_MANAGED_UPDATE_REGISTRY_PATHS,
  env = process.env,
  execReg = run,
  warn = console.warn,
} = {}) {
  const absent = /** @type {ManagedUpdatePolicy} */ ({ managed: false, mode: "self", source: null });
  if (platform !== "win32") return absent;
  const executable = path.win32.join(env.SystemRoot || "C:\\Windows", "System32", "reg.exe");
  const deadline = performance.now() + WINDOWS_REGISTRY_READ_TIMEOUT_MS;
  for (const registryPath of registryPaths) {
    if (!/^(HKLM|HKCU)(\\[\w-]+)+$/i.test(registryPath)) return policyReadBlocked(registryPath, "invalid registry policy path", warn);
    try {
      const policy = (await queryWindowsRegistry(executable, registryPath, execReg, deadline))?.policy;
      if (!policy || (policy.kind === "REG_SZ" && !policy.mode)) continue;
      const mode = policy.kind === "REG_SZ" && policy.mode === "managed" ? "managed"
        : policy.kind === "REG_SZ" && policy.mode === "in_app" ? "in_app" : "self";
      return { managed: mode === "managed", mode, source: registryPath };
    } catch (error) {
      const timedOut = (error?.killed === true && error.signal === "SIGTERM") || error?.message === "Windows registry read timed out";
      const reason = timedOut ? "Windows registry read timed out" : "could not read or validate the Windows update registry listing";
      return policyReadBlocked(registryPath, reason, warn, timedOut);
    }
  }
  return absent;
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
    if (code !== "ENOENT") return policyReadBlocked(policyPath, "could not inspect the Linux policy file", warn);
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
  } catch {
    return policyReadBlocked(policyPath, "could not verify the Linux policy directory", warn);
  }

  if (fileStats.size > LINUX_POLICY_MAX_BYTES) {
    return policyReadBlocked(policyPath, "Linux policy file exceeds the size limit", warn);
  }

  let parsed;
  try {
    parsed = JSON.parse(await readTextFile(policyPath, "utf8"));
  } catch {
    return policyReadBlocked(policyPath, "could not read or parse the Linux policy file", warn);
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return policyReadBlocked(policyPath, "Linux policy file is not a JSON object", warn);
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
