import { execFileSync } from "node:child_process";
import { mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { imageLock, imageLockPath, preparePackagedSandboxImage, resolveGitImage } from "../apps/desktop/scripts/prepare-packaged-sandbox-image.mjs";
import { imageIdentity } from "../ee/packages/headless-computer/scripts/desktop-identity.mjs";
import { computerSnapshotSlug } from "../ee/packages/headless-computer/src/image.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const usage = `pnpm sandbox:image                         Show image versions
pnpm sandbox:image local <Git version>     Verify and pin both Desktop architectures
pnpm sandbox:image cloud                   Build the Cloud workspace image locally with Docker
pnpm sandbox:image headless <target>       Build a provider snapshot (daytona, freestyle or freestyle-desktop)`;
const [mode, value, extra] = process.argv.slice(2);
const builders = new Map([
  ["daytona", "snapshot:build:daytona"],
  ["freestyle", "snapshot:build"],
  ["freestyle-desktop", "snapshot:build:freestyle-desktop"],
]);
if (extra !== undefined) throw new Error(usage);
if (!mode) {
  console.log(`Desktop and local Cloud: ${imageLock.repository}:${imageLock.tag} (${imageLock.indexDigest})`);
  console.log("Cloud workspace: ee/apps/den-worker-runtime/Dockerfile.daytona-snapshot");
  console.log(`Headless: ${computerSnapshotSlug()} (Freestyle), ${computerSnapshotSlug()}-daytona (Daytona)`);
  console.log(`Headless desktop: workbot-desktop-freestyle-${(await imageIdentity({ root })).trim().slice(0, 16)}`);
  console.log(usage);
} else if (mode === "local" && /^\d+\.\d+\.\d+$/.test(value)) {
  const lock = await resolveGitImage(value);
  const stage = await mkdtemp(join(dirname(imageLockPath), ".sandbox-image-"));
  try {
    for (const arch of ["arm64", "x64"]) {
      const result = await preparePackagedSandboxImage(join(stage, arch), { arch, lock });
      console.log(`Verified ${arch}: ${result.reference}`);
    }
    const pending = join(stage, "lock.json");
    await writeFile(pending, `${JSON.stringify(lock, null, 2)}\n`);
    await rename(pending, imageLockPath);
    console.log("Review apps/server/src/packaged-sandbox-image.json and ship it with Desktop.");
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
} else if (mode === "cloud" && value === undefined) {
  execFileSync("bash", ["scripts/create-daytona-openwork-snapshot.sh", "--build-only"], { cwd: root, stdio: "inherit" });
} else if (mode === "headless" && builders.has(value)) {
  const env = { ...process.env };
  delete env.HEADLESS_COMPUTER_SNAPSHOT;
  const run = script => {
    const entry = process.env.npm_execpath;
    const args = ["--filter", "@openwork-ee/headless-computer", "run", script];
    execFileSync(entry ? process.execPath : "pnpm", entry ? [entry, ...args] : args, { cwd: root, env, stdio: "inherit" });
  };
  if (value === "freestyle-desktop") run("build");
  run(builders.get(value));
} else {
  throw new Error(usage);
}
