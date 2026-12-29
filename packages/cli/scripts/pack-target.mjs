import { execFileSync } from "node:child_process"
import { copyFileSync, cpSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { microsandboxPlatformPackage, stageRuntimeNodeModules } from "../../../apps/desktop/scripts/prepare-runtime-node-modules.mjs"

const cli = fileURLToPath(new URL("../", import.meta.url))
const server = resolve(cli, "../../apps/server")
if (!microsandboxPlatformPackage()) throw new Error("No native sandbox runtime for this platform.")
const destination = resolve(process.argv[2] ?? `openwork-target-${process.platform}-${process.arch}.tar.gz`)
const scratch = mkdtempSync(join(tmpdir(), "openwork-target-"))
const stage = join(scratch, "app")
try {
  for (const item of ["bin", "src", "package.json"]) cpSync(join(cli, item), join(stage, item), { recursive: true })
  stageRuntimeNodeModules(join(stage, "node_modules"), {
    roots: [
      { name: "@openwork/sandbox-microsandbox", fromPackageJson: join(server, "package.json") },
      { name: "@openwork/types", fromPackageJson: join(cli, "package.json") },
    ],
  })
  execFileSync("bun", ["build", "src/computers/target-host.ts", "--target", "node", "--format", "esm",
    "--external", "bun:sqlite", "--external", "drizzle-orm/bun-sqlite", "--outfile", join(stage, "target-host.mjs")],
  { cwd: server, stdio: "inherit" })
  execFileSync("tar", ["-czf", "target.tar.gz", "-C", "app", "."], { cwd: scratch, stdio: "inherit" })
  copyFileSync(join(scratch, "target.tar.gz"), destination)
  console.log(destination)
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
