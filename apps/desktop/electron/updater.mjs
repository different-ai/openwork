import { randomUUID } from "node:crypto";
import { readFile, mkdir, writeFile, rm } from "node:fs/promises";
import { linkSync, lstatSync, readFileSync, renameSync, unlinkSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveUpdatePolicy, UPDATE_POLICY_PENDING_MESSAGE, UPDATE_POLICY_READ_ERROR_MESSAGE, UPDATE_POLICY_UNREADABLE_MESSAGE } from "./update-policy.mjs";
import {
  MACOS_MANAGED_UPDATE_DOMAIN,
  MANAGED_UPDATES_MESSAGE,
  MANAGED_UPDATES_REASON,
  readManagedUpdatePolicy as readOsManagedUpdatePolicy,
} from "./managed-updates.mjs";
import {
  evaluateUpdateOsSupport,
  parseManifestMinimumOs,
  readRuntimeSystemVersion,
  unsupportedOsUpdateReason,
} from "./os-version-gate.mjs";
import {
  cacheVerifiedRecoveryArtifact,
  compatibleRecoveryReleases,
  compareStableVersions,
  parseRecoveryManifest,
  readCachedRecoveryArtifact,
  readRecoveryState,
  recordHealthyVersion,
  recoveryManifestName,
  recoveryVersionMarkers,
  selectRecoveryArtifact,
  stableVersion,
  verifyCachedRecoveryArtifact,
} from "./recovery.mjs";

import { classifyUpdateError, createPendingUpdateMarker, updateError, updateFailure } from "./updater-telemetry.mjs";

const ELECTRON_UPDATER_CHANNEL_FILENAME = "electron-updater-channel.v1.json";

// In dev mode, app.getVersion() returns the Electron framework version
// (e.g. "35.7.5") instead of the OpenWork app version. Read from
// package.json so the UI always shows the correct version.
const __updater_dirname = path.dirname(fileURLToPath(import.meta.url));
let _cachedAppVersion = null;
export function resolveAppVersion(app) {
  if (_cachedAppVersion) return _cachedAppVersion;
  const electronVersion = app.getVersion();
  // If packaged, app.getVersion() is correct (set by electron-builder).
  if (app.isPackaged) {
    _cachedAppVersion = electronVersion;
    return electronVersion;
  }
  // In dev, read from package.json.
  try {
    const pkgPath = path.resolve(__updater_dirname, "..", "package.json");
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
    _cachedAppVersion = pkg.version || electronVersion;
  } catch {
    _cachedAppVersion = electronVersion;
  }
  return _cachedAppVersion;
}
const ELECTRON_UPDATER_FEEDS = Object.freeze({
  stable: "https://github.com/different-ai/openwork/releases/latest/download",
  alpha: "https://github.com/different-ai/openwork/releases/download/alpha-macos-latest",
});

function normalizeElectronUpdaterChannel(value, manifestChannel = "latest") {
  if (manifestChannel !== "latest") return "stable";
  if (value === "alpha" && process.platform === "darwin") return "alpha";
  return "stable";
}

function electronUpdaterChannelPath(app) {
  return path.join(app.getPath("userData"), ELECTRON_UPDATER_CHANNEL_FILENAME);
}

async function readElectronUpdaterChannel(app, manifestChannel = "latest") {
  try {
    const raw = await readFile(electronUpdaterChannelPath(app), "utf8");
    const parsed = JSON.parse(raw);
    return normalizeElectronUpdaterChannel(parsed?.channel, manifestChannel);
  } catch {
    return "stable";
  }
}

async function writeElectronUpdaterChannel(app, channel, manifestChannel = "latest") {
  const normalized = normalizeElectronUpdaterChannel(channel, manifestChannel);
  const outputPath = electronUpdaterChannelPath(app);
  await mkdir(path.dirname(outputPath), { recursive: true });
  await writeFile(
    outputPath,
    `${JSON.stringify({ channel: normalized, writtenAt: new Date().toISOString() }, null, 2)}\n`,
    "utf8",
  );
  return normalized;
}

const LOOPBACK_FEED_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

/**
 * Release feed an eval serves on this machine, or null. The packaged-update
 * journey installs a newer build from a local feed, and nothing else may
 * redirect the updater: only plain-HTTP loopback URLs are honoured, so the
 * override can never point an installation at a remote host. On macOS
 * Squirrel still refuses any bundle whose signature does not satisfy the
 * running app's designated requirement.
 */
export function evalUpdaterFeedUrl(env = process.env) {
  const raw = typeof env.OPENWORK_EVAL_UPDATE_FEED_URL === "string" ? env.OPENWORK_EVAL_UPDATE_FEED_URL.trim() : "";
  if (!raw) return null;
  let url;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" || !LOOPBACK_FEED_HOSTS.has(url.hostname) || url.username || url.password) return null;
  return url.href.replace(/\/+$/, "");
}

function electronUpdaterFeedUrl(channel, manifestChannel = "latest") {
  return evalUpdaterFeedUrl() ?? ELECTRON_UPDATER_FEEDS[normalizeElectronUpdaterChannel(channel, manifestChannel)];
}

function normalizeStableTargetVersion(value) {
  if (typeof value !== "string") return null;
  const normalized = value.trim().replace(/^v/i, "");
  return /^\d+\.\d+\.\d+$/.test(normalized) ? normalized : null;
}

function parseComparableVersion(value) {
  if (typeof value !== "string") return null;
  const normalized = value.trim().replace(/^v/i, "");
  if (!normalized) return null;

  const [versionCore] = normalized.split("+", 1);
  if (!versionCore) return null;

  const [releasePart, prereleasePart = ""] = versionCore.split("-", 2);
  const release = releasePart.split(".").map((segment) => Number(segment));
  if (!release.length || release.some((segment) => !Number.isInteger(segment) || segment < 0)) {
    return null;
  }

  const prerelease = prereleasePart
    .split(".")
    .map((segment) => segment.trim())
    .filter(Boolean);

  return { release, prerelease };
}

function comparePrereleaseIdentifiers(left, right) {
  if (!left.length && !right.length) return 0;
  if (!left.length) return 1;
  if (!right.length) return -1;

  const count = Math.max(left.length, right.length);
  for (let index = 0; index < count; index += 1) {
    const leftPart = left[index];
    const rightPart = right[index];
    if (leftPart === undefined) return -1;
    if (rightPart === undefined) return 1;

    const leftNumeric = /^\d+$/.test(leftPart) ? Number(leftPart) : null;
    const rightNumeric = /^\d+$/.test(rightPart) ? Number(rightPart) : null;

    if (leftNumeric !== null && rightNumeric !== null) {
      if (leftNumeric !== rightNumeric) return leftNumeric < rightNumeric ? -1 : 1;
      continue;
    }

    if (leftNumeric !== null) return -1;
    if (rightNumeric !== null) return 1;

    const comparison = leftPart.localeCompare(rightPart);
    if (comparison !== 0) return comparison < 0 ? -1 : 1;
  }

  return 0;
}

function compareVersions(left, right) {
  const parsedLeft = parseComparableVersion(left);
  const parsedRight = parseComparableVersion(right);
  if (!parsedLeft || !parsedRight) return null;

  const count = Math.max(parsedLeft.release.length, parsedRight.release.length);
  for (let index = 0; index < count; index += 1) {
    const leftPart = parsedLeft.release[index] ?? 0;
    const rightPart = parsedRight.release[index] ?? 0;
    if (leftPart !== rightPart) return leftPart < rightPart ? -1 : 1;
  }

  return comparePrereleaseIdentifiers(parsedLeft.prerelease, parsedRight.prerelease);
}

function isVersionNewer(candidate, current) {
  const comparison = compareVersions(candidate, current);
  return comparison === null ? candidate !== current : comparison > 0;
}

