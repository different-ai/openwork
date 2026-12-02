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

function policyReadBlocked(source, reason, warn = console.warn) {
  warn(`[managed-updates] blocking updates: ${reason} (${source})`);
  return /** @type {ManagedUpdatePolicy} */ ({ managed: true, mode: "managed", source });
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
      return policyReadBlocked(plistPath, "could not read the macOS update preference", warn);
    }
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

// reg query returns 1 for both missing values and read failures. Confirm
// absence through the Registry API, never through localized command output.
async function confirmWindowsRegistryValueAbsent(systemRoot, registryPath, execRegistryProbe) {
  const match = /^(HKLM|HKCU)\\([\w\\]+)$/.exec(registryPath);
  if (!match) return false;
  const hive = match[1] === "HKLM" ? "LocalMachine" : "CurrentUser";
  const script = [
    "$ErrorActionPreference = 'Stop'",
    `$key = [Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::${hive}, [Microsoft.Win32.RegistryView]::Registry64)`,
    `try { foreach ($part in '${match[2]}'.Split('\\')) { $child = $key.OpenSubKey($part, $false); if ($null -eq $child) { if ($key.GetSubKeyNames() -inotcontains $part) { 'absent' }; return }; $key.Dispose(); $key = $child }; if ($key.GetValueNames() -inotcontains '${MANAGED_UPDATE_POLICY_KEY}') { 'absent' } } finally { $key.Dispose() }`,
  ].join("; ");
  const executable = path.win32.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const { stdout } = await execRegistryProbe(executable, ["-NoProfile", "-NonInteractive", "-Command", script], { timeout: 2_000, windowsHide: true });
  return stdout.trim() === "absent";
}

/**
 * Reads Windows Group Policy / Intune managed update policy from the registry.
 * HKLM wins over HKCU.
 *
 * @param {{
 *   platform?: string,
 *   registryPaths?: readonly string[],
 *   env?: Record<string, string | undefined>,
 *   execReg?: CommandExec,
 *   execRegistryProbe?: CommandExec,
 *   warn?: (message: string) => void,
 * }} [options]
 * @returns {Promise<ManagedUpdatePolicy>}
 */
export async function readWindowsManagedUpdatePolicy({
  platform = process.platform,
  registryPaths = WINDOWS_MANAGED_UPDATE_REGISTRY_PATHS,
  env = process.env,
  execReg = run,
  execRegistryProbe = run,
  warn = console.warn,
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
    } catch (error) {
      if (error?.code === 1 && !error.killed && !error.signal) {
        const absent = await confirmWindowsRegistryValueAbsent(env.SystemRoot || "C:\\Windows", registryPath, execRegistryProbe).catch(() => false);
        if (absent) continue;
      }
      return policyReadBlocked(registryPath, "could not query the Windows update registry value", warn);
    }

    const parsed = parseWindowsRegistryPolicyOutput(stdout, MANAGED_UPDATE_POLICY_KEY);
    if (parsed.type === null) return policyReadBlocked(registryPath, "unexpected output from the Windows update registry query", warn);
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
