import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const otherLockfiles = new Set(["package-lock.json", "npm-shrinkwrap.json", "yarn.lock", "bun.lock", "bun.lockb"]);
const gitRepoLocationEnvVars = new Set([
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_COMMON_DIR",
  "GIT_DIR",
  "GIT_GRAFT_FILE",
  "GIT_IMPLICIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_NO_REPLACE_OBJECTS",
  "GIT_OBJECT_DIRECTORY",
  "GIT_PREFIX",
  "GIT_REPLACE_REF_BASE",
  "GIT_SHALLOW_FILE",
  "GIT_WORK_TREE",
]);

export function cleanGitEnv(baseEnv = process.env) {
  const env = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (gitRepoLocationEnvVars.has(key)) continue;
    env[key] = value;
  }
  return env;
}

export function repositoryPolicyProblems(files, packageManager) {
  const problems = [];
  if (typeof packageManager !== "string" || !/^pnpm@\d+\.\d+\.\d+(?:\+sha(?:224|256|384|512)\.[a-f0-9]+)?$/.test(packageManager)) {
    problems.push("package.json: pin packageManager to an exact pnpm version");
  }
  for (const file of files) {
    if (file === "packages/docs/openapi.json" || file.startsWith("packages/sdk/src/gen/")) {
      problems.push(`${file}: generated contract must not be tracked; remove it from Git, then run pnpm den:contract locally`);
    }
    if (otherLockfiles.has(path.posix.basename(file))) {
      problems.push(`${file}: use pnpm and pnpm-lock.yaml, not a second package manager's lockfile`);
    }
  }
  return problems;
}

export function checkRepositoryPolicy(repoRoot = root) {
  const files = execFileSync("git", ["ls-files", "-z", "--cached"], { cwd: repoRoot, env: cleanGitEnv(), encoding: "utf8" }).split("\0").filter(Boolean);
  const { packageManager } = JSON.parse(readFileSync(path.join(repoRoot, "package.json"), "utf8"));
  return repositoryPolicyProblems(files, packageManager);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const problems = checkRepositoryPolicy();
  for (const problem of problems) console.error(problem);
  console.log(`Repository policy: ${problems.length} violation(s).`);
  process.exitCode = problems.length ? 1 : 0;
}