export function targetedStableUpdaterFeed(currentVersion, targetVersion, allowOlder = false) {
  const normalizedTarget = normalizeStableTargetVersion(targetVersion);
  if (!normalizedTarget) {
    throw updateError("OPENWORK_INVALID_TARGET", "Target update version must use the stable x.y.z format.");
  }
  const comparison = compareVersions(normalizedTarget, currentVersion);
  if (comparison === null) {
    throw updateError("OPENWORK_INVALID_TARGET", "Installed version could not be validated for a targeted update.");
  }
  if (comparison === 0 || (!allowOlder && comparison < 0)) {
    throw updateError("OPENWORK_INVALID_TARGET", allowOlder
      ? "Recovery target version must differ from the installed version."
      : "Target update version must be newer than the installed version.");
  }
  return `https://github.com/different-ai/openwork/releases/download/v${normalizedTarget}`;
}

function updaterChannelState(app, channel, targetVersion = null, manifestChannel = "latest") {
  const normalized = normalizeElectronUpdaterChannel(channel, manifestChannel);
  const currentVersion = resolveAppVersion(app);
  return {
    channel: normalized,
    feedUrl: targetVersion
      ? targetedStableUpdaterFeed(currentVersion, targetVersion)
      : electronUpdaterFeedUrl(normalized, manifestChannel),
    currentVersion,
  };
}

async function applyElectronUpdaterFeed(
  app,
  updater,
  targetVersion = null,
  manifestChannel = "latest",
  allowOlder = false,
  channelOverride,
) {
  const channel = channelOverride === undefined
    ? await readElectronUpdaterChannel(app, manifestChannel)
    : normalizeElectronUpdaterChannel(channelOverride, manifestChannel);
  if (targetVersion && channel !== "stable") {
    throw updateError("OPENWORK_INVALID_TARGET", "Version-specific update feeds are supported only on the stable channel.");
  }
  const currentVersion = resolveAppVersion(app);
  const state = targetVersion
    ? {
        channel,
        feedUrl: targetedStableUpdaterFeed(currentVersion, targetVersion, allowOlder),
        currentVersion,
      }
    : updaterChannelState(app, channel, null, manifestChannel);
  updater.allowPrerelease = state.channel === "alpha";
  // Moving from alpha back to stable can be a semver downgrade; still show
  // the latest stable so users can return to the stable channel deliberately.
  updater.allowDowngrade = state.channel === "stable" && (!targetVersion || allowOlder);
  // Select the manifest through the generic provider's own `channel` option
  // rather than AppUpdater#channel: that setter is a no-op unless the instance
  // was constructed with a channel, which would silently leave a custom
  // distribution reading latest*.yml and updating itself into the public app.
  // Public builds pass no channel and keep the provider's `latest` default.
  if (updater?.setFeedURL) {
    updater.setFeedURL({
      provider: "generic",
      url: state.feedUrl,
      ...(manifestChannel !== "latest" ? { channel: manifestChannel } : {}),
    });
  }
  return state;
}

// Squirrel.Mac's `ShipIt` helper uses this domain for its cache directory under
// ~/Library/Caches.
const SHIP_IT_DEFAULTS_DOMAIN = "com.differentai.openwork.ShipIt";
const SQUIRREL_DIRECT_CONTENTS_WRITE_KEY = "SquirrelMacEnableDirectContentsWrite";

// Squirrel.Mac defaults to moving the *entire* app bundle through a temp
// directory. On repeat installs that move can leave the staged bundle missing,
// producing:
//   "Failed to copy bundle … no such file or directory"
//   "Too many attempts to install, aborting update"
// and silently relaunching the OLD app (so the in-app version looks updated
// while the on-disk renderer stays stale). Writing DirectContentsWrite once in
// the app's own NSUserDefaults domain before the first native update check
// lets both Squirrel.Mac's launcher and ShipIt replace Contents in place
// without triggering admin elevation on writable bundles inside a protected
// /Applications folder, while preserving any explicit false set by IT or the
// user.
export function enableSquirrelDirectContentsWrite(
  systemPreferences,
  platform = process.platform,
) {
  if (platform !== "darwin") return false;
  if (
    typeof systemPreferences?.getUserDefault !== "function"
    || typeof systemPreferences?.setUserDefault !== "function"
  ) {
    return false;
  }
  try {
    // getUserDefault(..., "boolean") returns false for both absent keys and
    // explicit false values. Reading as "string" queries NSUserDefaults
    // stringForKey (covering both user and managed domains), returning "" only
    // when absent and "0"/"1" for persisted booleans.
    const existing = systemPreferences.getUserDefault(SQUIRREL_DIRECT_CONTENTS_WRITE_KEY, "string");
    if (typeof existing !== "string" || existing.length > 0) return false;
    systemPreferences.setUserDefault(SQUIRREL_DIRECT_CONTENTS_WRITE_KEY, "boolean", true);
    return true;
  } catch (error) {
    console.warn("[updater] failed to configure Squirrel direct contents write", error?.message ?? error);
    return false;
  }
}

// Home the ShipIt cache is resolved against. Everything else in the process
// isolation points HOME at the profile it owns (electronSurfaceEnv in
// evals/packages/hosts/src/local.ts), but `app.getPath("home")` resolves from
// the OS account instead, so an isolated launch that overrides HOME would
// still clean the developer's real cache. Prefer the overridden HOME and fall
// back to Electron's for a normal install, where the two agree. Exported for
// tests.
export function staleUpdaterStateHome(app, env = process.env) {
  return env?.HOME?.trim() || app.getPath("home");
}

// Path of the ShipIt cache that, when stuck, keeps aborting future installs.
// Exported for tests.
export function staleUpdaterStatePaths(
  app,
  shipItDefaultsDomain = SHIP_IT_DEFAULTS_DOMAIN,
  env = process.env,
  platform = process.platform,
) {
  if (platform !== "darwin") return [];
  return [path.join(staleUpdaterStateHome(app, env), "Library", "Caches", shipItDefaultsDomain)];
}

// Remove a previously-failed, half-applied update so the next attempt starts
// from a clean slate. A stuck `ShipIt` state (after "Too many attempts to
// install, aborting update") can otherwise keep aborting future installs.
async function cleanStaleUpdaterState(
  app,
  shipItDefaultsDomain,
  env = process.env,
  platform = process.platform,
) {
  for (const target of staleUpdaterStatePaths(app, shipItDefaultsDomain, env, platform)) {
    try {
      await rm(target, { recursive: true, force: true });
    } catch (error) {
      console.warn("[updater] failed to clean stale state", target, error?.message ?? error);
    }
  }
}

// electron-updater wiring. Packaged-only; dev builds skip this so the
// updater doesn't try to probe a non-existent release channel.
export function preventPendingUpdaterInstall(updater) {
  if (updater) updater.autoInstallOnAppQuit = false;
}

function armPendingUpdaterInstall(updater, sessionEnding) {
  updater.autoInstallOnAppQuit = !sessionEnding;
  // BaseUpdater skips quit-listener registration when download completes disarmed.
  if (updater.autoInstallOnAppQuit) updater.addQuitHandler?.();
}

function hasEvalPolicyTimeoutBuildFlag() {
  try {
    return JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).openworkEvalUpdatePolicyTimeout === true;
  } catch {
    return false;
  }
}

