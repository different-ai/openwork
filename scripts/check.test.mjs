import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { CHECKS, selectChecks, skipReason } from "./check.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

test("every check names a script that exists and says how to fix a failure", () => {
  for (const check of CHECKS) {
    assert.ok(check.fix.length > 20, `${check.name} has no fix`);
    const script = check.command.find((part) => /\.(mjs|ts)$/.test(part));
    const dir = check.command.indexOf("--dir");
    const cwd = dir >= 0 ? resolve(root, check.command[dir + 1]) : root;
    if (script) assert.ok(existsSync(resolve(cwd, script)), `${check.name}: ${script} is missing`);
  }
});

test("the checks CI requires are the commands pnpm check runs", () => {
  const workflow = readFileSync(resolve(root, ".github/workflows/quick-check.yml"), "utf8");
  for (const command of [
    "pnpm --dir apps/app exec bun test --isolate tests/desktop-fetch-binary.test.ts tests/opencode-archive-transport.test.ts",
    "pnpm --dir apps/app exec bun test --isolate tests/file-action-parity.test.ts tests/file-action-surfaces.test.tsx tests/chat-file-context.test.tsx tests/chat-file-native-resolution.test.ts tests/browser-bounds-sync.test.ts",
    "pnpm --dir packages/computers test",
    "pnpm --dir packages/email test",
    "pnpm --dir apps/app exec bun test --isolate tests/computer-picker-model.test.ts tests/computer-picker.test.tsx tests/use-session-computer.test.tsx tests/composer-computer-mentions.test.ts tests/composer-mention-suggestions.test.ts tests/remote-follow-up-computer.test.tsx tests/openwork-server-session-computer.test.ts tests/new-task-computer-handoff.test.ts tests/session-header-origin.test.tsx tests/session-computer-header.test.tsx tests/computer-picker-reported-state.test.tsx tests/computer-access.test.tsx tests/computer-setup-dialog.test.tsx",
    "node --test packages/types/test/computer-picker.test.ts",
    "pnpm --dir apps/app exec bun test --isolate tests/window-in-view.test.tsx",
    "node --test packages/types/test/desktop-update-policy.test.ts",
    "pnpm --dir apps/desktop test:updater",
    "pnpm --dir apps/desktop test:session-runner",
    "pnpm --filter @openwork-ee/den-api test:remote-session-report",
    "pnpm --filter @openwork-ee/den-api test:env",
    "pnpm --dir apps/server exec tsx --conditions=development --test test/desktop-update-mode-cache.test.ts",
    "pnpm --dir apps/app exec bun test --isolate tests/electron-updater-managed.test.tsx tests/electron-updater-check-now.test.ts tests/electron-updater-install-policy.test.ts",
    "node scripts/check-outbound-access.mjs",
    "node scripts/check-node-source-imports.mjs",
    "pnpm features:check",
    "node .github/scripts/typecheck-shipped.mjs --all",
    "node scripts/check-app-structure.mjs",
    "node scripts/check-package-names.mjs",
    "node scripts/check-code-habits.mjs",
    "node scripts/check-prose-habits.mjs",
  ]) {
    assert.ok(workflow.includes(command), `quick-check.yml no longer runs: ${command}`);
    assert.ok(CHECKS.some((check) => check.command.join(" ") === command), `pnpm check does not run: ${command}`);
  }
});

