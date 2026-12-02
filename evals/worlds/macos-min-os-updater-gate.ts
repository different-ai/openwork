import { EventEmitter } from "node:events";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Seed } from "@openwork/env";

const repoRoot = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const desktopRoot = join(repoRoot, "apps/desktop");
const require = createRequire(import.meta.url);

export interface StampedManifestCheck {
  minimumSystemVersion: string | undefined;
  minimumMacOSVersion: string | undefined;
  darwin21Supported: boolean;
  darwin22Supported: boolean;
  darwin25Supported: boolean;
}

export interface UpdaterRunResult {
  checkAvailable: boolean;
  unsupportedOs: boolean;
  downloadOk: boolean;
  installOk: boolean;
  calls: string[];
  autoInstallOnAppQuit: boolean;
}

interface PublishAssetsModule {
  assertMacMinimumOsPolicy: (input: {
    electronMajor: number | null;
    configuredMacMinOs: string | null;
  }) => { configuredMacMinOs: string | null; darwinMinimum: string | null };
  mergeManifests: (
    name: string,
    paths: string[],
    options?: { configuredMacMinOs?: string | null },
  ) => Record<string, unknown>;
  stringifyManifest: (manifest: Record<string, unknown>) => string;
}

interface UpdaterIpcModule {
  registerUpdaterIpc: (options: Record<string, unknown>) => unknown;
}

