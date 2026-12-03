import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { mergeManifests, parseManifest, stringifyManifest, validateManifest } from "./publish-electron-assets.mjs";

const version = "1.2.3";

function fixtures(t) {
  const dir = mkdtempSync(join(tmpdir(), "openwork-staging-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let index = 0;
  return {
    dir,
    write(text) {
      const path = join(dir, `${++index}.yml`);
      writeFileSync(path, text);
      return path;
    },
    manifest(url, fields = "") {
      return this.write(`version: ${version}\nfiles:\n  - url: ${url}\n    sha512: test-hash\n    size: 123\n${fields}`);
    },
  };
}

test("multi-arch merge preserves the percentage and both files in the served YAML", (t) => {
  const f = fixtures(t);
  const name = "latest-mac.yml";
  const arm = "openwork-mac-arm64-1.2.3.zip";
  const intel = "openwork-mac-x64-1.2.3.zip";
  const merged = mergeManifests(name, [f.manifest(intel), f.manifest(arm, "stagingPercentage: 10 # canary\n")]);
  validateManifest(name, merged);
  const yaml = stringifyManifest(merged);
  assert.match(yaml, /^stagingPercentage: 10$/m);
  const output = parseManifest(f.write(yaml));
  assert.equal(output.stagingPercentage, 10);
  assert.equal(output.version, version);
  assert.deepEqual(output.files, [arm, intel].map((url) => ({ url, sha512: "test-hash", size: 123 })));
});

test("override, including 0 and 100, is applied to all stable flavors and feed names", (t) => {
  const f = fixtures(t);
  for (const flavor of ["latest", "cloud", "enterprise"]) {
    const prefix = flavor === "latest" ? "openwork" : `openwork-${flavor}`;
    for (const [suffix, artifacts] of [
      ["-mac.yml", ["mac-arm64.zip", "mac-x64.zip"]],
      [".yml", ["win-arm64.exe", "win-x64.exe"]],
      ["-linux.yml", ["linux-x64.AppImage"]],
      ["-linux-arm64.yml", ["linux-arm64.AppImage"]],
    ]) {
      const name = `${flavor}${suffix}`;
      const paths = artifacts.map((artifact) => f.manifest(`${prefix}-${artifact}`, "stagingPercentage: 50\n"));
      for (const stagingPercentage of [0, 100]) {
        const merged = mergeManifests(name, paths, { stagingPercentage });
        validateManifest(name, merged);
        const yaml = stringifyManifest(merged);
        assert.match(yaml, new RegExp(`^stagingPercentage: ${stagingPercentage}$`, "m"));
        assert.equal(parseManifest(f.write(yaml)).stagingPercentage, stagingPercentage);
      }
    }
  }
});

test("missing stays missing, zero survives, and conflicting values need an explicit override", (t) => {
  const f = fixtures(t);
  const name = "latest.yml";
  const unset = f.manifest("openwork-win-x64.exe");
  const stopped = f.manifest("openwork-win-arm64.exe", "stagingPercentage: 0\n");
  const canary = f.manifest("openwork-win-x64.exe", "stagingPercentage: 10\n");
  assert.doesNotMatch(stringifyManifest(mergeManifests(name, [unset])), /stagingPercentage/);
  assert.equal(mergeManifests(name, [unset, stopped]).stagingPercentage, 0);
  assert.throws(() => mergeManifests(name, [stopped, canary]), /conflicting stagingPercentage/);
  assert.equal(mergeManifests(name, [stopped, canary], { stagingPercentage: 50 }).stagingPercentage, 50);
});

test("rejects malformed, out-of-range and duplicate percentages before publishing", (t) => {
  const f = fixtures(t);
  const url = "openwork-linux-x64.AppImage";
  const name = "latest-linux.yml";
  const valid = f.manifest(url);
  for (const value of ["", "-1", "101", "10.0", "12.5", "1e2", "01", "true", "null", "'10'", "10oops"]) {
    const invalid = f.manifest(url, `stagingPercentage: ${value}\n`);
    assert.throws(() => mergeManifests(name, [invalid], { stagingPercentage: 10 }), /integer from 0 to 100/);
    assert.throws(() => mergeManifests(name, [valid], { stagingPercentage: value }), /integer from 0 to 100/);
  }
  assert.throws(() => mergeManifests(name, [valid], { stagingPercentage: "10\n" }), /integer from 0 to 100/);
  const duplicate = f.manifest(url, "stagingPercentage: 0\nstagingPercentage: 10\n");
  assert.throws(() => mergeManifests(name, [duplicate]), /duplicate stagingPercentage/);
});

test("publisher sends the overridden YAML to gh, but sends nothing if another feed is invalid", {
  skip: process.platform === "win32" && "fake gh uses a POSIX shell",
}, (t) => {
  const { dir } = fixtures(t);
  const bin = join(dir, "bin");
  const dist = join(dir, "dist");
  const log = join(dir, "uploads.log");
  const script = fileURLToPath(new URL("./publish-electron-assets.mjs", import.meta.url));
  mkdirSync(bin);
  mkdirSync(dist);
  writeFileSync(join(bin, "gh"), '#!/bin/sh\nprintf "%s\\n" "$4" >> "$UPLOAD_LOG"\n', { mode: 0o755 });
  const run = () => spawnSync(process.execPath, [script, "--manifests-only", "--staging-percentage=0", dist, `v${version}`], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${bin}${delimiter}${process.env.PATH}`,
      GITHUB_REPOSITORY: "example/test-only",
      RUNNER_TEMP: dir,
      UPLOAD_LOG: log,
    },
  });
  const body = (flavor) => `version: ${version}\nfiles:\n  - url: openwork-${flavor}linux-x64.AppImage\n`;
  writeFileSync(join(dist, "cloud-linux.yml"), body("cloud-"));
  writeFileSync(join(dist, "latest-linux.yml"), body("") + "stagingPercentage: 101\n");
  const rejected = run();
  assert.equal(rejected.status, 1, rejected.stderr);
  assert.match(rejected.stderr, /integer from 0 to 100/);
  assert.equal(existsSync(log), false);

  writeFileSync(join(dist, "latest-linux.yml"), body("") + "stagingPercentage: 50\n");
  const accepted = run();
  assert.equal(accepted.status, 0, accepted.stderr);
  const uploads = readFileSync(log, "utf8").trim().split("\n");
  assert.deepEqual(uploads.map((upload) => upload.split("#")[1]), ["cloud-linux.yml", "latest-linux.yml"]);
  for (const upload of uploads) {
    assert.match(readFileSync(upload.split("#")[0], "utf8"), /^stagingPercentage: 0$/m);
  }
});

function ramp(dir, percentage, extra = []) {
  const script = fileURLToPath(new URL("./publish-electron-assets.mjs", import.meta.url));
  const percentageArgs = percentage.startsWith("-")
    ? [`--set-staging-percentage=${percentage}`]
    : ["--set-staging-percentage", percentage];
  return spawnSync(process.execPath, [script, ...percentageArgs, "--dir", dir, ...extra], {
    encoding: "utf8",
    env: { PATH: dir }, // No real gh or GitHub credentials available.
  });
}

const linuxYaml = `version: ${version}\nfiles:\n  - url: openwork-cloud-linux-x64.AppImage\n    sha512: test-hash\n    size: 123\n`;
const macYaml = `version: ${version}\nfiles:\n  - url: openwork-mac-arm64.zip\n    sha512: arm-hash\n    size: 123\n  - url: openwork-mac-x64.zip\n    sha512: intel-hash\n    size: 456\nminimumSystemVersion: 22.0.0\nminimumMacOSVersion: '13.0'\n`;
const releaseDate = "releaseDate: '2026-12-03T00:00:00.000Z'\n";

test("offline mode ramps 10 → 50 → 100 → 0 without changing other bytes", (t) => {
  const { dir } = fixtures(t);
  const files = [["latest-mac.yml", macYaml], ["cloud-linux.yml", linuxYaml]];
  for (const [name, yaml] of files) {
    writeFileSync(join(dir, name), yaml + "stagingPercentage: 10\n" + releaseDate);
  }
  for (const percentage of [50, 100, 0]) {
    const result = ramp(dir, String(percentage));
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /2 local manifest\(s\); nothing uploaded/);
    for (const [name, yaml] of files) {
      const path = join(dir, name);
      assert.deepEqual(readFileSync(path), Buffer.from(yaml + `stagingPercentage: ${percentage}\n` + releaseDate));
      assert.equal(parseManifest(path).stagingPercentage, percentage);
    }
  }
  const path = join(dir, "cloud-linux.yml");
  writeFileSync(path, linuxYaml + releaseDate);
  const result = ramp(dir, "10");
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readFileSync(path), Buffer.from(linuxYaml + "stagingPercentage: 10\n" + releaseDate));
});

test("offline mode refuses malformed values, YAML, and missing OS floors before rewriting any file", (t) => {
  const { dir } = fixtures(t);
  const good = join(dir, "cloud-linux.yml");
  const bad = join(dir, "latest-mac.yml");
  const original = linuxYaml + "stagingPercentage: 10\n";
  writeFileSync(good, original);
  for (const value of ["-1", "010", "101", "10.0"]) {
    const result = ramp(dir, value);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /integer from 0 to 100/);
  }
  assert.match(ramp(dir, "50", ["--manifests-only"]).stderr, /Usage:/);
  for (const [yaml, error] of [
    [macYaml + "stagingPercentage: 10\nstagingPercentage: 20\n", /duplicate stagingPercentage/],
    [macYaml + "stagingPercentage: '10'\n", /integer from 0 to 100/],
    [macYaml + "unexpected: [\n", /canonical format/],
    [macYaml.replace("minimumSystemVersion: 22.0.0\n", ""), /must declare minimumSystemVersion/],
  ]) {
    writeFileSync(bad, yaml);
    const result = ramp(dir, "50");
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, error);
    assert.equal(readFileSync(good, "utf8"), original);
    assert.equal(readFileSync(bad, "utf8"), yaml);
  }
});
