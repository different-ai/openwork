import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { buildOpencodePluginDeps } from "../../server/scripts/build-opencode-plugin-deps.mjs";

for (const disabled of [false, true]) {
  test(`desktop loads packaged Free model settings when Free is ${disabled ? "disabled" : "enabled"}`, async (t) => {
    const originalEnv = process.env;
    process.env = { ...originalEnv, OPENWORK_DEV_MODE: "0" };
    t.after(() => { process.env = originalEnv; });
    const root = mkdtempSync(join(tmpdir(), "OpenWork #release-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    mkdirSync(join(root, "generated"));
    const loader = join(root, "desktop-free-release.mjs");
    copyFileSync(new URL("../electron/desktop-free-release.mjs", import.meta.url), loader);
    const fixture = Buffer.from("release fixture");
    writeFileSync(join(root, "generated", "desktop-free-release.mjs"), [
      'export const version = "1.0.0";',
      `export const disabled = ${disabled};`,
      `export const tagKey = "${disabled ? "" : fixture.toString("base64")}";`,
    ].join("\n"));

    const { applyDesktopFreeBuildSettings, loadDesktopFreeReleaseKey } = await import(pathToFileURL(loader).href);
    const environment = {};
    assert.equal(await applyDesktopFreeBuildSettings({ appVersion: "1.0.0", environment }), disabled);
    assert.deepEqual(environment, disabled ? { OPENWORK_DISABLE_FREE_INFERENCE: "1" } : {});
    assert.deepEqual(await loadDesktopFreeReleaseKey("1.0.0"), disabled ? null : fixture);
    assert.equal(await loadDesktopFreeReleaseKey("2.0.0"), null);
  });
}

for (const prebuilt of [false, true]) {
  test(`desktop stages compiled runtime modules with a ${prebuilt ? "prebuilt" : "clean"} server`, (t) => {
    const root = mkdtempSync(join(tmpdir(), "desktop-build-order-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    function write(file, code = "") {
      const path = join(root, file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, code, { mode: 0o755 });
    }
    const fixtures = "apps/desktop/scripts";
    const build = join(root, fixtures, "electron-build.mjs");
    write(`${fixtures}/electron-build.mjs`);
    copyFileSync(new URL("./electron-build.mjs", import.meta.url), build);
    write(`${fixtures}/prepare-server-constants.mjs`, "export function prepareServerConstants() {}");
    for (const script of ["prepare-runtime-node-modules.test", "prepare-packaged-sandbox-image.test", "packaged-runtime-dependencies.test", "packaged-native-signing.test", "prepare-sidecar", "prepare-computer-use-helper", "prepare-dictation-helper", "prepare-packaged-sandbox-image", "prepare-desktop-free-release", "check-electron-bridge"]) {
      write(`${fixtures}/${script}.mjs`);
    }
    write("apps/desktop/electron/entry.mjs");
    write("apps/server/package.json", "{}");
    write("apps/server/dist/index.js");
    const compiled = "packages/computers/dist/index.js";
    if (prebuilt) write(compiled);
    const fakePnpm = join(root, "bin", "pnpm");
    write("bin/pnpm", `#!/usr/bin/env node
const fs = require("node:fs");
if (process.argv.includes("openwork-server")) {
  if (${prebuilt}) throw new Error("Unexpected rebuild with --server-built");
  fs.mkdirSync("packages/computers/dist", { recursive: true });
  fs.writeFileSync(${JSON.stringify(compiled)}, "export const fixture = true;");
}
`);
    if (process.platform === "win32") write("bin/pnpm.cmd", `@node "${fakePnpm}" %*\r\n`);
    write(`${fixtures}/prepare-runtime-node-modules.mjs`, `
import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
const compiled = fileURLToPath(new URL("../../../${compiled}", import.meta.url));
const staged = resolve(process.argv[process.argv.indexOf("--outdir") + 1], "@openwork/computers/dist/index.js");
mkdirSync(dirname(staged), { recursive: true });
copyFileSync(compiled, staged);
`);
    write("apps/server/scripts/build-opencode-plugin-deps.mjs", `
if (!process.argv.includes("--desktop")) throw new Error("Expected desktop plugin archive");
`);
    const result = spawnSync(process.execPath, [build, ...(prebuilt ? ["--server-built"] : [])], {
      cwd: root,
      encoding: "utf8",
      timeout: 20_000,
      env: { ...process.env, PATH: `${join(root, "bin")}${delimiter}${process.env.PATH}` },
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.ok(existsSync(join(root, "apps/desktop/.electron-runtime/node_modules/@openwork/computers/dist/index.js")));
  });
}

test("desktop plugin seeds omit debug files and redundant sources without stripping plugin APIs", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "plugin seed-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const server = join(root, "apps", "server");
  writeFileSync(join(root, "constants.json"), JSON.stringify({ opencodeVersion: "v1.2.3" }));
  const keep = [
    "package.json", "package-lock.json", "node_modules/.package-lock.json",
    "node_modules/@opencode-ai/plugin/dist/index.js", "node_modules/@opencode-ai/plugin/dist/index.d.ts",
    "node_modules/effect/dist/index.js", "node_modules/effect/LICENSE", "node_modules/effect/package.json",
    "node_modules/zod/src/index.ts", "node_modules/zod/index.cjs", "node_modules/other/src/index.ts",
  ];
  const redundant = [
    "node_modules/effect/dist/index.js.map", "node_modules/effect/dist/index.d.ts.map",
    "node_modules/effect/src/internal/array.ts", "node_modules/@ai-sdk/provider/src/index.ts",
    "node_modules/zod/src/v4/classic/tests/check.test.ts", "node_modules/zod/src/v3/benchmarks/date.ts",
  ];
  function runCommand(command, args, cwd) {
    if (args[0] === "install") {
      for (const file of [...keep.slice(1), ...redundant]) {
        const target = join(cwd, file);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, "{}");
      }
      return;
    }
    execFileSync(command, args, { cwd });
  }

  for (const desktop of [true, false]) {
    const archive = await buildOpencodePluginDeps(server, { desktop, runCommand });
    const paths = execFileSync("tar", ["-tzf", basename(archive)], { cwd: dirname(archive), encoding: "utf8" })
      .split(/\r?\n/).filter(file => file && !file.endsWith("/"));
    assert.deepEqual(paths.sort(), [...keep, ...(desktop ? [] : redundant)].sort());
  }
});
