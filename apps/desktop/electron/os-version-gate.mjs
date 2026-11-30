import os from "node:os";

export const UNSUPPORTED_OS_UPDATE_REASON =
  "This version of macOS is no longer supported by new OpenWork updates.";

function normalizeVersionString(value) {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return String(value);
  }
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

export function parseNumericOsVersion(value) {
  const normalized = normalizeVersionString(value);
  if (!normalized || !/^\d+(?:\.\d+)*$/.test(normalized)) return null;
  const parts = normalized.split(".").map((segment) => Number(segment));
  if (!parts.length || parts.some((segment) => !Number.isInteger(segment) || segment < 0)) {
    return null;
  }
  return parts;
}

export function compareOsVersions(left, right) {
  const parsedLeft = parseNumericOsVersion(left);
  const parsedRight = parseNumericOsVersion(right);
  if (!parsedLeft || !parsedRight) return null;

  const count = Math.max(parsedLeft.length, parsedRight.length);
  for (let index = 0; index < count; index += 1) {
    const leftPart = parsedLeft[index] ?? 0;
    const rightPart = parsedRight[index] ?? 0;
    if (leftPart !== rightPart) return leftPart < rightPart ? -1 : 1;
  }
  return 0;
}

export function darwinKernelToMacOSMajor(osRelease) {
  const parsed = parseNumericOsVersion(osRelease);
  if (!parsed) return null;
  const darwinMajor = parsed[0];
  if (darwinMajor < 20) return null;
  return darwinMajor <= 24 ? darwinMajor - 9 : darwinMajor + 1;
}

export function macOSVersionToDarwinMinimum(macOSVersion) {
  const parsed = parseNumericOsVersion(macOSVersion);
  if (!parsed) return null;
  const macMajor = parsed[0];
  if (macMajor >= 11 && macMajor <= 15) return `${macMajor + 9}.0.0`;
  if (macMajor >= 26) return `${macMajor - 1}.0.0`;
  return null;
}

export function readRuntimeSystemVersion() {
  try {
    const value = typeof process.getSystemVersion === "function"
      ? process.getSystemVersion()
      : null;
    return normalizeVersionString(value);
  } catch {
    return null;
  }
}

export function parseManifestMinimumOs(raw) {
  let minimumSystemVersion = null;
  let minimumMacOSVersion = null;
  for (const line of String(raw ?? "").split(/\r?\n/)) {
    const match = line.match(/^(minimumSystemVersion|minimumMacOSVersion):\s*(.+?)\s*$/);
    if (!match) continue;
    const value = match[2].trim().replace(/^['"]|['"]$/g, "");
    if (!value) continue;
    if (match[1] === "minimumSystemVersion") minimumSystemVersion = value;
    else minimumMacOSVersion = value;
  }
  return { minimumSystemVersion, minimumMacOSVersion };
}

export function evaluateUpdateOsSupport(updateInfo, runtime = {}) {
  const platform = runtime.platform ?? process.platform;
  const osRelease = normalizeVersionString(
    runtime.osRelease !== undefined ? runtime.osRelease : os.release(),
  );
  const systemVersion = normalizeVersionString(
    runtime.systemVersion !== undefined ? runtime.systemVersion : readRuntimeSystemVersion(),
  );
  const minimumSystemVersion = normalizeVersionString(updateInfo?.minimumSystemVersion);
  const minimumMacOSVersion = normalizeVersionString(updateInfo?.minimumMacOSVersion);

  if (platform === "darwin" && minimumMacOSVersion) {
    const fallbackMajor = darwinKernelToMacOSMajor(osRelease);
    const runningMacOSVersion = systemVersion ?? (fallbackMajor !== null ? `${fallbackMajor}.0` : null);
    if (runningMacOSVersion) {
      const comparison = compareOsVersions(runningMacOSVersion, minimumMacOSVersion);
      if (comparison !== null && comparison < 0) {
        return {
          supported: false,
          minimumSystemVersion,
          minimumMacOSVersion,
          runningVersion: runningMacOSVersion,
          requiredVersion: minimumMacOSVersion,
        };
      }
    }
  }

  if (minimumSystemVersion && osRelease) {
    const comparison = compareOsVersions(osRelease, minimumSystemVersion);
    if (comparison !== null && comparison < 0) {
      return {
        supported: false,
        minimumSystemVersion,
        minimumMacOSVersion,
        runningVersion: osRelease,
        requiredVersion: minimumSystemVersion,
      };
    }
  }

  return {
    supported: true,
    minimumSystemVersion,
    minimumMacOSVersion,
    runningVersion: platform === "darwin" ? (systemVersion ?? osRelease) : osRelease,
    requiredVersion: null,
  };
}
