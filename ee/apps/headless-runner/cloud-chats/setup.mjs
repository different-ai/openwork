import { spawn } from "node:child_process"
import { constants } from "node:fs"
import { access, mkdtemp, realpath } from "node:fs/promises"
import { tmpdir } from "node:os"
import { isAbsolute, join, relative, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"

const workerdPackage = "@cloudflare/workerd-darwin-arm64"
const dependencies = ["@opencode/sdk@2.4.3", "@opencode/plugin@2.4.3", `${workerdPackage}@1.20261202.1`]
const repo = fileURLToPath(new URL("../../../../", import.meta.url))

export async function setupChatHost({ parent = tmpdir() } = {}) {
  if (process.platform !== "darwin" || process.arch !== "arm64") throw new Error("Local chat setup requires Apple silicon macOS")
  const base = await realpath(parent)
  const fromRepo = relative(await realpath(repo), base)
  if (!isAbsolute(fromRepo) && fromRepo !== ".." && !fromRepo.startsWith(`..${sep}`)) {
    throw new Error("Install the local chat SDK outside the repository")
  }
  const dir = await mkdtemp(join(base, "openwork-chat-sdk-"))
  await new Promise((done, fail) => {
    const child = spawn("npm", ["install", "--prefix", dir, "--ignore-scripts", "--no-audit", "--no-fund",
      "--no-package-lock", "--workspaces=false", "--save-exact", ...dependencies], { cwd: dir, stdio: "ignore" })
    child.once("error", () => fail(new Error("Could not start npm for isolated local chat setup")))
    child.once("close", code => code === 0 ? done() : fail(new Error("Isolated local chat dependency install failed")))
  })
  const nodePath = join(dir, "node_modules")
  const workerdBin = join(nodePath, workerdPackage, "bin", "workerd")
  await access(workerdBin, constants.X_OK)
  return { NODE_PATH: nodePath, WORKERD_BIN: workerdBin }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { console.log(JSON.stringify(await setupChatHost(), null, 2)) }
  catch (error) { console.error(error.message); process.exitCode = 1 }
}
