import assert from "node:assert/strict";
import { test } from "node:test";
import { targetedStableUpdaterFeed } from "../../../apps/desktop/electron/updater.mjs";
import { compareReleaseVersions, validateOrderingWindow } from "./identity.mjs";

const isolated = "0.18.77-iso.1";
const successor = "0.18.77";
const previous = "0.18.76";
const downloadUrl = "https://github.com/different-ai/openwork/releases/download";
const notNewer = /Target update version must be newer than the installed version/;

test("the stable successor can update an installed isolated build", () => {
  assert.equal(targetedStableUpdaterFeed(isolated, successor), `${downloadUrl}/v${successor}`);
});

test("the stable targeted path will not go back to the preceding stable version", () => {
  assert.throws(() => targetedStableUpdaterFeed(isolated, previous), notNewer);
});

test("the stable targeted path refuses an isolated target even in recovery mode", () => {
  for (const allowOlder of [false, true]) {
    assert.throws(
      () => targetedStableUpdaterFeed(previous, isolated, allowOlder),
      /must use the stable x\.y\.z format/,
    );
  }
});

test("a non-canonical stable version cannot open a window the desktop updater considers older", () => {
  const version = "1.0.1-iso.1";
  const released = "01.0.1";
  assert.throws(() => targetedStableUpdaterFeed(released, "1.0.1"), notNewer);
  const result = validateOrderingWindow({ version, stableVersions: ["1.0.0", released] });
  assert.equal(result.ok, false);
  assert.ok(result.problems.some((problem) => problem.includes(released)));
});

test("the release comparator agrees with the desktop updater for canonical stable targets", () => {
  // With a stable target, acceptance means newer. Recovery also accepts older,
  // so testing both modes distinguishes all three comparison results.
  for (const [installed, target] of [
    [isolated, successor],
    [isolated, previous],
    ["0.18.77-iso.10", successor],
    ["0.18.9-iso.2", "0.18.10"],
    ["0.18.10-iso.2", "0.18.9"],
    ["0.9.99-iso.1", "0.10.0"],
    ["0.99.99-iso.1", "1.0.0"],
    [previous, successor],
    [successor, previous],
    [successor, successor],
  ]) {
    const comparison = compareReleaseVersions(target, installed);
    const url = `${downloadUrl}/v${target}`;
    const pair = `${installed} to ${target}`;
    if (comparison > 0) {
      assert.equal(targetedStableUpdaterFeed(installed, target), url, pair);
    } else {
      assert.throws(() => targetedStableUpdaterFeed(installed, target), notNewer, pair);
    }
    if (comparison !== 0) {
      assert.equal(targetedStableUpdaterFeed(installed, target, true), url, pair);
    } else {
      assert.throws(
        () => targetedStableUpdaterFeed(installed, target, true),
        /Recovery target version must differ from the installed version/,
        pair,
      );
    }
  }
});
