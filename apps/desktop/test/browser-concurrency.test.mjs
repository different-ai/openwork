import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { promisify } from "node:util";
import electron from "electron";

test("browser tasks keep working across conversation and panel changes", (t) => run(t, "concurrency"));
test("browser memory saver releases only idle reference pages and restores them on demand", (t) => run(t, "memory"));

test("sleeping tabs survive a failed restore, handoff and direct navigation", (t) => run(t, "recovery"));

test("a screenshot of a scaled page leaves the page on screen alone", (t) => run(t, "scaled-screenshots"));

test("a phone passkey code follows its real tab", { skip: process.platform !== "darwin" && "offered only on a Mac" }, (t) => run(t, "phone-passkeys"));

async function run(t, scenario) {
  const profile = await mkdtemp(path.join(tmpdir(), "openwork-browser-concurrency-"));
  t.after(() => rm(profile, { recursive: true, force: true }));
  const env = { ...process.env, OPENWORK_BROWSER_TEST_PROFILE: profile, OPENWORK_BROWSER_SCENARIO: scenario };
  delete env.ELECTRON_RUN_AS_NODE;
  const fixture = fileURLToPath(new URL("./fixtures/browser-concurrency.mjs", import.meta.url));
  const { stdout, stderr } = await promisify(execFile)(electron, [fixture], { env, timeout: 25000, killSignal: "SIGKILL" });
  assert.match(stdout, { memory: /Browser memory saver/, recovery: /Sleeping tabs recovered/, "scaled-screenshots": /Scaled screenshots stayed still/, "phone-passkeys": /Phone passkey code followed its tab/ }[scenario] ?? /Browser sessions stayed independent/);
  assert.doesNotMatch(stderr, /restore idle browser tab failed/);
  t.diagnostic(stdout.trim());
}
