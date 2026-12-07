import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createUpdateAnalytics } from "../../../packages/product-analytics/src/analytics-update.ts";
import { classifyUpdateError } from "./updater-telemetry.mjs";
import { createRequire } from "node:module";
import { resolveUpdatePolicy } from "./update-policy.mjs";
import { createHash } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  compareOsVersions,
  darwinKernelToMacOSMajor,
  evaluateUpdateOsSupport,
  macOSVersionToDarwinMinimum,
  parseManifestMinimumOs,
  resolveCompatibleArchitectureDownloadUrl,
  UNSUPPORTED_OS_UPDATE_REASON,
} from "./os-version-gate.mjs";
import {
  enableSquirrelDirectContentsWrite,
  evalUpdaterFeedUrl,
  preventPendingUpdaterInstall,
  registerUpdaterIpc,
  staleUpdaterStateHome,
  staleUpdaterStatePaths,
  targetedStableUpdaterFeed,
} from "./updater.mjs";
import {
  cacheVerifiedRecoveryArtifact,
  compatibleRecoveryReleases,
  parseRecoveryManifest,
  readCachedRecoveryArtifact,
  readRecoveryState,
  recordHealthyVersion,
  recoveryManifestName,
  recoveryVersionMarkers,
  selectRecoveryArtifact,
} from "./recovery.mjs";

const fakeApp = { getPath: (key) => (key === "home" ? "/Users/test" : `/Users/test/${key}`) };

// Unpackaged builds resolve their version from package.json, so release bumps
// must not require touching this test.
const desktopVersion = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
).version;

let isolatedUpdaterImportId = 0;

function fakeUpdaterHarness({ version, platform, manualNativeStaging }) {
  const listeners = new Map();
  const calls = [];
  const feeds = [];
  const downloadFeeds = [];
  let nativeFeed = "";
  const nativeUpdater = Object.assign(new EventEmitter(), {
    getFeedURL: () => nativeFeed,
    checkForUpdates: () => {
      calls.push("nativeCheck");
      nativeUpdater.emit("checking-for-update");
      if (!manualNativeStaging) finishNativeStage();
    },
  });
  function finishNativeStage(updateUrl = `${nativeFeed}/update.zip`) {
    nativeUpdater.emit("update-downloaded", {}, "", "", new Date(), updateUrl);
  }
  const updater = {
    autoDownload: true,
    autoInstallOnAppQuit: false,
    disableDifferentialDownload: false,
    allowPrerelease: false,
    allowDowngrade: false,
    ...(platform === "darwin" ? { nativeUpdater, squirrelDownloadedUpdate: false } : {}),
    on: (name, fn) => listeners.set(name, fn),
    setFeedURL: (feed) => feeds.push(feed),
    checkForUpdates: async () => ({ updateInfo: { version } }),
    downloadUpdate: async () => {
      calls.push("download");
      downloadFeeds.push(feeds.at(-1));
      nativeFeed = `http://127.0.0.1:${10000 + downloadFeeds.length}`;
      listeners.get("update-downloaded")?.({ version });
      // Match MacUpdater: ZIP completion builds the native feed, and only
      // autoInstallOnAppQuit starts Squirrel automatically.
      if (platform === "darwin" && updater.autoInstallOnAppQuit) nativeUpdater.checkForUpdates();
    },
    closeServerIfExists: () => { calls.push("closeServer"); },
    quitAndInstall: () => {
      calls.push("quitAndInstall");
    },
  };
  nativeUpdater.on("error", (error) => listeners.get("error")?.(error));
  nativeUpdater.on("update-downloaded", () => { updater.squirrelDownloadedUpdate = true; });
  return { updater, listeners, calls, feeds, downloadFeeds, nativeUpdater, finishNativeStage };
}

/**
 * @param {{ version: string, platform?: string, manualNativeStaging?: boolean, nativeStagingTimeoutMs?: number, assertActivation?: () => void, osRelease?: string, systemVersion?: string | null, electronNet?: { fetch: Function } | null, initialDirectContentsWrite?: string, readManagedUpdatePolicy?: () => Promise<{ managed: boolean, mode: "managed" | "in_app" | "self", source: string | null, policyReadError?: "timeout" | "unreadable" }>, env?: Record<string, string | undefined>, evalPolicyTimeoutEnabled?: boolean }} options
 */
async function registerFakeUpdaterIpc(
  { version, platform = "linux", manualNativeStaging = false, nativeStagingTimeoutMs, assertActivation, osRelease, systemVersion, electronNet, initialDirectContentsWrite = "", readManagedUpdatePolicy = async () => ({ managed: false, mode: "self", source: null }), env, evalPolicyTimeoutEnabled },
  {
    arch = process.arch,
    runningUnderARM64Translation = false,
    currentVersion = "0.17.0",
    tempDir = mkdtempSync(path.join(os.tmpdir(), "openwork-updater-test-")),
  } = {},
) {
  const handlers = new Map();
  const harness = fakeUpdaterHarness({ version, platform, manualNativeStaging });
  const appEvents = new EventEmitter();
  const userDefaultWrites = [];
  let loadCount = 0;
  const resolvedEnv = env ?? { HOME: path.join(tempDir, "home") };
  let directContentsWriteValue = initialDirectContentsWrite;
  const systemPreferences = {
    getUserDefault: (key, type) => {
      if (key === "SquirrelMacEnableDirectContentsWrite" && type === "string") {
        return directContentsWriteValue;
      }
      return "";
    },
    setUserDefault: (key, type, value) => {
      userDefaultWrites.push({
        key,
        type,
        value,
        beforeNativeCheck: !harness.calls.includes("nativeCheck"),
      });
      if (key === "SquirrelMacEnableDirectContentsWrite") {
        directContentsWriteValue = value ? "1" : "0";
      }
    },
  };
  isolatedUpdaterImportId += 1;
  const updaterModuleUrl = new URL(
    `./updater.mjs?updater-lifecycle=${isolatedUpdaterImportId}`,
    import.meta.url,
  );
  const { registerUpdaterIpc: registerIsolatedUpdaterIpc } = await import(
    updaterModuleUrl.href
  );
  const controls = registerIsolatedUpdaterIpc({
    app: {
      isPackaged: true,
      on: appEvents.on.bind(appEvents),
      getVersion: () => currentVersion,
      runningUnderARM64Translation,
      getPath: (key) => path.join(tempDir, key),
    },
    ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
    getMainWindow: () => null,
    loadAutoUpdater: async () => { loadCount += 1; return { autoUpdater: harness.updater }; },
    env: resolvedEnv,
    evalPolicyTimeoutEnabled,
    readManagedUpdatePolicy,
    platform,
    arch,
    ...(osRelease !== undefined ? { osRelease } : {}),
    ...(systemVersion !== undefined ? { systemVersion } : {}),
    ...(electronNet !== undefined ? { electronNet } : {}),
    nativeStagingTimeoutMs,
    shipItDefaultsDomain: "test.openwork.ShipIt",
    systemPreferences,
    ...(assertActivation ? { assertActivation } : {}),
  });
  return { tempDir, handlers, userDefaultWrites, controls, appEvents, getLoadCount: () => loadCount, shipItCacheDir: path.join(resolvedEnv.HOME ?? path.join(tempDir, "home"), "Library", "Caches", "test.openwork.ShipIt"), ...harness };
}

describe("staleUpdaterStatePaths", () => {
  it("targets the ShipIt cache on macOS", { skip: process.platform !== "darwin" }, () => {
    assert.deepEqual(staleUpdaterStatePaths(fakeApp, undefined, {}), [
      "/Users/test/Library/Caches/com.differentai.openwork.ShipIt",
    ]);
  });

  it("targets the isolated home when HOME is overridden", { skip: process.platform !== "darwin" }, () => {
    assert.deepEqual(staleUpdaterStatePaths(fakeApp, undefined, { HOME: "/tmp/eval-home" }), [
      "/tmp/eval-home/Library/Caches/com.differentai.openwork.ShipIt",
    ]);
  });

  it("is a no-op off macOS", { skip: process.platform === "darwin" }, () => {
    assert.deepEqual(staleUpdaterStatePaths(fakeApp), []);
  });
});

describe("staleUpdaterStateHome", () => {
  it("prefers an overridden HOME over the Electron account home", () => {
    assert.equal(staleUpdaterStateHome(fakeApp, { HOME: "/tmp/eval-home" }), "/tmp/eval-home");
  });

  it("trims an overridden HOME", () => {
    assert.equal(staleUpdaterStateHome(fakeApp, { HOME: "  /tmp/eval-home  " }), "/tmp/eval-home");
  });

  it("falls back to the Electron account home when HOME is absent or blank", () => {
    assert.equal(staleUpdaterStateHome(fakeApp, {}), "/Users/test");
    assert.equal(staleUpdaterStateHome(fakeApp, { HOME: "" }), "/Users/test");
    assert.equal(staleUpdaterStateHome(fakeApp, { HOME: "   " }), "/Users/test");
  });
});

describe("targetedStableUpdaterFeed", () => {
  it("builds a fixed GitHub release feed from a strict stable version", () => {
    assert.equal(
      targetedStableUpdaterFeed("0.17.22", "0.17.23"),
      "https://github.com/different-ai/openwork/releases/download/v0.17.23",
    );
  });

  it("rejects arbitrary URLs and prerelease targets", () => {
    assert.throws(
      () => targetedStableUpdaterFeed("0.17.22", "https://example.test/latest.yml"),
      /stable x\.y\.z format/,
    );
    assert.throws(
      () => targetedStableUpdaterFeed("0.17.22", "0.17.23-alpha.1"),
      /stable x\.y\.z format/,
    );
  });

  it("rejects equal and older targets", () => {
    assert.throws(
      () => targetedStableUpdaterFeed("0.17.23", "0.17.23"),
      /newer than the installed version/,
    );
    assert.throws(
      () => targetedStableUpdaterFeed("0.17.23", "0.17.22"),
      /newer than the installed version/,
    );
  });

  it("allows only an explicit exact recovery downgrade", () => {
    assert.equal(
      targetedStableUpdaterFeed("0.17.23", "0.17.22", true),
      "https://github.com/different-ai/openwork/releases/download/v0.17.22",
    );
    assert.throws(
      () => targetedStableUpdaterFeed("0.17.23", "0.17.23", true),
      /must differ/,
    );
  });

  it("fails closed when the installed version cannot be compared", () => {
    assert.throws(
      () => targetedStableUpdaterFeed("unknown", "0.17.23"),
      /could not be validated/,
    );
  });
});

