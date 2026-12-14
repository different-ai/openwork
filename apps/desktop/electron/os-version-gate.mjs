import os from "node:os";

export const UNSUPPORTED_OS_UPDATE_REASON =
  "This version of macOS is no longer supported by new OpenWork updates.";

const GENERIC_UNSUPPORTED_OS_UPDATE_REASON =
  "This operating system version is no longer supported by new OpenWork updates.";

export function unsupportedOsUpdateReason(platform = process.platform) {
  return platform === "darwin" ? UNSUPPORTED_OS_UPDATE_REASON : GENERIC_UNSUPPORTED_OS_UPDATE_REASON;
}

function normalizeVersionString(value) {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return String(value);
  }
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

export function stripInlineYamlComment(rawValue) {
  const trimmed = String(rawValue ?? "").trim();
  if (!trimmed) return "";
  const quote = trimmed[0];
  if (quote === "'" || quote === "\"") {
    for (let index = 1; index < trimmed.length; index += 1) {
      if (trimmed[index] === quote) {
        if (quote === "'" && trimmed[index + 1] === "'") {
          index += 1;
          continue;
        }
        return trimmed.slice(1, index).replace(/''/g, "'").trim();
      }
    }
    return trimmed.slice(1).trim();
  }
  const commentIndex = trimmed.search(/\s+#/);
  return (commentIndex >= 0 ? trimmed.slice(0, commentIndex) : trimmed).trim();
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

function resolveRunningMacOSVersion(systemVersion, osRelease) {
  const fallbackMajor = darwinKernelToMacOSMajor(osRelease);
  const parsedSystem = parseNumericOsVersion(systemVersion);
  if (parsedSystem) {
    // Under SYSTEM_VERSION_COMPAT=1, macOS 11+ reports "10.16" as the product
    // version while os.release() still exposes Darwin >= 20.
    if (parsedSystem[0] === 10 && (parsedSystem[1] ?? 0) >= 16 && fallbackMajor !== null) {
      return `${fallbackMajor}.0`;
    }
    return systemVersion;
  }
  return fallbackMajor !== null ? `${fallbackMajor}.0` : null;
}

export function parseManifestMinimumOs(raw) {
  let minimumSystemVersion = null;
  let minimumMacOSVersion = null;
  for (const line of String(raw ?? "").split(/\r?\n/)) {
    const match = line.match(/^(minimumSystemVersion|minimumMacOSVersion):\s*(.+?)\s*$/);
    if (!match) continue;
    const value = stripInlineYamlComment(match[2]);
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
  const runningMacOSVersion = platform === "darwin"
    ? resolveRunningMacOSVersion(systemVersion, osRelease)
    : null;

  if (platform === "darwin" && minimumMacOSVersion) {
    if (!parseNumericOsVersion(minimumMacOSVersion)) {
      return {
        supported: false,
        minimumSystemVersion,
        minimumMacOSVersion,
        runningVersion: runningMacOSVersion ?? osRelease,
        requiredVersion: minimumMacOSVersion,
      };
    }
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

  if (minimumSystemVersion) {
    if (!parseNumericOsVersion(minimumSystemVersion)) {
      return {
        supported: false,
        minimumSystemVersion,
        minimumMacOSVersion,
        runningVersion: platform === "darwin" ? (runningMacOSVersion ?? osRelease) : osRelease,
        requiredVersion: minimumSystemVersion,
      };
    }
    if (osRelease) {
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
  }

  return {
    supported: true,
    minimumSystemVersion,
    minimumMacOSVersion,
    runningVersion: platform === "darwin" ? (runningMacOSVersion ?? osRelease) : osRelease,
    requiredVersion: null,
  };
}

export function resolveCompatibleArchitectureDownloadUrl({
  rawManifest,
  selectedUrl,
  version,
  assetName,
  releaseDownloadBaseUrl,
  runtime = {},
}) {
  const osSupport = evaluateUpdateOsSupport(parseManifestMinimumOs(rawManifest), runtime);
  if (!osSupport.supported) {
    const normalizedVersion = normalizeVersionString(version)?.replace(/^v/i, "") ?? null;
    if (normalizedVersion && /^\d+\.\d+\.\d+$/.test(normalizedVersion) && assetName) {
      const releaseRoot = releaseDownloadBaseUrl.replace(/\/latest\/download\/?$/, "");
      return {
        url: `${releaseRoot}/download/v${normalizedVersion}/${assetName}`,
        fallbackToCurrentVersion: true,
        osSupport,
      };
    }
    return { url: null, fallbackToCurrentVersion: false, osSupport };
  }
  if (!selectedUrl) {
    return { url: null, fallbackToCurrentVersion: false, osSupport };
  }
  const url = /^https?:\/\//i.test(selectedUrl)
    ? selectedUrl
    : new URL(selectedUrl, `${releaseDownloadBaseUrl}/`).toString();
  return { url, fallbackToCurrentVersion: false, osSupport };
}
