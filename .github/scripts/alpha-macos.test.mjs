import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { shouldPublishAlpha } from "../../scripts/release/check-alpha-version.mjs";
import { stringifyManifest } from "../../scripts/release/publish-electron-assets.mjs";

const workflow = readFileSync(new URL("../workflows/alpha-macos-aarch64.yml", import.meta.url), "utf8");
const macPublish = workflow.split("\n  publish-alpha-macos-aarch64:\n")[1]?.split("\n  publish-alpha-windows-x64:\n")[0];
const macBuild = workflow.split("\n  build-alpha-macos-aarch64:\n")[1]?.split("\n  publish-alpha-macos-aarch64:\n")[0];

test("macOS defaults to six-core Blacksmith with a bounded GitHub comparison runner", () => {
  const input = workflow.split("      macos_runner:\n")[1]?.split(/\n      \w+:\n/)[0];
  assert.ok(input, "A manual build must be able to compare both runners on the same ref");
  assert.match(input, /type: choice/);
  assert.match(input, /default: blacksmith-6vcpu-macos-26/);
  assert.deepEqual([...input.matchAll(/^          - (.+)$/gm)].map(match => match[1]), ["blacksmith-6vcpu-macos-26", "macos-26"]);
  // Map the input to known labels; an API dispatch must not route signing
  // credentials to an arbitrary runner label.
  assert.ok(macBuild.includes("runs-on: ${{ github.event_name == 'workflow_dispatch' && inputs.macos_runner == 'macos-26' && 'macos-26' || 'blacksmith-6vcpu-macos-26' }}"));
  assert.match(macPublish, /inputs.publish == true/);
  assert.match(workflow, /description: "Publish the packaged build[^\n]*\n        required: false\n        type: boolean\n        default: false/);
});

test("macOS build and publication have no Windows dependency or shared publication lock", () => {
  const jobs = new Map([...workflow.matchAll(/^  ([a-z][a-z0-9-]*):\n([\s\S]*?)(?=^  [a-z][a-z0-9-]*:\n|$(?![\s\S]))/gm)].map(match => [match[1], match[2]]));
  function dependencies(name, visited = new Set()) {
    assert.ok(jobs.has(name), `Unknown dependency: ${name}`);
    if (visited.has(name)) return visited;
    visited.add(name);
    const needs = jobs.get(name).match(/^    needs: (.+)$/m)?.[1] ?? "";
    for (const dependency of needs.replace(/[\[\]]/g, "").split(",").map(value => value.trim()).filter(Boolean)) {
      dependencies(dependency, visited);
    }
    return visited;
  }
  for (const name of ["build-alpha-macos-aarch64", "publish-alpha-macos-aarch64"]) {
    assert.ok([...dependencies(name)].every(dependency => !dependency.includes("windows")), name);
  }
  assert.doesNotMatch(workflow.split("\njobs:\n")[0], /^concurrency:/m);
  assert.doesNotMatch(macBuild, /^    concurrency:/m);
  assert.match(macPublish, /group: alpha-macos-/);
  assert.match(jobs.get("publish-alpha-windows-x64"), /group: alpha-windows-/);
});

test("Mac helper cache is exact to native inputs, architecture and toolchain", () => {
  const cache = macBuild.split("      - name: Cache native macOS helpers\n")[1]?.split("\n      - name:")[0];
  assert.ok(cache, "Missing native helper cache");
  assert.match(cache, /continue-on-error: true/);
  assert.match(cache, /\$\{\{ runner\.arch \}\}/);
  assert.match(cache, /\$\{\{ steps\.native-toolchain\.outputs\.fingerprint \}\}/);
  assert.doesNotMatch(cache, /restore-keys:/);
  for (const input of [
    "packages/computer-use/native/Package.swift", "packages/computer-use/native/Package.resolved",
    "packages/computer-use/native/Sources/**", "apps/desktop/native/dictation/*.swift",
    "apps/desktop/scripts/prepare-computer-use-helper.mjs", "apps/desktop/scripts/prepare-dictation-helper.mjs",
    "apps/desktop/resources/icons/computer-use.icns",
  ]) assert.ok(cache.includes(`'${input}'`), input);
  for (const output of ["OpenWork Computer Use.app", "openwork-dictation", "openwork-dictation.sha256"]) {
    assert.ok(cache.includes(`apps/desktop/resources/helpers/${output}`), output);
  }
  assert.match(macBuild, /xcrun swift --version/);
  assert.match(macBuild, /xcrun --sdk macosx --show-sdk-version/);
  assert.match(macBuild, /xcodebuild -version/);
  assert.match(macBuild, /OPENWORK_REUSE_NATIVE_HELPERS: "true"/);
});

function stepScript(name, job = macPublish) {
  const step = job.split(`      - name: ${name}\n`)[1]?.split("\n      - name:")[0];
  const script = step?.split("        run: |\n")[1];
  assert.ok(script, `Missing shell script for ${name}`);
  return script.split("\n").map(line => line.startsWith("          ") ? line.slice(10) : line).join("\n");
}

const publish = stepScript("Publish alpha build to rolling release");
const version = "0.20.1-alpha.123";
const assets = [`openwork-mac-arm64-${version}.dmg`, `openwork-mac-arm64-${version}.zip`, `openwork-mac-arm64-${version}.dmg.blockmap`, `openwork-mac-arm64-${version}.zip.blockmap`];

function fixture(body) {
  const directory = mkdtempSync(join(tmpdir(), "alpha-macos-"));
  const receipt = join(directory, "receipt.jsonl");
  const dist = join(directory, "apps/desktop/dist-electron");
  mkdirSync(dist, { recursive: true });
  mkdirSync(join(directory, "scripts/release"), { recursive: true });
  writeFileSync(join(directory, "scripts/release/check-alpha-version.mjs"), readFileSync(new URL("../../scripts/release/check-alpha-version.mjs", import.meta.url)));
  const verifier = "scripts/release/verify-macos-dmg-manifest.mjs";
  symlinkSync(fileURLToPath(new URL(`../../${verifier}`, import.meta.url)), join(directory, verifier));
  const bytes = Buffer.from("fixture");
  for (const name of assets) writeFileSync(join(dist, name), bytes);
  const sha512 = createHash("sha512").update(bytes).digest("base64");
  const files = assets.filter(name => !name.endsWith(".blockmap")).map(url => ({ url, size: bytes.length, sha512 }));
  writeFileSync(join(dist, "latest-mac.yml"), stringifyManifest({ version, files }));
  writeFileSync(join(directory, "gh"), `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.RECEIPT, JSON.stringify(args) + '\\n');
if (args[1] === 'view') { console.log(process.env.ASSET_NAMES || ''); process.exit(Number(process.env.VIEW_EXIT || 0)); }
if (args[1] === 'upload' && !args.some(arg => arg.endsWith('/latest-mac.yml'))) process.exit(Number(process.env.UPLOAD_EXIT || 0));
`, { mode: 0o755 });
  const env = {
    ...process.env,
    PATH: `${directory}:${process.env.PATH}`,
    RECEIPT: receipt,
    CHANNEL_TAG: "alpha-macos-latest",
    GITHUB_REPOSITORY: "example/repo",
    GITHUB_SHA: "abcdef0",
    GITHUB_OUTPUT: join(directory, "github-output"),
    ALPHA_COMMIT: "abcdef0",
    ALPHA_BUILD_STARTED_AT: "2026-11-03T12:00:00Z",
    ALPHA_VERSION: version,
    ALPHA_RELEASE_NAME: "OpenWork Alpha (macOS arm64)",
  };
  const run = (overrides = {}) => spawnSync("bash", ["-c", publish], { cwd: directory, encoding: "utf8", env: { ...env, ...overrides } });
  const calls = () => {
    try {
      return readFileSync(receipt, "utf8").trim().split("\n").map(line => JSON.parse(line));
    } catch (error) {
      if (error.code === "ENOENT") return [];
      throw error;
    }
  };
  try {
    body({ directory, dist, run, calls });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test("native toolchain changes invalidate the cache and failed detection stops the build", () => {
  fixture(({ directory }) => {
    writeFileSync(join(directory, "xcrun"), '#!/bin/bash\n[ "${TOOLCHAIN_FAIL:-0}" = 0 ] || exit 41\nif [ "$1" = swift ]; then echo "$SWIFT_VERSION"; else echo "$SDK_VERSION"; fi\n', { mode: 0o755 });
    writeFileSync(join(directory, "xcodebuild"), '#!/bin/bash\necho "$XCODE_VERSION"\n', { mode: 0o755 });
    const output = join(directory, "toolchain-output");
    const fingerprint = (overrides = {}) => {
      writeFileSync(output, "");
      const result = spawnSync("bash", ["-c", stepScript("Identify native macOS toolchain", macBuild)], {
        encoding: "utf8", env: {
          ...process.env, PATH: `${directory}:${process.env.PATH}`, GITHUB_OUTPUT: output,
          SWIFT_VERSION: "Swift 6.3", SDK_VERSION: "26.5", XCODE_VERSION: "Xcode 26.5 build A", ...overrides,
        },
      });
      return { status: result.status, value: readFileSync(output, "utf8") };
    };
    const initial = fingerprint();
    assert.equal(initial.status, 0);
    assert.match(initial.value, /^fingerprint=[a-f0-9]{64}\n$/);
    assert.deepEqual(fingerprint(), initial);
    for (const name of ["SWIFT_VERSION", "SDK_VERSION", "XCODE_VERSION"]) {
      const changed = fingerprint({ [name]: "updated" });
      assert.equal(changed.status, 0);
      assert.notEqual(changed.value, initial.value, name);
    }
    assert.deepEqual(fingerprint({ TOOLCHAIN_FAIL: "1" }), { status: 41, value: "" });
  });
});

test("total packaging timing preserves success and failure exit codes", () => {
  fixture(({ directory }) => {
    writeFileSync(join(directory, "pnpm"), '#!/bin/bash\nexit "$PACKAGE_EXIT"\n', { mode: 0o755 });
    const stamps = join(directory, "stamps");
    writeFileSync(join(directory, "node"), `#!/bin/bash\necho "$*" >> "${stamps}"\n`, { mode: 0o755 });
    const summary = join(directory, "summary");
    for (const status of [0, 37]) {
      rmSync(stamps, { force: true });
      const result = spawnSync("bash", ["-c", stepScript("Package Electron alpha (macOS, signed + notarized)", macBuild)], {
        encoding: "utf8", env: {
          ...process.env, PATH: `${directory}:${process.env.PATH}`, GITHUB_STEP_SUMMARY: summary, PACKAGE_EXIT: String(status),
        },
      });
      assert.equal(result.status, status, result.stderr);
      const stamped = existsSync(stamps) ? readFileSync(stamps, "utf8") : "";
      if (status === 0) assert.match(stamped, /--stamp-macos-manifests apps\/desktop\/dist-electron/);
      else assert.equal(stamped, "");
      assert.match(result.stdout, new RegExp(`total_seconds=\\d+ exit_code=${status}`));
      assert.ok(readFileSync(summary, "utf8").includes(`(exit ${status})`));
    }
  });
});

test("publishes labeled assets before the rolling manifest and authorizes pruning", () => {
  fixture(({ run, calls, directory }) => {
    const result = run({ ASSET_NAMES: "openwork-mac-arm64-0.20.1-alpha.122.zip" });
    assert.equal(result.status, 0, result.stderr);
    const commands = calls();
    assert.deepEqual(commands.map(args => args.slice(0, 2)), [["release", "view"], ["release", "upload"], ["release", "upload"]]);
    for (const name of assets) {
      assert.ok(commands[1].some(arg => arg.includes(`${name}#${name} (commit abcdef0; build started`)), name);
    }
    assert.ok(commands[2].includes("apps/desktop/dist-electron/latest-mac.yml"));
    assert.ok(commands.slice(1).every(args => args.includes("--clobber")));
    assert.match(readFileSync(join(directory, "github-output"), "utf8"), /published=true/);
  });
});

test("creates the rolling prerelease when it does not exist", () => {
  fixture(({ run, calls }) => {
    assert.equal(run({ VIEW_EXIT: "1" }).status, 0);
    const create = calls().find(args => args[1] === "create");
    assert.ok(create?.includes("--prerelease"));
  });
});

test("a build that finishes after a newer one never moves the feed back", () => {
  fixture(({ run, calls, directory }) => {
    const result = run({ ASSET_NAMES: "openwork-mac-arm64-0.20.1-alpha.124.zip" });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(calls().map(args => args.slice(0, 2)), [["release", "view"]]);
    assert.throws(() => readFileSync(join(directory, "github-output")), { code: "ENOENT" });
  });
});

test("failed asset upload never advances the manifest", () => {
  fixture(({ run, calls }) => {
    assert.equal(run({ UPLOAD_EXIT: "7" }).status, 7);
    assert.ok(calls().every(args => !args.includes("apps/desktop/dist-electron/latest-mac.yml")));
  });
});

test("a DMG that does not match the manifest aborts before any GitHub calls", () => {
  fixture(({ run, calls, dist }) => {
    writeFileSync(join(dist, `openwork-mac-arm64-${version}.dmg`), "changed");
    const result = run();
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /DMG SHA512 mismatch/);
    assert.deepEqual(calls(), []);
  });
});

test("only alpha macOS tags are accepted, and a missing manifest fails before GitHub writes", () => {
  fixture(({ run, calls, dist }) => {
    for (const tag of ["v0.20.0", "alpha-windows-latest", ""]) assert.notEqual(run({ CHANNEL_TAG: tag }).status, 0);
    rmSync(join(dist, "latest-mac.yml"));
    assert.notEqual(run().status, 0);
    assert.deepEqual(calls(), []);
  });
});

test("the signed build hands its assets and version to the publish job", () => {
  assert.match(macBuild, /artifact_version: \$\{\{ steps\.alpha-version\.outputs\.artifact_version \}\}/);
  assert.match(macBuild, /echo "artifact_version=\$\{base\}-alpha\.\$\{run\}"$/m);
  assert.match(macBuild, /name: openwork-alpha-macos-arm64/);
  assert.match(macBuild, /latest-mac\.yml/);
  assert.match(macBuild, /if-no-files-found: error/);
  assert.match(macPublish, /name: openwork-alpha-macos-arm64\n          path: apps\/desktop\/dist-electron/);
  assert.match(macPublish, /ALPHA_VERSION: \$\{\{ needs\.build-alpha-macos-aarch64\.outputs\.artifact_version \}\}/);
  assert.match(macPublish, /if: steps\.publish-macos\.outputs\.published == 'true'/);
  assert.match(macPublish, /--keep 100 --protect-run "\$GITHUB_RUN_NUMBER"/);
});

test("macOS republishes its own run but never an older one", () => {
  const zip = value => `openwork-mac-arm64-${value}.zip`;
  assert.equal(shouldPublishAlpha("mac", "0.20.1-alpha.10", [zip("0.20.1-alpha.10")]), true);
  assert.equal(shouldPublishAlpha("mac", "0.20.1-alpha.10", [zip("0.20.1-alpha.9"), "latest-mac.yml"]), true);
  assert.equal(shouldPublishAlpha("mac", "0.20.1-alpha.9", [zip("0.20.1-alpha.10")]), false);
  assert.equal(shouldPublishAlpha("mac", "0.20.2-alpha.1", [zip("0.20.1-alpha.1000")]), true);
  assert.equal(shouldPublishAlpha("mac", "0.20.1-alpha.10", ["openwork-win-x64-0.20.1-alpha.11.1.exe"]), true);
  assert.throws(() => shouldPublishAlpha("linux", "0.20.1-alpha.10", []), /Unknown alpha platform/);
});
