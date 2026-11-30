import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  macOSVersionToDarwinMinimum,
  mergeManifests,
  parseManifest,
  readConfiguredMacMinimumSystemVersion,
  stampMacMinimumOsInFile,
  stringifyManifest,
} from "./publish-electron-assets.mjs";

describe("publish-electron-assets macOS minimum OS manifest support", () => {
  it("maps macOS product versions to Darwin kernel minimums", () => {
    assert.equal(macOSVersionToDarwinMinimum("12.0"), "21.0.0");
    assert.equal(macOSVersionToDarwinMinimum("13.0"), "22.0.0");
    assert.equal(macOSVersionToDarwinMinimum("14.0"), "23.0.0");
    assert.equal(macOSVersionToDarwinMinimum("26.0"), "25.0.0");
    assert.equal(macOSVersionToDarwinMinimum("invalid"), null);
  });

  it("reads mac.minimumSystemVersion from an electron-builder base config", () => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), "openwork-builder-cfg-"));
    try {
      const cfgWithMin = path.join(tempDir, "with-min.yml");
      writeFileSync(cfgWithMin, [
        "mac:",
        "  icon: resources/icons/icon.icns",
        "  minimumSystemVersion: '13.0'",
        "linux:",
        "  icon: resources/icons/linux",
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

  it("keeps the current Electron 43 base config without a 13.0 macOS minimum", () => {
    assert.equal(readConfiguredMacMinimumSystemVersion(), null);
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
        "releaseDate: '2026-12-01T00:00:00.000Z'",
        "",
      ].join("\n"));

      assert.equal(stampMacMinimumOsInFile(manifestPath, "13.0"), true);
      const updated = readFileSync(manifestPath, "utf8");
      assert.match(updated, /^path: openwork-mac-arm64-0\.19\.0-alpha\.1\.zip$/m);
      assert.match(updated, /^sha512: ddd$/m);
      assert.match(updated, /^minimumSystemVersion: 22\.0\.0$/m);
      assert.match(updated, /^minimumMacOSVersion: '13\.0'$/m);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
