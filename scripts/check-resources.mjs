import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { availableParallelism, homedir, loadavg, totalmem } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { cleanGitEnv } from "./check-repository-policy.mjs";

const GiB = 2 ** 30;

// Leave room for interactive work and the other checks running alongside tsc.
export function workerLimits({
  cores = availableParallelism(),
  memory = Math.min(totalmem(), process.constrainedMemory() || Infinity),
  available = process.availableMemory(),
  load = loadavg()[0],
} = {}) {
  const cpu = Math.max(1, Math.floor((cores - Math.min(cores, load)) / 2));
  const headroom = Math.min(memory * 0.6, available - 2 * GiB);
  return {
    checks: Math.max(1, Math.min(4, cpu, Math.floor(headroom / (2 * GiB)))),
    compilers: Math.max(1, Math.min(3, cpu, Math.floor(headroom / (5 * GiB)))),
  };
}

// A SQLite write transaction is an OS-backed lock. The kernel releases it
// even when the runner is killed, without a stale file or PID to recover.
export async function withCheckLock(name, work, directory = join(homedir(), ".cache", "openwork", "checks")) {
  const { DatabaseSync } = await import("node:sqlite");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(directory, name + ".sqlite"));
  try {
    let waiting = false;
    for (;;) {
      try {
        db.exec("BEGIN IMMEDIATE");
        break;
      } catch (error) {
        if (error.errcode !== 5) throw error; // SQLITE_BUSY
        if (!waiting) console.log(`Waiting for another OpenWork ${name} run to finish…`);
        waiting = true;
        await delay(500);
      }
    }
    return await work();
  } finally {
    db.close();
  }
}

export async function runBounded(items, limit, start) {
  const results = [];
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      results[i] = await start(items[i]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(items.length, limit) }, worker));
  return results;
}

function git(root, ...args) {
  return execFileSync("git", args, { cwd: root, env: cleanGitEnv(), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function cleanRun(root, checks) {
  const head = git(root, "rev-parse", "--verify", "HEAD");
  if (git(root, "status", "--porcelain", "--untracked-files=normal", "--ignore-submodules=none")) return;
  const installs = ["node_modules/.modules.yaml", "evals/node_modules/.modules.yaml"].map(file =>
    statSync(join(root, file), { throwIfNoEntry: false })?.mtimeMs);
  return { head, key: JSON.stringify([head, root, process.version, installs, checks]) };
}

// Only the hook can consume a recent full run. Explicit checks always run.
export async function checkBeforePush(root, checks, refs, run) {
  let file;
  let before;
  try {
    file = join(git(root, "rev-parse", "--absolute-git-dir"), "openwork-check.json");
    before = cleanRun(root, checks);
    if (before && refs?.trim() && refs.trim().split(/\r?\n/).every(line => line.split(" ")[1] === before.head)) {
      const receipt = JSON.parse(readFileSync(file, "utf8"));
      const age = Date.now() - receipt.finished;
      if (receipt.key === before.key && age >= 0 && age < 15 * 60_000) {
        console.log(`Reusing successful checks for unchanged ${before.head.slice(0, 12)}.`);
        return 0;
      }
    }
  } catch { /* No usable receipt. */ }
  if (file) {
    try { rmSync(file, { force: true }); }
    catch { before = undefined; }
  }
  const code = await run();
  if (code === 0 && before) {
    try {
      if (cleanRun(root, checks)?.key === before.key) {
        writeFileSync(file, JSON.stringify({ key: before.key, finished: Date.now() }), { flag: "wx", mode: 0o600 });
      }
    } catch { /* A read-only checkout can still run the checks. */ }
  }
  return code;
}