export async function macosMinOsUpdaterGateWorld(seed: Seed) {
  const work = seed.tmpPath("macos-min-os-updater-gate");
  await mkdir(work, { recursive: true });

  const publishModule = (await import(
    pathToFileURL(join(repoRoot, "scripts/release/publish-electron-assets.mjs")).href
  )) as PublishAssetsModule;
  const updaterPkg = require.resolve("electron-updater/package.json", { paths: [desktopRoot] });
  const { AppUpdater } = require(updaterPkg.replace("package.json", "out/AppUpdater.js")) as {
    AppUpdater: { prototype: { checkIfUpdateSupported: (info: Record<string, unknown>) => boolean } };
  };
  const jsYaml = require(require.resolve("js-yaml", { paths: [updaterPkg] })) as {
    load: (raw: string) => Record<string, unknown>;
  };

  function runRealElectronUpdaterSupportCheck(
    parsedInfo: Record<string, unknown>,
    darwinRelease: string,
  ): boolean {
    const fakeUpdater = { _logger: { info: () => {}, warn: () => {} } };
    const originalRelease = os.release;
    try {
      os.release = () => darwinRelease;
      return AppUpdater.prototype.checkIfUpdateSupported.call(fakeUpdater, parsedInfo);
    } finally {
      os.release = originalRelease;
    }
  }

  async function buildStampedManifest(version: string, configuredMacMinOs: string | null): Promise<Record<string, unknown>> {
    const dir = join(work, `manifest-${version}-${configuredMacMinOs ?? "none"}`);
    await mkdir(dir, { recursive: true });
    const armPath = join(dir, "arm64-latest-mac.yml");
    const x64Path = join(dir, "x64-latest-mac.yml");
    await writeFile(armPath, [
      `version: ${version}`,
      "files:",
      `  - url: openwork-mac-arm64-${version}.zip`,
      "    sha512: aaa",
      "    size: 100",
      "releaseDate: '2026-12-01T00:00:00.000Z'",
      "",
    ].join("\n"));
    await writeFile(x64Path, [
      `version: ${version}`,
      "files:",
      `  - url: openwork-mac-x64-${version}.zip`,
      "    sha512: bbb",
      "    size: 200",
      "releaseDate: '2026-12-01T00:00:05.000Z'",
      "",
    ].join("\n"));
    const merged = publishModule.mergeManifests("latest-mac.yml", [armPath, x64Path], { configuredMacMinOs });
    return jsYaml.load(publishModule.stringifyManifest(merged));
  }

  async function verifyStampedManifest(version: string, configuredMacMinOs: string): Promise<StampedManifestCheck> {
    const parsed = await buildStampedManifest(version, configuredMacMinOs);
    return {
      minimumSystemVersion: typeof parsed.minimumSystemVersion === "string" ? parsed.minimumSystemVersion : undefined,
      minimumMacOSVersion: typeof parsed.minimumMacOSVersion === "string" ? parsed.minimumMacOSVersion : undefined,
      darwin21Supported: runRealElectronUpdaterSupportCheck(parsed, "21.6.0"),
      darwin22Supported: runRealElectronUpdaterSupportCheck(parsed, "22.1.0"),
      darwin25Supported: runRealElectronUpdaterSupportCheck(parsed, "25.0.0"),
    };
  }

  function policyRejectsMissingMinimumOnElectron45(): boolean {
    try {
      publishModule.assertMacMinimumOsPolicy({ electronMajor: 45, configuredMacMinOs: null });
      return false;
    } catch {
      return true;
    }
  }

  let runCounter = 0;

  async function runBridgeUpdater(input: {
    version: string;
    configuredMacMinOs: string | null;
    systemVersion: string;
    osRelease: string;
  }): Promise<UpdaterRunResult> {
    runCounter += 1;
    const parsedInfo = await buildStampedManifest(input.version, input.configuredMacMinOs);
    const isUpdateAvailable = runRealElectronUpdaterSupportCheck(parsedInfo, input.osRelease);
    const profileDir = join(work, `profile-${runCounter}`);
    await mkdir(profileDir, { recursive: true });
    const handlers = new Map<string, (...args: unknown[]) => Promise<Record<string, unknown>>>();
    const calls: string[] = [];
    let nativeFeed = "";
    const nativeUpdater = Object.assign(new EventEmitter(), {
      getFeedURL: () => nativeFeed,
      checkForUpdates: () => {
        calls.push("nativeCheck");
        nativeUpdater.emit("update-downloaded", {}, "", "", new Date(), `${nativeFeed}/update.zip`);
      },
    });
    const fakeUpdater = {
      autoDownload: true,
      autoInstallOnAppQuit: false,
      disableDifferentialDownload: false,
      allowPrerelease: false,
      allowDowngrade: false,
      nativeUpdater,
      on: () => {},
      setFeedURL: () => {},
      checkForUpdates: async () => ({ isUpdateAvailable, updateInfo: parsedInfo }),
      downloadUpdate: async () => {
        calls.push("download");
        nativeFeed = "http://127.0.0.1:10001";
      },
      quitAndInstall: () => {
        calls.push("quitAndInstall");
      },
    };
    const updaterUrl = `${pathToFileURL(join(desktopRoot, "electron/updater.mjs")).href}?proof=${runCounter}`;
    const updaterMod = (await import(updaterUrl)) as UpdaterIpcModule;
    updaterMod.registerUpdaterIpc({
      app: {
        isPackaged: true,
        getVersion: () => "0.18.74",
        getPath: (key: string) => join(profileDir, key),
      },
      ipcMain: {
        handle: (name: string, fn: (...args: unknown[]) => Promise<Record<string, unknown>>) => {
          handlers.set(name, fn);
        },
      },
      getMainWindow: () => null,
      loadAutoUpdater: async () => ({ autoUpdater: fakeUpdater }),
      platform: "darwin",
      arch: "x64",
      systemVersion: input.systemVersion,
      osRelease: input.osRelease,
      writeDefaults: async () => {},
    });

    const check = handlers.get("openwork:updater:check");
    const download = handlers.get("openwork:updater:download");
    const install = handlers.get("openwork:updater:installAndRestart");
    if (!check || !download || !install) throw new Error("Updater IPC handlers did not register");

    const checked = await check(null, "stable");
    const downloaded = await download();
    const installed = await install();
    return {
      checkAvailable: checked.available === true,
      unsupportedOs: checked.unsupportedOs === true,
      downloadOk: downloaded.ok === true,
      installOk: installed.ok === true,
      calls,
      autoInstallOnAppQuit: fakeUpdater.autoInstallOnAppQuit,
    };
  }

  return {
    verifyStampedManifest,
    policyRejectsMissingMinimumOnElectron45,
    runBridgeUpdater,
    [Symbol.asyncDispose]: async () => {
      await rm(work, { recursive: true, force: true });
    },
  };
}
