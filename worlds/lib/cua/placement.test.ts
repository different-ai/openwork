import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveTarget } from "../../../packages/world/src/target.ts";
import { main, parseWorldArgs } from "../../../packages/world/src/cli.ts";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readWorldSupport, assertWorldSupport } from "../../../packages/world/src/support.ts";
import { WORLD_GUIDES } from "../../../packages/world/src/catalog.ts";
import { hostCommand, VM_NAME, reapCua, requireParityHeadroom } from "./host.ts";

test("chat parity refuses a full or unrecognized host volume before VM creation", () => {
  assert.throws(() => requireParityHeadroom("/dev/test 500000000 495000000 5000000 99% /System/Volumes/Data"));
  assert.throws(() => requireParityHeadroom(""));
  assert.throws(() => requireParityHeadroom("filesystem unavailable"));
  requireParityHeadroom("/dev/test 500000000 450000000 50000000 90% /System/Volumes/Data");
});
import { devPath } from "./source.ts";
import { options } from "./run.ts";
import { fileURLToPath } from "node:url";

const worlds = [
  "preview-app-web",
  "dev-app-web",
  "preview-den",
  "acme-web",
  "preview-desktop",
  "preview-full",
  "preview-workbot",
];
test("Cua is optional and only supports Linux on the seven requested recipes", async () => {
  assert.deepEqual(resolveTarget({}, "darwin"), { provider: "local", os: "macos" });
  assert.throws(() => resolveTarget({ provider: "cua", os: "windows" }));
  const target = resolveTarget({ provider: "cua" });
  for (const name of [...worlds, "live-desktop", "workshop-fleet", "preview-agents"]) {
    const support = await readWorldSupport(fileURLToPath(new URL(`../../${name}.ts`, import.meta.url)));
    if (worlds.includes(name)) {
      assertWorldSupport(name, support, target);
      assert.equal(support?.at(0), "local/host");
      if (WORLD_GUIDES[name])
        assert.deepEqual(
          WORLD_GUIDES[name].targets.map((t) => t.target),
          support,
        );
      assert.deepEqual(options(name, [], {}).guestArgs, []);
    } else assert.throws(() => assertWorldSupport(name, support, target));
  }
});
test("feature shortcut requires a seeded disposable Den and leaves the guest CLI arguments intact", () => {
  const args = ["--all-features", "--lifetime", "240"];
  const env = { OPENWORK_WORLD_SEEDS: '[{"name":"workspace"}]' };
  assert.deepEqual(options("preview-full", args, env), {
    flags: true,
    minutes: 240,
    guestArgs: ["--seed", "workspace", "--", "--lifetime", "240"],
  });
  assert.throws(() => options("preview-full", args, {}));
  assert.throws(() => options("preview-desktop", args, env));
  assert.throws(() => options("live-desktop", [], env));
});
test("chat parity is limited to a seeded full World and does not implicitly enable all features", () => {
  const env = { OPENWORK_WORLD_SEEDS: '[{"name":"workspace"}]' };
  const parity = options("preview-full", ["--chat-parity", "--lifetime", "240"], env);
  assert.equal(parity.parity, true);
  assert.equal(parity.flags, false);
  assert.equal(parity.minutes, 240);
  assert.throws(() => options("preview-den", ["--chat-parity"], env));
  assert.throws(() => options("preview-full", ["--chat-parity"]));
  assert.throws(() => options("preview-full", ["--chat-parity", "--chat-parity"], env));
});
test("host and VM identity stay bounded; guest data never becomes a host command", async () => {
  assert.throws(() => hostCommand([], undefined, "-V"));
  assert.equal(
    hostCommand(["sb", "exec", "two words"], undefined, "user@studio")[1].at(-1),
    "exec ~/.local/bin/cua 'sb' 'exec' 'two words'",
  );
  assert.ok(VM_NAME.test("developer-world-1234567890abcdef"));
  const outcome = await reapCua(
    { kind: "cua-vm", id: "not-a-world", match: "local", at: "" },
    {
      cwd: ".",
      allowedTmpRoots: [],
      exec: async () => {
        throw new Error("never reach Cua");
      },
    },
  );
  assert.equal(outcome.status, "skipped");
});
test("the controller keeps placement explicit and rejects releases or local credentials before boot", async () => {
  const args = parseWorldArgs([
    "up",
    "preview-full",
    "--place",
    "cua",
    "--seed",
    "workspace",
    "--detach",
    "--",
    "--all-features",
  ]);
  assert.equal(args.kind, "up");
  if (args.kind !== "up") return;
  assert.equal(args.place, "cua");
  assert.deepEqual(args.args, ["--all-features"]);
  for (const extra of [
    ["--source", "desktop=release:0.18.52/public"],
    ["--env", "LANG"],
  ]) {
    const lines: string[] = [];
    const code = await main(["up", "preview-desktop", "--place", "cua", ...extra], {
      cwd: process.cwd(),
      worldsDirectory: join(process.cwd(), "worlds"),
      print: (line) => lines.push(line),
      progress: (line) => lines.push(line),
    });
    assert.equal(code, 1);
    assert.match(lines.join("\n"), /requires one source revision|do not forward local/);
  }
});

test("Cua source pack preserves the commit without transferring other history or working files", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cua-source-"));
  const git = async (...args: string[]) => (await promisify(execFile)("git", args, { cwd: dir })).stdout.trim();
  try {
    await git("init", "-q");
    for (const message of ["base", "preview"])
      await git(
        "-c",
        "user.name=Example",
        "-c",
        "user.email=test@example.invalid",
        "-c",
        "commit.gpgSign=false",
        "commit",
        "--allow-empty",
        "-qm",
        message,
      );
    const sha = await git("rev-parse", "HEAD");
    const parent = await git("rev-parse", "HEAD^");
    const packer = fileURLToPath(new URL("source.sh", import.meta.url));
    await promisify(execFile)(
      "bash",
      ["-euc", 'git init -q guest; bash "$1" "$2" | git -C guest index-pack --stdin', "pack", packer, sha],
      { cwd: dir },
    );
    assert.equal(await git("-C", "guest", "cat-file", "-t", sha), "commit");
    await assert.rejects(git("-C", "guest", "cat-file", "-t", parent));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("dev sync includes source, not reports or machine-local configuration", () => {
  assert.ok(devPath("apps/app/src/new.ts"));
  for (const name of [
    ".env",
    "apps/desktop/.env.local",
    "apps/server/credentials.json",
    "reports/test.md",
    "apps/server/key.pem",
    "apps/app/node_modules/x.js",
  ])
    assert.equal(devPath(name), false);
});
