import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { stringifyManifest } from "./publish-electron-assets.mjs";

const verifier = fileURLToPath(new URL("./verify-macos-dmg.sh", import.meta.url));
const publisher = fileURLToPath(new URL("./publish-electron-assets.mjs", import.meta.url));
const version = "1.2.3";
const bytes = Buffer.from("fixture stapled macOS DMG");

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "openwork-verify-dmg-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const calls = join(root, "calls");
  const environment = { ...process.env, PATH: `${root}${delimiter}${process.env.PATH}`, CALLS: calls };
  function fakeCommand(name, body = "") {
    writeFileSync(join(root, name), `#!/bin/sh\nprintf '%s\\n' "$@" >> "$CALLS"\n${body}\n`, { mode: 0o755 });
  }
  function fakeProgram(name) {
    if (process.platform !== "win32") return fakeCommand(name);
    const recorder = join(root, "recorder.cjs");
    writeFileSync(recorder, `if (require("node:path").basename(process.execPath) === ${JSON.stringify(`${name}.exe`)}) {
      require("node:fs").appendFileSync(process.env.CALLS, process.argv.slice(1).join("\\n") + "\\n");
      process.exit(0);
    }`);
    copyFileSync(process.execPath, join(root, `${name}.exe`));
    environment.NODE_OPTIONS = `--require ${JSON.stringify(recorder)}`;
  }
  return { root, calls, environment, fakeCommand, fakeProgram };
}

function dmgEntry(path) {
  writeFileSync(path, bytes);
  return { url: basename(path), size: bytes.length, sha512: createHash("sha512").update(bytes).digest("base64") };
}

for (const [name, change, rejection] of [
  ["accepts a matching manifest after both Apple checks", () => {}, null],
  ["rejects a wrong size", (files) => files[0].size++, /DMG size mismatch/],
  ["rejects a stale hash even if the size matches", (files) => { files[0].sha512 = "stale"; }, /DMG SHA512 mismatch/],
  ["rejects a missing DMG entry without substituting ZIP metadata", (files) => files.shift(), /exactly one DMG entry/],
  ["rejects a DMG entry for a different installer", (files) => { files[0].url = "other.dmg"; }, /exactly one DMG entry/],
  ["rejects duplicate DMG entries", (files) => files.push(files[0]), /exactly one DMG entry/],
  ["rejects a missing manifest", null, /ENOENT.*cloud-mac.yml/],
]) {
  test(`macOS release verifier ${name}`, (t) => {
    const { root, calls, environment, fakeCommand } = fixture(t);
    fakeCommand("xcrun");
    fakeCommand("spctl");
    const dmgPath = `${root}/installer with spaces.dmg`;
    const files = [dmgEntry(dmgPath), { url: "updater.zip", size: 1, sha512: "unrelated" }];
    if (change) {
      change(files);
      writeFileSync(join(root, "cloud-mac.yml"), stringifyManifest({ version, files }));
    }
    const result = spawnSync("bash", [verifier, root, "cloud"], { encoding: "utf8", env: environment });
    assert.deepEqual(readFileSync(calls, "utf8").trim().split("\n"), [
      "stapler", "validate", dmgPath, "-a", "-t", "open", "--context", "context:primary-signature", dmgPath,
    ]);
    if (rejection) {
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, rejection);
    } else {
      assert.equal(result.status, 0, result.stderr);
    }
  });
}

test("macOS release verifier propagates Gatekeeper rejection even with matching bytes", (t) => {
  const { root, calls, environment, fakeCommand } = fixture(t);
  fakeCommand("xcrun");
  fakeCommand("spctl", "echo 'fixture Gatekeeper rejection' >&2; exit 3");
  const dmgPath = join(root, "installer.dmg");
  writeFileSync(join(root, "latest-mac.yml"), stringifyManifest({ version, files: [dmgEntry(dmgPath)] }));
  const result = spawnSync("bash", [verifier, root], { encoding: "utf8", env: environment });
  assert.equal(result.status, 3, result.stderr);
  assert.match(result.stderr, /fixture Gatekeeper rejection/);
  assert.match(readFileSync(calls, "utf8"), /context:primary-signature/);
});

test("stable publish verifies every serialized macOS feed before uploading any manifest", (t) => {
  const { root, calls, environment, fakeProgram } = fixture(t);
  fakeProgram("gh");
  const dist = join(root, "electron-dist");
  const dmgs = join(root, "draft-dmgs");
  mkdirSync(dist);
  mkdirSync(dmgs);
  for (const channel of ["latest", "cloud", "enterprise"]) {
    const prefix = channel === "latest" ? "openwork" : `openwork-${channel}`;
    for (const arch of ["arm64", "x64"]) {
      const artifact = join(dist, `${channel}-${arch}`);
      mkdirSync(artifact);
      const dmg = dmgEntry(join(dmgs, `${prefix}-mac-${arch}-${version}.dmg`));
      const zip = { ...dmg, url: dmg.url.replace(/\.dmg$/, ".zip") };
      writeFileSync(join(artifact, `${channel}-mac.yml`), stringifyManifest({ version, files: [zip, dmg] }));
    }
  }
  writeFileSync(join(dist, "latest-linux.yml"), stringifyManifest({ version, files: [{ url: "openwork-linux-x64-1.2.3.AppImage" }] }));
  const publish = () => spawnSync(process.execPath, [publisher, "--manifests-only", dist, `v${version}`, dmgs], {
    encoding: "utf8", env: { ...environment, GITHUB_REPOSITORY: "fixture/repo", RUNNER_TEMP: root },
  });
  const enterprise = join(dmgs, `openwork-enterprise-mac-x64-${version}.dmg`);
  writeFileSync(enterprise, Buffer.alloc(bytes.length));
  const mismatch = publish();
  assert.equal(mismatch.status, 1, mismatch.stderr);
  assert.match(mismatch.stderr, /enterprise-mac.yml: DMG SHA512 mismatch/);
  assert.equal(existsSync(calls), false);

  writeFileSync(enterprise, bytes);
  const valid = publish();
  assert.equal(valid.status, 0, valid.stderr);
  const uploads = readFileSync(calls, "utf8").split("\n").filter((line) => line.endsWith(".yml"));
  assert.deepEqual(uploads.map((arg) => arg.split("#")[1]), ["cloud-mac.yml", "enterprise-mac.yml", "latest-linux.yml", "latest-mac.yml"]);
});
