import assert from "node:assert/strict";
import { test } from "node:test";
import { stableVersionFromTag } from "../versions.mjs";
import {
  compareReleaseVersions,
  isCanonicalStableVersion,
  isolatedTagFor,
  isSourceSha,
  parseIsolatedVersion,
  validateOrderingWindow,
} from "./identity.mjs";

const nonStrings = [null, undefined, 123, true, {}, ["0.18.77-iso.1"]];

const invalidIsolatedVersions = [
  "", "0.18.77", "00.18.77-iso.1", "0.018.77-iso.1", "0.18.077-iso.1",
  "0.18.77-iso", "0.18.77-iso.", "0.18.77-iso.0", "0.18.77-iso.01",
  "0.18.77-iso.-1", "0.18.77-iso.1.2", "0.18.77-alpha.1", "0.18.77-rc.1",
  "0.18.77-iso.1+sha", "v0.18.77-iso.1", "0.18.77-ISO.1",
  " 0.18.77-iso.1", "0.18.77-iso.1 ", "0.18.77-iso.1\n",
  "0.18.77-iso.9007199254740992", ...nonStrings,
];

test("parses only canonical isolated versions with a positive safe sequence", () => {
  for (const [version, base, sequence] of [
    ["0.0.0-iso.1", "0.0.0", 1],
    ["12.34.56-iso.10", "12.34.56", 10],
    [`0.18.77-iso.${Number.MAX_SAFE_INTEGER}`, "0.18.77", Number.MAX_SAFE_INTEGER],
  ]) {
    assert.deepEqual(parseIsolatedVersion(version), { base, sequence }, version);
  }
  for (const value of invalidIsolatedVersions) {
    assert.equal(parseIsolatedVersion(value), null, JSON.stringify(value));
  }
});

test("recognizes only canonical bare stable versions", () => {
  for (const value of ["0.0.0", "0.18.77", "12.34.56"]) {
    assert.equal(isCanonicalStableVersion(value), true, value);
  }
  for (const value of [
    "", "0.18", "0.18.77.1", "00.18.77", "0.018.77", "0.18.077", "v0.18.77",
    "0.18.77-iso.1", "0.18.77-rc.1", "0.18.77+sha", " 0.18.77", "0.18.77\n",
    ...nonStrings,
  ]) {
    assert.equal(isCanonicalStableVersion(value), false, JSON.stringify(value));
  }
});

test("rejects an unsafe stable version and an unsafe isolated base with a safe sequence", () => {
  const unsafe = "9007199254740992.0.0";
  assert.equal(isCanonicalStableVersion(unsafe), false);
  assert.equal(parseIsolatedVersion(`${unsafe}-iso.1`), null);
});

test("orders numeric release components and sequences before the same-base stable", () => {
  const ordered = ["0.18.9", "0.18.10-iso.2", "0.18.10-iso.10", "0.18.10", "1.0.0-iso.1"];
  for (const [leftIndex, left] of ordered.entries()) {
    for (const [rightIndex, right] of ordered.entries()) {
      assert.equal(compareReleaseVersions(left, right), Math.sign(leftIndex - rightIndex), `${left} vs ${right}`);
    }
  }
});

test("comparison rejects foreign versions on either side", () => {
  const stable = "0.18.77";
  for (const value of [...invalidIsolatedVersions.filter((value) => value !== stable), "v0.18.77", "0.18.77+sha"]) {
    assert.throws(() => compareReleaseVersions(stable, value), /Not a stable or isolated release version/);
    assert.throws(() => compareReleaseVersions(value, stable), /Not a stable or isolated release version/);
  }
});

test("finds the numeric highest stable and places the isolated version before its successor", () => {
  const version = "0.18.11-iso.2";
  const result = validateOrderingWindow({
    version,
    stableVersions: ["0.18.10", "0.18.9", "0.19.0-iso.1", "0.19.0-alpha.1", "v0.99.0"],
  });
  assert.deepEqual(result, { ok: true, currentStable: "0.18.10", successor: "0.18.11", problems: [] });
  assert.equal(compareReleaseVersions(result.currentStable, version), -1);
  assert.equal(compareReleaseVersions(version, result.successor), -1);
});

test("rejects the ordering window when the stable tag reader accepts a non-canonical version", () => {
  for (const stable of ["01.0.1", "9007199254740992.0.0"]) {
    assert.equal(stableVersionFromTag(`v${stable}`), stable);
    const result = validateOrderingWindow({ version: "1.0.1-iso.1", stableVersions: ["1.0.0", stable] });
    assert.equal(result.ok, false);
    assert.ok(result.problems.some((problem) => problem.includes(stable)));
  }
});

test("rejects the ordering window when the base is at or below the highest released stable", () => {
  for (const successor of ["0.18.77", "0.18.76"]) {
    const result = validateOrderingWindow({
      version: `${successor}-iso.1`, stableVersions: ["0.18.77", "0.18.75"],
    });
    assert.equal(result.ok, false);
    assert.equal(result.currentStable, "0.18.77");
    assert.equal(result.successor, successor);
    assert.match(result.problems.join("\n"), /does not sort above the current stable/);
  }
});

test("rejects the ordering window without a canonical stable release", () => {
  for (const stableVersions of [[], ["0.18.76-iso.1", "v0.18.76", null], undefined]) {
    const result = validateOrderingWindow({ version: "0.18.77-iso.1", stableVersions });
    assert.equal(result.ok, false);
    assert.equal(result.currentStable, null);
    assert.equal(result.successor, "0.18.77");
    assert.match(result.problems.join("\n"), /No stable release exists/);
  }
});

test("rejects a window for a non-isolated candidate", () => {
  const result = validateOrderingWindow({ version: "0.18.77-rc.1", stableVersions: ["0.18.76"] });
  assert.equal(result.ok, false);
  assert.equal(result.currentStable, null);
  assert.equal(result.successor, null);
  assert.match(result.problems.join("\n"), /not an isolated release version/);
});

test("rejects a window whose base compares non-finitely against a larger stable", () => {
  const lower = `${"9".repeat(309)}.0.0`;
  const higher = `${"9".repeat(310)}.0.0`;
  const result = validateOrderingWindow({ version: `${lower}-iso.1`, stableVersions: [higher] });
  assert.equal(result.ok, false);
});

test("keeps isolated tags outside the stable release namespace", () => {
  const tag = isolatedTagFor("0.18.77-iso.1");
  assert.equal(tag, "isolated/0.18.77-iso.1");
  assert.equal(tag.startsWith("v"), false);
  assert.equal(stableVersionFromTag(tag), null);
  assert.throws(() => isolatedTagFor("0.18.77"), /Not an isolated release version/);
});

test("accepts only full lowercase hexadecimal source SHAs", () => {
  const sha = "0123456789abcdef0123456789abcdef01234567";
  assert.equal(isSourceSha(sha), true);
  assert.equal(isSourceSha("0".repeat(40)), true);
  for (const value of [
    "", "0", "0".repeat(39), "0".repeat(41), sha.toUpperCase(), `g${sha.slice(1)}`, ` ${sha}`, `${sha}\n`,
    `${sha} `, [sha], ...nonStrings,
  ]) {
    assert.equal(isSourceSha(value), false, JSON.stringify(value));
  }
});
