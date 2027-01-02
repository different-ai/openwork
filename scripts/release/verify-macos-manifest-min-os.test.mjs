import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  assertDesktopMacMinOsConfig,
  assertMacManifestsMinimumOs,
  macOSVersionToDarwinMinimum,
} from "./verify-macos-manifest-min-os.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

describe("verify-macos-manifest-min-os", () => {
  it("maps macOS versions to Darwin kernel minimums", () => {
    assert.equal(macOSVersionToDarwinMinimum("13.0"), "22.0.0");
    assert.equal(macOSVersionToDarwinMinimum("14.0"), "23.0.0");
    assert.equal(macOSVersionToDarwinMinimum("26.0"), "25.0.0");
    assert.equal(macOSVersionToDarwinMinimum("bad"), null);
  });

  it("validates the current desktop Electron 45 config requires macOS 13.0 (Darwin 22.0.0)", () => {
    const config = assertDesktopMacMinOsConfig();
    assert.ok(config.electronMajor >= 45);
    assert.equal(config.macMinimum, "13.0");
    assert.equal(config.darwinMinimum, "22.0.0");
  });

  it("rejects Electron 44+ without mac.minimumSystemVersion >= 13.0", () => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), "openwork-min-os-cfg-"));
    try {
      const pkg = path.join(tempDir, "package.json");
      writeFileSync(pkg, JSON.stringify({ devDependencies: { electron: "^45.5.0" } }));

      const missingMin = path.join(tempDir, "missing.yml");
      writeFileSync(missingMin, "mac:\n  icon: resources/icons/icon.icns\n");
      assert.throws(
        () => assertDesktopMacMinOsConfig({ configPath: missingMin, packageJsonPath: pkg }),
        /mac\.minimumSystemVersion is not set/,
      );

      const tooOld = path.join(tempDir, "old.yml");
      writeFileSync(tooOld, "mac:\n  minimumSystemVersion: '12.0'\n");
      assert.throws(
        () => assertDesktopMacMinOsConfig({ configPath: tooOld, packageJsonPath: pkg }),
        /requires macOS 13\+/,
      );
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("rejects unstamped macOS manifests and accepts stamped manifests across all channels", () => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), "openwork-min-os-manifests-"));
    try {
      // Non-macOS manifests are ignored.
      writeFileSync(path.join(tempDir, "latest.yml"), "version: 0.19.0\nfiles:\n  - url: a.exe\n");
      writeFileSync(path.join(tempDir, "latest-mac.yml"), "version: 0.19.0\nfiles:\n  - url: a.zip\n");
      assert.throws(
        () => assertMacManifestsMinimumOs(tempDir, { expectedDarwin: "22.0.0" }),
        /latest-mac\.yml must declare minimumSystemVersion: 22\.0\.0 \(found none\)/,
      );

      for (const name of ["latest-mac.yml", "cloud-mac.yml", "enterprise-mac.yml"]) {
        writeFileSync(
          path.join(tempDir, name),
          `version: 0.19.0\nfiles:\n  - url: ${name}.zip\nminimumSystemVersion: 22.0.0\n`,
        );
      }
      const checked = assertMacManifestsMinimumOs(tempDir, {
        expectedDarwin: "22.0.0",
        requireChannels: ["latest", "cloud", "enterprise"],
      });
      assert.equal(checked.length, 3);

      assert.throws(
        () => assertMacManifestsMinimumOs(tempDir, {
          expectedDarwin: "22.0.0",
          requireChannels: ["latest", "cloud", "enterprise", "missing"],
        }),
        /Missing required macOS updater manifest: missing-mac\.yml/,
      );
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("is wired into both alpha and stable macOS release workflows before publication", () => {
    const alpha = readFileSync(path.join(REPO_ROOT, ".github/workflows/alpha-macos-aarch64.yml"), "utf8");
    const stable = readFileSync(path.join(REPO_ROOT, ".github/workflows/release-macos-aarch64.yml"), "utf8");
    assert.ok(alpha.includes("node scripts/release/verify-macos-manifest-min-os.mjs apps/desktop/dist-electron"));
    assert.ok(
      alpha.indexOf("verify-macos-manifest-min-os.mjs") < alpha.indexOf("Publish alpha build to rolling release"),
      "alpha workflow must verify macOS manifest minimumSystemVersion before uploading",
    );
    assert.ok(stable.includes("node scripts/release/verify-macos-manifest-min-os.mjs"));
    assert.ok(
      stable.indexOf("verify-macos-manifest-min-os.mjs") < stable.indexOf("Publish release after assets are ready"),
      "stable workflow must verify macOS manifests before publishing the release",
    );
  });
});