describe("recovery metadata and candidates", () => {
  it("marks the installed version current and the last healthy version previous after a failed update boot", () => {
    assert.deepEqual(recoveryVersionMarkers("2.0.0", {
      currentVersion: "1.9.0",
      previousVersion: "1.8.0",
    }), {
      currentVersion: "2.0.0",
      previousVersion: "1.9.0",
    });
  });

  it("keeps the prior healthy version previous after the installed version boots successfully", () => {
    assert.deepEqual(recoveryVersionMarkers("2.0.0", {
      currentVersion: "2.0.0",
      previousVersion: "1.9.0",
    }), {
      currentVersion: "2.0.0",
      previousVersion: "1.9.0",
    });
  });

  it("atomically preserves the immediately prior healthy version", async () => {
    const userData = await mkdtemp(path.join(os.tmpdir(), "openwork-recovery-state-"));
    const app = { getPath: () => userData };
    try {
      await recordHealthyVersion(app, "public", "1.2.3");
      await recordHealthyVersion(app, "public", "1.2.4");
      await recordHealthyVersion(app, "public", "1.2.4");
      assert.deepEqual(await readRecoveryState(app, "public"), {
        currentVersion: "1.2.4",
        previousVersion: "1.2.3",
      });
      assert.match(await readFile(path.join(userData, "app-recovery.v1.json"), "utf8"), /"previousVersion": "1\.2\.3"/);
      assert.deepEqual(await readRecoveryState(app, "cloud"), {
        currentVersion: null,
        previousVersion: null,
      });
    } finally {
      await rm(userData, { recursive: true, force: true });
    }
  });

  it("filters strict stable versions by minimum and fresh organization policy", async () => {
    const releases = await compatibleRecoveryReleases({
      versions: ["2.4.0", "2.3.1", "2.3.0-beta.1", "2.2.9", "https://invalid"],
      currentVersion: "2.4.0",
      previousVersion: "2.3.1",
      minimumVersion: "2.3.0",
      allowedVersions: ["2.4.0", "2.3.1"],
      resolveArtifact: async (version) => ({ url: `verified:${version}` }),
    });
    assert.deepEqual(releases.map(({ version, marking }) => ({ version, marking })), [
      { version: "2.4.0", marking: "current" },
      { version: "2.3.1", marking: "previous" },
    ]);
  });

  it("accepts only the exact platform, architecture, distribution release artifact", () => {
    const files = [
      { url: "openwork-mac-x64-1.2.3.dmg", sha512: "wrong-arch" },
      { url: "https://tampered.invalid/openwork-mac-arm64-1.2.3.dmg", sha512: "tampered" },
      { url: "openwork-mac-arm64-1.2.3.dmg", sha512: "verified" },
    ];
    assert.deepEqual(selectRecoveryArtifact(files, {
      version: "1.2.3",
      platform: "darwin",
      arch: "arm64",
      distribution: "public",
    }), {
      version: "1.2.3",
      platform: "darwin",
      arch: "arm64",
      distribution: "public",
      url: "https://github.com/different-ai/openwork/releases/download/v1.2.3/openwork-mac-arm64-1.2.3.dmg",
      sha512: "verified",
    });
    assert.equal(selectRecoveryArtifact(files, {
      version: "1.2.3-beta.1",
      platform: "darwin",
      arch: "arm64",
      distribution: "public",
    }), null);
  });

  it("accepts each artifact flavor only for its matching distribution", () => {
    const artifacts = {
      public: "openwork-mac-arm64-1.2.3.dmg",
      cloud: "openwork-cloud-mac-arm64-1.2.3.dmg",
      enterprise: "openwork-enterprise-mac-arm64-1.2.3.dmg",
    };
    for (const [distribution, fileName] of Object.entries(artifacts)) {
      const files = [{ url: fileName, sha512: `${distribution}-checksum` }];
      assert.equal(selectRecoveryArtifact(files, {
        version: "1.2.3", platform: "darwin", arch: "arm64", distribution,
      })?.url, `https://github.com/different-ai/openwork/releases/download/v1.2.3/${fileName}`);
      for (const otherDistribution of Object.keys(artifacts).filter((flavor) => flavor !== distribution)) {
        assert.equal(selectRecoveryArtifact(files, {
          version: "1.2.3", platform: "darwin", arch: "arm64", distribution: otherDistribution,
        }), null);
      }
    }
  });

  it("parses representative builder manifests and selects published installer extensions", () => {
    const files = parseRecoveryManifest(`version: 1.2.3
files:
  - url: openwork-mac-arm64-1.2.3.dmg
    sha512: mac-checksum
    size: 100
  - url: openwork-cloud-win-x64-1.2.3.exe
    sha512: win-checksum
  - url: openwork-enterprise-linux-x86_64-1.2.3.AppImage
    sha512: linux-checksum
path: openwork-mac-arm64-1.2.3.zip
sha512: updater-zip-checksum
releaseDate: '2026-08-11T00:00:00.000Z'
`);
    assert.equal(selectRecoveryArtifact(files, {
      version: "1.2.3", platform: "darwin", arch: "arm64", distribution: "public",
    })?.url.endsWith(".dmg"), true);
    assert.equal(selectRecoveryArtifact(files, {
      version: "1.2.3", platform: "win32", arch: "x64", distribution: "cloud",
    })?.url.endsWith(".exe"), true);
    assert.equal(selectRecoveryArtifact(files, {
      version: "1.2.3", platform: "linux", arch: "x64", distribution: "enterprise",
    })?.url.endsWith(".AppImage"), true);
    assert.equal(recoveryManifestName("darwin", "arm64", "public"), "latest-mac.yml");
    assert.equal(recoveryManifestName("win32", "x64", "cloud"), "cloud.yml");
    assert.equal(recoveryManifestName("linux", "arm64", "enterprise"), "enterprise-linux-arm64.yml");
  });

  it("rejects a checksum mismatch without producing a cached installer", async () => {
    const userData = await mkdtemp(path.join(os.tmpdir(), "openwork-recovery-checksum-"));
    try {
      await assert.rejects(
        cacheVerifiedRecoveryArtifact({
          app: { getPath: () => userData },
          artifact: { url: "https://github.com/different-ai/openwork/releases/download/v1.2.3/openwork.dmg", sha512: "invalid" },
          fetchArtifact: async () => new Response("tampered"),
        }),
        /checksum did not match/,
      );
    } finally {
      await rm(userData, { recursive: true, force: true });
    }
  });

  it("preserves a valid rollback cache across network and checksum replacement failures", async () => {
    const userData = await mkdtemp(path.join(os.tmpdir(), "openwork-recovery-cache-preserve-"));
    const app = { getPath: () => userData };
    const bytes = Buffer.from("known-good");
    const artifact = {
      version: "1.2.3",
      platform: "darwin",
      arch: "arm64",
      distribution: "public",
      url: "https://github.com/different-ai/openwork/releases/download/v1.2.3/openwork-mac-arm64-1.2.3.dmg",
      sha512: createHash("sha512").update(bytes).digest("base64"),
    };
    try {
      await cacheVerifiedRecoveryArtifact({
        app,
        artifact,
        fetchArtifact: async () => new Response(bytes),
      });
      await assert.rejects(cacheVerifiedRecoveryArtifact({
        app,
        artifact: { ...artifact, version: "1.2.4", url: artifact.url.replace("1.2.3", "1.2.4") },
        fetchArtifact: async () => { throw new Error("offline"); },
      }), /offline/);
      await assert.rejects(cacheVerifiedRecoveryArtifact({
        app,
        artifact: { ...artifact, version: "1.2.4", url: artifact.url.replace("1.2.3", "1.2.4") },
        fetchArtifact: async () => new Response("tampered"),
      }), /checksum did not match/);
      assert.equal((await readCachedRecoveryArtifact(app, {
        platform: "darwin", arch: "arm64", distribution: "public",
      }))?.artifact.version, "1.2.3");
    } finally {
      await rm(userData, { recursive: true, force: true });
    }
  });

  it("rejects cached metadata with a modified URL or wrong installer filename", async () => {
    const userData = await mkdtemp(path.join(os.tmpdir(), "openwork-recovery-cache-identity-"));
    const app = { getPath: () => userData };
    const bytes = Buffer.from("known-good-identity");
    const artifact = {
      version: "0.18.18",
      platform: "darwin",
      arch: "arm64",
      distribution: "public",
      url: "https://github.com/different-ai/openwork/releases/download/v0.18.18/openwork-mac-arm64-0.18.18.dmg",
      sha512: createHash("sha512").update(bytes).digest("base64"),
    };
    const expected = { platform: "darwin", arch: "arm64", distribution: "public" };
    try {
      await cacheVerifiedRecoveryArtifact({ app, artifact, fetchArtifact: async () => new Response(bytes) });
      const metadataPath = path.join(userData, "app-recovery-cache", "metadata.json");
      const metadata = JSON.parse(await readFile(metadataPath, "utf8"));
      await writeFile(metadataPath, JSON.stringify({ ...metadata, url: "https://tampered.invalid/OpenWork.dmg" }), "utf8");
      assert.equal(await readCachedRecoveryArtifact(app, expected), null);
      await writeFile(metadataPath, JSON.stringify({ ...metadata, fileName: "OpenWork.dmg" }), "utf8");
      assert.equal(await readCachedRecoveryArtifact(app, expected), null);
    } finally {
      await rm(userData, { recursive: true, force: true });
    }
  });

  it("discovers and opens a reverified cached healthy installer while offline", async () => {
    const userData = await mkdtemp(path.join(os.tmpdir(), "openwork-recovery-offline-"));
    const quitCalls = [];
    const app = {
      isPackaged: true,
      getVersion: () => "2.0.0",
      getPath: () => userData,
      quit: () => quitCalls.push("quit"),
    };
    const bytes = Buffer.from("offline-known-good");
    const artifact = {
      version: "1.9.0",
      platform: "darwin",
      arch: "arm64",
      distribution: "public",
      url: "https://github.com/different-ai/openwork/releases/download/v1.9.0/openwork-mac-arm64-1.9.0.dmg",
      sha512: createHash("sha512").update(bytes).digest("base64"),
    };
    const handlers = new Map();
    const opened = [];
    const networkCalls = [];
    let openError = "installer blocked";
    try {
      await recordHealthyVersion(app, "public", "1.9.0");
      await cacheVerifiedRecoveryArtifact({ app, artifact, fetchArtifact: async () => new Response(bytes) });
      isolatedUpdaterImportId += 1;
      const isolated = await import(`./updater.mjs?offline-recovery=${isolatedUpdaterImportId}`);
      isolated.registerUpdaterIpc({
        app,
        ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
        getMainWindow: () => null,
        electronNet: { fetch: async () => { networkCalls.push("fetch"); throw new Error("offline"); } },
        shell: { openPath: async (filePath) => { opened.push(filePath); return openError; } },
        platform: "darwin",
        arch: "arm64",
        distribution: "public",
      });
      const listed = await handlers.get("openwork:recovery:list")(null, {
        versions: [], minimumVersion: "0.0.0",
      });
      assert.deepEqual(listed.releases, [{ id: "1.9.0", version: "1.9.0", marking: "previous" }]);
      assert.deepEqual(networkCalls, []);
      assert.deepEqual(await handlers.get("openwork:recovery:use")(null, "1.9.0"), {
        ok: false,
        reason: "installer blocked",
      });
      assert.deepEqual(quitCalls, []);
      openError = "";
      assert.deepEqual(await handlers.get("openwork:recovery:use")(null, "1.9.0"), {
        ok: true,
        action: "installer",
        message: "The verified installer is open. Follow the operating system steps to finish.",
      });
      assert.equal(opened.length, 2);
    } finally {
      await rm(userData, { recursive: true, force: true });
    }
  });

  it("rejects a candidate whose fresh manifest changes without any destructive action", async () => {
    const userData = await mkdtemp(path.join(os.tmpdir(), "openwork-recovery-fresh-mismatch-"));
    const handlers = new Map();
    const destructiveCalls = [];
    let candidateFetches = 0;
    const manifest = (checksum) => `version: 1.9.0\nfiles:\n  - url: openwork-mac-arm64-1.9.0.dmg\n    sha512: ${checksum}\n`;
    try {
      isolatedUpdaterImportId += 1;
      const isolated = await import(`./updater.mjs?fresh-mismatch=${isolatedUpdaterImportId}`);
      isolated.registerUpdaterIpc({
        app: {
          isPackaged: true,
          getVersion: () => "2.0.0",
          getPath: () => userData,
          quit: () => destructiveCalls.push("quit"),
        },
        ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
        getMainWindow: () => null,
        electronNet: { fetch: async (url) => {
          if (!url.includes("/v1.9.0/")) return new Response("missing", { status: 404 });
          candidateFetches += 1;
          return new Response(manifest(candidateFetches === 1 ? "first-checksum" : "changed-checksum"));
        } },
        shell: { openPath: async () => { destructiveCalls.push("open"); return ""; } },
        platform: "darwin",
        arch: "arm64",
        distribution: "public",
      });
      const listed = await handlers.get("openwork:recovery:list")(null, {
        versions: ["1.9.0"], minimumVersion: "0.0.0",
      });
      assert.deepEqual(listed.releases, [{ id: "1.9.0", version: "1.9.0", marking: null }]);
      const result = await handlers.get("openwork:recovery:use")(null, "1.9.0");
      assert.equal(result.ok, false);
      assert.match(result.reason, /could not be verified/);
      assert.deepEqual(destructiveCalls, []);
    } finally {
      await rm(userData, { recursive: true, force: true });
    }
  });

  it("does not download, install, or quit for an unverified renderer selection", async () => {
    const handlers = new Map();
    const destructiveCalls = [];
    registerUpdaterIpc({
      app: {
        isPackaged: true,
        getVersion: () => "1.2.3",
        getPath: () => os.tmpdir(),
        quit: () => destructiveCalls.push("quit"),
      },
      ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
      getMainWindow: () => null,
      electronNet: { fetch: async () => {
        destructiveCalls.push("download");
        return new Response("unexpected");
      } },
      shell: { openPath: async () => {
        destructiveCalls.push("open");
        return "";
      } },
      env: {
        OPENWORK_EVAL_RECOVERY_CANDIDATES: JSON.stringify([
          { version: "1.2.2", verified: false, artifactUrl: "https://tampered.invalid/openwork.dmg" },
        ]),
      },
    });
    await handlers.get("openwork:recovery:list")(null, {});
    assert.equal((await handlers.get("openwork:recovery:use")(null, "1.2.2")).ok, false);
    assert.deepEqual(destructiveCalls, []);
  });
});

describe("installAndRestart", () => {
  it("refuses to invoke the installer before an update is downloaded", async () => {
    const handlers = new Map();
    registerUpdaterIpc({
      app: { isPackaged: false },
      ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
      getMainWindow: () => null,
    });

    const install = handlers.get("openwork:updater:installAndRestart");
    assert.equal(typeof install, "function");
    assert.partialDeepStrictEqual(await install(), {
      ok: false,
      reason: "update-not-downloaded",
    });
  });
});

