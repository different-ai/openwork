import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  assertMacMinimumOsPolicy,
  assertValidMacDarwinMinimum,
  isExecutedAsMain,
  macOSVersionToDarwinMinimum,
  mergeManifests,
  parseManifest,
  readConfiguredElectronMajor,
  readConfiguredMacMinimumSystemVersion,
  stampMacMinimumOsInFile,
  stringifyManifest,
  validateManifest,
} from "./publish-electron-assets.mjs";

const require = createRequire(import.meta.url);
const desktopRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../apps/desktop");

describe("publish-electron-assets macOS minimum OS manifest support", () => {
  it("maps macOS product versions to Darwin kernel minimums", () => {
    assert.equal(macOSVersionToDarwinMinimum("12.0"), "21.0.0");
    assert.equal(macOSVersionToDarwinMinimum("13.0"), "22.0.0");
    assert.equal(macOSVersionToDarwinMinimum("14.0"), "23.0.0");
    assert.equal(macOSVersionToDarwinMinimum("26.0"), "25.0.0");
    assert.equal(macOSVersionToDarwinMinimum("invalid"), null);
  });

  it("reads mac.minimumSystemVersion with arbitrary indentation and inline comments", () => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), "openwork-builder-cfg-"));
    try {
      const cfgWithMin = path.join(tempDir, "with-min.yml");
      writeFileSync(cfgWithMin, [
        "mac:",
        "    icon: resources/icons/icon.icns",
        "    minimumSystemVersion: '13.0' # Ventura+",
        "linux:",
        "    icon: resources/icons/linux",
        "",
      ].join("\n"));
      assert.equal(readConfiguredMacMinimumSystemVersion(cfgWithMin), "13.0");

      const cfgWithoutMin = path.join(tempDir, "without-min.yml");
      writeFileSync(cfgWithoutMin, [
        "mac:",
        "  icon: resources/icons/icon.icns",
        "linux:",
        "  icon: resources/icons/linux",
        "",
      ].join("\n"));
      assert.equal(readConfiguredMacMinimumSystemVersion(cfgWithoutMin), null);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("enforces mac.minimumSystemVersion >= 13.0 for Electron >= 44 and validates the current repo config", () => {
    assert.deepEqual(
      assertMacMinimumOsPolicy({ electronMajor: 43, configuredMacMinOs: null }),
      { configuredMacMinOs: null, darwinMinimum: null },
    );
    assert.deepEqual(
      assertMacMinimumOsPolicy({ electronMajor: 45, configuredMacMinOs: "13.0" }),
      { configuredMacMinOs: "13.0", darwinMinimum: "22.0.0" },
    );
    assert.throws(
      () => assertMacMinimumOsPolicy({ electronMajor: 44, configuredMacMinOs: null }),
      /requires mac\.minimumSystemVersion/,
    );
    assert.throws(
      () => assertMacMinimumOsPolicy({ electronMajor: 45, configuredMacMinOs: "12.0" }),
      /requires mac\.minimumSystemVersion >= 13\.0/,
    );

    const electronMajor = readConfiguredElectronMajor();
    const configuredMacMinOs = readConfiguredMacMinimumSystemVersion();
    assert.equal(typeof electronMajor, "number");
    assert.doesNotThrow(() => assertMacMinimumOsPolicy({ electronMajor, configuredMacMinOs }));
  });

  it("resolves symlinked entrypoints cleanly in isExecutedAsMain", () => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), "openwork-publish-symlink-"));
    try {
      const target = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "publish-electron-assets.mjs");
      const link = path.join(tempDir, "publish-link.mjs");
      symlinkSync(target, link);
      assert.equal(isExecutedAsMain(link, import.meta.url.replace(/\.test\.mjs$/, ".mjs")), true);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("preserves and stamps minimumSystemVersion and minimumMacOSVersion on macOS manifests", () => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), "openwork-manifest-merge-"));
    try {
      const armPath = path.join(tempDir, "arm64-latest-mac.yml");
      const x64Path = path.join(tempDir, "x64-latest-mac.yml");
      writeFileSync(armPath, [
        "version: 0.19.0",
        "files:",
        "  - url: openwork-mac-arm64-0.19.0.zip",
        "    sha512: aaa",
        "    size: 100",
        "releaseDate: '2026-12-01T00:00:00.000Z'",
        "",
      ].join("\n"));
      writeFileSync(x64Path, [
        "version: 0.19.0",
        "files:",
        "  - url: openwork-mac-x64-0.19.0.zip",
        "    sha512: bbb",
        "    size: 200",
        "releaseDate: '2026-12-01T00:00:05.000Z'",
        "",
      ].join("\n"));

      const merged = mergeManifests("latest-mac.yml", [armPath, x64Path], { configuredMacMinOs: "13.0" });
      assert.equal(merged.minimumSystemVersion, "22.0.0");
      assert.equal(merged.minimumMacOSVersion, "13.0");
      assert.doesNotThrow(() =>
        validateManifest("latest-mac.yml", merged, { configuredMacMinOs: "13.0", electronMajor: 45 }),
      );

      const serialized = stringifyManifest(merged);
      assert.match(serialized, /^minimumSystemVersion: 22\.0\.0$/m);
      assert.match(serialized, /^minimumMacOSVersion: '13\.0'$/m);

      const roundTripPath = path.join(tempDir, "merged.yml");
      writeFileSync(roundTripPath, serialized);
      const reparsed = parseManifest(roundTripPath);
      assert.equal(reparsed.minimumSystemVersion, "22.0.0");
      assert.equal(reparsed.minimumMacOSVersion, "13.0");

      const withoutMin = mergeManifests("latest-mac.yml", [armPath, x64Path]);
      assert.equal(withoutMin.minimumSystemVersion, undefined);
      assert.equal(withoutMin.minimumMacOSVersion, undefined);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("rejects non-Darwin or disagreeing minimumSystemVersion in both merge and alpha stamp paths", () => {
    assert.throws(() => assertValidMacDarwinMinimum("latest-mac.yml", "13.0"), /invalid minimumSystemVersion/);
    assert.throws(() => assertValidMacDarwinMinimum("latest-mac.yml", "13.0.0"), /non-Darwin/);

    const tempDir = mkdtempSync(path.join(os.tmpdir(), "openwork-bad-min-"));
    try {
      const badSemverPath = path.join(tempDir, "bad-latest-mac.yml");
      writeFileSync(badSemverPath, [
        "version: 0.19.0",
        "files:",
        "  - url: openwork-mac-arm64-0.19.0.zip",
        "minimumSystemVersion: '13.0'",
        "",
      ].join("\n"));
      assert.throws(
        () => mergeManifests("latest-mac.yml", [badSemverPath], { configuredMacMinOs: "13.0" }),
        /invalid minimumSystemVersion/,
      );
      assert.throws(
        () => stampMacMinimumOsInFile(badSemverPath, "13.0"),
        /invalid minimumSystemVersion/,
      );

      const disagreePath = path.join(tempDir, "disagree-latest-mac.yml");
      writeFileSync(disagreePath, [
        "version: 0.19.0",
        "files:",
        "  - url: openwork-mac-arm64-0.19.0.zip",
        "minimumSystemVersion: 23.0.0",
        "",
      ].join("\n"));
      assert.throws(
        () => mergeManifests("latest-mac.yml", [disagreePath], { configuredMacMinOs: "13.0" }),
        /disagrees with expected Darwin floor/,
      );
      assert.throws(
        () => stampMacMinimumOsInFile(disagreePath, "13.0"),
        /disagrees with expected Darwin floor/,
      );
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("does not apply macOS minimums to Windows or Linux manifests", () => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), "openwork-win-manifest-"));
    try {
      const winPath = path.join(tempDir, "latest.yml");
      writeFileSync(winPath, [
        "version: 0.19.0",
        "files:",
        "  - url: openwork-win-x64-0.19.0.exe",
        "    sha512: ccc",
        "    size: 300",
        "",
      ].join("\n"));
      const merged = mergeManifests("latest.yml", [winPath], { configuredMacMinOs: "13.0" });
      assert.equal(merged.minimumSystemVersion, undefined);
      assert.equal(merged.minimumMacOSVersion, undefined);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("rejects mismatched minimumSystemVersion across architectures in one feed", () => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), "openwork-mismatch-manifest-"));
    try {
      const armPath = path.join(tempDir, "arm.yml");
      const x64Path = path.join(tempDir, "x64.yml");
      writeFileSync(armPath, "version: 0.19.0\nfiles:\n  - url: a.zip\nminimumSystemVersion: 22.0.0\n");
      writeFileSync(x64Path, "version: 0.19.0\nfiles:\n  - url: b.zip\n");
      assert.throws(() => mergeManifests("latest-mac.yml", [armPath, x64Path]), /mixed minimumSystemVersion/);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("stamps macOS manifests in place for alpha builds without stripping path/sha512", () => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), "openwork-alpha-stamp-"));
    try {
      const manifestPath = path.join(tempDir, "latest-mac.yml");
      writeFileSync(manifestPath, [
        "version: 0.19.0-alpha.1",
        "files:",
        "  - url: openwork-mac-arm64-0.19.0-alpha.1.zip",
        "    sha512: ddd",
        "    size: 400",
        "path: openwork-mac-arm64-0.19.0-alpha.1.zip",
        "sha512: ddd",
        "stagingPercentage: 0",
        "releaseDate: '2026-12-01T00:00:00.000Z'",
        "",
      ].join("\n"));

      assert.equal(stampMacMinimumOsInFile(manifestPath, "13.0"), true);
      const updated = readFileSync(manifestPath, "utf8");
      assert.match(updated, /^path: openwork-mac-arm64-0\.19\.0-alpha\.1\.zip$/m);
      assert.match(updated, /^sha512: ddd$/m);
      assert.equal(parseManifest(manifestPath).stagingPercentage, 0);
      assert.match(updated, /^minimumSystemVersion: 22\.0\.0$/m);
      assert.match(updated, /^minimumMacOSVersion: '13\.0'$/m);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("blocks macOS 12 and allows macOS 13+ in real electron-updater checkIfUpdateSupported", () => {
    const updaterPkg = require.resolve("electron-updater/package.json", { paths: [desktopRoot] });
    const { AppUpdater } = require(updaterPkg.replace("package.json", "out/AppUpdater.js"));
    const jsYaml = require(require.resolve("js-yaml", { paths: [updaterPkg] }));

    const tempDir = mkdtempSync(path.join(os.tmpdir(), "openwork-real-updater-check-"));
    try {
      const manifestPath = path.join(tempDir, "latest-mac.yml");
      writeFileSync(manifestPath, [
        "version: 0.19.0",
        "files:",
        "  - url: openwork-mac-arm64-0.19.0.zip",
        "    sha512: eee",
        "    size: 500",
        "releaseDate: '2026-12-01T00:00:00.000Z'",
        "",
      ].join("\n"));
      const merged = mergeManifests("latest-mac.yml", [manifestPath], { configuredMacMinOs: "13.0" });
      const parsed = jsYaml.load(stringifyManifest(merged));
      assert.equal(typeof parsed.minimumSystemVersion, "string");
      assert.equal(typeof parsed.minimumMacOSVersion, "string");

      const fakeUpdater = { _logger: { info: () => {}, warn: () => {} } };
      const originalRelease = os.release;
      try {
        os.release = () => "21.6.0";
        assert.equal(AppUpdater.prototype.checkIfUpdateSupported.call(fakeUpdater, parsed), false);
        os.release = () => "22.0.0";
        assert.equal(AppUpdater.prototype.checkIfUpdateSupported.call(fakeUpdater, parsed), true);
        os.release = () => "22.1.0";
        assert.equal(AppUpdater.prototype.checkIfUpdateSupported.call(fakeUpdater, parsed), true);
        os.release = () => "25.0.0";
        assert.equal(AppUpdater.prototype.checkIfUpdateSupported.call(fakeUpdater, parsed), true);
      } finally {
        os.release = originalRelease;
      }
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
