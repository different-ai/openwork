import { execFileSync } from "node:child_process"
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { randomUUID } from "node:crypto"
import { builtinModules } from "node:module"
import { join, resolve } from "node:path"

if (process.argv.length !== 3) throw new Error("usage: workerd-bundle.mjs <out dir>")
const out = resolve(process.argv[2])
const project = resolve(import.meta.dirname, "..")
const file = process.env.ARTIFACT_STORAGE_TOKEN_FILE
const token = (file ? readFileSync(file, "utf8") : process.env.ARTIFACT_STORAGE_TOKEN ?? "").trim()
if (token.length < 24) throw new Error("Set ARTIFACT_STORAGE_TOKEN_FILE or ARTIFACT_STORAGE_TOKEN to Den's 24+ character token.")
const vars = { ARTIFACT_STORAGE_TOKEN: token }
if (process.env.CELL_TRANSFER_TOKEN) {
  if (process.env.CELL_TRANSFER_TOKEN.length < 32) throw new Error("CELL_TRANSFER_TOKEN must have at least 32 characters.")
  vars.CELL_TRANSFER_TOKEN = process.env.CELL_TRANSFER_TOKEN
}
const config = JSON.parse(readFileSync(join(project, "wrangler.jsonc"), "utf8").replace(/^\s*\/\/.*$/gm, ""))
mkdirSync(out, { recursive: true, mode: 0o700 })
execFileSync(join(project, "node_modules/.bin/esbuild"), [
  "src/index.ts", "--bundle", "--platform=neutral", "--conditions=workerd,browser", "--main-fields=browser,module,main",
  "--format=esm", "--external:node:*", "--external:cloudflare:*",
  ...builtinModules.filter((name) => !name.startsWith("node:")).map((name) => `--alias:${name}=node:${name}`),
  `--outfile=${join(out, "index.js")}`, "--log-level=warning",
], { cwd: project, stdio: "inherit" })
const tmp = join(out, `.wrangler-${randomUUID()}.json`)
writeFileSync(tmp, JSON.stringify({ ...config, main: "index.js", vars: { ...config.vars, ...vars } }), { mode: 0o600, flag: "wx" })
renameSync(tmp, join(out, "wrangler.json"))
