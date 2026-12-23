import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { repositoryPolicyProblems, checkRepositoryPolicy, cleanGitEnv } from "./check-repository-policy.mjs";

const repoRoot = fileURLToPath(new URL("../", import.meta.url));
const selfTestPath = fileURLToPath(import.meta.url);

function isolatedTestGitEnv(baseEnv = process.env) {
  const env = cleanGitEnv(baseEnv);
  for (const key of Object.keys(env)) {
    if (key === "GIT_CONFIG" || key === "GIT_CONFIG_COUNT" || key === "GIT_CONFIG_PARAMETERS" || key.startsWith("GIT_CONFIG_KEY_") || key.startsWith("GIT_CONFIG_VALUE_")) {
      delete env[key];
    }
  }
  env.GIT_CONFIG_NOSYSTEM = "1";
  env.GIT_CONFIG_GLOBAL = devNull;
  return env;
}

test("generated contracts cannot be tracked, including force-added ignored outputs", () => {
  for (const file of ["packages/docs/openapi.json", "packages/sdk/src/gen/client.ts", "packages/sdk/src/gen/nested/types.ts"]) {
    assert.match(repositoryPolicyProblems([file], "pnpm@11.4.0")[0], /generated contract/);
  }
  assert.deepEqual(repositoryPolicyProblems(["packages/sdk/src/client.ts", "docs/openapi-notes.md", "ee/packages/den-db/drizzle/meta/0001_snapshot.json"], "pnpm@11.4.0"), []);
});

test("pnpm is pinned and competing lockfiles are rejected in nested workspaces", () => {
  for (const file of ["package-lock.json", "apps/app/yarn.lock", "evals/bun.lock", "packages/foo/bun.lockb", "npm-shrinkwrap.json"]) {
    assert.match(repositoryPolicyProblems([file], "pnpm@11.4.0")[0], /pnpm/);
  }
  for (const manager of [undefined, "npm@11.0.0", "pnpm@latest", "pnpm@11", "pnpm@11.4.0-unpinned"]) {
    assert.match(repositoryPolicyProblems([], manager)[0], /pin/);
  }
  assert.deepEqual(repositoryPolicyProblems(["pnpm-lock.yaml", "evals/pnpm-lock.yaml"], "pnpm@11.4.0"), []);
});

test("repository check reads Git's tracked files, not ignored build outputs", () => {
  const root = mkdtempSync(path.join(tmpdir(), "repository-policy-"));
  const env = isolatedTestGitEnv();
  const git = (...args) => execFileSync("git", args, { cwd: root, env, stdio: "pipe" });
  try {
    git("init", "--quiet");
    writeFileSync(path.join(root, "package.json"), JSON.stringify({ packageManager: "pnpm@11.4.0" }));
    mkdirSync(path.join(root, "packages/sdk/src/gen"), { recursive: true });
    writeFileSync(path.join(root, ".gitignore"), "packages/sdk/src/gen/\n");
    writeFileSync(path.join(root, "packages/sdk/src/gen/client.ts"), "export {};\n");
    git("add", "package.json", ".gitignore");
    assert.deepEqual(checkRepositoryPolicy(root), []);
    git("add", "--force", "packages/sdk/src/gen/client.ts");
    assert.match(checkRepositoryPolicy(root)[0], /generated contract/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("inherited GIT_DIR and GIT_WORK_TREE cannot leak into the host repo config or index", () => {
  const host = mkdtempSync(path.join(tmpdir(), "repository-policy-host-"));
  const baseEnv = isolatedTestGitEnv();
  try {
    execFileSync("git", ["init", "--quiet"], { cwd: host, env: baseEnv, stdio: "pipe" });
    const hostGitDir = path.join(host, ".git");
    const hostConfigPath = path.join(hostGitDir, "config");
    const beforeConfig = readFileSync(hostConfigPath, "utf8");
    const scenarios = [
      { GIT_DIR: hostGitDir },
      { GIT_DIR: hostGitDir, GIT_WORK_TREE: host },
    ];
    for (const overrides of scenarios) {
      execFileSync(
        process.execPath,
        ["--test", "--test-name-pattern", "^repository check reads Git's tracked files", selfTestPath],
        { cwd: repoRoot, env: { ...baseEnv, ...overrides }, stdio: "pipe" },
      );
      assert.equal(readFileSync(hostConfigPath, "utf8"), beforeConfig);
    }
  } finally {
    rmSync(host, { recursive: true, force: true });
  }
});

test("pre-push hook clears repo-local Git environment variables before running checks", () => {
  const hookPath = path.join(repoRoot, ".githooks/pre-push");
  const hook = readFileSync(hookPath, "utf8");
  assert.match(hook, /git rev-parse --local-env-vars/);
  assert.match(hook, /unset\b/);
  assert.ok(hook.indexOf("unset") < hook.indexOf("scripts/check.mjs"));
  if (process.platform === "win32") return;

  const sandbox = mkdtempSync(path.join(tmpdir(), "pre-push-hook-"));
  const repo = path.join(sandbox, "repo");
  const wt = path.join(sandbox, "wt");
  const baseEnv = isolatedTestGitEnv();
  try {
    mkdirSync(path.join(repo, ".githooks"), { recursive: true });
    mkdirSync(path.join(repo, "scripts"), { recursive: true });
    execFileSync("git", ["init", "--quiet"], { cwd: repo, env: baseEnv, stdio: "pipe" });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repo, env: baseEnv, stdio: "pipe" });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: repo, env: baseEnv, stdio: "pipe" });
    writeFileSync(path.join(repo, ".githooks/pre-push"), hook);
    const refs = `refs/heads/topic ${"a".repeat(40)} refs/heads/topic ${"0".repeat(40)}\n`;
    writeFileSync(path.join(repo, "scripts/pre-push-smoke.mjs"),
      `import { readFileSync } from "node:fs"; if (readFileSync(0, "utf8") !== ${JSON.stringify(refs)}) process.exit(1);`);
    writeFileSync(
      path.join(repo, "scripts/check.mjs"),
      "console.log(JSON.stringify({ cwd: process.cwd(), gitDir: process.env.GIT_DIR ?? null, gitWorkTree: process.env.GIT_WORK_TREE ?? null }));\n",
    );
    execFileSync("git", ["add", "."], { cwd: repo, env: baseEnv, stdio: "pipe" });
    execFileSync("git", ["commit", "--quiet", "-m", "init"], { cwd: repo, env: baseEnv, stdio: "pipe" });
    execFileSync("git", ["worktree", "add", "--quiet", wt, "-b", "wt-branch"], { cwd: repo, env: baseEnv, stdio: "pipe" });
    const wtGitDir = execFileSync("git", ["rev-parse", "--git-dir"], { cwd: wt, env: baseEnv, encoding: "utf8" }).trim();
    const out = execFileSync("sh", [path.join(wt, ".githooks/pre-push")], {
      cwd: wt,
      input: refs,
      env: { ...baseEnv, GIT_DIR: wtGitDir, GIT_WORK_TREE: wt },
      encoding: "utf8",
    });
    const result = JSON.parse(out.trim());
    assert.equal(result.gitDir, null);
    assert.equal(result.gitWorkTree, null);
    assert.equal(path.basename(result.cwd), "wt");
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});
