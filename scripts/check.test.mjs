import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { cleanGitEnv } from "./check-repository-policy.mjs";
import { checkBeforePush, withCheckLock, workerLimits } from "./check-resources.mjs";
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

test("timing-sensitive checks finish before the other checks start", async () => {
  const events = [];
  const start = async ({ name }) => {
    events.push(`start ${name}`);
    await new Promise((done) => setImmediate(done));
    events.push(`end ${name}`);
    return name;
  };
  const checks = [{ name: "a" }, { name: "timed", timingSensitive: true }, { name: "b" }];
  assert.deepEqual(await runChecks(checks, start, 2), ["timed", "a", "b"]);
  assert.deepEqual(events, ["start timed", "end timed", "start a", "start b", "end a", "end b"]);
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

test("busy and low-memory machines retain one worker and quiet machines stay bounded", () => {
  const GiB = 2 ** 30;
  const quiet = { cores: 16, memory: 48 * GiB, available: 36 * GiB, load: 0 };
  assert.deepEqual(workerLimits(quiet), { checks: 4, compilers: 3 });
  for (const change of [{ available: GiB }, { cores: 1 }, { load: 248 }, { memory: 3 * GiB }]) {
    assert.deepEqual(workerLimits({ ...quiet, ...change }), { checks: 1, compilers: 1 });
  }
});

test("bounded checks preserve order and finish both phases even after a failed check", async () => {
  let active = 0;
  let peak = 0;
  const checks = Array.from({ length: 47 }, (_, index) => ({ index }));
  const results = await runChecks(checks, async ({ index }) => {
    peak = Math.max(peak, ++active);
    await new Promise(done => setImmediate(done));
    active--;
    return index === 1 ? "failed" : index;
  }, 3);
  assert.equal(peak, 3);
  assert.deepEqual(results, checks.map(({ index }) => index === 1 ? "failed" : index));
});

function scratch(t) {
  const directory = mkdtempSync(resolve(tmpdir(), "checks-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test("a separate runner waits across checkouts and a crash releases the lock", { timeout: 10_000 }, async t => {
  const directory = scratch(t);
  const url = new URL("./check-resources.mjs", import.meta.url);
  const owner = spawn(process.execPath, ["--input-type=module", "-e", `
    import { withCheckLock } from ${JSON.stringify(url.href)};
    await withCheckLock("check", () => {
      process.send("locked");
      return new Promise(() => setInterval(() => {}, 1000));
    }, process.cwd());
  `], { cwd: directory, stdio: ["ignore", "ignore", "inherit", "ipc"] });
  t.after(() => owner.kill());
  await once(owner, "message");
  let entered = false;
  const waiting = withCheckLock("check", () => { entered = true; }, directory);
  await new Promise(done => setTimeout(done, 80));
  assert.equal(entered, false);
  owner.kill("SIGKILL");
  await waiting;
  assert.equal(entered, true);
});

test("only a fresh full success for the exact clean push can be reused", async t => {
  const directory = scratch(t);
  const env = { ...cleanGitEnv(), GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: "1" };
  const git = (...args) => execFileSync("git", args, { cwd: directory, env, encoding: "utf8" }).trim();
  git("init", "-q");
  git("-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-qm", "test");
  const head = git("rev-parse", "HEAD");
  const refs = `HEAD ${head} refs/heads/test ${"0".repeat(40)}\n`;
  const checks = ["one", "two"];
  let calls = 0;
  const run = () => { calls++; return 0; };
  const fresh = () => checkBeforePush(directory, checks, undefined, run);
  const push = () => checkBeforePush(directory, checks, refs, run);
  await fresh();
  await push();
  assert.equal(calls, 1);
  await fresh();
  await checkBeforePush(directory, checks, refs + refs.replace(head, "1".repeat(40)), run);
  await checkBeforePush(directory, ["one"], refs, run);
  await push();
  assert.equal(calls, 5);
  const path = resolve(directory, "new.txt");
  writeFileSync(path, "untracked");
  await push();
  git("add", ".");
  await push();
  assert.equal(calls, 7);
  git("rm", "-qf", "new.txt");
  await fresh();
  assert.equal(await checkBeforePush(directory, checks, undefined, () => 1), 1);
  await push();
  assert.equal(calls, 9);
  const receipt = resolve(directory, ".git/openwork-check.json");
  writeFileSync(receipt, JSON.stringify({ ...JSON.parse(readFileSync(receipt)), finished: 1 }));
  await push();
  assert.equal(calls, 10);
  await checkBeforePush(directory, checks, undefined, () => { writeFileSync(path, "during checks"); return 0; });
  rmSync(path);
  await push();
  assert.equal(calls, 11);
});

await import("./history-storage.test.mjs");
