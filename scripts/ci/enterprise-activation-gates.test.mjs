import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const repo = new URL("../../", import.meta.url);
const read = path => readFileSync(new URL(path, repo), "utf8");
const workflow = name => read(`.github/workflows/${name}.yml`);

function job(source, name) {
  const content = source.split(`\n  ${name}:\n`)[1]?.split(/\n {2}\S[^\n]*:\s*\n/)[0];
  assert.ok(content, `Missing workflow job ${name}`);
  return content;
}

function commands(jobSource) {
  return [...jobSource.matchAll(/^\s{8}run: *(.*)((?:\n {10,}[^\n]+)*)/gm)]
    .flatMap(([, command, body]) => {
      const lines = body.split("\n").map(line => line.trim()).filter(line => line && !line.startsWith("#"));
      if (command.startsWith("|")) return lines;
      if (command.startsWith(">")) return [lines.join(" ")];
      return [command];
    })
    .map(line => line.trim().split(/\s+/));
}

function requireCommand(jobSource, files, executable) {
  assert.ok(commands(jobSource).some(tokens => executable.every(token => tokens.includes(token)) && files.every(file => tokens.includes(file))),
    `Missing active command for ${files.join(", ")}`);
}

test("Quick check executes the Enterprise activation, routing, split-origin and docs gates", () => {
  const quick = workflow("quick-check");
  const staticJob = job(quick, "quick-static");
  const desktopJob = job(quick, "desktop-build");
  requireCommand(staticJob, [
    "apps/desktop/electron/enterprise-activation-confirm.test.mjs",
    "apps/desktop/electron/desktop-distribution.test.mjs",
  ], ["node", "--test"]);
  requireCommand(staticJob, ["scripts/check-enterprise-docs-parity.mjs"], ["node"]);
  requireCommand(staticJob, ["scripts/ci/enterprise-activation-gates.test.mjs"], ["node", "--test"]);
  requireCommand(desktopJob, [
    "apps/desktop/electron/connect-link-branding.test.mjs",
    "apps/desktop/electron/enterprise-activation-ipc.test.mjs",
    "apps/desktop/electron/enterprise-activation-regressions.test.mjs",
  ], ["node", "--test"]);
  requireCommand(desktopJob, [
    "tests/den-signin-routing.test.ts",
    "tests/den-org-session.test.ts",
    "tests/enterprise-activation-prefill.test.ts",
    "tests/control-plane-display.test.ts",
    "tests/activation-declined.test.ts",
    "tests/den-handoff-activation-origin.test.ts",
    "tests/enterprise-activation-validity.test.ts",
    "tests/enterprise-signin-activation-request.test.ts",
  ], ["apps/app", "bun", "test"]);
  requireCommand(desktopJob, ["test/enterprise-split-origin-app-host.test.ts"], ["apps/server", "bun", "test"]);
});

test("the reusable packaged gate builds both flavors and publication waits for Enterprise activation", () => {
  const smoke = workflow("packaged-smoke");
  assert.match(smoke, /^  workflow_call:/m);
  const build = job(smoke, "packaged-smoke");
  assert.match(build, /^\s+- flavor: public\s+journey: app-smoke$/m);
  assert.match(build, /^\s+- flavor: enterprise\s+journey: enterprise-first-launch-activation$/m);
  assert.match(build, /SMOKE_FLAVOR: \$\{\{ matrix\.flavor \}\}/);
  assert.match(build, /SMOKE_JOURNEY: \$\{\{ matrix\.journey \}\}/);
  requireCommand(build, ["apps/desktop/scripts/packaged-smoke.mjs"], ["node", "--flavor", '"$SMOKE_FLAVOR"', "--journey", '"$SMOKE_JOURNEY"']);
  const runner = read("apps/desktop/scripts/packaged-smoke.mjs");
  assert.match(runner, /enterprise: \{ config: "electron-builder\.enterprise\.yml", binary: "openwork-enterprise", journey: "enterprise-first-launch-activation" \}/);

  const release = workflow("release-macos-aarch64");
  const smokeCall = job(release, "packaged-smoke");
  assert.match(smokeCall, /^    uses: \.\/\.github\/workflows\/packaged-smoke\.yml$/m);
  assert.match(smokeCall, /^      ref: \$\{\{ needs\.resolve-release\.outputs\.release_tag \}\}$/m);
  const publish = job(release, "publish-release");
  assert.match(publish, /^    needs:\n(?:      - [\w-]+\n)*      - packaged-smoke$/m);
  assert.match(publish, /^      \(needs\.resolve-release\.outputs\.build_electron != 'true' \|\| needs\.packaged-smoke\.result == 'success'\) &&$/m);
});
