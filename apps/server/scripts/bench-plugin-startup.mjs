// From apps/server with a local OpenCode binary and its matching dependency archive:
//   node --conditions=development --import tsx scripts/bench-plugin-startup.mjs <opencode> <archive> <baseline-src>/selfhost-web.ts
// Use an installed baseline checkout or copy selfhost-web.ts and startup-phase.ts
// together under apps/server so the baseline can resolve @openwork/paths.
//
// A warm installation needs no archive extraction. Reproduce the old embedded
// entry check around the baseline seeder and time both against one directory.
import assert from "node:assert/strict";
import { channel } from "node:diagnostics_channel";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { readBinaryVersion, seedManagedOpencodePluginDeps } from "../src/selfhost-web.ts";
import constants from "../../../constants.json" with { type: "json" };

const [bin, archive, baseline] = process.argv.slice(2).map(arg => resolve(arg));
assert.ok(bin && archive && baseline && existsSync(archive), "Pass the sidecar, matching archive and baseline selfhost-web.ts");
const previous = await import(pathToFileURL(baseline).href);
const expectedVersion = constants.opencodeVersion.replace(/^v/, "");
const root = await mkdtemp(join(tmpdir(), "openwork-bench-"));
const originalCwd = process.cwd();
try {
  process.chdir(root);
  for (const key of Object.keys(process.env)) {
    if (!["PATH", "SystemRoot", "windir", "TMPDIR", "TMP", "TEMP"].includes(key)) delete process.env[key];
  }
  Object.assign(process.env, { HOME: root, USERPROFILE: root, OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_DISABLE_MODELS_FETCH: "1" });
  assert.equal(readBinaryVersion(bin), expectedVersion);
  const input = { archive, env: process.env, cwd: join(root, "workdir"), workspaceDirs: [join(root, "project")] };
  for (const dir of [input.cwd, ...input.workspaceDirs, join(root, ".config", "opencode", "node_modules")]) {
    await mkdir(dir, { recursive: true });
  }

  const runs = {
    before: () => {
      if (existsSync(archive) && previous.readBinaryVersion(bin) === expectedVersion) return previous.seedManagedOpencodePluginDeps(input);
    },
    after: () => seedManagedOpencodePluginDeps({ ...input, bin, expectedVersion }),
  };
  const samples = { before: [], after: [] };
  const phases = [];
  channel("openwork.desktop.startup-phase").subscribe(({ type, name }) => {
    if (type === "start") phases.push(name);
  });
  for (let i = -2; i < 30; i++) {
    for (const name of i % 2 ? ["after", "before"] : ["before", "after"]) {
      phases.length = 0;
      const start = performance.now();
      const results = await runs[name]();
      const ms = performance.now() - start;
      assert.ok(results && results.every(({ result }) => result.reason === "already-set-up"));
      assert.equal(phases.filter(phase => phase === "engine.version-probe").length, name === "before" ? 1 : 0);
      assert.ok(!phases.includes("plugin-deps.extract"));
      if (i >= 0) samples[name].push(ms);
    }
  }
  for (const [name, values] of Object.entries(samples)) {
    const sorted = [...values].sort((a, b) => a - b);
    const percentile = p => sorted[Math.ceil(p * sorted.length) - 1];
    console.log(JSON.stringify({ name, n: values.length, p50Ms: percentile(0.5), p95Ms: percentile(0.95), values }));
  }
} finally {
  process.chdir(originalCwd);
  await rm(root, { recursive: true, force: true });
}
