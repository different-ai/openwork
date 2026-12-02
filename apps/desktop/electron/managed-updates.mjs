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

// Read both hives in one process. reg.exe cannot distinguish absence from a read failure.
function windowsRegistryProbeEntry(registryPath) {
  const match = /^(HKLM|HKCU)\\([\w\\]+)$/.exec(registryPath);
  if (!match) return null;
  return `@{ Hive = '${match[1] === "HKLM" ? "LocalMachine" : "CurrentUser"}'; Path = '${match[2]}' }`;
}

function windowsRegistryProbeScript(entries) {
  return `
$ErrorActionPreference = 'Stop'
$entries = @(${entries.join(", ")})
for ($i = 0; $i -lt $entries.Count; $i++) {
  $entry = $entries[$i]
  $key = [Microsoft.Win32.RegistryKey]::OpenBaseKey($entry.Hive, [Microsoft.Win32.RegistryView]::Registry64)
  try {
    foreach ($part in $entry.Path.Split('\\')) {
      $child = $key.OpenSubKey($part, $false)
      if ($null -eq $child) {
        if ($key.GetSubKeyNames() -icontains $part) { throw 'Registry subkey could not be opened' }
        break
      }
      $key.Dispose()
      $key = $child
    }
    if ($null -eq $child -or $key.GetValueNames() -inotcontains '${MANAGED_UPDATE_POLICY_KEY}') { continue }
    $kind = $key.GetValueKind('${MANAGED_UPDATE_POLICY_KEY}')
    $mode = 'self'
    if ($kind -eq [Microsoft.Win32.RegistryValueKind]::String) {
      $value = $key.GetValue('${MANAGED_UPDATE_POLICY_KEY}', $null)
      if ($null -eq $value) { throw 'Registry value disappeared during the read' }
      $value = $value.Trim().ToLowerInvariant()
      if ($value.Length -eq 0) { continue }
      if ($value -eq 'managed' -or $value -eq 'in_app') { $mode = $value }
    }
    Write-Output "$($i):$mode"
    exit 0
  } finally { $key.Dispose() }
}
Write-Output 'absent'
`;
}

/**
 * Reads Windows Group Policy / Intune managed update policy from the registry.
 * HKLM wins over HKCU.
 *
 * @param {{
 *   platform?: string,
 *   registryPaths?: readonly string[],
 *   env?: Record<string, string | undefined>,
 *   execRegistryProbe?: CommandExec,
 *   warn?: (message: string) => void,
 * }} [options]
 * @returns {Promise<ManagedUpdatePolicy>}
 */
export async function readWindowsManagedUpdatePolicy({
  platform = process.platform,
  registryPaths = WINDOWS_MANAGED_UPDATE_REGISTRY_PATHS,
  env = process.env,
  execRegistryProbe = run,
  warn = console.warn,
} = {}) {
  const absent = /** @type {ManagedUpdatePolicy} */ ({ managed: false, mode: "self", source: null });
  if (platform !== "win32") return absent;

  const entries = registryPaths.map(windowsRegistryProbeEntry);
  const source = "Windows registry";
  if (entries.some(entry => entry === null)) return policyReadBlocked(source, "invalid registry policy path", warn);
  const executable = path.win32.join(env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const args = ["-NoProfile", "-NonInteractive", "-Command", windowsRegistryProbeScript(entries)];
  for (let attempt = 0; ; attempt++) {
    try {
      const { stdout } = await execRegistryProbe(executable, args, { timeout: 3_000, windowsHide: true });
      const result = stdout.trim();
      if (result === "absent") return absent;
      const match = /^(\d+):(managed|in_app|self)$/.exec(result);
      const registryPath = match && registryPaths[Number(match[1])];
      if (!match || !registryPath) return policyReadBlocked(source, "unexpected output from the Windows registry probe", warn);
      const mode = match[2] === "managed" ? "managed" : match[2] === "in_app" ? "in_app" : "self";
      return { managed: mode === "managed", mode, source: registryPath };
    } catch (error) {
      const timedOut = error?.killed === true && error?.signal === "SIGTERM";
      if (timedOut && attempt === 0) continue;
      const reason = timedOut ? "Windows registry probe timed out after retry"
        : Number.isInteger(error?.code) ? `Windows registry probe failed (exit ${error.code})`
        : "Windows registry probe could not run";
      return policyReadBlocked(source, reason, warn);
    }
  }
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