export function registerUpdaterIpc({
  app,
  ipcMain,
  getMainWindow,
  loadAutoUpdater = () => import("electron-updater"),
  manifestChannel = "latest",
  appIdentifier = MACOS_MANAGED_UPDATE_DOMAIN,
  shipItDefaultsDomain = SHIP_IT_DEFAULTS_DOMAIN,
  systemPreferences = null,
  nativeStagingTimeoutMs = 120_000,
  electronNet = null,
  shell = null,
  distribution = "public",
  platform = process.platform,
  arch = process.arch,
  osRelease = os.release(),
  systemVersion = undefined,
  env = process.env,
  evalPolicyTimeoutEnabled = app.isPackaged && hasEvalPolicyTimeoutBuildFlag(),
  readManagedUpdatePolicy = () => readOsManagedUpdatePolicy({ platform, domain: appIdentifier, env }),
  readUpdatePolicy = async (_refresh = false) => resolveUpdatePolicy(await readManagedUpdatePolicy(), null, distribution),
  // Throws while the installation still has to be activated. Until then no Den
  // is known, so the organization's allowed-versions policy cannot be honoured
  // and the renderer must not be able to check for, stage, or install updates.
  assertActivation = () => {},
}) {
  let autoUpdaterInstance = null;
  let autoUpdaterLoadPromise = null;
  let checkedUpdateVersion = null;
  let checkedUpdateTargetVersion = null;
  let checkedUpdateChannel = null;
  let checkedUpdateInfo = null;
  let updateDownloaded = false;
  let macStagedVersion = null;
  let nativeMacStageStarted = false;
  let stagedUpdate = null;
  let stagedUpdateInfo = null;
  const loggedUnsupportedOsKeys = new Set();
  let recoveryReleases = [];
  const recoveryWitness = { installRequests: [], openedArtifactUrls: [], quitRequested: false };
  let updaterOperationQueue = Promise.resolve();
  // Set once Windows starts ending the session; never cleared for this process.
  let sessionEnding = false;
  let quitting = false;
  let previousPolicyReadError = null;
  let startupPolicyReadError = null;
  // Startup can read policy before the renderer sends its first analytics configuration.
  let policyReadReportingEnabled = true;
  // Undefined means no incident yet; null means the first incident was suppressed.
  /** @type {{ id: string, reason: "timeout" | "unreadable", phase: "startup" | "poll" | "operation", recovered: boolean } | null | undefined} */
  let policyReadIncident;
  function setPolicyReadReportingEnabled(enabled) {
    policyReadReportingEnabled = enabled;
    if (!enabled && policyReadIncident) policyReadIncident = null;
  }
  let channelRead = null;
  const evalTimeouts = new Set(evalPolicyTimeoutEnabled ? env.OPENWORK_EVAL_UPDATE_POLICY_TIMEOUT?.split(",") : []);
  if (evalTimeouts.size) console.info("[updater] packaged policy timeout fixture enabled");
  const stopping = { managed: false, pending: false, reason: "unavailable" };
  const pendingApply = createPendingUpdateMarker(() => app.getPath("userData"), app.isPackaged && distribution !== "enterprise");
  const deferredApply = createPendingUpdateMarker(() => app.getPath("userData"), app.isPackaged && platform !== "darwin", "electron-updater-deferred.v1.json");
  let previousInstall;
  let previousDeferred;
  let explicitInstallRequested = false;
  let explicitInstallError = null;
  let invokingExplicitInstall = false;
  app.on?.("quit", (_event, exitCode) => {
    if (exitCode !== 0 || sessionEnding || explicitInstallRequested || !updateDownloaded ||
      !stagedUpdate?.version || !autoUpdaterInstance?.autoInstallOnAppQuit) return;
    pendingApply.write(resolveAppVersion(app), stagedUpdate.version, "quit");
  });

  function activateForUpdate(stage, targetVersion, attemptId = null) {
    try {
      assertActivation();
      return null;
    } catch (error) {
      return {
        reason: String(error?.message ?? error),
        telemetry: updateFailure(stage, "policy_blocked", targetVersion, attemptId),
      };
    }
  }

  function installStagedPackage(updater, version, trigger) {
    const attemptId = pendingApply.write(resolveAppVersion(app), version, trigger);
    explicitInstallError = null;
    invokingExplicitInstall = true;
    explicitInstallRequested = true;
    try {
      updater.quitAndInstall(false, true);
      if (explicitInstallError) throw explicitInstallError;
      return { ok: true };
    } catch (error) {
      explicitInstallRequested = false;
      pendingApply.clear();
      return {
        ok: false,
        reason: String(error?.message ?? error),
        telemetry: classifyUpdateError("install", error, version, attemptId),
      };
    } finally {
      invokingExplicitInstall = false;
      explicitInstallError = null;
    }
  }

  const runtimeOs = {
    platform,
    osRelease,
    systemVersion: systemVersion === undefined ? readRuntimeSystemVersion() : systemVersion,
  };

  function logUnsupportedOsSkip(version, osSupport) {
    const required = osSupport.minimumMacOSVersion
      ? `macOS ${osSupport.minimumMacOSVersion}`
      : `OS kernel ${osSupport.minimumSystemVersion}`;
    const running = osSupport.runningVersion ?? "unknown";
    const key = `${version ?? "unknown"}:${required}:${running}`;
    if (loggedUnsupportedOsKeys.has(key)) return;
    loggedUnsupportedOsKeys.add(key);
    console.info(
      `[updater] skipping update ${version ?? "unknown"}: requires ${required} (running ${running})`,
    );
  }

  function queueUpdaterOperation(operation) {
    const result = updaterOperationQueue.then(operation, operation);
    updaterOperationQueue = result.then(() => undefined, () => undefined);
    return result;
  }

  function updateTotalBytes(info, updater) {
    let files = Array.isArray(info?.files)
      ? info.files.filter((file) => typeof file?.url === "string")
      : [];
    if (platform === "darwin") {
      const isArm64 = arch === "arm64" || app.runningUnderARM64Translation === true;
      const useArm64 = isArm64 && files.some((file) => file.url.includes("arm64"));
      files = files.filter((file) => file.url.includes("arm64") === useArm64);
    }
    const extension = platform === "darwin" ? "zip" : platform === "win32" ? "exe" : platform === "linux"
      ? ({ DebUpdater: "deb", RpmUpdater: "rpm", PacmanUpdater: "pacman" }[updater.constructor.name] ?? "AppImage")
      : null;
    if (!extension) return null;
    const candidates = files.filter((file) => file.url.split(/[?#]/, 1)[0].toLowerCase().endsWith(`.${extension.toLowerCase()}`));
    const file = candidates.find((candidate) => candidate.url.includes(arch)) ?? candidates[0];
    return Number.isFinite(file?.size) && file.size > 0 ? file.size : null;
  }

  function sendToRenderer(channel, data) {
    try {
      const win = typeof getMainWindow === "function" ? getMainWindow() : null;
      if (win?.webContents && !win.isDestroyed()) {
        win.webContents.send(channel, data);
      }
    } catch {
      // Window may be closed; swallow send failures.
    }
  }

  async function updatePolicy(refresh = false, atQuit = false, operation = atQuit ? "quit" : "operation") {
    if (quitting && !atQuit) return stopping;
    /** @type {ReturnType<typeof resolveUpdatePolicy>} */
    let policy;
    try {
      policy = await readUpdatePolicy(refresh);
    } catch {
      policy = { managed: false, pending: false, policySource: null, policyReadError: "unreadable" };
    }
    if (quitting && !atQuit) return stopping;
    if (evalTimeouts.delete(operation) && !policy.managed && !policy.pending && !policy.policyReadError) {
      policy = { ...policy, policySource: null, policyReadError: "timeout" };
    }
    const phase = atQuit ? "quit" : "running";
    if (policy.policyReadError && previousPolicyReadError !== policy.policyReadError) {
      console.warn("[updater] device policy verification failed", { reason: policy.policyReadError, platform, phase });
    } else if (!policy.policyReadError && previousPolicyReadError) {
      console.info("[updater] device policy verification recovered", { reason: previousPolicyReadError, platform, phase, allowed: !policy.managed && !policy.pending });
    }
    if (!atQuit) {
      if (policy.policyReadError && policyReadIncident === undefined) {
        policyReadIncident = policyReadReportingEnabled ? {
          id: randomUUID(),
          reason: policy.policyReadError,
          phase: operation === "startup" ? "startup" : operation === "channel" ? "poll" : "operation",
          recovered: false,
        } : null;
      } else if (!policy.policyReadError && policyReadIncident && !policyReadIncident.recovered) {
        policyReadIncident = { ...policyReadIncident, recovered: true };
      }
    }
    previousPolicyReadError = policy.policyReadError ?? null;
    return policy;
  }

  async function blockedUpdate(refresh = false, atQuit = false, resolvedPolicy = null, operation = undefined) {
    const policy = resolvedPolicy ?? await updatePolicy(refresh, atQuit, operation);
    if (policy === stopping) return stopping;
    if (quitting && !atQuit) return stopping;
    if (policy.policyReadError) {
      preventPendingUpdaterInstall(autoUpdaterInstance);
      // A native macOS request can install independently, unlike a cached Windows/Linux package.
      if (platform === "darwin") await disarmManagedUpdater();
      return { ...policy, reason: "policy-read-error" };
    }
    if (!policy.managed && !policy.pending) return null;
    await disarmManagedUpdater();
    return { ...policy, reason: policy.managed ? MANAGED_UPDATES_REASON : "policy-pending" };
  }

  function shipItRequestPath() {
    // ShipIt runs outside Electron's environment and uses the OS account home.
    return path.join(app.getPath("home"), "Library", "Caches", shipItDefaultsDomain, "ShipItState.plist");
  }

  async function disarmManagedUpdater(cancelNativeRequest = nativeMacStageStarted) {
    checkedUpdateVersion = null;
    checkedUpdateTargetVersion = null;
    checkedUpdateChannel = null;
    checkedUpdateInfo = null;
    updateDownloaded = false;
    macStagedVersion = null;
    stagedUpdate = null;
    stagedUpdateInfo = null;
    preventPendingUpdaterInstall(autoUpdaterInstance);
    try {
      autoUpdaterInstance?.closeServerIfExists?.();
    } catch {
      // Best-effort cleanup of any loopback Squirrel proxy server.
    }
    if (cancelNativeRequest) {
      await rm(shipItRequestPath(), { force: true }).catch(error => {
        console.warn("[updater] failed to cancel the native ShipIt request", error?.message);
      });
    }
    await cleanStaleUpdaterState(app, shipItDefaultsDomain, env, platform);
  }

  async function loadAllowedUpdater(operation = "operation") {
    if (!app.isPackaged) return { updater: null };
    const blocked = await blockedUpdate(false, false, null, operation);
    if (blocked) return { updater: null, blocked };
    if (!autoUpdaterLoadPromise) {
      autoUpdaterLoadPromise = (async () => {
        try {
          const mod = await loadAutoUpdater();
          const blocked = await blockedUpdate();
          if (blocked) {
            autoUpdaterLoadPromise = null;
            return { updater: null, blocked };
          }
          autoUpdaterInstance = mod.autoUpdater ?? mod.default?.autoUpdater ?? null;
          if (autoUpdaterInstance) {
            autoUpdaterInstance.autoDownload = false;
            autoUpdaterInstance.autoInstallOnAppQuit = !quitting && !sessionEnding;
            // Differential (blockmap) downloads reconstruct the update zip from the
            // installed app + a diff. On macOS that reconstructed bundle is what
            // feeds Squirrel's fragile move-based install, and is a common trigger
            // for the "Failed to copy bundle … no such file" abort. Download the
            // full zip instead — alpha builds are swapped wholesale anyway.
            autoUpdaterInstance.disableDifferentialDownload = true;
            // Make Squirrel.Mac write contents in place rather than moving whole
            // bundles, set once in the app's own defaults domain before the
            // first native update check (see enableSquirrelDirectContentsWrite).
            enableSquirrelDirectContentsWrite(systemPreferences, platform);
            autoUpdaterInstance.on("error", (err) => {
              if (invokingExplicitInstall) explicitInstallError = err;
              // Do not invalidate a staged download on arbitrary updater errors.
              // A later transient check failure does not delete the downloaded
              // update; quitAndInstall reports a descriptive failure if it is gone.
              console.warn("[updater] error", err);
            });
            // Forward download progress to the renderer so the UI can show
            // incremental bytes instead of staying stuck at 0.
            autoUpdaterInstance.on("download-progress", (info) => {
              sendToRenderer("openwork:updater:download-progress", {
                bytesPerSecond: info.bytesPerSecond ?? 0,
                percent: info.percent ?? 0,
                transferred: info.transferred ?? 0,
                total: info.total ?? 0,
                delta: info.delta ?? 0,
              });
            });
            await applyElectronUpdaterFeed(app, autoUpdaterInstance, null, manifestChannel);
          }
        } catch (error) {
          console.warn("[updater] electron-updater not available", error);
          autoUpdaterInstance = null;
        }
        return { updater: autoUpdaterInstance };
      })();
    }
    return autoUpdaterLoadPromise;
  }

  function artifactIdentity(file) {
    try {
      const stats = lstatSync(file);
      return stats.isFile() ? `${stats.dev}:${stats.ino}:${stats.size}:${stats.mtimeMs}:${stats.ctimeMs}` : null;
    } catch {
      return null;
    }
  }

  function downloadedArtifact(updater, files) {
    const file = updater.downloadedUpdateHelper?.file ?? files?.[0];
    if (!file) return updater.downloadedUpdateHelper ? false : null;
    const identity = artifactIdentity(file);
    return identity ? { file, identity } : false;
  }

  function artifactStillPresent(artifact) {
    return artifact !== null && artifactIdentity(artifact.file) === artifact.identity;
  }

  function stageStillPresent(staged) {
    if (staged?.artifact && !artifactStillPresent(staged.artifact)) {
      if (stagedUpdate === staged) {
        preventPendingUpdaterInstall(autoUpdaterInstance);
        updateDownloaded = false;
        stagedUpdate = null;
        stagedUpdateInfo = null;
      }
      return false;
    }
    return stagedUpdate === staged;
  }

  /** @param {(artifact: { file: string, identity: string } | null) => void} onDownloaded */
  async function downloadAndStageUpdate(updater, version, onDownloaded) {
    const policy = await blockedUpdate();
    if (policy) return policy;
    if (platform !== "darwin") {
      preventPendingUpdaterInstall(updater);
      updateDownloaded = false;
      stagedUpdate = null;
      stagedUpdateInfo = null;
      const files = await updater.downloadUpdate();
      const artifact = downloadedArtifact(updater, files);
      if (quitting) return stopping;
      if (artifact === false) throw updateError("OPENWORK_STAGED_FILE_MISSING", "The downloaded update file is unavailable.");
      onDownloaded(artifact);
      const afterDownload = await blockedUpdate(false, false, null, "after-download");
      if (afterDownload) return afterDownload;
      if (quitting) return stopping;
      // Recovery owns its separate artifact and only requests an explicit install.
      if (stagedUpdate) {
        if (!stageStillPresent(stagedUpdate)) throw updateError("OPENWORK_STAGED_FILE_MISSING", "The downloaded update file is unavailable.");
        armPendingUpdaterInstall(updater, sessionEnding);
      }
      return null;
    }

    updateDownloaded = false;
    macStagedVersion = null;
    stagedUpdate = null;
    stagedUpdateInfo = null;
    preventPendingUpdaterInstall(updater);
    // MacUpdater exposes this property at runtime. Never treat ZIP completion
    // (or its sticky squirrelDownloadedUpdate flag) as native install readiness.
    const nativeUpdater = updater.nativeUpdater;
    if (!nativeUpdater) {
      const error = updateError("OPENWORK_NATIVE_UPDATER_UNAVAILABLE", "Native macOS updater is unavailable.");
      throw Object.assign(new Error(error.message, { cause: error }), { updateStage: "stage" });
    }

    // With autoInstallOnAppQuit disabled, even a cached ZIP rebuilds the proxy
    // feed without starting Squirrel. Own that check so errors after ZIP transfer
    // and a stalled native stage cannot leave downloadUpdate pending forever.
    await updater.downloadUpdate();
    const afterDownload = await blockedUpdate();
    if (afterDownload) return afterDownload;
    try {
      await stageNativeUpdate(nativeUpdater);
    } catch (error) {
      throw Object.assign(new Error(String(error?.message ?? error), { cause: error }), { updateStage: "stage" });
    } finally {
      // A native request may have been written after quit's first cleanup.
      if (quitting) await disarmManagedUpdater();
    }
    if (quitting) return stopping;
    const afterStage = await blockedUpdate();
    if (afterStage) return afterStage;
    if (quitting) return stopping;
    macStagedVersion = version;
    updater.autoInstallOnAppQuit = true;
    return null;
  }

  async function stageNativeUpdate(nativeUpdater) {
    const feedUrl = nativeUpdater.getFeedURL();
    if (!feedUrl) throw updateError("OPENWORK_NATIVE_UPDATER_UNAVAILABLE", "Native macOS update feed is unavailable.");
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        finish(updateError("OPENWORK_STAGING_TIMEOUT", "Timed out preparing the macOS update. Please retry the download."));
      }, nativeStagingTimeoutMs);
      function finish(error) {
        clearTimeout(timer);
        nativeUpdater.removeListener("update-downloaded", onDownloaded);
        nativeUpdater.removeListener("error", onError);
        if (error) reject(error);
        else resolve();
      }
      function onDownloaded(_event, _notes, _name, _date, updateUrl) {
        // Each MacUpdater download creates a new loopback feed. A cached or
        // delayed Squirrel event from an older feed must not ready this version.
        if (typeof updateUrl !== "string" || !updateUrl.startsWith(`${feedUrl}/`)) return;
        finish();
      }
      function onError(error) {
        finish(error);
      }
      nativeUpdater.on("update-downloaded", onDownloaded);
      nativeUpdater.on("error", onError);
      try {
        nativeMacStageStarted = true;
        nativeUpdater.checkForUpdates();
      } catch (error) {
        finish(error);
      }
    });
  }

  async function inspectRecoveryArtifact(version) {
    if (!electronNet?.fetch) return { artifact: null, unsupportedOs: false };
    try {
      const manifestUrl = `https://github.com/different-ai/openwork/releases/download/v${version}/${recoveryManifestName(platform, arch, distribution)}`;
      const response = await electronNet.fetch(manifestUrl, { headers: { Accept: "text/yaml, text/plain, */*" } });
      if (!response.ok) return { artifact: null, unsupportedOs: false };
      const rawManifest = await response.text();
      const osSupport = evaluateUpdateOsSupport(parseManifestMinimumOs(rawManifest), runtimeOs);
      if (!osSupport.supported) {
        logUnsupportedOsSkip(version, osSupport);
        return { artifact: null, unsupportedOs: true };
      }
      return {
        artifact: selectRecoveryArtifact(parseRecoveryManifest(rawManifest), {
          version,
          platform,
          arch,
          distribution,
        }),
        unsupportedOs: false,
      };
    } catch {
      return { artifact: null, unsupportedOs: false };
    }
  }

  async function resolveRecoveryArtifact(version) {
    return (await inspectRecoveryArtifact(version)).artifact;
  }

  async function cacheCurrentHealthyRelease() {
    if (!electronNet?.fetch) return null;
    const currentVersion = stableVersion(resolveAppVersion(app));
    if (!currentVersion) return null;
    const state = await readRecoveryState(app, distribution);
    if (state.currentVersion !== currentVersion) return null;
    const existing = await readCachedRecoveryArtifact(app, { platform, arch, distribution });
    if (existing?.artifact.version === currentVersion) return existing;
    const artifact = await resolveRecoveryArtifact(currentVersion);
    if (!artifact) return null;
    const filePath = await cacheVerifiedRecoveryArtifact({
      app,
      artifact,
      fetchArtifact: (url) => electronNet.fetch(url),
    });
    return { artifact, filePath };
  }

  function evalRecoveryReleases() {
    if (typeof env.OPENWORK_EVAL_RECOVERY_RELEASES === "string") {
      try {
        const target = String(env.OPENWORK_EVAL_RECOVERY_TARGET ?? "").split("-");
        const targetPlatform = target[0];
        const targetArch = target[1];
        const targetDistribution = target.slice(2).join("-");
        const raw = JSON.parse(env.OPENWORK_EVAL_RECOVERY_RELEASES);
        const stable = Array.isArray(raw) ? raw.filter((release) =>
          stableVersion(release?.version)
          && release?.channel === "stable"
          && release?.artifact?.platform === targetPlatform
          && release?.artifact?.arch === targetArch
          && release?.artifact?.distribution === targetDistribution
          && typeof release?.artifact?.url === "string",
        ) : [];
        return stable.map((release, index) => ({
          id: release.version,
          version: release.version,
          marking: index === 0 ? "current" : index === 1 ? "previous" : null,
          artifact: release.artifact,
          cachedFilePath: null,
          eval: true,
        }));
      } catch {
        return [];
      }
    }
    if (typeof env.OPENWORK_EVAL_RECOVERY_CANDIDATES === "string") {
      try {
        const raw = JSON.parse(env.OPENWORK_EVAL_RECOVERY_CANDIDATES);
        return Array.isArray(raw) ? raw.filter((candidate) =>
          candidate?.verified === true
          && stableVersion(candidate?.version)
          && typeof candidate?.artifactUrl === "string",
        ).map((candidate) => ({
          id: candidate.version,
          version: candidate.version,
          marking: "previous",
          artifact: { platform, arch, distribution, url: candidate.artifactUrl },
          cachedFilePath: null,
          eval: true,
        })) : [];
      } catch {
        return [];
      }
    }
    return null;
  }

  ipcMain.handle("openwork:recovery:recordHealthy", async () => {
    return recordHealthyVersion(app, distribution, resolveAppVersion(app));
  });

  ipcMain.handle("openwork:recovery:list", async (_event, policy = {}) => {
    const evalReleases = evalRecoveryReleases();
    if (evalReleases) {
      recoveryReleases = evalReleases;
      return {
        ok: true,
        releases: recoveryReleases.map(({ id, version, marking }) => ({ id, version, marking })),
      };
    }
    const state = await readRecoveryState(app, distribution);
    const installedVersion = resolveAppVersion(app);
    const markers = recoveryVersionMarkers(installedVersion, state);
    const cached = await readCachedRecoveryArtifact(app, { platform, arch, distribution });
    const catalogVersions = Array.isArray(policy?.versions) ? policy.versions : [];
    const localOnly = catalogVersions.length === 0;
    recoveryReleases = await compatibleRecoveryReleases({
      versions: [
        ...catalogVersions,
        installedVersion,
        ...(state.currentVersion ? [state.currentVersion] : []),
        ...(state.previousVersion ? [state.previousVersion] : []),
        ...(cached ? [cached.artifact.version] : []),
      ],
      currentVersion: markers.currentVersion,
      previousVersion: markers.previousVersion,
      minimumVersion: policy?.minimumVersion,
      allowedVersions: policy?.allowedVersions,
      resolveArtifact: async (version) =>
        cached?.artifact.version === version
          ? { ...cached.artifact, cachedFilePath: cached.filePath }
          : localOnly ? null : resolveRecoveryArtifact(version),
    });
    return {
      ok: true,
      releases: recoveryReleases.map(({ id, version, marking }) => ({ id, version, marking })),
    };
  });

  function recoveryBlocked(policy) {
    return { ok: false, ...policy, reason: policy.policyReadError === "unreadable" ? UPDATE_POLICY_UNREADABLE_MESSAGE : policy.policyReadError === "timeout" ? UPDATE_POLICY_READ_ERROR_MESSAGE : policy.managed ? MANAGED_UPDATES_MESSAGE : UPDATE_POLICY_PENDING_MESSAGE };
  }

  async function useRecoveryRelease(rawId) {
    const id = stableVersion(rawId);
    const release = id ? recoveryReleases.find((candidate) => candidate.id === id) : null;
    if (!release) return { ok: false, reason: "That recovery version is no longer available. Retry the release list." };
    if (release.eval) {
      if (env.OPENWORK_EVAL_RECOVERY_CANDIDATES) {
        recoveryWitness.installRequests.push({ version: release.version, artifactUrl: release.artifact.url });
      } else {
        recoveryWitness.openedArtifactUrls.push(release.artifact.url);
      }
      return { ok: true, action: "eval" };
    }
    const recoveryBlock = await blockedUpdate();
    if (recoveryBlock) return recoveryBlocked(recoveryBlock);
    if (compareStableVersions(release.version, resolveAppVersion(app)) === 0) {
      return { ok: false, reason: "That version is already installed." };
    }
    if (release.cachedFilePath) {
      if (!(await verifyCachedRecoveryArtifact(release.cachedFilePath, release.artifact))) {
        return { ok: false, reason: "The cached recovery installer could not be verified. Retry while online." };
      }
      if (!shell?.openPath) return { ok: false, reason: "This package cannot open the recovery installer." };
      const policy = await blockedUpdate();
      if (policy) return recoveryBlocked(policy);
      const openError = await shell.openPath(release.cachedFilePath);
      if (openError) return { ok: false, reason: openError };
      return {
        ok: true,
        action: "installer",
        message: "The verified installer is open. Follow the operating system steps to finish.",
      };
    }
    const inspected = await inspectRecoveryArtifact(release.version);
    if (inspected.unsupportedOs) {
      return { ok: false, reason: unsupportedOsUpdateReason(platform), unsupportedOs: true };
    }
    const freshArtifact = inspected.artifact;
    if (!freshArtifact || freshArtifact.url !== release.artifact.url || freshArtifact.sha512 !== release.artifact.sha512) {
      return { ok: false, reason: "This installer could not be verified. Refresh the list and try again." };
    }
    const currentVersion = resolveAppVersion(app);
    const { updater, blocked } = await loadAllowedUpdater();
    if (blocked) return recoveryBlocked(blocked);
    if (updater && app.isPackaged) {
      try {
        await applyElectronUpdaterFeed(app, updater, release.version, manifestChannel, true);
        const beforeCheck = await blockedUpdate();
        if (beforeCheck) return recoveryBlocked(beforeCheck);
        const result = await updater.checkForUpdates();
        if (compareVersions(result?.updateInfo?.version ?? "", release.version) !== 0) {
          throw new Error("Recovery manifest resolved to a different version.");
        }
        const osSupport = evaluateUpdateOsSupport(result?.updateInfo, runtimeOs);
        if (!osSupport.supported) {
          logUnsupportedOsSkip(release.version, osSupport);
          throw new Error(unsupportedOsUpdateReason(platform));
        }
        if (result?.isUpdateAvailable === false) {
          throw new Error("That recovery version is not available for this system.");
        }
        if (compareStableVersions(release.version, currentVersion) === null) {
          throw new Error("Installed version could not be validated.");
        }
        let recoveryArtifact = null;
        const stagingBlock = await downloadAndStageUpdate(updater, release.version, (artifact) => { recoveryArtifact = artifact; });
        if (stagingBlock) return recoveryBlocked(stagingBlock);
        if (quitting || sessionEnding) return recoveryBlocked(stopping);
        if (platform !== "darwin" && !artifactStillPresent(recoveryArtifact)) {
          throw updateError("OPENWORK_STAGED_FILE_MISSING", "The downloaded update file is unavailable.");
        }
        const install = installStagedPackage(updater, release.version, "recovery");
        if (!install.ok) throw new Error(install.reason);
        return { ok: true, action: "install" };
      } catch (error) {
        preventPendingUpdaterInstall(updater);
        return { ok: false, reason: String(error?.message ?? error) };
      }
    }
    if (!electronNet?.fetch || !shell?.openPath) return { ok: false, reason: "Automatic recovery is unavailable on this package." };
    try {
      const policyBeforeDownload = await blockedUpdate();
      if (policyBeforeDownload) return recoveryBlocked(policyBeforeDownload);
      const filePath = await cacheVerifiedRecoveryArtifact({
        app,
        artifact: freshArtifact,
        fetchArtifact: (url) => electronNet.fetch(url),
      });
      if (!(await verifyCachedRecoveryArtifact(filePath, freshArtifact))) {
        return { ok: false, reason: "The downloaded recovery installer could not be verified." };
      }
      const policy = await blockedUpdate();
      if (policy) return recoveryBlocked(policy);
      const openError = await shell.openPath(filePath);
      if (openError) return { ok: false, reason: openError };
      return { ok: true, action: "installer", message: "The verified installer is open. Follow the operating system steps to finish." };
    } catch (error) {
      return { ok: false, reason: String(error?.message ?? error) };
    }
  }

  ipcMain.handle("openwork:recovery:use", async (_event, id) =>
    queueUpdaterOperation(() => useRecoveryRelease(id)));
  ipcMain.handle("openwork:recovery:restorePrevious", async () => {
    return queueUpdaterOperation(() => {
      const previous = recoveryReleases.find((release) => release.marking === "previous");
      return previous ? useRecoveryRelease(previous.id) : { ok: false, reason: "No verified previous version is available." };
    });
  });
  ipcMain.handle("openwork:recovery:evalSnapshot", async () => ({
    candidates: recoveryReleases,
    releases: recoveryReleases,
    ...recoveryWitness,
  }));

  async function readChannel() {
    const policy = await updatePolicy(false, false, "channel");
    const blocked = await blockedUpdate(false, false, policy);
    const startupError = startupPolicyReadError;
    startupPolicyReadError = null;
    const channel = await readElectronUpdaterChannel(app, manifestChannel);
    if (!blocked && !quitting) stageStillPresent(stagedUpdate);
    previousInstall ??= { pendingInstall: pendingApply.take() };
    if (!quitting && !previousDeferred) {
      const deferral = deferredApply.take();
      const reason = deferral?.details?.policyReadError;
      previousDeferred = deferral?.currentVersion === resolveAppVersion(app)
        ? {
            deferredInstall: reason === "unreadable" || reason === "timeout" ? reason : "interrupted",
            deferredInstallAttemptId: deferral.attemptId,
          }
        : {};
    }
    return { ...updaterChannelState(app, channel, null, manifestChannel), ...previousInstall, ...previousDeferred,
      ...policy, ...blocked, policyReadIncident: policyReadIncident ?? undefined,
      ...(!blocked && startupError ? { policyReadError: startupError } : {}),
      stagedVersion: updateDownloaded && stagedUpdate?.channel === channel ? stagedUpdate.version : null,
    };
  }

  ipcMain.handle("openwork:updater:getChannel", async () => {
    channelRead ??= queueUpdaterOperation(readChannel).finally(() => { channelRead = null; });
    return channelRead;
  });

  ipcMain.handle("openwork:updater:setChannel", async (_event, rawChannel) => queueUpdaterOperation(async () => {
    const policy = await blockedUpdate();
    if (policy) {
      const channel = await readElectronUpdaterChannel(app, manifestChannel);
      return { ...updaterChannelState(app, channel, null, manifestChannel), ...policy };
    }
    const channel = await writeElectronUpdaterChannel(app, rawChannel, manifestChannel);
    checkedUpdateVersion = null;
    checkedUpdateTargetVersion = null;
    checkedUpdateChannel = null;
    checkedUpdateInfo = null;
    updateDownloaded = false;
    macStagedVersion = null;
    stagedUpdate = null;
    stagedUpdateInfo = null;
    const { updater, blocked } = await loadAllowedUpdater();
    if (blocked) return { ...updaterChannelState(app, channel, null, manifestChannel), ...blocked };
    if (updater) {
      // A channel change invalidates any previously downloaded update. This
      // also prevents an Alpha build from installing automatically on quit
      // after an organization policy moves the desktop back to Stable.
      preventPendingUpdaterInstall(updater);
      return applyElectronUpdaterFeed(app, updater, null, manifestChannel, false, channel);
    }
    return updaterChannelState(app, channel, null, manifestChannel);
  }));

  ipcMain.handle("openwork:updater:check", async (_event, rawChannel, rawTargetVersion, options) => queueUpdaterOperation(async () => {
    // A check selects a feed for this operation only. The persisted preference
    // belongs exclusively to setChannel so a stale check cannot undo a choice.
    const channel = rawChannel === undefined
      ? await readElectronUpdaterChannel(app, manifestChannel)
      : normalizeElectronUpdaterChannel(rawChannel, manifestChannel);
    const policy = await blockedUpdate();
    if (policy) {
      return {
        available: false,
        ...policy,
        totalBytes: null,
        ...(options?.preserveStaged === true ? { stagedVersion: null } : {}),
        ...updaterChannelState(app, channel, null, manifestChannel),
      };
    }
    const targetVersion = normalizeStableTargetVersion(rawTargetVersion);
    const activation = activateForUpdate("check", targetVersion);
    if (activation) return { available: false, currentVersion: resolveAppVersion(app), ...activation };
    let candidate = targetVersion;
    const preserveStaged = options?.preserveStaged === true;
    if (preserveStaged && updateDownloaded && stagedUpdate?.channel !== channel) {
      return {
        available: false,
        reason: "Cannot check a different channel while preserving a staged update.",
        telemetry: updateFailure("check", "staged_channel_conflict", targetVersion),
        totalBytes: null,
        stagedVersion: stagedUpdate?.version ?? null,
        ...updaterChannelState(app, channel, null, manifestChannel),
      };
    }
    const { updater, blocked } = await loadAllowedUpdater();
    const stagedResponse = () => options?.preserveStaged === true
      ? { stagedVersion: updateDownloaded ? (platform === "darwin" ? macStagedVersion : stagedUpdate?.version ?? null) : null }
      : {};
    try {
      if (rawTargetVersion !== undefined && !targetVersion) {
        throw updateError("OPENWORK_INVALID_TARGET", "Target update version must use the stable x.y.z format.");
      }
      const channelState = updater
        ? await applyElectronUpdaterFeed(app, updater, targetVersion, manifestChannel, false, channel)
        : updaterChannelState(app, channel, targetVersion, manifestChannel);
      if (blocked) return { available: false, totalBytes: null, ...stagedResponse(), ...channelState, ...blocked };
      if (!updater) return {
        available: false, reason: "unavailable", totalBytes: null, ...stagedResponse(), ...channelState,
        ...(app.isPackaged ? { telemetry: updateFailure("check", "updater_unavailable", targetVersion) } : {}),
      };

      const beforeCheck = await blockedUpdate();
      if (beforeCheck) return { available: false, ...beforeCheck, totalBytes: null, ...stagedResponse(), ...channelState };
      const result = await updater.checkForUpdates();
      const info = result?.updateInfo ?? null;
      const currentVersion = resolveAppVersion(app);
      candidate ??= info?.version && isVersionNewer(info.version, currentVersion) ? info.version : null;
      if (targetVersion && compareVersions(info?.version ?? "", targetVersion) !== 0) {
        throw updateError("OPENWORK_MANIFEST_MISMATCH", `Target update manifest did not resolve to v${targetVersion}.`);
      }
      const osSupport = evaluateUpdateOsSupport(info, runtimeOs);
      const unsupportedOs = !osSupport.supported;
      if (unsupportedOs) {
        logUnsupportedOsSkip(targetVersion ?? info?.version ?? null, osSupport);
      }
      const updaterRejected = result?.isUpdateAvailable === false;
      const available = !unsupportedOs
        && !updaterRejected
        && Boolean(info?.version && isVersionNewer(info.version, currentVersion));
      if (!preserveStaged && platform === "darwin" && (!available || info?.version !== macStagedVersion)) {
        updateDownloaded = false;
        macStagedVersion = null;
        stagedUpdate = null;
        stagedUpdateInfo = null;
        preventPendingUpdaterInstall(updater);
      }
      checkedUpdateVersion = available ? info.version : null;
      checkedUpdateTargetVersion = available ? targetVersion : null;
      checkedUpdateChannel = available ? channelState.channel : null;
      checkedUpdateInfo = available ? info : null;
      if (!available && !preserveStaged) {
        updateDownloaded = false;
        stagedUpdate = null;
        stagedUpdateInfo = null;
        preventPendingUpdaterInstall(updater);
      }
      return {
        available,
        ...(unsupportedOs ? { unsupportedOs: true } : {}),
        ...(osSupport.minimumSystemVersion ? { minimumSystemVersion: osSupport.minimumSystemVersion } : {}),
        ...(osSupport.minimumMacOSVersion ? { minimumMacOSVersion: osSupport.minimumMacOSVersion } : {}),
        currentVersion,
        latestVersion: targetVersion ?? info?.version ?? null,
        releaseDate: info?.releaseDate ?? null,
        releaseNotes: info?.releaseNotes ?? null,
        totalBytes: unsupportedOs ? null : updateTotalBytes(info, updater),
        ...stagedResponse(),
        ...channelState,
      };
    } catch (error) {
      checkedUpdateVersion = null;
      checkedUpdateTargetVersion = null;
      checkedUpdateChannel = null;
      checkedUpdateInfo = null;
      // A transient failed check must not invalidate an already-downloaded update.
      return {
        available: false,
        reason: String(error?.message ?? error),
        telemetry: classifyUpdateError("check", error, candidate),
        totalBytes: null,
        ...stagedResponse(),
        ...updaterChannelState(
          app,
          channel,
          null,
          manifestChannel,
        ),
      };
    }
  }));

  ipcMain.handle("openwork:updater:download", async () => queueUpdaterOperation(async () => {
    const policy = await blockedUpdate();
    if (policy) return { ok: false, ...policy };
    let candidate = checkedUpdateVersion;
    let stage = "check";
    const activation = activateForUpdate(stage, candidate);
    if (activation) return { ok: false, ...activation };
    const { updater, blocked } = await loadAllowedUpdater();
    if (blocked) return { ok: false, ...blocked };
    if (!updater) return { ok: false, reason: "unavailable", telemetry: updateFailure(stage, "updater_unavailable", candidate) };
    try {
      const channelState = await applyElectronUpdaterFeed(
        app,
        updater,
        checkedUpdateTargetVersion,
        manifestChannel,
        false,
        checkedUpdateChannel ?? undefined,
      );
      const currentVersion = resolveAppVersion(app);
      if (!checkedUpdateVersion || !isVersionNewer(checkedUpdateVersion, currentVersion)) {
        candidate = checkedUpdateTargetVersion;
        const beforeCheck = await blockedUpdate();
        if (beforeCheck) return { ok: false, ...beforeCheck };
        const result = await updater.checkForUpdates();
        const info = result?.updateInfo ?? null;
        candidate ??= info?.version && isVersionNewer(info.version, currentVersion) ? info.version : null;
        if (
          checkedUpdateTargetVersion &&
          compareVersions(info?.version ?? "", checkedUpdateTargetVersion) !== 0
        ) {
          throw updateError("OPENWORK_MANIFEST_MISMATCH", `Target update manifest did not resolve to v${checkedUpdateTargetVersion}.`);
        }
        const osSupport = evaluateUpdateOsSupport(info, runtimeOs);
        if (!osSupport.supported) {
          logUnsupportedOsSkip(checkedUpdateTargetVersion ?? info?.version ?? null, osSupport);
          preventPendingUpdaterInstall(updater);
          updateDownloaded = false;
          checkedUpdateVersion = null;
          checkedUpdateInfo = null;
          return { ok: false, reason: unsupportedOsUpdateReason(platform), unsupportedOs: true, telemetry: updateFailure(stage, "unsupported_os", candidate) };
        }
        if (result?.isUpdateAvailable === false) {
          checkedUpdateVersion = null;
          checkedUpdateInfo = null;
          return { ok: false, reason: "No update available.", telemetry: updateFailure(stage, "no_update_available", candidate) };
        }
        checkedUpdateVersion = info?.version && isVersionNewer(info.version, currentVersion)
          ? info.version
          : null;
        checkedUpdateInfo = checkedUpdateVersion ? info : null;
      }
      if (!checkedUpdateVersion) {
        return { ok: false, reason: "No update available.", telemetry: updateFailure(stage, "no_update_available", candidate) };
      }
      const checkedOsSupport = evaluateUpdateOsSupport(checkedUpdateInfo, runtimeOs);
      if (!checkedOsSupport.supported) {
        logUnsupportedOsSkip(checkedUpdateVersion, checkedOsSupport);
        preventPendingUpdaterInstall(updater);
        updateDownloaded = false;
        checkedUpdateVersion = null;
        checkedUpdateInfo = null;
        return { ok: false, reason: unsupportedOsUpdateReason(platform), unsupportedOs: true, telemetry: updateFailure(stage, "unsupported_os", candidate) };
      }
      await cacheCurrentHealthyRelease().catch((error) => {
        console.warn("[updater] could not cache the current healthy installer", error);
      });
      // Clear any stuck ShipIt state from a prior aborted install so this
      // download applies cleanly on quit.
      await cleanStaleUpdaterState(app, shipItDefaultsDomain, env, platform);
      stage = "download";
      const rememberDownload = (artifact = null) => {
        stagedUpdate = { version: checkedUpdateVersion, channel: channelState.channel, artifact };
        stagedUpdateInfo = checkedUpdateInfo;
        updateDownloaded = true;
      };
      const stagingBlock = await downloadAndStageUpdate(updater, checkedUpdateVersion, rememberDownload);
      if (stagingBlock) return { ok: false, ...stagingBlock };
      if (quitting) return { ok: false, ...stopping };
      if (platform === "darwin") rememberDownload();
      // The main-process log is the only place an installed app records this;
      // support and the packaged-update journey read it.
      console.info(`[updater] update ${checkedUpdateVersion} is staged and installs on quit`);
      return { ok: true, telemetry: { targetVersion: stagedUpdate.version } };
    } catch (error) {
      updateDownloaded = false;
      return {
        ok: false,
        reason: String(error?.message ?? error),
        telemetry: classifyUpdateError(error?.updateStage ?? stage, error?.updateStage ? error.cause : error, candidate),
      };
    }
  }));

  ipcMain.handle("openwork:updater:installAndRestart", async () => queueUpdaterOperation(async () => {
    const policy = await blockedUpdate();
    if (policy) return { ok: false, ...policy };
    const candidate = updateDownloaded ? stagedUpdate?.version ?? macStagedVersion : null;
    const activation = activateForUpdate("install", candidate);
    if (activation) return { ok: false, ...activation };
    if (!updateDownloaded) return { ok: false, reason: "update-not-downloaded", telemetry: updateFailure("install", "not_staged", candidate) };
    const { updater, blocked } = await loadAllowedUpdater();
    if (blocked) return { ok: false, ...blocked };
    if (!updater) return { ok: false, reason: "unavailable", telemetry: updateFailure("install", "updater_unavailable", candidate) };
    const stagedOsSupport = evaluateUpdateOsSupport(stagedUpdateInfo, runtimeOs);
    if (!stagedOsSupport.supported) {
      logUnsupportedOsSkip(stagedUpdate?.version ?? macStagedVersion ?? null, stagedOsSupport);
      preventPendingUpdaterInstall(updater);
      updateDownloaded = false;
      macStagedVersion = null;
      stagedUpdate = null;
      stagedUpdateInfo = null;
      return { ok: false, reason: unsupportedOsUpdateReason(platform), unsupportedOs: true, telemetry: updateFailure("install", "unsupported_os", candidate) };
    }
    const latestPolicy = await blockedUpdate();
    if (latestPolicy) return { ok: false, ...latestPolicy };
    if (quitting || sessionEnding) return { ok: false, ...stopping };
    if (!stageStillPresent(stagedUpdate)) return { ok: false, reason: "update-not-downloaded", telemetry: updateFailure("install", "not_staged", candidate) };
    return installStagedPackage(updater, candidate, "manual");
  }));

  // Windows is shutting down, restarting or signing out. Windows does not wait
  // for the silent NSIS installer, so starting it now can kill it after the old
  // version's files are already removed (#6627). Keep the update downloaded and
  // let a later, normal quit install it instead. Must stay synchronous: it has to
  // run before Electron's quit handler starts the installer.
  function holdInstallForSessionEnd() {
    if (platform !== "win32") return;
    sessionEnding = true;
    preventPendingUpdaterInstall(autoUpdaterInstance);
  }

  async function verifyInheritedShipItRequest(canArm) {
    const request = shipItRequestPath();
    const held = `${request}.${randomUUID()}.held`;
    try {
      // An earlier process may have left an install request without a JS stage.
      // ShipIt must not see it while this process is verifying policy.
      renameSync(request, held);
    } catch (error) {
      if (error?.code === "ENOENT") return;
      console.warn("[updater] failed to hold the native ShipIt request", error?.message);
      await disarmManagedUpdater(true);
      await blockedUpdate(false, true);
      return;
    }
    try {
      // Restore only this request; do not replace one published by another process.
      if (!(await blockedUpdate(false, true)) && canArm()) linkSync(held, request);
    } finally {
      try {
        unlinkSync(held);
      } catch (error) {
        if (error?.code !== "ENOENT") console.warn("[updater] failed to remove the held ShipIt request", error?.message);
      }
    }
  }

  async function prepareForQuit(canArm = () => true) {
    quitting = true;
    const updater = autoUpdaterInstance;
    const wasArmed = updater?.autoInstallOnAppQuit === true;
    const staged = stagedUpdate;
    preventPendingUpdaterInstall(updater);
    const hadDownload = updateDownloaded || (staged !== null && wasArmed);
    if (hadDownload && platform !== "darwin" && !sessionEnding) {
      deferredApply.write(resolveAppVersion(app), staged?.version, "quit", { policyReadError: "interrupted" });
    }
    if (platform === "darwin" && nativeMacStageStarted && (!wasArmed || !hadDownload || staged?.version !== macStagedVersion)) {
      // A previous candidate can still be recorded while Squirrel replaces it.
      // Cancel an incomplete handoff without waiting for Squirrel to settle.
      await disarmManagedUpdater();
      return;
    }
    if (!hadDownload && platform === "darwin" && app.isPackaged) {
      await verifyInheritedShipItRequest(canArm);
      return;
    }
    if (!hadDownload || sessionEnding) return;
    const blocked = await blockedUpdate(hadDownload, true);
    if (!canArm()) return;
    if (!blocked?.policyReadError) deferredApply.clear();
    if (blocked?.policyReadError && hadDownload) {
      console.warn("[updater] staged install deferred", { reason: blocked.policyReadError, platform, phase: "quit" });
      deferredApply.write(resolveAppVersion(app), staged?.version, "quit", { policyReadError: blocked.policyReadError });
    }
    if (!blocked && updater && staged !== null && staged === stagedUpdate && (wasArmed || (platform !== "darwin" && updateDownloaded)) && !sessionEnding && stageStillPresent(staged) && canArm()) {
      if (platform === "darwin") updater.autoInstallOnAppQuit = true;
      else armPendingUpdaterInstall(updater, sessionEnding);
    }
  }

  return { ensureAutoUpdater: () => queueUpdaterOperation(async () => {
    const { updater, blocked } = await loadAllowedUpdater("startup");
    startupPolicyReadError = blocked?.policyReadError ?? null;
    return updater;
  }), holdInstallForSessionEnd, prepareForQuit, setPolicyReadReportingEnabled };
}
