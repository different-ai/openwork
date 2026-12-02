import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { macosMinOsUpdaterGateWorld } from "../worlds/macos-min-os-updater-gate.ts";

// Proves the Electron 43 bridge's macOS minimum-OS gate end to end across the
// real manifest stamping script, real electron-updater@6.8.3 checkIfUpdateSupported
// (with js-yaml parsing), and the Electron main-process updater IPC handlers.
// Headless and deterministic: does not launch a GUI app or require a physical macOS 12 host.
const test = spec.world(macosMinOsUpdaterGateWorld, {
  timeout: 60_000,
  resources: { surfaces: [], services: [] },
});

test("macOS 12 skips macOS 13+ releases while macOS 13+ and ungated releases update normally", async ({ world, step, evidence }) => {
  await step("stamped macOS 13+ manifest is rejected on Darwin 21 and accepted on Darwin 22+ by real electron-updater", async () => {
    const manifest = await world.verifyStampedManifest("0.19.0", "13.0");
    const policyBlocksMissing = world.policyRejectsMissingMinimumOnElectron45();
    evidence.recordAssertionEvidence(
      "Stamped latest-mac.yml carries Darwin 22.0.0 and macOS 13.0, and real electron-updater blocks 21.6.0 while allowing 22.1.0 and 25.0.0",
      JSON.stringify({ manifest, policyBlocksMissing }),
      manifest.minimumSystemVersion === "22.0.0"
        && manifest.minimumMacOSVersion === "13.0"
        && !manifest.darwin21Supported
        && manifest.darwin22Supported
        && manifest.darwin25Supported
        && policyBlocksMissing,
    );
    expect(manifest.minimumSystemVersion).toBe("22.0.0");
    expect(manifest.minimumMacOSVersion).toBe("13.0");
    expect(manifest.darwin21Supported).toBe(false);
    expect(manifest.darwin22Supported).toBe(true);
    expect(manifest.darwin25Supported).toBe(true);
    expect(policyBlocksMissing).toBe(true);
  });

  await step("bridge updater skips check, download, stage, and install on macOS 12 for a 13.0-min release", async () => {
    const result = await world.runBridgeUpdater({
      version: "0.19.0",
      configuredMacMinOs: "13.0",
      systemVersion: "12.7.6",
      osRelease: "21.6.0",
    });
    evidence.recordAssertionEvidence(
      "macOS 12.7.6 (Darwin 21.6.0) never downloads, stages, or installs a 13.0-min release",
      JSON.stringify(result),
      !result.checkAvailable && result.unsupportedOs && !result.downloadOk && !result.installOk && result.calls.length === 0 && !result.autoInstallOnAppQuit,
    );
    expect(result.checkAvailable).toBe(false);
    expect(result.unsupportedOs).toBe(true);
    expect(result.downloadOk).toBe(false);
    expect(result.installOk).toBe(false);
    expect(result.calls).toEqual([]);
    expect(result.autoInstallOnAppQuit).toBe(false);
  });

  await step("bridge updater updates macOS 13+ onto a 13.0-min release and macOS 12 onto an ungated release", async () => {
    const mac13 = await world.runBridgeUpdater({
      version: "0.19.0",
      configuredMacMinOs: "13.0",
      systemVersion: "13.0",
      osRelease: "22.0.0",
    });
    const mac12Ungated = await world.runBridgeUpdater({
      version: "0.18.75",
      configuredMacMinOs: null,
      systemVersion: "12.7.6",
      osRelease: "21.6.0",
    });
    evidence.recordAssertionEvidence(
      "macOS 13+ installs 13.0-min builds and macOS 12 installs builds with no minimum OS",
      JSON.stringify({ mac13, mac12Ungated }),
      mac13.checkAvailable && mac13.downloadOk && mac13.installOk
        && mac12Ungated.checkAvailable && mac12Ungated.downloadOk && mac12Ungated.installOk,
    );
    expect(mac13.checkAvailable).toBe(true);
    expect(mac13.downloadOk).toBe(true);
    expect(mac13.installOk).toBe(true);
    expect(mac13.calls).toEqual(["download", "nativeCheck", "quitAndInstall"]);
    expect(mac12Ungated.checkAvailable).toBe(true);
    expect(mac12Ungated.downloadOk).toBe(true);
    expect(mac12Ungated.installOk).toBe(true);
    expect(mac12Ungated.calls).toEqual(["download", "nativeCheck", "quitAndInstall"]);
  });
});
