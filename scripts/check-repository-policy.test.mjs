import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { repositoryPolicyProblems, checkRepositoryPolicy } from "./check-repository-policy.mjs";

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
  const git = (...args) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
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
