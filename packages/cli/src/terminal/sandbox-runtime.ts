import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { CliError } from "../io.ts"

type Package = { name: string; version: string; integrity: string }

export async function targetModule() {
  const entry = new URL("../../target-host.mjs", import.meta.url)
  const manifest = new URL("../../sandbox-runtime.json", import.meta.url)
  if (!existsSync(manifest)) return entry
  const bytes = readFileSync(manifest)
  const packages: Package[] = JSON.parse(bytes.toString())
  const suffix = process.platform === "linux" ? "-gnu" : process.platform === "win32" ? "-msvc" : ""
  const binding = `@superradcompany/microsandbox-${process.platform}-${process.arch}${suffix}`
  if (!packages.some(item => item.name === binding)) throw new CliError("unsupported_platform", "No sandbox runtime for this platform.")
  const adapter = new URL("../../sandbox-adapter.mjs", import.meta.url)
  const key = createHash("sha256").update(bytes).update(readFileSync(entry)).update(readFileSync(adapter)).digest("hex")
  const parent = join(homedir(), ".openwork", "sandbox-runtimes")
  const directory = join(parent, key)
  const module = pathToFileURL(join(directory, "target-host.mjs"))
  if (existsSync(module)) return module
  mkdirSync(parent, { recursive: true, mode: 0o700 })
  const stage = mkdtempSync(join(parent, ".install-"))
  try {
    for (const { name, version, integrity } of packages) {
      if (name !== binding && name !== "microsandbox" && name !== "@microsandbox/types") continue
      const filename = name.split("/").at(-1)
      const response = await fetch(`https://registry.npmjs.org/${name}/-/${filename}-${version}.tgz`, {
        redirect: "error", signal: AbortSignal.timeout(120_000),
      })
      if (!response.ok) throw new CliError("download_failed", `Could not download the sandbox runtime (${response.status}).`)
      const archive = Buffer.from(await response.arrayBuffer())
      if (`sha512-${createHash("sha512").update(archive).digest("base64")}` !== integrity) throw new CliError("integrity", "Sandbox runtime integrity check failed.")
      const root = join(stage, "node_modules", name)
      mkdirSync(root, { recursive: true })
      execFileSync("tar", ["-xzf", "-", "-C", root, "--strip-components=1"], { input: archive, stdio: ["pipe", "ignore", "pipe"] })
    }
    const sdk = join(stage, "node_modules", "@openwork", "sandbox-microsandbox")
    mkdirSync(sdk, { recursive: true })
    writeFileSync(join(sdk, "package.json"), JSON.stringify({ type: "module", main: "./index.mjs" }))
    copyFileSync(adapter, join(sdk, "index.mjs"))
    copyFileSync(entry, join(stage, "target-host.mjs"))
    if (!existsSync(module)) renameSync(stage, directory)
    return module
  } finally {
    rmSync(stage, { force: true, recursive: true })
  }
}