describe("pre-activation guard", () => {
  it("blocks check, download, and install without touching the updater while activation is required", async () => {
    let activationRequired = true;
    const { tempDir, handlers, calls, feeds } = await registerFakeUpdaterIpc({
      version: "9.9.9",
      assertActivation: () => {
        if (activationRequired) throw new Error("OpenWork must be activated from your Den portal before this command is available.");
      },
    });
    try {
      const check = handlers.get("openwork:updater:check");
      const download = handlers.get("openwork:updater:download");
      const install = handlers.get("openwork:updater:installAndRestart");
      for (const result of [await check(null, "stable"), await download(), await install()]) {
        assert.match(result.reason, /must be activated/);
        assert.equal(result.telemetry.failure_reason, "policy_blocked");
        assert.equal(result.telemetry.responsible, "user_account");
      }
      // ensureAutoUpdater selects a feed as soon as electron-updater loads, so an
      // empty feed list proves the updater was never even configured.
      assert.deepEqual(feeds, [], "no update feed may be selected before activation");
      assert.deepEqual(calls, [], "no download may start before activation");

      // The same handlers work normally once the installation is activated.
      activationRequired = false;
      assert.equal((await check(null, "stable")).available, true);
      assert.partialDeepStrictEqual(await download(), { ok: true });
      assert.deepEqual(calls, ["download"]);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});

describe("downloaded update lifecycle", () => {
  it("does not start a staged Windows update while the session is ending", async () => {
    const { tempDir, handlers, updater, controls } = await registerFakeUpdaterIpc({
      version: "0.17.1",
      platform: "win32",
    });
    try {
      assert.equal((await handlers.get("openwork:updater:check")(null, "stable")).available, true);
      assert.partialDeepStrictEqual(await handlers.get("openwork:updater:download")(), { ok: true });
      assert.equal(updater.autoInstallOnAppQuit, true);

      controls.holdInstallForSessionEnd();
      assert.equal(updater.autoInstallOnAppQuit, false);

      // A download that finishes during shutdown must not re-arm install on quit.
      assert.partialDeepStrictEqual(await handlers.get("openwork:updater:download")(), { ok: true });
      assert.equal(updater.autoInstallOnAppQuit, false);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("ignores session end outside Windows", async () => {
    const { tempDir, handlers, updater, controls } = await registerFakeUpdaterIpc({
      version: "0.17.1",
    });
    try {
      assert.equal((await handlers.get("openwork:updater:check")(null, "stable")).available, true);
      assert.partialDeepStrictEqual(await handlers.get("openwork:updater:download")(), { ok: true });
      controls.holdInstallForSessionEnd();
      assert.equal(updater.autoInstallOnAppQuit, true);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("a transient failed check does not invalidate a downloaded update", async () => {
    const { tempDir, handlers, updater, calls } = await registerFakeUpdaterIpc({
      version: "0.17.1",
    });
    try {
      const check = handlers.get("openwork:updater:check");
      const download = handlers.get("openwork:updater:download");
      const install = handlers.get("openwork:updater:installAndRestart");
      assert.equal(typeof check, "function");
      assert.equal(typeof download, "function");
      assert.equal(typeof install, "function");

      assert.equal((await check(null, "stable")).available, true);
      assert.partialDeepStrictEqual(await download(), { ok: true });
      assert.equal(updater.autoInstallOnAppQuit, true);
      assert.deepEqual(calls, ["download"], "downloading must not quit the app");
      updater.checkForUpdates = async () => {
        throw new Error("network flake");
      };
      const failedCheck = await check(null, "stable");
      assert.equal(failedCheck.available, false);
      assert.match(failedCheck.reason, /network flake/);
      assert.partialDeepStrictEqual(await install(), { ok: true });
      assert.deepEqual(calls, ["download", "quitAndInstall"]);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("an updater error event does not invalidate a downloaded update", async () => {
    const { tempDir, handlers, listeners, calls } = await registerFakeUpdaterIpc({
      version: "0.17.1",
    });
    try {
      const check = handlers.get("openwork:updater:check");
      const download = handlers.get("openwork:updater:download");
      const install = handlers.get("openwork:updater:installAndRestart");
      assert.equal(typeof check, "function");
      assert.equal(typeof download, "function");
      assert.equal(typeof install, "function");

      assert.equal((await check(null, "stable")).available, true);
      assert.partialDeepStrictEqual(await download(), { ok: true });
      const onError = listeners.get("error");
      assert.equal(typeof onError, "function");
      onError(new Error("network flake"));
      assert.partialDeepStrictEqual(await install(), { ok: true });
      assert.deepEqual(calls, ["download", "quitAndInstall"]);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("a successful check reporting no update still blocks install", async () => {
    const { tempDir, handlers, updater } = await registerFakeUpdaterIpc({
      version: "0.17.1",
    });
    try {
      const check = handlers.get("openwork:updater:check");
      const download = handlers.get("openwork:updater:download");
      const install = handlers.get("openwork:updater:installAndRestart");
      assert.equal(typeof check, "function");
      assert.equal(typeof download, "function");
      assert.equal(typeof install, "function");

      assert.equal((await check(null, "stable")).available, true);
      assert.partialDeepStrictEqual(await download(), { ok: true });
      updater.checkForUpdates = async () => ({
        updateInfo: { version: "0.17.0" },
      });
      const currentCheck = await check(null, "stable");
      assert.equal(currentCheck.available, false);
      assert.partialDeepStrictEqual(await install(), {
        ok: false,
        reason: "update-not-downloaded",
      });
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});

describe("metadata-only updater checks", () => {
  it("metadata check leaves the staged version installable", async () => {
    const { tempDir, handlers, updater, nativeUpdater, calls } = await registerFakeUpdaterIpc({
      version: "0.17.1", platform: "darwin",
    });
    try {
      const check = handlers.get("openwork:updater:check");
      assert.partialDeepStrictEqual(await handlers.get("openwork:updater:download")(), { ok: true });
      const nativeFeed = nativeUpdater.getFeedURL();
      const autoInstall = updater.autoInstallOnAppQuit;
      updater.checkForUpdates = async () => ({ updateInfo: { version: "0.17.2" } });
      const result = await check(null, "stable", undefined, { preserveStaged: true });
      assert.equal(result.available, true);
      assert.equal(result.latestVersion, "0.17.2");
      assert.equal(result.stagedVersion, "0.17.1");
      assert.equal(updater.autoInstallOnAppQuit, autoInstall);
      assert.equal(nativeUpdater.getFeedURL(), nativeFeed);
      assert.equal(updater.squirrelDownloadedUpdate, true);
      assert.deepEqual(calls, ["download", "nativeCheck"]);
      assert.partialDeepStrictEqual(await handlers.get("openwork:updater:installAndRestart")(), { ok: true });
      assert.deepEqual(calls, ["download", "nativeCheck", "quitAndInstall"]);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("retains the newer target for a later explicit download", async () => {
    const { tempDir, handlers, updater, downloadFeeds, calls } = await registerFakeUpdaterIpc({
      version: "0.17.1", platform: "darwin",
    });
    try {
      const check = handlers.get("openwork:updater:check");
      const download = handlers.get("openwork:updater:download");
      assert.partialDeepStrictEqual(await download(), { ok: true });
      updater.checkForUpdates = async () => ({ updateInfo: { version: "0.17.2" } });
      assert.equal((await check(null, "stable", "0.17.2", { preserveStaged: true })).stagedVersion, "0.17.1");
      updater.checkForUpdates = async () => { throw new Error("must use the selected update"); };
      assert.partialDeepStrictEqual(await download(), { ok: true });
      assert.equal(downloadFeeds.at(-1).url, targetedStableUpdaterFeed("0.17.0", "0.17.2"));
      assert.deepEqual(calls, ["download", "nativeCheck", "download", "nativeCheck"]);
      updater.checkForUpdates = async () => ({ updateInfo: { version: "0.17.2" } });
      assert.equal((await check(null, "stable", undefined, { preserveStaged: true })).stagedVersion, "0.17.2");
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  for (const outcome of ["equal", "no-update", "error"]) {
    it(`preserves the staged version on ${outcome}`, async () => {
      const { tempDir, handlers, updater, nativeUpdater, calls } = await registerFakeUpdaterIpc({
        version: "0.17.1", platform: "darwin",
      });
      try {
        assert.partialDeepStrictEqual(await handlers.get("openwork:updater:download")(), { ok: true });
        const nativeFeed = nativeUpdater.getFeedURL();
        updater.checkForUpdates = async () => {
          if (outcome === "error") throw new Error("offline");
          return { updateInfo: { version: outcome === "equal" ? "0.17.1" : "0.17.0" } };
        };
        for (const autoInstall of [true, false]) {
          updater.autoInstallOnAppQuit = autoInstall;
          const result = await handlers.get("openwork:updater:check")(null, "stable", undefined, { preserveStaged: true });
          assert.equal(result.available, outcome === "equal");
          assert.equal(result.stagedVersion, "0.17.1");
          assert.equal(result.totalBytes, null);
          if (outcome === "error") assert.equal(result.reason, "offline");
          assert.equal(updater.autoInstallOnAppQuit, autoInstall);
          assert.equal(nativeUpdater.getFeedURL(), nativeFeed);
        }
        assert.deepEqual(calls, ["download", "nativeCheck"]);
        assert.partialDeepStrictEqual(await handlers.get("openwork:updater:installAndRestart")(), { ok: true });
      } finally {
        await rm(tempDir, { recursive: true, force: true });
      }
    });
  }

  for (const options of [undefined, { preserveStaged: false }]) {
    it(`ordinary check B still invalidates stage A (${options ? "false" : "omitted"})`, async () => {
      const { tempDir, handlers, updater, calls } = await registerFakeUpdaterIpc({
        version: "0.17.1", platform: "darwin",
      });
      try {
        assert.partialDeepStrictEqual(await handlers.get("openwork:updater:download")(), { ok: true });
        updater.checkForUpdates = async () => ({ updateInfo: { version: "0.17.2" } });
        const result = await handlers.get("openwork:updater:check")(null, "stable", undefined, options);
        assert.equal(result.available, true);
        assert.equal(Object.hasOwn(result, "stagedVersion"), false);
        assert.equal(updater.autoInstallOnAppQuit, false);
        const recheck = await handlers.get("openwork:updater:check")(null, "stable", undefined, { preserveStaged: true });
        assert.equal(recheck.stagedVersion, null);
        assert.partialDeepStrictEqual(await handlers.get("openwork:updater:installAndRestart")(), {
          ok: false, reason: "update-not-downloaded",
        });
        assert.deepEqual(calls, ["download", "nativeCheck"]);
      } finally {
        await rm(tempDir, { recursive: true, force: true });
      }
    });
  }

  it("does not create a stage or revive one invalidated by setChannel", async () => {
    const { tempDir, handlers, calls } = await registerFakeUpdaterIpc({
      version: "0.17.1", platform: "darwin",
    });
    try {
      const check = handlers.get("openwork:updater:check");
      assert.equal((await check(null, "stable", undefined, { preserveStaged: true })).stagedVersion, null);
      assert.deepEqual(calls, []);
      assert.partialDeepStrictEqual(await handlers.get("openwork:updater:download")(), { ok: true });
      await handlers.get("openwork:updater:setChannel")(null, "stable");
      assert.equal((await check(null, "stable", undefined, { preserveStaged: true })).stagedVersion, null);
      assert.partialDeepStrictEqual(await handlers.get("openwork:updater:installAndRestart")(), {
        ok: false, reason: "update-not-downloaded",
      });
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("rejects cross-channel metadata checks without changing the staged update", { skip: process.platform !== "darwin" }, async () => {
    const { tempDir, handlers, updater, nativeUpdater, feeds, calls } = await registerFakeUpdaterIpc({
      version: "0.17.1", platform: "darwin",
    });
    try {
      const check = handlers.get("openwork:updater:check");
      const download = handlers.get("openwork:updater:download");
      await check(null, "stable", "0.17.1");
      assert.partialDeepStrictEqual(await download(), { ok: true });
      const nativeFeed = nativeUpdater.getFeedURL();
      const originalFeeds = [...feeds];
      updater.checkForUpdates = async () => { throw new Error("must not check the mismatched channel"); };
      for (const autoInstall of [true, false]) {
        updater.autoInstallOnAppQuit = autoInstall;
        const result = await check(null, "alpha", undefined, { preserveStaged: true });
        assert.equal(result.available, false);
        assert.equal(result.reason, "Cannot check a different channel while preserving a staged update.");
        assert.equal(result.stagedVersion, "0.17.1");
        assert.equal(result.totalBytes, null);
        assert.equal(updater.autoInstallOnAppQuit, autoInstall);
        assert.equal(nativeUpdater.getFeedURL(), nativeFeed);
        assert.equal(updater.squirrelDownloadedUpdate, true);
        assert.deepEqual(feeds, originalFeeds);
      }
      assert.deepEqual(calls, ["download", "nativeCheck"]);
      assert.partialDeepStrictEqual(await handlers.get("openwork:updater:installAndRestart")(), { ok: true });
      assert.deepEqual(calls, ["download", "nativeCheck", "quitAndInstall"]);
      assert.partialDeepStrictEqual(await download(), { ok: true });
      assert.equal(feeds.at(-1).url, targetedStableUpdaterFeed("0.17.0", "0.17.1"));
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("Alpha metadata check 2962 to 2966 leaves Alpha 2962 installable", { skip: process.platform !== "darwin" }, async () => {
    const { tempDir, handlers, updater, nativeUpdater, calls, downloadFeeds } = await registerFakeUpdaterIpc({
      version: "0.18.0-alpha.2962", platform: "darwin",
    });
    try {
      const check = handlers.get("openwork:updater:check");
      assert.equal((await check(null, "alpha")).available, true);
      assert.partialDeepStrictEqual(await handlers.get("openwork:updater:download")(), { ok: true });
      assert.equal(downloadFeeds.at(-1).url, "https://github.com/different-ai/openwork/releases/download/alpha-macos-latest");
      const nativeFeed = nativeUpdater.getFeedURL();
      const autoInstall = updater.autoInstallOnAppQuit;
      updater.checkForUpdates = async () => ({ updateInfo: { version: "0.18.0-alpha.2966" } });
      const result = await check(null, "alpha", undefined, { preserveStaged: true });
      assert.equal(result.available, true);
      assert.equal(result.channel, "alpha");
      assert.equal(result.latestVersion, "0.18.0-alpha.2966");
      assert.equal(result.stagedVersion, "0.18.0-alpha.2962");
      assert.equal(updater.autoInstallOnAppQuit, autoInstall);
      assert.equal(nativeUpdater.getFeedURL(), nativeFeed);
      assert.equal(updater.squirrelDownloadedUpdate, true);
      assert.deepEqual(calls, ["download", "nativeCheck"]);
      assert.partialDeepStrictEqual(await handlers.get("openwork:updater:installAndRestart")(), { ok: true });
      assert.deepEqual(calls, ["download", "nativeCheck", "quitAndInstall"]);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});

describe("updater artifact metadata size", () => {
  const files = [
    { url: "openwork-mac-x64-0.17.1.dmg", size: 900 },
    { url: "openwork-mac-arm64-0.17.1.dmg", size: 800 },
    { url: "openwork-mac-x64-0.17.1.zip", size: 700 },
    { url: "openwork-mac-arm64-0.17.1.zip", size: 600 },
  ];
  for (const { arm64, runningUnderARM64Translation, totalBytes } of [
    { arm64: true, runningUnderARM64Translation: false, totalBytes: 600 },
    { arm64: false, runningUnderARM64Translation: false, totalBytes: 700 },
    { arm64: false, runningUnderARM64Translation: true, totalBytes: 600 },
  ]) {
    const arch = arm64 ? "arm64" : "x64";
    it(`selects the ZIP size for ${arch}, translated=${runningUnderARM64Translation}`, async () => {
      const { tempDir, handlers, updater, calls } = await registerFakeUpdaterIpc({
        version: "0.17.1", platform: "darwin",
      }, { arch, runningUnderARM64Translation });
      try {
        updater.checkForUpdates = async () => ({ updateInfo: { version: "0.17.1", files } });
        const result = await handlers.get("openwork:updater:check")(null, "stable", undefined, { preserveStaged: true });
        assert.equal(result.totalBytes, totalBytes);
        assert.equal(result.stagedVersion, null);
        assert.deepEqual(calls, []);
      } finally {
        await rm(tempDir, { recursive: true, force: true });
      }
    });
  }

  for (const [name, artifacts, totalBytes] of [
    ["DMG only", files.slice(0, 2), null],
    ["universal ZIP", [{ url: "openwork-universal.zip", size: 500 }], 500],
    ["x64 fallback on ARM", [files[2]], 700],
    ["missing size", [{ url: "openwork-arm64.zip" }], null],
    ["invalid size", [{ url: "openwork-arm64.zip", size: -1 }], null],
    ["string size", [{ url: "openwork-arm64.zip", size: "500" }], null],
  ]) {
    it(`handles ${name}`, async () => {
      const { tempDir, handlers, updater } = await registerFakeUpdaterIpc({
        version: "0.17.1", platform: "darwin",
      }, { arch: "arm64" });
      try {
        updater.checkForUpdates = async () => ({ updateInfo: { version: "0.17.1", files: artifacts } });
        assert.equal((await handlers.get("openwork:updater:check")(null, "stable")).totalBytes, totalBytes);
      } finally {
        await rm(tempDir, { recursive: true, force: true });
      }
    });
  }
});

describe("enableSquirrelDirectContentsWrite", () => {
  it("writes the app-domain boolean once when the key is absent on macOS", () => {
    const writes = [];
    let current = "";
    const systemPreferences = {
      getUserDefault: (key, type) => {
        assert.equal(key, "SquirrelMacEnableDirectContentsWrite");
        assert.equal(type, "string");
        return current;
      },
      setUserDefault: (key, type, value) => {
        writes.push({ key, type, value });
        current = value ? "1" : "0";
      },
    };

    assert.equal(enableSquirrelDirectContentsWrite(systemPreferences, "darwin"), true);
    assert.equal(enableSquirrelDirectContentsWrite(systemPreferences, "darwin"), false);
    assert.deepEqual(writes, [
      { key: "SquirrelMacEnableDirectContentsWrite", type: "boolean", value: true },
    ]);
  });

  it("preserves an explicit false or true set by IT or the user", () => {
    for (const persisted of ["0", "1", "false", "NO"]) {
      const writes = [];
      const systemPreferences = {
        getUserDefault: () => persisted,
        setUserDefault: (...args) => writes.push(args),
      };
      assert.equal(enableSquirrelDirectContentsWrite(systemPreferences, "darwin"), false);
      assert.deepEqual(writes, []);
    }
  });

  it("does not write off macOS or when reading defaults fails", () => {
    const writes = [];
    assert.equal(
      enableSquirrelDirectContentsWrite({
        getUserDefault: () => "",
        setUserDefault: (...args) => writes.push(args),
      }, "linux"),
      false,
    );
    assert.equal(
      enableSquirrelDirectContentsWrite({
        getUserDefault: () => { throw new Error("unavailable"); },
        setUserDefault: (...args) => writes.push(args),
      }, "darwin"),
      false,
    );
    assert.equal(
      enableSquirrelDirectContentsWrite({
        getUserDefault: () => undefined,
        setUserDefault: (...args) => writes.push(args),
      }, "darwin"),
      false,
    );
    assert.deepEqual(writes, []);
  });
});

describe("macOS native staging", () => {
  it("skips the quit-time read when there is no stage or ShipIt request", async t => {
    let reads = 0;
    const { controls, tempDir } = await registerFakeUpdaterIpc({
      version: "0.18.0", platform: "darwin",
      readManagedUpdatePolicy: async () => {
        reads++;
        return { managed: false, mode: "self", source: null };
      },
    });
    t.after(() => rm(tempDir, { recursive: true, force: true }));
    assert.ok(await controls.ensureAutoUpdater());
    const before = reads;
    await controls.prepareForQuit();
    assert.equal(reads, before);
  });

  for (const decision of ["managed", "unreadable", "timeout", "allowed", "expired"]) {
    it(`verifies a ShipIt request inherited at startup before quitting (${decision})`, { timeout: 2_500 }, async t => {
      const allowed = /** @type {const} */ ({ managed: false, mode: "self", source: null });
      const managed = /** @type {const} */ ({ managed: true, mode: "managed", source: "device" });
      const started = Promise.withResolvers();
      const policy = Promise.withResolvers();
      let reads = 0;
      let read = async () => allowed;
      const { controls, shipItCacheDir, tempDir, updater } = await registerFakeUpdaterIpc({
        version: "0.18.0", platform: "darwin", env: {},
        readManagedUpdatePolicy: () => { reads++; return read(); },
      });
      t.after(() => rm(tempDir, { recursive: true, force: true }));
      await mkdir(shipItCacheDir, { recursive: true });
      const request = path.join(shipItCacheDir, "ShipItState.plist");
      await writeFile(request, "inherited request");
      assert.ok(await controls.ensureAutoUpdater());
      assert.equal(existsSync(request), true);
      const before = reads;
      let canArm = true;
      if (decision === "expired") {
        read = () => { started.resolve(); return policy.promise; };
        const quitting = controls.prepareForQuit(() => canArm);
        assert.equal(existsSync(request), false, "ShipIt cannot act while policy is unverified");
        await started.promise;
        canArm = false;
        policy.resolve(allowed);
        await quitting;
      } else {
        read = async () => decision === "allowed" ? allowed : decision === "managed" ? managed
          : { ...managed, source: null, policyReadError: decision };
        await controls.prepareForQuit();
      }
      assert.equal(reads - before, 1);
      assert.equal(updater.autoInstallOnAppQuit, false);
      if (decision === "allowed") assert.equal(await readFile(request, "utf8"), "inherited request");
      else assert.equal(existsSync(request), false);
    });
  }

  it("cancels a replacement handoff on quit even with an older stage recorded", { timeout: 1000 }, async t => {
    let unreadable = false;
    const readError = /** @type {const} */ ({ managed: true, mode: "managed", source: null, policyReadError: "unreadable" });
    const { tempDir, controls, handlers, updater, nativeUpdater, finishNativeStage } = await registerFakeUpdaterIpc({
      version: "0.17.1", platform: "darwin", manualNativeStaging: true, nativeStagingTimeoutMs: 2_000,
      readManagedUpdatePolicy: async () => unreadable ? readError : { managed: false, mode: "self", source: null },
    });
    t.after(() => rm(tempDir, { recursive: true, force: true }));
    const stageNext = async () => {
      const started = once(nativeUpdater, "checking-for-update");
      const result = handlers.get("openwork:updater:download")();
      await started;
      return { result };
    };
    const first = await stageNext();
    finishNativeStage();
    assert.equal((await first.result).ok, true);
    updater.checkForUpdates = async () => ({ updateInfo: { version: "0.17.2" } });
    const check = await handlers.get("openwork:updater:check")(null, "stable", "0.17.2", { preserveStaged: true });
    assert.equal(check.stagedVersion, "0.17.1");
    const replacement = await stageNext();
    const cache = path.join(tempDir, "home", "Library", "Caches", "test.openwork.ShipIt");
    await mkdir(cache, { recursive: true });
    const request = path.join(cache, "ShipItState.plist");
    await writeFile(request, "pending replacement");
    unreadable = true;
    await controls.prepareForQuit();
    assert.equal(existsSync(request), false);
    assert.equal(updater.autoInstallOnAppQuit, false);
    await mkdir(cache, { recursive: true });
    await writeFile(request, "late replacement");
    finishNativeStage();
    assert.equal((await replacement.result).ok, false);
    assert.equal(existsSync(request), false);
  });

  for (const scenario of ["recovery times out", "replacement is unsupported"]) {
    it(`removes a prior ShipIt request on managed quit after ${scenario}`, { timeout: 1500 }, async t => {
      let managed = false;
      const { tempDir, controls, handlers, updater, nativeUpdater, finishNativeStage } = await registerFakeUpdaterIpc({
        version: "0.17.1", platform: "darwin", manualNativeStaging: true, nativeStagingTimeoutMs: 100,
        systemVersion: "12.7.6", osRelease: "21.6.0",
        readManagedUpdatePolicy: async () => managed
          ? { managed: true, mode: "managed", source: "fixture" } : { managed: false, mode: "self", source: null },
        electronNet: { fetch: async () => ({ ok: true, status: 200, text: async () => [
          "version: 0.17.2", "files:", "  - url: openwork-mac-x64-0.17.2.dmg", "    sha512: aaa",
        ].join("\n") }) },
      }, { arch: "x64" });
      t.after(() => rm(tempDir, { recursive: true, force: true }));
      const firstStarted = once(nativeUpdater, "checking-for-update");
      const download = handlers.get("openwork:updater:download");
      const first = download();
      await firstStarted;
      finishNativeStage();
      assert.equal((await first).ok, true);
      const cache = path.join(tempDir, "home", "Library", "Caches", "test.openwork.ShipIt");
      await mkdir(cache, { recursive: true });
      const request = path.join(cache, "ShipItState.plist");
      await writeFile(request, "prior request");
      if (scenario === "recovery times out") {
        updater.checkForUpdates = async () => ({ updateInfo: { version: "0.17.2" } });
        const listed = await handlers.get("openwork:recovery:list")(null, { versions: ["0.17.2"] });
        assert.deepEqual(listed.releases.map(entry => entry.version), ["0.17.2"]);
        const result = await handlers.get("openwork:recovery:use")(null, "0.17.2");
        assert.equal(result.ok, false);
        assert.match(result.reason, /Timed out preparing/);
      } else {
        updater.checkForUpdates = async () => ({ updateInfo: { version: "0.17.2", minimumSystemVersion: "22.0.0" } });
        const check = await handlers.get("openwork:updater:check")(null, "stable", "0.17.2", { preserveStaged: true });
        assert.equal(check.stagedVersion, "0.17.1");
        assert.equal((await download()).unsupportedOs, true);
      }
      assert.equal(existsSync(request), true);
      managed = true;
      await controls.prepareForQuit();
      assert.equal(existsSync(request), false);
      assert.equal(updater.autoInstallOnAppQuit, false);
    });
  }

  it("finishes quit preparation before native staging and cleans a later ShipIt write", { timeout: 1000 }, async () => {
    const { tempDir, controls, handlers, nativeUpdater, finishNativeStage } = await registerFakeUpdaterIpc({
      version: "0.17.1", platform: "darwin", manualNativeStaging: true, nativeStagingTimeoutMs: 2_000,
    });
    try {
      const started = once(nativeUpdater, "checking-for-update");
      const download = handlers.get("openwork:updater:download")();
      await started;
      await controls.prepareForQuit();
      const cache = path.join(tempDir, "home", "Library", "Caches", "test.openwork.ShipIt");
      await mkdir(cache, { recursive: true });
      const request = path.join(cache, "ShipItState.plist");
      await writeFile(request, "late native request");
      finishNativeStage();
      assert.equal((await download).ok, false);
      assert.equal(existsSync(request), false);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("waits beyond ZIP completion and the wrapper event before allowing install", async () => {
    const { tempDir, handlers, updater, nativeUpdater, finishNativeStage, calls, userDefaultWrites } = await registerFakeUpdaterIpc({
      version: "0.17.1", platform: "darwin", manualNativeStaging: true,
    });
    try {
      const started = once(nativeUpdater, "checking-for-update");
      let downloaded = false;
      const download = handlers.get("openwork:updater:download")().then((result) => {
        downloaded = true;
        return result;
      });
      await started;
      assert.equal(downloaded, false);
      assert.equal(updater.autoInstallOnAppQuit, false);
      assert.deepEqual(calls, ["download", "nativeCheck"]);
      assert.equal(nativeUpdater.listenerCount("update-downloaded"), 2);
      const install = handlers.get("openwork:updater:installAndRestart")();
      finishNativeStage();
      assert.partialDeepStrictEqual(await download, { ok: true });
      assert.equal(updater.autoInstallOnAppQuit, true);
      assert.deepEqual(await install, { ok: true });
      assert.deepEqual(calls, ["download", "nativeCheck", "quitAndInstall"]);
      assert.equal(nativeUpdater.listenerCount("update-downloaded"), 1);
      assert.equal(nativeUpdater.listenerCount("error"), 1);
      assert.deepEqual(userDefaultWrites, [
        {
          key: "SquirrelMacEnableDirectContentsWrite",
          type: "boolean",
          value: true,
          beforeNativeCheck: true,
        },
      ]);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("preserves an explicit false app-domain default across init, download, and install", async () => {
    const { tempDir, handlers, userDefaultWrites, calls } = await registerFakeUpdaterIpc({
      version: "0.17.1", platform: "darwin", initialDirectContentsWrite: "0",
    });
    try {
      assert.partialDeepStrictEqual(await handlers.get("openwork:updater:download")(), { ok: true });
      assert.partialDeepStrictEqual(await handlers.get("openwork:updater:installAndRestart")(), { ok: true });
      assert.deepEqual(userDefaultWrites, []);
      assert.deepEqual(calls, ["download", "nativeCheck", "quitAndInstall"]);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("rejects a late native error, blocks install, and stages the cached ZIP on retry", async () => {
    const { tempDir, handlers, updater, nativeUpdater, finishNativeStage, calls } = await registerFakeUpdaterIpc({
      version: "0.17.1", platform: "darwin", manualNativeStaging: true,
    });
    try {
      const started = once(nativeUpdater, "checking-for-update");
      const download = handlers.get("openwork:updater:download")();
      await started;
      nativeUpdater.emit("error", new Error("native signature validation failed"));
      assert.partialDeepStrictEqual(await download, {
        ok: false, reason: "native signature validation failed",
        telemetry: { stage: "verify", failure_reason: "signature", targetVersion: "0.17.1" },
      });
      assert.equal(updater.autoInstallOnAppQuit, false);
      assert.partialDeepStrictEqual(await handlers.get("openwork:updater:installAndRestart")(), {
        ok: false, reason: "update-not-downloaded",
      });
      assert.equal(nativeUpdater.listenerCount("update-downloaded"), 1);
      assert.equal(nativeUpdater.listenerCount("error"), 1);

      const retryStarted = once(nativeUpdater, "checking-for-update");
      const retry = handlers.get("openwork:updater:download")();
      await retryStarted;
      finishNativeStage();
      assert.partialDeepStrictEqual(await retry, { ok: true });
      assert.partialDeepStrictEqual(await handlers.get("openwork:updater:installAndRestart")(), { ok: true });
      assert.deepEqual(calls, ["download", "nativeCheck", "download", "nativeCheck", "quitAndInstall"]);
      assert.equal(nativeUpdater.listenerCount("update-downloaded"), 1);
      assert.equal(nativeUpdater.listenerCount("error"), 1);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("times out native staging, removes listeners, and ignores a delayed prior-version event on retry", async () => {
    const { tempDir, handlers, updater, nativeUpdater, finishNativeStage, calls } = await registerFakeUpdaterIpc({
      version: "0.17.1", platform: "darwin", manualNativeStaging: true, nativeStagingTimeoutMs: 25,
    });
    try {
      const download = handlers.get("openwork:updater:download");
      const started = once(nativeUpdater, "checking-for-update");
      const pending = download();
      await started;
      const oldFeed = nativeUpdater.getFeedURL();
      const result = await pending;
      assert.equal(result.ok, false);
      assert.match(result.reason, /Timed out preparing the macOS update/);
      assert.partialDeepStrictEqual(result.telemetry, { stage: "stage", failure_reason: "timeout", targetVersion: "0.17.1" });
      assert.equal(updater.autoInstallOnAppQuit, false);
      assert.equal(nativeUpdater.listenerCount("update-downloaded"), 1);
      assert.equal(nativeUpdater.listenerCount("error"), 1);
      finishNativeStage();
      assert.partialDeepStrictEqual(await handlers.get("openwork:updater:installAndRestart")(), {
        ok: false, reason: "update-not-downloaded",
      });

      updater.checkForUpdates = async () => ({ updateInfo: { version: "0.17.2" } });
      await handlers.get("openwork:updater:check")(null, "stable");
      const retryStarted = once(nativeUpdater, "checking-for-update");
      let downloaded = false;
      const retry = download().then((value) => { downloaded = true; return value; });
      await retryStarted;
      assert.equal(updater.squirrelDownloadedUpdate, true, "MacUpdater retains its old ready flag");
      finishNativeStage(`${oldFeed}/update.zip`);
      await Promise.resolve();
      assert.equal(downloaded, false);
      assert.equal(nativeUpdater.listenerCount("update-downloaded"), 2);
      finishNativeStage();
      assert.partialDeepStrictEqual(await retry, { ok: true });
      assert.equal(nativeUpdater.listenerCount("update-downloaded"), 1);
      assert.equal(nativeUpdater.listenerCount("error"), 1);
      assert.equal(calls.includes("quitAndInstall"), false);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("invalidates a staged version only when a successful check selects a different version", async () => {
    const { tempDir, handlers, updater, nativeUpdater, listeners, calls } = await registerFakeUpdaterIpc({
      version: "0.17.1", platform: "darwin",
    });
    try {
      const check = handlers.get("openwork:updater:check");
      const install = handlers.get("openwork:updater:installAndRestart");
      assert.partialDeepStrictEqual(await handlers.get("openwork:updater:download")(), { ok: true });
      updater.checkForUpdates = async () => { throw new Error("network flake"); };
      assert.equal((await check(null, "stable")).available, false);
      // Wrapper errors from checks remain informational, not native-stage failures.
      listeners.get("error")(new Error("network flake"));
      assert.partialDeepStrictEqual(await install(), { ok: true });
      updater.checkForUpdates = async () => ({ updateInfo: { version: "0.17.1" } });
      await check(null, "stable");
      assert.partialDeepStrictEqual(await install(), { ok: true });
      updater.checkForUpdates = async () => ({ updateInfo: { version: "0.17.2" } });
      await check(null, "stable");
      assert.equal(updater.autoInstallOnAppQuit, false);
      assert.partialDeepStrictEqual(await install(), { ok: false, reason: "update-not-downloaded" });
      assert.equal(calls.filter((call) => call === "quitAndInstall").length, 2);
      assert.equal(nativeUpdater.listenerCount("update-downloaded"), 1);
      assert.equal(nativeUpdater.listenerCount("error"), 1);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("fails closed without the native updater and cleans up a synchronous native check failure", async () => {
    const { tempDir, handlers, updater, nativeUpdater, calls } = await registerFakeUpdaterIpc({
      version: "0.17.1", platform: "darwin",
    });
    try {
      delete updater.nativeUpdater;
      const download = handlers.get("openwork:updater:download");
      assert.partialDeepStrictEqual(await download(), { ok: false, reason: "Native macOS updater is unavailable." });
      assert.deepEqual(calls, []);
      updater.nativeUpdater = nativeUpdater;
      nativeUpdater.checkForUpdates = () => { throw new Error("native check failed"); };
      assert.partialDeepStrictEqual(await download(), { ok: false, reason: "native check failed" });
      assert.equal(updater.autoInstallOnAppQuit, false);
      assert.equal(nativeUpdater.listenerCount("update-downloaded"), 1);
      assert.equal(nativeUpdater.listenerCount("error"), 1);
      assert.partialDeepStrictEqual(await handlers.get("openwork:updater:installAndRestart")(), {
        ok: false, reason: "update-not-downloaded",
      });
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});

describe("evalUpdaterFeedUrl", () => {
  it("honours only a plain-HTTP loopback feed", () => {
    assert.equal(evalUpdaterFeedUrl({ OPENWORK_EVAL_UPDATE_FEED_URL: " http://127.0.0.1:4567/feed/ " }), "http://127.0.0.1:4567/feed");
    assert.equal(evalUpdaterFeedUrl({ OPENWORK_EVAL_UPDATE_FEED_URL: "http://localhost:4567" }), "http://localhost:4567");
    assert.equal(evalUpdaterFeedUrl({ OPENWORK_EVAL_UPDATE_FEED_URL: "http://[::1]:4567" }), "http://[::1]:4567");
  });

  it("ignores remote, credentialed, non-HTTP, and malformed feeds", () => {
    for (const value of [
      undefined,
      "",
      "https://127.0.0.1:4567",
      "http://example.com/feed",
      "http://127.0.0.1.example.com/feed",
      "http://user:pass@127.0.0.1:4567",
      "file:///tmp/feed",
      "not a url",
    ]) {
      assert.equal(evalUpdaterFeedUrl({ OPENWORK_EVAL_UPDATE_FEED_URL: value }), null, String(value));
    }
  });

  it("points the untargeted feed at the loopback feed", async () => {
    const handlers = new Map();
    const userData = await mkdtemp(path.join(os.tmpdir(), "openwork-eval-feed-"));
    const previous = process.env.OPENWORK_EVAL_UPDATE_FEED_URL;
    process.env.OPENWORK_EVAL_UPDATE_FEED_URL = "http://127.0.0.1:4567";
    try {
      registerUpdaterIpc({
        app: { isPackaged: false, getVersion: () => desktopVersion, getPath: () => userData },
        ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
        getMainWindow: () => null,
        manifestChannel: "enterprise",
      });
      assert.equal((await handlers.get("openwork:updater:getChannel")()).feedUrl, "http://127.0.0.1:4567");
      // A version-targeted check still resolves to the fixed GitHub release.
      assert.equal(targetedStableUpdaterFeed("0.17.22", "0.17.23"), "https://github.com/different-ai/openwork/releases/download/v0.17.23");
    } finally {
      if (previous === undefined) delete process.env.OPENWORK_EVAL_UPDATE_FEED_URL;
      else process.env.OPENWORK_EVAL_UPDATE_FEED_URL = previous;
      await rm(userData, { recursive: true, force: true });
    }
  });
});

describe("release channel changes", () => {
  it("prevents a previously downloaded update from installing on quit", () => {
    const updater = { autoInstallOnAppQuit: true };

    preventPendingUpdaterInstall(updater);
    assert.equal(updater.autoInstallOnAppQuit, false);
  });

  it("pins enterprise builds to their parallel stable manifest channel", async () => {
    const handlers = new Map();
    const userData = await mkdtemp(path.join(os.tmpdir(), "openwork-enterprise-updater-"));
    try {
      registerUpdaterIpc({
        app: {
          isPackaged: false,
          getVersion: () => desktopVersion,
          getPath: () => userData,
        },
        ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
        getMainWindow: () => null,
        manifestChannel: "enterprise",
      });

      const setChannel = handlers.get("openwork:updater:setChannel");
      assert.equal(typeof setChannel, "function");
      assert.deepEqual(await setChannel(null, "alpha"), {
        channel: "stable",
        feedUrl: "https://github.com/different-ai/openwork/releases/latest/download",
        currentVersion: desktopVersion,
      });
    } finally {
      await rm(userData, { recursive: true, force: true });
    }
  });

  it("does not let a check overwrite the selected channel", {
    skip: process.platform !== "darwin",
  }, async () => {
    const { tempDir, handlers } = await registerFakeUpdaterIpc({
      version: "0.18.0",
    });
    try {
      const check = handlers.get("openwork:updater:check");
      const setChannel = handlers.get("openwork:updater:setChannel");
      const getChannel = handlers.get("openwork:updater:getChannel");

      assert.equal((await setChannel(null, "alpha")).channel, "alpha");
      assert.equal((await check(null, "stable")).channel, "stable");
      assert.equal((await getChannel()).channel, "alpha");
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("downloads from the channel used by the successful check", {
    skip: process.platform !== "darwin",
  }, async () => {
    const { tempDir, handlers, downloadFeeds } = await registerFakeUpdaterIpc({
      version: "0.18.0-alpha.1",
    });
    try {
      const check = handlers.get("openwork:updater:check");
      const download = handlers.get("openwork:updater:download");

      assert.equal((await check(null, "alpha")).channel, "alpha");
      assert.partialDeepStrictEqual(await download(), { ok: true });
      assert.equal(
        downloadFeeds.at(-1)?.url,
        "https://github.com/different-ai/openwork/releases/download/alpha-macos-latest",
      );
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("keeps Alpha selected when a Stable check is already in flight", {
    skip: process.platform !== "darwin",
  }, async () => {
    const { tempDir, handlers, updater, feeds } = await registerFakeUpdaterIpc({
      version: "0.18.0",
    });
    /** @type {{ finish: null | (() => void) }} */
    const stableCheckControl = { finish: null };
    const stableCheckStarted = new Promise((resolve) => {
      updater.checkForUpdates = () => new Promise((finish) => {
        stableCheckControl.finish = () => finish({ updateInfo: { version: "0.18.0" } });
        resolve();
        updater.checkForUpdates = async () => ({ updateInfo: { version: "0.18.0-alpha.1" } });
      });
    });
    try {
      const check = handlers.get("openwork:updater:check");
      const setChannel = handlers.get("openwork:updater:setChannel");
      const getChannel = handlers.get("openwork:updater:getChannel");

      const stableCheck = check(null, "stable");
      await stableCheckStarted;
      const alphaSelection = setChannel(null, "alpha");
      const alphaCheck = check(null, "alpha");
      const finishStableCheck = stableCheckControl.finish;
      if (!finishStableCheck) throw new Error("Stable update check did not start.");
      finishStableCheck();

      assert.equal((await stableCheck).channel, "stable");
      assert.equal((await alphaSelection).channel, "alpha");
      assert.equal((await alphaCheck).channel, "alpha");
      assert.equal((await getChannel()).channel, "alpha");
      assert.equal(
        JSON.parse(await readFile(
          path.join(tempDir, "userData", "electron-updater-channel.v1.json"),
          "utf8",
        )).channel,
        "alpha",
      );
      assert.equal(
        feeds.at(-1)?.url,
        "https://github.com/different-ai/openwork/releases/download/alpha-macos-latest",
      );
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});

describe("OS version comparison and macOS minimum update gate", () => {
  it("compares dotted numeric OS versions across 2- and 3-segment forms", () => {
    assert.equal(compareOsVersions("12.7.6", "13.0"), -1);
    assert.equal(compareOsVersions("12.0", "13.0.0"), -1);
    assert.equal(compareOsVersions("13.0", "13.0.0"), 0);
    assert.equal(compareOsVersions("13.6.9", "13.0"), 1);
    assert.equal(compareOsVersions("14.5", "13.0"), 1);
    assert.equal(compareOsVersions("26.5.2", "13.0"), 1);
    assert.equal(compareOsVersions("21.6.0", "22.0.0"), -1);
    assert.equal(compareOsVersions("22.0.0", "22.0.0"), 0);
    assert.equal(compareOsVersions("25.5.0", "22.0.0"), 1);
    assert.equal(compareOsVersions("invalid", "13.0"), null);
  });

  it("maps between macOS product versions and Darwin kernel floors", () => {
    assert.equal(macOSVersionToDarwinMinimum("12.0"), "21.0.0");
    assert.equal(macOSVersionToDarwinMinimum("13.0"), "22.0.0");
    assert.equal(macOSVersionToDarwinMinimum("14.0"), "23.0.0");
    assert.equal(macOSVersionToDarwinMinimum("15.0"), "24.0.0");
    assert.equal(macOSVersionToDarwinMinimum("26.0"), "25.0.0");
    assert.equal(darwinKernelToMacOSMajor("21.6.0"), 12);
    assert.equal(darwinKernelToMacOSMajor("22.0.0"), 13);
    assert.equal(darwinKernelToMacOSMajor("25.5.0"), 26);
  });

  it("parses minimumSystemVersion and minimumMacOSVersion from YAML manifests", () => {
    const parsed = parseManifestMinimumOs([
      "version: 0.19.0",
      "files:",
      "  - url: openwork-mac-arm64-0.19.0.zip",
      "minimumSystemVersion: 22.0.0",
      "minimumMacOSVersion: '13.0'",
      "releaseDate: '2026-12-01T00:00:00.000Z'",
    ].join("\n"));
    assert.deepEqual(parsed, {
      minimumSystemVersion: "22.0.0",
      minimumMacOSVersion: "13.0",
    });
    assert.deepEqual(parseManifestMinimumOs("version: 0.18.75\nfiles:\n  - url: a.zip\n"), {
      minimumSystemVersion: null,
      minimumMacOSVersion: null,
    });
  });

  it("blocks macOS 12.x for a 13.0-min release, allows 13.x+, and allows when missing", () => {
    assert.equal(
      evaluateUpdateOsSupport(
        { minimumMacOSVersion: "13.0" },
        { platform: "darwin", systemVersion: "12.7.6", osRelease: "21.6.0" },
      ).supported,
      false,
    );
    assert.equal(
      evaluateUpdateOsSupport(
        { minimumSystemVersion: "22.0.0" },
        { platform: "darwin", systemVersion: "12.7.6", osRelease: "21.6.0" },
      ).supported,
      false,
    );
    assert.equal(
      evaluateUpdateOsSupport(
        { minimumMacOSVersion: "13.0", minimumSystemVersion: "22.0.0" },
        { platform: "darwin", systemVersion: "13.0", osRelease: "22.0.0" },
      ).supported,
      true,
    );
    assert.equal(
      evaluateUpdateOsSupport(
        { minimumMacOSVersion: "13.0", minimumSystemVersion: "22.0.0" },
        { platform: "darwin", systemVersion: "26.5.2", osRelease: "25.5.0" },
      ).supported,
      true,
    );
    assert.equal(
      evaluateUpdateOsSupport(
        {},
        { platform: "darwin", systemVersion: "12.7.6", osRelease: "21.6.0" },
      ).supported,
      true,
    );
  });

  it("skips offering, downloading, and staging a macOS 13+ release on macOS 12", async () => {
    const { tempDir, handlers, updater, calls } = await registerFakeUpdaterIpc({
      version: "0.19.0",
      platform: "darwin",
      systemVersion: "12.7.6",
      osRelease: "21.6.0",
    });
    try {
      updater.checkForUpdates = async () => ({
        isUpdateAvailable: false,
        updateInfo: {
          version: "0.19.0",
          minimumSystemVersion: "22.0.0",
          minimumMacOSVersion: "13.0",
        },
      });
      const checkResult = await handlers.get("openwork:updater:check")(null, "stable");
      assert.equal(checkResult.available, false);
      assert.equal(checkResult.unsupportedOs, true);
      assert.equal(checkResult.minimumSystemVersion, "22.0.0");
      assert.equal(checkResult.minimumMacOSVersion, "13.0");
      assert.equal(checkResult.reason, undefined);
      assert.equal(checkResult.totalBytes, null);

      const downloadResult = await handlers.get("openwork:updater:download")();
      assert.partialDeepStrictEqual(downloadResult, {
        ok: false,
        reason: UNSUPPORTED_OS_UPDATE_REASON,
        unsupportedOs: true,
      });
      assert.deepEqual(calls, []);
      assert.equal(updater.autoInstallOnAppQuit, false);
      assert.partialDeepStrictEqual(await handlers.get("openwork:updater:installAndRestart")(), {
        ok: false,
        reason: "update-not-downloaded",
      });
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("honors electron-updater isUpdateAvailable: false even without explicit OS fields", async () => {
    const { tempDir, handlers, updater, calls } = await registerFakeUpdaterIpc({
      version: "0.19.0",
      platform: "darwin",
      systemVersion: "13.6.9",
      osRelease: "22.6.0",
    });
    try {
      updater.checkForUpdates = async () => ({
        isUpdateAvailable: false,
        updateInfo: { version: "0.19.0" },
      });
      const checkResult = await handlers.get("openwork:updater:check")(null, "stable");
      assert.equal(checkResult.available, false);
      assert.equal(checkResult.unsupportedOs, undefined);
      assert.partialDeepStrictEqual(await handlers.get("openwork:updater:download")(), {
        ok: false,
        reason: "No update available.",
      });
      assert.deepEqual(calls, []);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("allows macOS 13+ clients to check, download, stage, and install normally", async () => {
    const { tempDir, handlers, updater, calls } = await registerFakeUpdaterIpc({
      version: "0.19.0",
      platform: "darwin",
      systemVersion: "13.0",
      osRelease: "22.0.0",
    });
    try {
      updater.checkForUpdates = async () => ({
        isUpdateAvailable: true,
        updateInfo: {
          version: "0.19.0",
          minimumSystemVersion: "22.0.0",
          minimumMacOSVersion: "13.0",
        },
      });
      const checkResult = await handlers.get("openwork:updater:check")(null, "stable");
      assert.equal(checkResult.available, true);
      assert.equal(checkResult.unsupportedOs, undefined);
      assert.partialDeepStrictEqual(await handlers.get("openwork:updater:download")(), { ok: true });
      assert.partialDeepStrictEqual(await handlers.get("openwork:updater:installAndRestart")(), { ok: true });
      assert.deepEqual(calls, ["download", "nativeCheck", "quitAndInstall"]);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("allows macOS 12 clients to update to releases without a minimum OS requirement", async () => {
    const { tempDir, handlers, updater, calls } = await registerFakeUpdaterIpc({
      version: "0.18.75",
      platform: "darwin",
      systemVersion: "12.7.6",
      osRelease: "21.6.0",
    });
    try {
      updater.checkForUpdates = async () => ({
        isUpdateAvailable: true,
        updateInfo: { version: "0.18.75" },
      });
      const checkResult = await handlers.get("openwork:updater:check")(null, "stable");
      assert.equal(checkResult.available, true);
      assert.partialDeepStrictEqual(await handlers.get("openwork:updater:download")(), { ok: true });
      assert.partialDeepStrictEqual(await handlers.get("openwork:updater:installAndRestart")(), { ok: true });
      assert.deepEqual(calls, ["download", "nativeCheck", "quitAndInstall"]);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("preserves a compatible staged build when a newer incompatible build ships", async () => {
    const { tempDir, handlers, updater, calls } = await registerFakeUpdaterIpc({
      version: "0.17.1",
      platform: "darwin",
      systemVersion: "12.7.6",
      osRelease: "21.6.0",
    });
    try {
      assert.partialDeepStrictEqual(await handlers.get("openwork:updater:download")(), { ok: true });
      updater.checkForUpdates = async () => ({
        isUpdateAvailable: false,
        updateInfo: {
          version: "0.19.0",
          minimumSystemVersion: "22.0.0",
          minimumMacOSVersion: "13.0",
        },
      });
      const checkResult = await handlers.get("openwork:updater:check")(null, "stable", undefined, { preserveStaged: true });
      assert.equal(checkResult.available, false);
      assert.equal(checkResult.unsupportedOs, true);
      assert.equal(checkResult.stagedVersion, "0.17.1");
      assert.equal(updater.autoInstallOnAppQuit, true);
      assert.partialDeepStrictEqual(await handlers.get("openwork:updater:installAndRestart")(), { ok: true });
      assert.deepEqual(calls, ["download", "nativeCheck", "quitAndInstall"]);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("excludes macOS 13+ releases from recovery listings on macOS 12", async () => {
    const manifests = {
      "0.19.0": [
        "version: 0.19.0",
        "files:",
        "  - url: openwork-mac-x64-0.19.0.dmg",
        "    sha512: aaa",
        "minimumSystemVersion: 22.0.0",
        "minimumMacOSVersion: '13.0'",
      ].join("\n"),
      "0.18.75": [
        "version: 0.18.75",
        "files:",
        "  - url: openwork-mac-x64-0.18.75.dmg",
        "    sha512: bbb",
      ].join("\n"),
    };
    const { tempDir, handlers } = await registerFakeUpdaterIpc(
      {
        version: "0.18.75",
        platform: "darwin",
        systemVersion: "12.7.6",
        osRelease: "21.6.0",
        electronNet: {
          fetch: async (url) => {
            const match = String(url).match(/\/download\/v([^/]+)\//);
            const body = match ? manifests[match[1]] : null;
            return body
              ? { ok: true, status: 200, text: async () => body }
              : { ok: false, status: 404, text: async () => "" };
          },
        },
      },
      { arch: "x64" },
    );
    try {
      const listed = await handlers.get("openwork:recovery:list")(null, {
        versions: ["0.19.0", "0.18.75"],
      });
      assert.equal(listed.ok, true);
      assert.deepEqual(listed.releases.map((entry) => entry.version), ["0.18.75"]);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("fails closed on unreadable minimum OS values and handles macOS 10.16 compatibility mode", () => {
    assert.equal(
      evaluateUpdateOsSupport(
        { minimumMacOSVersion: "13.0-beta" },
        { platform: "darwin", systemVersion: "12.7.6", osRelease: "21.6.0" },
      ).supported,
      false,
    );
    assert.equal(
      evaluateUpdateOsSupport(
        { minimumSystemVersion: "not-a-version" },
        { platform: "darwin", systemVersion: "14.5", osRelease: "23.5.0" },
      ).supported,
      false,
    );
    assert.equal(
      evaluateUpdateOsSupport(
        { minimumMacOSVersion: "13.0", minimumSystemVersion: "22.0.0" },
        { platform: "darwin", systemVersion: "10.16", osRelease: "23.4.0" },
      ).supported,
      true,
    );
    assert.equal(
      evaluateUpdateOsSupport(
        { minimumMacOSVersion: "13.0", minimumSystemVersion: "22.0.0" },
        { platform: "darwin", systemVersion: "10.16", osRelease: "21.6.0" },
      ).supported,
      false,
    );
  });

  it("strips inline YAML comments when parsing minimum OS fields", () => {
    const parsed = parseManifestMinimumOs([
      "version: 0.19.0",
      "minimumSystemVersion: 22.0.0 # darwin 22 = macOS 13",
      "minimumMacOSVersion: '13.0' # floor",
    ].join("\n"));
    assert.deepEqual(parsed, {
      minimumSystemVersion: "22.0.0",
      minimumMacOSVersion: "13.0",
    });
  });

  it("falls back to the current version's matching-arch DMG when latest requires a newer macOS", () => {
    const manifest13 = [
      "version: 0.19.0",
      "files:",
      "  - url: openwork-mac-arm64-0.19.0.dmg",
      "minimumSystemVersion: 22.0.0",
      "minimumMacOSVersion: '13.0'",
    ].join("\n");
    const mac12 = resolveCompatibleArchitectureDownloadUrl({
      rawManifest: manifest13,
      selectedUrl: "openwork-mac-arm64-0.19.0.dmg",
      version: "0.18.75",
      assetName: "openwork-mac-arm64-0.18.75.dmg",
      releaseDownloadBaseUrl: "https://github.com/different-ai/openwork/releases/latest/download",
      runtime: { platform: "darwin", systemVersion: "12.7.6", osRelease: "21.6.0" },
    });
    assert.equal(mac12.fallbackToCurrentVersion, true);
    assert.equal(
      mac12.url,
      "https://github.com/different-ai/openwork/releases/download/v0.18.75/openwork-mac-arm64-0.18.75.dmg",
    );

    const mac13 = resolveCompatibleArchitectureDownloadUrl({
      rawManifest: manifest13,
      selectedUrl: "openwork-mac-arm64-0.19.0.dmg",
      version: "0.18.75",
      assetName: "openwork-mac-arm64-0.18.75.dmg",
      releaseDownloadBaseUrl: "https://github.com/different-ai/openwork/releases/latest/download",
      runtime: { platform: "darwin", systemVersion: "13.6.9", osRelease: "22.6.0" },
    });
    assert.equal(mac13.fallbackToCurrentVersion, false);
    assert.equal(
      mac13.url,
      "https://github.com/different-ai/openwork/releases/latest/download/openwork-mac-arm64-0.19.0.dmg",
    );
  });

  it("returns the unsupported-OS message when a stale recovery selection becomes incompatible", async () => {
    let manifestBody = [
      "version: 0.19.0",
      "files:",
      "  - url: openwork-mac-x64-0.19.0.dmg",
      "    sha512: aaa",
    ].join("\n");
    const { tempDir, handlers, calls } = await registerFakeUpdaterIpc(
      {
        version: "0.19.0",
        platform: "darwin",
        systemVersion: "12.7.6",
        osRelease: "21.6.0",
        electronNet: {
          fetch: async () => ({ ok: true, status: 200, text: async () => manifestBody }),
        },
      },
      { arch: "x64" },
    );
    try {
      const listed = await handlers.get("openwork:recovery:list")(null, { versions: ["0.19.0"] });
      assert.deepEqual(listed.releases.map((entry) => entry.version), ["0.19.0"]);

      manifestBody = [
        "version: 0.19.0",
        "files:",
        "  - url: openwork-mac-x64-0.19.0.dmg",
        "    sha512: aaa",
        "minimumSystemVersion: 22.0.0",
        "minimumMacOSVersion: '13.0'",
      ].join("\n");
      const used = await handlers.get("openwork:recovery:use")(null, "0.19.0");
      assert.deepEqual(used, {
        ok: false,
        reason: UNSUPPORTED_OS_UPDATE_REASON,
        unsupportedOs: true,
      });
      assert.deepEqual(calls, []);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("refuses packaged recovery install when updater check reports an incompatible OS", async () => {
    const manifestBody = [
      "version: 0.19.0",
      "files:",
      "  - url: openwork-mac-x64-0.19.0.dmg",
      "    sha512: aaa",
    ].join("\n");
    const { tempDir, handlers, updater, calls } = await registerFakeUpdaterIpc(
      {
        version: "0.19.0",
        platform: "darwin",
        systemVersion: "12.7.6",
        osRelease: "21.6.0",
        electronNet: {
          fetch: async () => ({ ok: true, status: 200, text: async () => manifestBody }),
        },
      },
      { arch: "x64" },
    );
    try {
      await handlers.get("openwork:recovery:list")(null, { versions: ["0.19.0"] });
      updater.checkForUpdates = async () => ({
        isUpdateAvailable: false,
        updateInfo: {
          version: "0.19.0",
          minimumSystemVersion: "22.0.0",
          minimumMacOSVersion: "13.0",
        },
      });
      const used = await handlers.get("openwork:recovery:use")(null, "0.19.0");
      assert.deepEqual(used, { ok: false, reason: UNSUPPORTED_OS_UPDATE_REASON });
      assert.equal(updater.autoInstallOnAppQuit, false);
      assert.deepEqual(calls, []);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("disarms autoInstallOnAppQuit on win32 when a non-preserving check reports no update", async () => {
    const { tempDir, handlers, updater } = await registerFakeUpdaterIpc({
      version: "0.17.1",
      platform: "win32",
      osRelease: "10.0.22621",
    });
    try {
      assert.partialDeepStrictEqual(await handlers.get("openwork:updater:download")(), { ok: true });
      assert.equal(updater.autoInstallOnAppQuit, true);
      updater.checkForUpdates = async () => ({ isUpdateAvailable: false, updateInfo: { version: "0.17.0" } });
      const checkResult = await handlers.get("openwork:updater:check")(null, "stable");
      assert.equal(checkResult.available, false);
      assert.equal(updater.autoInstallOnAppQuit, false);
      assert.partialDeepStrictEqual(await handlers.get("openwork:updater:installAndRestart")(), {
        ok: false,
        reason: "update-not-downloaded",
      });
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("logs once per skipped version even when alternating between two unsupported versions", async () => {
    const { tempDir, handlers, updater } = await registerFakeUpdaterIpc({
      version: "0.19.0",
      platform: "darwin",
      systemVersion: "12.7.6",
      osRelease: "21.6.0",
    });
    const infoLines = [];
    const originalInfo = console.info;
    console.info = (...args) => infoLines.push(args.join(" "));
    try {
      const check = handlers.get("openwork:updater:check");
      updater.checkForUpdates = async () => ({
        isUpdateAvailable: false,
        updateInfo: { version: "0.19.0", minimumSystemVersion: "22.0.0", minimumMacOSVersion: "13.0" },
      });
      await check(null, "stable");
      updater.checkForUpdates = async () => ({
        isUpdateAvailable: false,
        updateInfo: { version: "0.19.1", minimumSystemVersion: "22.0.0", minimumMacOSVersion: "13.0" },
      });
      await check(null, "stable");
      updater.checkForUpdates = async () => ({
        isUpdateAvailable: false,
        updateInfo: { version: "0.19.0", minimumSystemVersion: "22.0.0", minimumMacOSVersion: "13.0" },
      });
      await check(null, "stable");
      const skipLines = infoLines.filter((line) => line.startsWith("[updater] skipping update "));
      assert.equal(skipLines.length, 2);
    } finally {
      console.info = originalInfo;
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});

describe("update telemetry", () => {
  it("maps underlying updater errors to bounded details without carrying raw messages", () => {
    const cases = [
      ["check", { message: "net::ERR_INTERNET_DISCONNECTED" }, "check", "offline", "user_action"],
      ["check", { code: "ENOTFOUND" }, "check", "dns", "unknown"],
      ["download", { message: "net::ERR_CERT_COMMON_NAME_INVALID" }, "download", "tls", "unknown"],
      ["download", { statusCode: 404 }, "download", "missing_asset", "openwork"],
      ["check", { statusCode: 503 }, "check", "http_5xx", "provider"],
      ["download", { code: "ERR_CHECKSUM_MISMATCH" }, "verify", "checksum", "openwork"],
      ["stage", { code: "OPENWORK_STAGING_TIMEOUT" }, "stage", "timeout", "unknown"],
      ["stage", { message: "native signature validation failed" }, "verify", "signature", "openwork"],
      ["stage", { message: "Cannot update while running on a read-only volume" }, "stage", "read_only_location", "user_action"],
      ["install", { code: "EACCES" }, "install", "permission", "user_action"],
      ["download", { name: "CancellationError" }, "download", "cancelled", "user_action"],
      ["download", { message: "unrecognized failure" }, "download", "unknown", "unknown"],
    ];
    for (const [stage, error, expectedStage, failure_reason, responsible] of cases) {
      assert.deepEqual(classifyUpdateError(stage, error, "0.17.1"), {
        stage: expectedStage, failure_reason, responsible, targetVersion: "0.17.1", attemptId: null,
      });
    }
  });

  it("does not attribute a check failure to an earlier offer, but retains an explicit target", async () => {
    const { handlers, updater, tempDir } = await registerFakeUpdaterIpc({ version: "0.17.1" });
    try {
      const check = handlers.get("openwork:updater:check");
      assert.equal((await check(null, "stable")).available, true);
      updater.checkForUpdates = async () => { throw new Error("net::ERR_NAME_NOT_RESOLVED"); };
      const failed = await check(null, "stable");
      assert.equal(failed.telemetry.targetVersion, null);
      assert.equal(failed.telemetry.failure_reason, "dns");
      const targetedFailure = await check(null, "stable", "0.17.2");
      assert.equal(targetedFailure.telemetry.targetVersion, "0.17.2");
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("deduplicates by target, stage, and reason and reports repeats on the next emitted event", () => {
    const events = [];
    const analytics = createUpdateAnalytics(() => undefined, (event, props) => events.push({ event, ...props }));
    const check = analytics.attempt("launch");
    analytics.offered("0.17.0", check, "0.17.1");
    const response = { telemetry: { stage: "check", failure_reason: "dns", responsible: "unknown", targetVersion: null } };
    analytics.checkFailed("0.17.0", check, response, { target: "0.17.1" });
    analytics.checkFailed("0.17.0", analytics.attempt("focus"), response);
    analytics.checkFailed("0.17.0", analytics.attempt("interval"), response);
    assert.deepEqual(events.map(({ event }) => event), ["update_offered", "update_failed", "update_check_finished"]);
    assert.equal(events[1].target_version, null);
    assert.equal(events[1].attempt_id, check.id);
    assert.equal(events[2].attempt_id, check.id);
    const retry = analytics.attempt("manual");
    analytics.downloadStarted("0.17.0", retry, "0.17.1");
    analytics.failed("0.17.0", "download", retry, undefined, { target: "0.17.1", reason: "dns" });
    assert.equal(events[3].suppressed_failures, 2);
    assert.equal(events[4].suppressed_failures, undefined);
    assert.equal(events[4].attempt_id, retry.id);
  });

  for (const [trigger, runningVersion] of [["quit", "0.17.1"], ["manual", "0.17.0"]]) {
    it(`verifies the next launch after ${trigger} install`, async () => {
      const { appEvents, handlers, tempDir } = await registerFakeUpdaterIpc({ version: "0.17.1", platform: "darwin" });
      try {
        const getChannel = handlers.get("openwork:updater:getChannel");
        assert.equal((await getChannel()).pendingInstall, null);
        await handlers.get("openwork:updater:check")(null, "stable");
        assert.equal((await handlers.get("openwork:updater:download")()).telemetry.targetVersion, "0.17.1");
        if (trigger === "quit") appEvents.emit("quit", {}, 0);
        else assert.equal((await handlers.get("openwork:updater:installAndRestart")()).ok, true);
        // A renderer reload in the same process is not a launch after install.
        assert.equal((await getChannel()).pendingInstall, null);
        const relaunched = await registerFakeUpdaterIpc({ version: "0.17.1", platform: "darwin" }, { tempDir, currentVersion: runningVersion });
        const state = await relaunched.handlers.get("openwork:updater:getChannel")();
        assert.equal(state.pendingInstall.trigger, trigger);
        const events = [];
        const values = new Map();
        const storage = {
          getItem: (key) => values.get(key) ?? null,
          setItem: (key, value) => values.set(key, value),
          removeItem: (key) => values.delete(key),
        };
        const capture = (event, props) => events.push({ event, ...props });
        const analytics = createUpdateAnalytics(() => storage, capture);
        analytics.launched(state.currentVersion, state);
        analytics.launched(state.currentVersion, state);
        createUpdateAnalytics(() => storage, capture).launched(state.currentVersion, state);
        assert.equal(events.length, 1);
        assert.equal(events[0].attempt_id, state.pendingInstall.attemptId);
        assert.equal(events[0].target_version, "0.17.1");
        if (trigger === "quit") {
          assert.equal(events[0].event, "update_installed");
          assert.equal(events[0].previous_version, "0.17.0");
        } else {
          assert.equal(events[0].event, "update_failed");
          assert.equal(events[0].reason, "install_failed");
          assert.equal(events[0].stage, "apply");
          assert.equal(events[0].failure_reason, "apply_version_mismatch");
        }
        const fresh = await registerFakeUpdaterIpc({ version: "0.17.1" }, { tempDir, currentVersion: runningVersion });
        assert.equal((await fresh.handlers.get("openwork:updater:getChannel")()).pendingInstall, null);
      } finally {
        await rm(tempDir, { recursive: true, force: true });
      }
    });
  }
  it("does not arm apply verification on Windows session end", async () => {
    const { appEvents, handlers, controls, tempDir } = await registerFakeUpdaterIpc({ version: "0.17.1", platform: "win32" });
    try {
      await handlers.get("openwork:updater:check")(null, "stable");
      assert.equal((await handlers.get("openwork:updater:download")()).ok, true);
      controls.holdInstallForSessionEnd();
      appEvents.emit("quit", {}, 0);
      const relaunched = await registerFakeUpdaterIpc({ version: "0.17.1", platform: "win32" }, { tempDir });
      assert.equal((await relaunched.handlers.get("openwork:updater:getChannel")()).pendingInstall, null);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

});

it("electron-updater 6.8.3 registers its native quit handler only when armed and only once", () => {
  const require = createRequire(import.meta.url);
  assert.equal(require("electron-updater/package.json").version, "6.8.3");
  const { BaseUpdater } = require("electron-updater/out/BaseUpdater.js");
  const quitHandlers = [];
  const updater = new BaseUpdater(null, { version: "1.2.3", onQuit: handler => quitHandlers.push(handler) });
  updater.autoInstallOnAppQuit = false;
  updater.addQuitHandler();
  assert.equal(quitHandlers.length, 0);
  updater.autoInstallOnAppQuit = true;
  updater.addQuitHandler();
  updater.addQuitHandler();
  assert.equal(quitHandlers.length, 1);
});

for (const platform of ["win32", "linux"]) {
  async function nativeQuitFixture(t) {
    const profile = await mkdtemp(path.join(os.tmpdir(), "openwork-native-quit-"));
    t.after(() => rm(profile, { recursive: true, force: true }));
    const handlers = new Map();
    const updater = Object.assign(new EventEmitter(), {
      autoInstallOnAppQuit: false,
      quitHook: false,
      versionOnFeed: "1.2.4",
      setFeedURL() {},
      async checkForUpdates() { return { updateInfo: { version: this.versionOnFeed } }; },
      addQuitHandler() { if (this.autoInstallOnAppQuit) this.quitHook = true; },
      async downloadUpdate() {
        assert.equal(this.autoInstallOnAppQuit, false, "download stays disarmed until policy is checked");
        this.emit("update-downloaded");
        this.addQuitHandler();
        assert.equal(this.quitHook, false, "download could not register a quit hook while disarmed");
      },
    });
    const policy = { remote: "in_app", cached: "in_app", refreshes: 0 };
    const { registerUpdaterIpc: registerIsolatedUpdaterIpc } = await import(`./updater.mjs?native-quit=${++isolatedUpdaterImportId}`);
    const controls = registerIsolatedUpdaterIpc({
      platform,
      distribution: "enterprise",
      manifestChannel: "enterprise",
      app: { isPackaged: true, getVersion: () => "1.2.3", getPath: () => profile },
      ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
      getMainWindow: () => null,
      loadAutoUpdater: async () => ({ autoUpdater: updater }),
      readUpdatePolicy: async refresh => {
        if (refresh) {
          policy.refreshes++;
          policy.cached = policy.remote;
        }
        return resolveUpdatePolicy(null, policy.cached, "enterprise");
      },
    });
    const check = () => handlers.get("openwork:updater:check")();
    assert.equal((await check()).available, true);
    assert.deepEqual(await handlers.get("openwork:updater:download")(), { ok: true, telemetry: { targetVersion: "1.2.4" } });
    return { check, download: () => handlers.get("openwork:updater:download")(), controls, policy, updater };
  }

  it(`${platform}: the first allowed download registers the native quit hook`, async t => {
    const { controls, updater } = await nativeQuitFixture(t);
    await controls.prepareForQuit();
    assert.equal(updater.quitHook && updater.autoInstallOnAppQuit, true);
  });

  it(`${platform}: a quit deadline leaves the installer disarmed even if policy allows it`, async t => {
    const { controls, policy, updater } = await nativeQuitFixture(t);
    let canArm = true;
    const quitting = controls.prepareForQuit(() => canArm);
    assert.equal(updater.autoInstallOnAppQuit, false);
    canArm = false;
    await quitting;
    assert.equal(policy.refreshes, 1);
    assert.equal(updater.autoInstallOnAppQuit, false);
  });

  it(`${platform}: disarms on a no-update recheck and refreshes Den at quit for an armed installer`, async t => {
    const { check, download, controls, policy, updater } = await nativeQuitFixture(t);
    assert.equal(updater.autoInstallOnAppQuit, true);
    updater.versionOnFeed = "1.2.3";
    assert.equal((await check()).available, false);
    assert.equal(updater.autoInstallOnAppQuit, false);
    updater.versionOnFeed = "1.2.4";
    updater.quitHook = false;
    assert.equal((await check()).available, true);
    assert.deepEqual(await download(), { ok: true, telemetry: { targetVersion: "1.2.4" } });
    assert.equal(updater.autoInstallOnAppQuit, true);
    policy.remote = "managed";
    assert.equal(policy.refreshes, 0);
    const quitting = controls.prepareForQuit();
    assert.equal(updater.autoInstallOnAppQuit, false, "quit disarms synchronously before reading policy");
    await quitting;
    assert.equal(policy.refreshes, 1);
    assert.equal(updater.autoInstallOnAppQuit, false);
  });
}

describe("Windows update policy read recovery", () => {
  const timeout = /** @type {const} */ ({ managed: true, mode: "managed", source: null, policyReadError: "timeout" });
  const allowed = /** @type {const} */ ({ managed: false, mode: "self", source: null });

  async function fixture(t, env = undefined, platform = "win32", evalPolicyTimeoutEnabled = undefined) {
    /** @type {{ read: () => Promise<typeof allowed | typeof timeout | { managed: true, mode: "managed", source: string }> }} */
    const state = { read: async () => allowed };
    const native = await registerFakeUpdaterIpc({ version: "0.18.0", platform, env, evalPolicyTimeoutEnabled, readManagedUpdatePolicy: () => state.read() });
    t.after(() => rm(native.tempDir, { recursive: true, force: true }));
    const run = name => native.handlers.get(`openwork:updater:${name}`)();
    return { ...native, state, run };
  }

  it("surfaces a detached startup timeout even if the first renderer poll reads successfully", async t => {
    const { state, controls, run } = await fixture(t);
    state.read = async () => timeout;
    assert.equal(await controls.ensureAutoUpdater(), null);
    state.read = async () => allowed;
    assert.equal((await run("getChannel")).policyReadError, "timeout");
    assert.equal((await run("getChannel")).policyReadError, undefined);
  });

  it("coalesces concurrent policy polls, not a later verification", async t => {
    const { state, run } = await fixture(t);
    const first = Promise.withResolvers();
    let reads = 0;
    state.read = () => ++reads === 1 ? first.promise : Promise.resolve(allowed);
    const a = run("getChannel");
    const b = run("getChannel");
    first.resolve(timeout);
    assert.equal((await a).policyReadError, "timeout");
    assert.equal((await b).policyReadError, "timeout");
    assert.equal(reads, 1);
    assert.equal((await run("getChannel")).policyReadError, undefined);
    assert.equal(reads, 2);
  });

  it("a release package ignores the timeout variable without the eval build flag", async t => {
    const { run } = await fixture(t, { OPENWORK_EVAL_UPDATE_POLICY_TIMEOUT: "channel" });
    assert.equal((await run("getChannel")).policyReadError, undefined);
  });

  it("the packaged timeout fixture can block once but cannot relax managed policy", async t => {
    const { state, controls, run, calls } = await fixture(t, { OPENWORK_EVAL_UPDATE_POLICY_TIMEOUT: "startup,channel,quit" }, "win32", true);
    assert.equal(await controls.ensureAutoUpdater(), null);
    const managed = /** @type {const} */ ({ managed: true, mode: "managed", source: "fixture" });
    state.read = async () => managed;
    assert.partialDeepStrictEqual(await run("getChannel"), { managed: true, policySource: "device" });
    assert.equal((await run("download")).ok, false);
    assert.deepEqual(calls, []);
  });

  it("the eval-package quit fixture blocks a real allowed read and leaves a timeout receipt", async t => {
    const { run, controls, updater, tempDir } = await fixture(t, { OPENWORK_EVAL_UPDATE_POLICY_TIMEOUT: "quit" }, "win32", true);
    assert.equal((await run("check")).available, true);
    assert.equal((await run("download")).ok, true);
    await controls.prepareForQuit();
    assert.equal(updater.autoInstallOnAppQuit, false);
    const deferred = JSON.parse(await readFile(path.join(tempDir, "userData", "electron-updater-deferred.v1.json"), "utf8"));
    assert.deepEqual(deferred.details, { policyReadError: "timeout" });
  });

  it("does not expose the first policy incident after analytics are re-enabled", async t => {
    const { state, controls, run } = await fixture(t);
    controls.setPolicyReadReportingEnabled(false);
    state.read = async () => timeout;
    assert.equal(await controls.ensureAutoUpdater(), null);
    state.read = async () => allowed;
    // Recover in main without any renderer status observation.
    assert.equal((await run("check")).available, true);
    controls.setPolicyReadReportingEnabled(true);
    const channel = await run("getChannel");
    assert.equal(channel.policyReadError, "timeout", "the startup notice is independent of reporting");
    assert.equal(channel.policyReadIncident, undefined);
    assert.equal((await run("getChannel")).policyReadIncident, undefined);
  });

  it("drops an unobserved startup incident if initial analytics configuration is off", async t => {
    const { state, controls, run } = await fixture(t);
    state.read = async () => timeout;
    assert.equal(await controls.ensureAutoUpdater(), null);
    controls.setPolicyReadReportingEnabled(false);
    controls.setPolicyReadReportingEnabled(true);
    state.read = async () => allowed;
    assert.equal((await run("getChannel")).policyReadIncident, undefined);
  });

  for (const [platform, filename] of [["win32", "openwork-win-x64-0.18.0.exe"], ["linux", "openwork-linux-x86_64-0.18.0.AppImage"]]) {
    for (const remove of [true, false]) {
      it(`${platform} recovery ${remove ? "rejects a file removed during final policy verification" : "installs an unchanged file"}`, { timeout: 5_000 }, async t => {
        const started = Promise.withResolvers();
        const policy = Promise.withResolvers();
        let downloaded = false;
        const manifest = `version: 0.18.0\nfiles:\n  - url: ${filename}\n    sha512: aaa`;
        const { tempDir, handlers, updater, calls } = await registerFakeUpdaterIpc({
          version: "0.18.0", platform,
          electronNet: { fetch: async () => ({ ok: true, text: async () => manifest }) },
          readManagedUpdatePolicy: () => downloaded
            ? (started.resolve(), policy.promise) : Promise.resolve(allowed),
        }, { arch: "x64" });
        t.after(() => rm(tempDir, { recursive: true, force: true }));
        const file = path.join(tempDir, filename);
        await writeFile(file, "installer fixture");
        updater.downloadUpdate = async () => {
          downloaded = true;
          return [file];
        };
        await handlers.get("openwork:recovery:list")(null, { versions: ["0.18.0"] });
        const installing = handlers.get("openwork:recovery:use")(null, "0.18.0");
        await Promise.race([started.promise, installing.then(result => assert.fail(JSON.stringify(result)))]);
        if (remove) await rm(file);
        policy.resolve(allowed);
        assert.deepEqual(await installing, remove
          ? { ok: false, reason: "The downloaded update file is unavailable." }
          : { ok: true, action: "install" });
        assert.deepEqual(calls, remove ? [] : ["quitAndInstall"]);
        assert.equal(updater.autoInstallOnAppQuit, false);
      });
    }
  }

  it("does not restore a retained stage whose package disappeared during a timeout", async t => {
    const { state, run, updater, tempDir } = await fixture(t);
    const file = path.join(tempDir, "update.exe");
    await writeFile(file, "installer fixture");
    updater.downloadUpdate = async () => [file];
    assert.equal((await run("check")).available, true);
    assert.equal((await run("download")).ok, true);
    state.read = async () => timeout;
    assert.equal((await run("getChannel")).policyReadError, "timeout");
    await rm(file);
    state.read = async () => allowed;
    assert.equal((await run("getChannel")).stagedVersion, null);
    assert.equal((await run("installAndRestart")).reason, "update-not-downloaded");
    assert.equal(updater.autoInstallOnAppQuit, false);
  });

  for (const trigger of ["manual", "quit"]) {
    it(`does not arm ${trigger} when the package disappears during final policy verification`, async t => {
      const { state, run, updater, controls, calls, tempDir } = await fixture(t);
      const file = path.join(tempDir, "update.exe");
      await writeFile(file, "installer fixture");
      updater.downloadUpdate = async () => [file];
      await run("check");
      assert.equal((await run("download")).ok, true);
      const started = Promise.withResolvers();
      const slow = Promise.withResolvers();
      let reads = 0;
      state.read = () => ++reads === (trigger === "manual" ? 3 : 1)
        ? (started.resolve(), slow.promise) : Promise.resolve(allowed);
      const installing = trigger === "manual" ? run("installAndRestart") : controls.prepareForQuit();
      await started.promise;
      await rm(file);
      slow.resolve(allowed);
      const result = await installing;
      if (trigger === "manual") assert.equal(result?.reason, "update-not-downloaded");
      assert.equal(updater.autoInstallOnAppQuit, false);
      assert.deepEqual(calls, []);
    });
  }

  it("records a quit deferral before a slow read can outlive the stop deadline", async t => {
    const { state, run, updater, controls, tempDir } = await fixture(t);
    await run("check");
    await run("download");
    const slow = Promise.withResolvers();
    const started = Promise.withResolvers();
    state.read = () => { started.resolve(); return slow.promise; };
    let stopping = true;
    const quit = controls.prepareForQuit(() => stopping);
    await started.promise;
    stopping = false;
    const deferred = JSON.parse(await readFile(path.join(tempDir, "userData", "electron-updater-deferred.v1.json"), "utf8"));
    assert.deepEqual(deferred.details, { policyReadError: "interrupted" });
    slow.resolve(allowed);
    await quit;
    assert.equal(updater.autoInstallOnAppQuit, false);
  });

  it("returns the policy error even if the read fails inside initialization", async t => {
    const { state, run, calls } = await fixture(t);
    let reads = 0;
    state.read = async () => ++reads === 3 ? timeout : allowed;
    const result = await run("check");
    assert.partialDeepStrictEqual(result, { available: false, managed: false, policyReadError: "timeout", reason: "policy-read-error" });
    assert.deepEqual(calls, []);
    assert.equal((await run("check")).available, true);
  });

  it("a poll timeout retains a staged package but only a fresh check permits install", async t => {
    const { state, run, updater, calls } = await fixture(t);
    assert.equal((await run("check")).available, true);
    assert.equal((await run("download")).ok, true);
    state.read = async () => timeout;
    assert.partialDeepStrictEqual(await run("getChannel"), { managed: false, policyReadError: "timeout", stagedVersion: "0.18.0" });
    assert.equal(updater.autoInstallOnAppQuit, false);
    assert.equal((await run("installAndRestart")).policyReadError, "timeout");
    state.read = async () => allowed;
    assert.partialDeepStrictEqual(await run("getChannel"), { managed: false, stagedVersion: "0.18.0" });
    assert.equal((await run("installAndRestart")).ok, true);
    assert.deepEqual(calls, ["download", "quitAndInstall"]);
  });

  for (const platform of ["win32", "linux"]) {
    it(`${platform}: a confirmed managed reply after timeout discards the stage`, async t => {
      const { state, run, updater, controls, calls } = await fixture(t, undefined, platform);
      assert.equal((await run("check")).available, true);
      assert.equal((await run("download")).ok, true);
      state.read = async () => timeout;
      assert.partialDeepStrictEqual(await run("getChannel"), { policyReadError: "timeout", stagedVersion: "0.18.0" });
      assert.equal(updater.autoInstallOnAppQuit, false);
      state.read = async () => ({ managed: true, mode: "managed", source: "fixture" });
      assert.partialDeepStrictEqual(await run("getChannel"), { managed: true, stagedVersion: null });
      state.read = async () => allowed;
      assert.partialDeepStrictEqual(await run("getChannel"), { managed: false, stagedVersion: null });
      await controls.prepareForQuit();
      assert.equal(updater.autoInstallOnAppQuit, false);
      assert.deepEqual(calls, ["download", "closeServer"]);
    });
  }

  it("holds a completed download on timeout, then permits the same stage at quit after a fresh read", async t => {
    const { state, run, updater, controls, calls } = await fixture(t);
    await run("check");
    const download = updater.downloadUpdate;
    updater.downloadUpdate = async () => { await download(); state.read = async () => timeout; };
    assert.partialDeepStrictEqual(await run("download"), { ok: false, policyReadError: "timeout" });
    assert.equal(updater.autoInstallOnAppQuit, false);
    assert.equal((await run("getChannel")).stagedVersion, "0.18.0");
    state.read = async () => allowed;
    await controls.prepareForQuit();
    assert.equal(updater.autoInstallOnAppQuit, true);
    assert.deepEqual(calls, ["download"]);
  });

  it("quit supersedes a slow post-download read and a queued poll cannot rearm after a quit timeout", async t => {
    const { state, run, updater, controls, calls, tempDir } = await fixture(t);
    await run("check");
    const download = updater.downloadUpdate;
    const started = Promise.withResolvers();
    const older = Promise.withResolvers();
    updater.downloadUpdate = async () => {
      await download();
      state.read = () => { started.resolve(); return older.promise; };
    };
    const downloading = run("download");
    await started.promise;
    const polling = run("getChannel");
    state.read = async () => timeout;
    await controls.prepareForQuit();
    older.resolve(allowed);
    assert.equal((await downloading).ok, false);
    await polling;
    const deferred = JSON.parse(await readFile(path.join(tempDir, "userData", "electron-updater-deferred.v1.json"), "utf8"));
    assert.partialDeepStrictEqual(deferred, { currentVersion: "0.17.0", targetVersion: "0.18.0", trigger: "quit" });
    assert.equal(updater.autoInstallOnAppQuit, false);
    assert.deepEqual(calls, ["download"]);
  });

  it("an install waiting on an older read cannot authorize after quit begins", async t => {
    const { state, run, updater, controls, calls } = await fixture(t);
    await run("check");
    await run("download");
    const started = Promise.withResolvers();
    const older = Promise.withResolvers();
    state.read = () => { started.resolve(); return older.promise; };
    const installing = run("installAndRestart");
    await started.promise;
    state.read = async () => timeout;
    await controls.prepareForQuit();
    older.resolve(allowed);
    assert.equal((await installing).ok, false);
    assert.equal(updater.autoInstallOnAppQuit, false);
    assert.deepEqual(calls, ["download"]);
  });
});

describe("macOS managed update policy", () => {
  it("never loads electron-updater, writes ShipIt defaults, or touches Squirrel when managed, even before activation and offline", async () => {
    const {
      tempDir,
      handlers,
      userDefaultWrites,
      controls,
      calls,
      feeds,
      getLoadCount,
      shipItCacheDir,
    } = await registerFakeUpdaterIpc({
      version: "0.18.0",
      platform: "darwin",
      assertActivation: () => {
        throw new Error("Activate this OpenWork Enterprise app first.");
      },
      readManagedUpdatePolicy: async () => ({
        managed: true,
        mode: "managed",
        source: "/Library/Managed Preferences/com.differentai.openwork.plist",
      }),
    });

    try {
      await mkdir(shipItCacheDir, { recursive: true });
      await writeFile(path.join(shipItCacheDir, "ShipItState.plist"), "stale", "utf8");

      assert.equal(await controls.ensureAutoUpdater(), null);
      assert.equal(existsSync(shipItCacheDir), false, "pre-existing ShipIt cache must be cleared on startup");

      const channelState = await handlers.get("openwork:updater:getChannel")();
      assert.equal(channelState.managed, true);
      assert.equal(channelState.policySource, "device");
      assert.equal(channelState.currentVersion, "0.17.0");

      const setChannelResult = await handlers.get("openwork:updater:setChannel")(null, "alpha");
      assert.equal(setChannelResult.managed, true);
      assert.equal(setChannelResult.channel, "stable");

      const checkResult = await handlers.get("openwork:updater:check")(null, "stable");
      assert.equal(checkResult.available, false);
      assert.equal(checkResult.managed, true);
      assert.equal(checkResult.reason, "managed");
      assert.equal(checkResult.policySource, "device");

      assert.deepEqual(await handlers.get("openwork:updater:download")(), {
        ok: false,
        managed: true,
        pending: false,
        policySource: "device",
        reason: "managed",
      });
      assert.deepEqual(await handlers.get("openwork:updater:installAndRestart")(), {
        ok: false,
        managed: true,
        pending: false,
        policySource: "device",
        reason: "managed",
      });

      assert.equal(getLoadCount(), 0);
      assert.deepEqual(userDefaultWrites, []);
      assert.deepEqual(feeds, []);
      assert.deepEqual(calls, []);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("refuses recovery installer actions when updates are managed", async () => {
    const userData = await mkdtemp(path.join(os.tmpdir(), "openwork-managed-recovery-"));
    const handlers = new Map();
    const opened = [];
    const quitCalls = [];
    const artifactContent = Buffer.from("fake-recovery-dmg");
    const artifact = {
      version: "1.9.0",
      channel: "stable",
      platform: "darwin",
      arch: "arm64",
      distribution: "enterprise",
      url: "https://github.com/different-ai/openwork/releases/download/v1.9.0/openwork-enterprise-mac-arm64-1.9.0.dmg",
      sha512: createHash("sha512").update(artifactContent).digest("base64"),
      fileName: "openwork-enterprise-mac-arm64-1.9.0.dmg",
    };
    const app = { isPackaged: true, getVersion: () => "2.0.0", getPath: () => userData };
    try {
      await recordHealthyVersion(app, "enterprise", "1.9.0");
      await recordHealthyVersion(app, "enterprise", "2.0.0");
      await cacheVerifiedRecoveryArtifact({
        app,
        artifact,
        fetchArtifact: async () => new Response(artifactContent, { status: 200 }),
      });

      isolatedUpdaterImportId += 1;
      const isolated = await import(`./updater.mjs?managed-recovery=${isolatedUpdaterImportId}`);
      isolated.registerUpdaterIpc({
        app,
        ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
        getMainWindow: () => null,
        distribution: "enterprise",
        platform: "darwin",
        arch: "arm64",
        env: { HOME: path.join(userData, "home") },
        shell: { openPath: async (filePath) => { opened.push(filePath); return ""; } },
        loadAutoUpdater: async () => ({
          autoUpdater: {
            on: () => {},
            setFeedURL: () => {},
            checkForUpdates: async () => ({ updateInfo: { version: "1.9.0" } }),
            downloadUpdate: async () => {},
            quitAndInstall: () => { quitCalls.push("quitAndInstall"); },
          },
        }),
        readManagedUpdatePolicy: async () => ({
          managed: true,
          mode: "managed",
          source: "/Library/Managed Preferences/com.differentai.openwork.plist",
        }),
      });

      await handlers.get("openwork:recovery:list")(null, { versions: [], minimumVersion: "1.0.0" });
      const useResult = await handlers.get("openwork:recovery:use")(null, "1.9.0");
      assert.deepEqual(useResult, {
        ok: false,
        managed: true,
        pending: false,
        policySource: "device",
        reason: "Updates are managed by your IT team",
      });
      const restoreResult = await handlers.get("openwork:recovery:restorePrevious")();
      assert.deepEqual(restoreResult, {
        ok: false,
        managed: true,
        pending: false,
        policySource: "device",
        reason: "Updates are managed by your IT team",
      });
      assert.deepEqual(opened, []);
      assert.deepEqual(quitCalls, []);
    } finally {
      await rm(userData, { recursive: true, force: true });
    }
  });

  it("disarms installAndRestart, preserveStaged check, and quit when policy is applied after an update was already downloaded", async () => {
    let managed = false;
    const {
      tempDir,
      handlers,
      updater,
      calls,
      userDefaultWrites,
      controls,
      shipItCacheDir,
    } = await registerFakeUpdaterIpc({
      version: "0.18.0",
      platform: "darwin",
      readManagedUpdatePolicy: async () => ({
        managed,
        mode: managed ? "managed" : "self",
        source: managed ? "/Library/Managed Preferences/com.differentai.openwork.plist" : null,
      }),
    });

    try {
      const check = handlers.get("openwork:updater:check");
      const download = handlers.get("openwork:updater:download");
      const install = handlers.get("openwork:updater:installAndRestart");

      assert.equal((await check(null, "stable")).available, true);
      assert.deepEqual(await download(), { ok: true, telemetry: { targetVersion: "0.18.0" } });
      assert.equal(updater.autoInstallOnAppQuit, true);
      assert.deepEqual(calls, ["download", "nativeCheck"]);
      const writesBeforePolicy = userDefaultWrites.length;

      await mkdir(shipItCacheDir, { recursive: true });
      await writeFile(path.join(shipItCacheDir, "ShipItState.plist"), "staged", "utf8");

      // IT deploys the managed preference after the download already completed.
      managed = true;

      assert.deepEqual(await install(), {
        ok: false,
        managed: true,
        pending: false,
        policySource: "device",
        reason: "managed",
      });
      assert.equal(updater.autoInstallOnAppQuit, false);
      assert.equal(existsSync(shipItCacheDir), false);
      assert.equal(userDefaultWrites.length, writesBeforePolicy, "must not write ShipIt defaults when managed");
      assert.equal(calls.includes("quitAndInstall"), false);
      assert.equal(calls.includes("closeServer"), true);

      // Recreate cache and verify preserveStaged check and prepareForQuit also disarm cleanly.
      await mkdir(shipItCacheDir, { recursive: true });
      const checkAfter = await check(null, "stable", undefined, { preserveStaged: true });
      assert.equal(checkAfter.available, false);
      assert.equal(checkAfter.managed, true);
      assert.equal(checkAfter.reason, "managed");
      assert.equal(checkAfter.stagedVersion, null);
      assert.equal(existsSync(shipItCacheDir), false);

      await mkdir(shipItCacheDir, { recursive: true });
      updater.autoInstallOnAppQuit = true;
      await controls.prepareForQuit();
      assert.equal(updater.autoInstallOnAppQuit, false);
      assert.equal(existsSync(shipItCacheDir), false);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("aborts before native Squirrel staging if policy turns managed mid-download", async () => {
    let managed = false;
    const { tempDir, handlers, updater, calls } = await registerFakeUpdaterIpc({
      version: "0.18.0",
      platform: "darwin",
      readManagedUpdatePolicy: async () => ({
        managed,
        mode: managed ? "managed" : "self",
        source: managed ? "/Library/Managed Preferences/com.differentai.openwork.plist" : null,
      }),
    });

    try {
      assert.equal((await handlers.get("openwork:updater:check")(null, "stable")).available, true);
      const originalDownload = updater.downloadUpdate;
      updater.downloadUpdate = async () => {
        await originalDownload();
        managed = true;
      };

      assert.deepEqual(await handlers.get("openwork:updater:download")(), {
        ok: false,
        managed: true,
        pending: false,
        policySource: "device",
        reason: "managed",
      });
      assert.deepEqual(calls, ["download", "closeServer"], "native Squirrel check must never run");
      assert.equal(updater.autoInstallOnAppQuit, false);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("preserves unmanaged macOS self-update behavior when policy is off", async () => {
    const { tempDir, handlers, updater, calls } = await registerFakeUpdaterIpc({
      version: "0.18.0",
      platform: "darwin",
      readManagedUpdatePolicy: async () => ({ managed: false, mode: "self", source: null }),
    });

    try {
      const channelState = await handlers.get("openwork:updater:getChannel")();
      assert.equal(channelState.managed, false);
      assert.equal((await handlers.get("openwork:updater:check")(null, "stable")).available, true);
      assert.deepEqual(await handlers.get("openwork:updater:download")(), { ok: true, telemetry: { targetVersion: "0.18.0" } });
      assert.equal(updater.autoInstallOnAppQuit, true);
      assert.deepEqual(await handlers.get("openwork:updater:installAndRestart")(), { ok: true });
      assert.deepEqual(calls, ["download", "nativeCheck", "quitAndInstall"]);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});

describe("cross-platform managed update policy (Windows and Linux)", () => {
  for (const [platform, source] of [
    ["win32", "HKLM\\SOFTWARE\\Policies\\OpenWork"],
    ["linux", "/etc/openwork/policies.json"],
  ]) {
    it(`never loads electron-updater or installs updates when managed on ${platform} (before activation and offline)`, async () => {
      const {
        tempDir,
        handlers,
        controls,
        calls,
        feeds,
        getLoadCount,
      } = await registerFakeUpdaterIpc({
        version: "0.18.0",
        platform,
        assertActivation: () => {
          throw new Error("Activate this OpenWork Enterprise app first.");
        },
        readManagedUpdatePolicy: async () => ({
          managed: true,
          mode: "managed",
          source,
        }),
      });

      try {
        assert.equal(await controls.ensureAutoUpdater(), null);
        assert.equal((await handlers.get("openwork:updater:getChannel")()).managed, true);
        const checkResult = await handlers.get("openwork:updater:check")(null, "stable");
        assert.equal(checkResult.available, false);
        assert.equal(checkResult.managed, true);
        assert.equal(checkResult.reason, "managed");
        assert.deepEqual(await handlers.get("openwork:updater:download")(), {
          ok: false,
          managed: true,
          pending: false,
          policySource: "device",
          reason: "managed",
        });
        assert.deepEqual(await handlers.get("openwork:updater:installAndRestart")(), {
          ok: false,
          managed: true,
          pending: false,
          policySource: "device",
          reason: "managed",
        });
        assert.equal(getLoadCount(), 0);
        assert.deepEqual(feeds, []);
        assert.deepEqual(calls, []);
      } finally {
        await rm(tempDir, { recursive: true, force: true });
      }
    });

    it(`disarms installAndRestart, mid-download staging, and quit on ${platform} when policy turns managed after download`, async () => {
      let managed = false;
      const { tempDir, handlers, updater, calls, controls } = await registerFakeUpdaterIpc({
        version: "0.18.0",
        platform,
        readManagedUpdatePolicy: async () => ({
          managed,
          mode: managed ? "managed" : "self",
          source: managed ? source : null,
        }),
      });

      try {
        const check = handlers.get("openwork:updater:check");
        const download = handlers.get("openwork:updater:download");
        const install = handlers.get("openwork:updater:installAndRestart");

        assert.equal((await check(null, "stable")).available, true);
        assert.deepEqual(await download(), { ok: true, telemetry: { targetVersion: "0.18.0" } });
        assert.equal(updater.autoInstallOnAppQuit, true);

        managed = true;

        assert.deepEqual(await install(), { ok: false, managed: true, pending: false, policySource: "device", reason: "managed" });
        assert.equal(updater.autoInstallOnAppQuit, false);
        assert.equal(calls.includes("quitAndInstall"), false);

        // Policy flipping on mid-download also disarms install-on-quit.
        managed = false;
        assert.equal((await check(null, "stable")).available, true);
        const originalDownload = updater.downloadUpdate;
        updater.downloadUpdate = async () => {
          await originalDownload();
          managed = true;
        };
        assert.deepEqual(await download(), { ok: false, managed: true, pending: false, policySource: "device", reason: "managed" });
        assert.equal(updater.autoInstallOnAppQuit, false);

        updater.autoInstallOnAppQuit = true;
        await controls.prepareForQuit();
        assert.equal(updater.autoInstallOnAppQuit, false);
      } finally {
        await rm(tempDir, { recursive: true, force: true });
      }
    });

    it(`preserves unmanaged self-update behavior on ${platform}`, async () => {
      const { tempDir, handlers, updater, calls } = await registerFakeUpdaterIpc({
        version: "0.18.0",
        platform,
        readManagedUpdatePolicy: async () => ({ managed: false, mode: "self", source: null }),
      });

      try {
        assert.equal((await handlers.get("openwork:updater:getChannel")()).managed, false);
        assert.equal((await handlers.get("openwork:updater:check")(null, "stable")).available, true);
        assert.deepEqual(await handlers.get("openwork:updater:download")(), { ok: true, telemetry: { targetVersion: "0.18.0" } });
        assert.equal(updater.autoInstallOnAppQuit, true);
        assert.deepEqual(await handlers.get("openwork:updater:installAndRestart")(), { ok: true });
        assert.deepEqual(calls, ["download", "quitAndInstall"]);
      } finally {
        await rm(tempDir, { recursive: true, force: true });
      }
    });
  }
});

it("device in-app mode does not let an unactivated install check, download, or install", async () => {
  const fixture = await registerFakeUpdaterIpc({
    version: "1.2.3",
    readManagedUpdatePolicy: async () => ({ managed: false, mode: "in_app", source: "fixture" }),
    assertActivation() { throw new Error("activation required"); },
  });
  try {
    for (const action of ["check", "download", "installAndRestart"]) {
      const result = await fixture.handlers.get(`openwork:updater:${action}`)();
      assert.equal(action === "check" ? result.available : result.ok, false);
      assert.equal(result.reason, "activation required");
      assert.equal(result.telemetry.failure_reason, "policy_blocked");
    }
  } finally {
    await rm(fixture.tempDir, { recursive: true, force: true });
  }
});
