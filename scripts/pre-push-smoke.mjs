import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { pipeline } from "node:stream/promises";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { needsPackagedSmoke } from "../.github/scripts/classify-ci-changes.mjs";

const git = (...args) => execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trimEnd();

export function smokeCommits(input, run = git) {
  const commits = new Set();
  for (const line of input.trim().split("\n")) {
    const [, sha, ref, remote] = line.split(" ");
    if (!ref?.startsWith("refs/heads/") || /^0+$/.test(sha)) continue;
    try {
      const base = /^0+$/.test(remote) ? run("merge-base", "origin/dev", sha) : remote;
      const paths = run("diff", "--name-only", "--no-renames", "-z", base, sha, "--").split("\0");
      const files = paths.filter(Boolean).map(filename => ({ filename, status: "modified" }));
      if (!needsPackagedSmoke({ eventName: "pull_request", files, expectedCount: files.length })) continue;
    } catch {
      console.warn("Cannot determine pushed paths; selecting packaged smoke.");
    }
    commits.add(sha);
  }
  return [...commits];
}

async function smoke(sha) {
  const image = execFileSync("docker", ["build", "-q", "-"], {
    input: readFileSync("scripts/packaged-smoke.Dockerfile"), encoding: "utf8", stdio: ["pipe", "pipe", "inherit"],
  }).trim();
  // Stream a shallow snapshot: no host mount, working edits, Git config or history.
  const objects = git("rev-list", "--objects", "--no-object-names", `${sha}^{tree}`);
  const pack = spawn("git", ["pack-objects", "--stdout"], { stdio: ["pipe", "pipe", "inherit"] });
  const container = spawn("docker", ["run", "--rm", "-i", "--shm-size=1g", "--add-host=den.openwork.test:127.0.0.1",
    "-e", `SMOKE_SHA=${sha}`, "-v", "openwork-smoke-pnpm:/home/node/.local/share/pnpm",
    "-v", "openwork-smoke-cache:/home/node/.cache", image], { stdio: ["pipe", "inherit", "inherit"] });
  pack.stdin.end(`${sha}\n${objects}\n`);
  const [[packed], [tested]] = await Promise.all([once(pack, "close"), once(container, "close"), pipeline(pack.stdout, container.stdin)]);
  if (packed !== 0 || tested !== 0) throw new Error(`Packaged smoke failed for ${sha}; push stopped.`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const commits = smokeCommits(readFileSync(0, "utf8"));
  if (commits.length && spawnSync("docker", ["info"], { stdio: "ignore", timeout: 10_000 }).status !== 0) {
    console.warn("Desktop boot changed. Docker unavailable: packaged smoke deferred to required PR checks.");
  } else {
    for (const sha of commits) {
      console.log(`Checking packaged Enterprise and public desktop on ${sha} in Docker…`);
      await smoke(sha);
    }
  }
}
