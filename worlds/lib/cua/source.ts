import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { once } from "node:events";
import { pipeline } from "node:stream/promises";
import { start } from "./host.ts";

const exec = promisify(execFile);
const source = fileURLToPath(new URL("source.sh", import.meta.url));

// Ignore ignored files, developer state and local credentials even for a dev snapshot.
export function devPath(path: string) {
  return (
    /^(?:apps|ee|packages|evals|scripts|worlds|patches|config|tools|\.devcontainer)\/|^[^/]+\.(?:[mc]?[jt]sx?|json|yaml|toml)$/.test(
      path,
    ) &&
    !/(^|\/)(\.env(?:\.|$)|\.git(?:\/|$)|\.npmrc|\.ssh|\.aws|\.local|node_modules|credentials(?:\.|\/)|secrets?(?:\.|\/))|\.(?:key|p12|pem)$/i.test(
      path,
    )
  );
}

async function transfer(vm: string, producer: string, args: string[], script: string, input?: string) {
  const local = spawn(producer, args, {
    stdio: ["pipe", "pipe", "inherit"],
    env: { ...process.env, COPYFILE_DISABLE: "1" },
  });
  const guest = start([
    "sb",
    "exec",
    "-i",
    `local:${vm}`,
    "runuser",
    "-u",
    "world",
    "--",
    "bash",
    "-euc",
    `cd /workspace\n${script}`,
  ]);
  guest.stdout.resume();
  guest.stderr.pipe(process.stderr, { end: false });
  local.stdin.end(input);
  try {
    const [a, b] = await Promise.all([once(local, "close"), once(guest, "close"), pipeline(local.stdout, guest.stdin)]);
    if (a[0] !== 0 || b[0] !== 0) throw new Error("Cua source transfer failed");
  } finally {
    local.kill();
    guest.kill();
  }
}

export async function syncSource(vm: string, sha: string, dev: boolean) {
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error("Expected a full git commit");
  await exec("git", ["cat-file", "-e", `${sha}^{commit}`]).catch(() =>
    exec("git", ["fetch", "--no-tags", "--no-write-fetch-head", "origin", sha]),
  );
  await transfer(
    vm,
    "bash",
    [source, sha],
    `git init -q\ngit index-pack --stdin\necho ${sha} >.git/shallow\ngit checkout -q --detach ${sha}\ntest "$(git rev-parse HEAD)" = ${sha}`,
  );
  if (!dev) return;
  const names = async (args: string[]) =>
    (await exec("git", args, { maxBuffer: 32 << 20 })).stdout.split("\0").filter(Boolean).filter(devPath);
  const modified = await names(["diff", "--no-renames", "--name-only", "--diff-filter=ACMT", "-z", sha]);
  const added = await names(["ls-files", "--others", "--exclude-standard", "-z"]);
  const removed = await names(["diff", "--no-renames", "--name-only", "--diff-filter=D", "-z", sha]);
  if (removed.length) await transfer(vm, "cat", [], "xargs -0 -r rm -f --", removed.join("\0") + "\0");
  const files = [...new Set([...modified, ...added])];
  if (files.length)
    await transfer(
      vm,
      "tar",
      ["--no-recursion", "-czf", "-", "--null", "-T", "-"],
      "tar xzf -",
      files.join("\0") + "\0",
    );
}