test("the required desktop job runs updater, device policy, and activation grace tests", () => {
  const workflow = readFileSync(resolve(root, ".github/workflows/quick-check.yml"), "utf8");
  const desktopJob = workflow.split("\n  desktop-build:\n")[1].split(/\n  [\w-]+:\n/)[0];
  const staticJob = workflow.split("\n  quick-static:\n")[1].split(/\n  [\w-]+:\n/)[0];
  assert.doesNotMatch(staticJob, /updater\.test\.mjs|test:updater/);
  assert.match(desktopJob, /uses: \.\/\.github\/actions\/setup-tests[\s\S]*pnpm --dir apps\/desktop test:updater/);
  const requiredJob = workflow.split("\n  openwork-tests-required:\n")[1];
  assert.match(requiredJob, /needs: \[[^\n]*\bdesktop-build\b/);
  for (const check of CHECKS.filter(({ name }) => ["file-action-parity", "desktop-update-policy-contract", "desktop-updater", "desktop-update-cache", "desktop-updater-renderer"].includes(name))) {
    assert.ok(desktopJob.includes(check.command.join(" ")), `${check.name} is not in the required desktop job`);
  }
  const desktop = JSON.parse(readFileSync(resolve(root, "apps/desktop/package.json"), "utf8"));
  for (const suite of ["managed-updates", "update-policy", "update-grace", "updater"]) {
    assert.ok(desktop.scripts["test:updater"].split(/\s+/).includes(`./electron/${suite}.test.mjs`), `test:updater no longer runs ${suite}`);
  }
});

test("browser secret regressions run both locally and in the required CI check", () => {
  const workflow = readFileSync(resolve(root, ".github/workflows/quick-check.yml"), "utf8");
  const check = CHECKS.find((item) => item.name === "browser-secrets");
  assert.ok(check);
  for (const path of check.command.filter((part) => part.endsWith(".test.mjs"))) {
    assert.ok(workflow.includes(path), `quick-check.yml no longer runs ${path}`);
  }
});

test("desktop electron main-process regressions run both locally and in the required CI check", () => {
  const workflow = readFileSync(resolve(root, ".github/workflows/quick-check.yml"), "utf8");
  const check = CHECKS.find((item) => item.name === "desktop-electron");
  assert.ok(check);
  for (const path of check.command.filter((part) => part.endsWith(".test.mjs"))) {
    assert.ok(workflow.includes(path), `quick-check.yml no longer runs ${path}`);
  }
});

test("every isolated release test runs both locally and in the required CI check", () => {
  const workflow = readFileSync(resolve(root, ".github/workflows/quick-check.yml"), "utf8");
  const staticJob = workflow.split("\n  quick-static:\n")[1].split(/\n  [\w-]+:\n/)[0];
  const check = CHECKS.find(({ name }) => name === "isolated-release");
  const directory = "scripts/release/isolated";
  const suites = readdirSync(resolve(root, directory)).filter((file) => file.endsWith(".test.mjs")).map((file) => `${directory}/${file}`);
  assert.ok(suites.length > 0);
  for (const suite of suites) {
    assert.ok(check.command.includes(suite), `pnpm check does not run ${suite}`);
    assert.ok(staticJob.includes(suite), `quick-static does not run ${suite}`);
  }
  assert.ok(staticJob.indexOf("Set up Helm") < staticJob.indexOf(suites[0]), "the lane tests need Helm set up first");
  const den = JSON.parse(readFileSync(resolve(root, "ee/apps/den-api/package.json"), "utf8"));
  assert.ok(den.scripts["pretest:api:security"].includes("test/isolated-release-guards.test.ts"));
  assert.match(workflow, /pnpm --filter @openwork-ee\/den-api test:api:security/);
});

test("the Den security suite includes the DB-backed remote session report regressions", () => {
  const den = JSON.parse(readFileSync(resolve(root, "ee/apps/den-api/package.json"), "utf8"));
  const tests = den.scripts["test:api:security"].split(" ");
  assert.ok(tests.includes("test/api/remote-session-access.api.test.ts"));
  assert.ok(tests.includes("test/api/remote-session-live-sync.api.test.ts"));
  assert.match(den.scripts["test:remote-session-report"], /test\/remote-session-report-result\.test\.ts/);
});

test("a check whose tool is absent is skipped, not failed", () => {
  const features = CHECKS.find((check) => check.name === "features");
  assert.equal(skipReason(features, { has: () => false }), "helm is not installed");
  assert.equal(skipReason(features, { has: () => true }), null);
});

test("an unknown check name is an error that lists the known ones", () => {
  assert.throws(() => selectChecks(["typo"]), /Unknown check: typo\. Known: typecheck/);
  assert.deepEqual(selectChecks(["i18n"]).map((check) => check.name), ["i18n"]);
});

test("the API contract check skips without local MySQL and lints like the API Contract workflow", async () => {
  const { contractDatabaseUnavailable } = await import("./den-contract-database.mjs");
  const refused = async () => { throw new Error("connect ECONNREFUSED"); };
  const accepted = async () => ({ end: async () => {} });
  assert.match(await contractDatabaseUnavailable({ connect: refused }), /local MySQL is not reachable/);
  assert.equal(await contractDatabaseUnavailable({ connect: accepted }), null);
  assert.match(await contractDatabaseUnavailable({ url: "mysql://root:password@db.example.com:3306" }), /remote databases are never used/);
  assert.ok(CHECKS.some((check) => check.name === "api-contract" && check.unavailable));
  const workflow = readFileSync(resolve(root, ".github/workflows/api-contract.yml"), "utf8");
  assert.ok(workflow.includes("pnpm api:lint"), "api-contract.yml no longer runs the Spectral lint");
  assert.ok(readFileSync(resolve(root, "scripts/check-api-contract.mjs"), "utf8").includes("scripts/api-lint.mjs"));
});

// This file is already run by quick-static; no workflow change is needed.
await import("./check-repository-policy.test.mjs");
const { checkRepositoryPolicy } = await import("./check-repository-policy.mjs");
test("tracked files obey package manager and generated contract policy", () => {
  assert.deepEqual(checkRepositoryPolicy(), []);
});
await import("./instructions/inventory.test.mjs");
await import("./instructions/protocol.test.mjs");
