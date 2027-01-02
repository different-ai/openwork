import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { parallelSlots } from "./parallel-slots.mjs";
import { CHECKS, runChecks, selectChecks, skipReason } from "./check.mjs";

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
  const commands = new Set(workflow.split(/\r?\n/).map((line) => line.trim().replace(/^run:\s+/, "")));
  // Keep the coverage contract independent of both command definitions.
  const requiredTestFiles = {
    "module-broker": ["test/module-boundaries.test.ts", "test/module-dev-gateway.test.ts", "test/module-dev-mcp.test.ts", "test/module-tool-mcp.test.ts", "test/module-tool-delegated.test.mjs", "test/module-service-retry.test.ts", "test/ui-control-surfaces.test.ts"],
    "module-account": ["packages/module-host/test/dev-gateway.test.mjs", "packages/module-host/test/dev-preview.test.mjs", "packages/module-host/test/delegated-tools.test.mjs"],
    "module-inventory": ["test/provider-inventory-list.test.ts"],
    "computer-picker-contract": ["packages/types/test/computer-picker.test.ts"],
    "desktop-window-in-view": ["window-in-view.test.tsx"],
    "desktop-update-policy-contract": ["packages/types/test/desktop-update-policy.test.ts"],
    "desktop-update-cache": ["test/desktop-update-mode-cache.test.ts"],
    "desktop-fetch-renderer": ["desktop-fetch-binary.test.ts", "opencode-archive-transport.test.ts"],
    "file-action-parity": [
      "file-action-parity.test.ts", "file-action-surfaces.test.tsx", "chat-file-context.test.tsx",
      "chat-file-native-resolution.test.ts", "browser-bounds-sync.test.ts",
    ],
    "computer-picker-renderer": [
      "computer-picker-model.test.ts", "computer-picker.test.tsx", "use-session-computer.test.tsx",
      "composer-computer-mentions.test.ts", "composer-mention-suggestions.test.ts", "remote-follow-up-computer.test.tsx",
      "openwork-server-session-computer.test.ts", "new-task-computer-handoff.test.ts", "session-header-origin.test.tsx",
      "session-computer-header.test.tsx", "computer-picker-reported-state.test.tsx", "computer-access.test.tsx",
      "computer-setup-dialog.test.tsx",
    ],
    "desktop-updater-renderer": [
      "electron-updater-managed.test.tsx", "electron-updater-check-now.test.ts", "electron-updater-install-policy.test.ts",
    ],
  };
  for (const name of [
    ...Object.keys(requiredTestFiles),
    "computer-picker-logic",
    "email-transports",
    "desktop-updater",
    "desktop-session-runner",
    "den-remote-session-report",
    "agent-rules",
    "cloud-agent-rules",
    "den-env-parity",
    "outbound-access",
    "node-source-imports",
    "features",
    "typecheck",
    "ui-composition",
    "ui-examples",
    "app-structure",
    "package-names",
    "code-habits",
    "prose-habits",
  ]) {
    const check = CHECKS.find((item) => item.name === name);
    assert.ok(check, `pnpm check is missing required check: ${name}`);
    const command = check.command.join(" ");
    assert.ok(commands.has(command), `quick-check.yml no longer runs ${name}: ${command}`);
    for (const file of requiredTestFiles[name] ?? []) {
      const path = file.includes("/") ? file : `tests/${file}`;
      assert.ok(check.command.includes(path), `${name} no longer runs ${path}`);
    }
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

const gigabytes = (count) => count * 1024 ** 3;
const roomFor = (slots) => ({ slots, memory: () => gigabytes(8) });

test("timing-sensitive checks finish before the other checks start", async () => {
  const events = [];
  const start = async ({ name }) => {
    events.push(`start ${name}`);
    await new Promise((done) => setImmediate(done));
    events.push(`end ${name}`);
    return name;
  };
  const checks = [{ name: "a" }, { name: "timed", timingSensitive: true }, { name: "b" }];
  assert.deepEqual(await runChecks(checks, start, roomFor(2)), ["timed", "a", "b"]);
  assert.deepEqual(events, ["start timed", "end timed", "start a", "start b", "end a", "end b"]);
});

test("no more checks run at once than the computer has room for", async () => {
  let running = 0;
  let most = 0;
  const start = async ({ name }) => {
    most = Math.max(most, ++running);
    await new Promise((done) => setImmediate(done));
    running -= 1;
    return name;
  };
  const checks = Array.from({ length: 7 }, (_, index) => ({ name: `check-${index}` }));
  assert.deepEqual(await runChecks(checks, start, roomFor(3)), checks.map(({ name }) => name));
  assert.equal(most, 3);
  assert.equal(parallelSlots({ cores: 32, memory: gigabytes(6) }), 4);
  assert.equal(parallelSlots({ cores: 4, memory: gigabytes(14) }), 4);
  assert.equal(parallelSlots({ cores: 8, memory: gigabytes(1) }), 1);
});

test("while memory is short, checks run one by one instead of not at all", async () => {
  let running = 0;
  let most = 0;
  const start = async ({ name }) => {
    most = Math.max(most, ++running);
    await new Promise((done) => setTimeout(done, 5));
    running -= 1;
    return name;
  };
  const checks = Array.from({ length: 4 }, (_, index) => ({ name: `check-${index}` }));
  const limits = { slots: 3, memory: () => gigabytes(1), pollMs: 1 };
  assert.deepEqual(await runChecks(checks, start, limits), checks.map(({ name }) => name));
  assert.equal(most, 1);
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
