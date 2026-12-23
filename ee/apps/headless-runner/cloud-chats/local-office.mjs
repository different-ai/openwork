import { createHash, randomUUID } from "node:crypto"
import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { withBlocks } from "../../../../packages/sandbox/src/index.ts"
import lock from "./office-tools.json" with { type: "json" }

const wheelFolder = "/opt/openwork-office-wheels"
const install = `pip install --no-index --no-deps --disable-pip-version-check --root-user-action=ignore -q ${wheelFolder}/*.whl && rm -rf ${wheelFolder}`
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex")
const filePattern = /^[A-Za-z0-9_.-]+\.whl$/

export const officeToolsCache = join(homedir(), "Library", "Application Support", "OpenWork Local Cloud", "office-tools")

export function officeImage(arch = process.arch) {
  const digest = lock.image.manifests[arch]
  if (!digest) throw new Error(`The local Office tools image is pinned for Apple silicon only, not ${arch}.`)
  return `${lock.image.repository}@${digest}`
}

async function wheel({ file, url, sha256: expected }, cache) {
  if (!filePattern.test(file) || !url.startsWith("https://files.pythonhosted.org/packages/") || !/^[a-f0-9]{64}$/.test(expected)) {
    throw new Error("The Office tools lock file is invalid.")
  }
  const path = join(cache, file)
  const cached = await readFile(path).catch(error => {
    if (error.code === "ENOENT") return null
    throw error
  })
  if (cached && sha256(cached) === expected) return { file, bytes: cached }
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(120_000) })
  if (!response.ok) throw new Error(`Could not download ${file} (HTTP ${response.status}).`)
  const bytes = Buffer.from(await response.arrayBuffer())
  if (sha256(bytes) !== expected) throw new Error(`${file} does not match its pinned SHA-256.`)
  const pending = `${path}.${randomUUID()}.pending`
  await writeFile(pending, bytes, { mode: 0o600 })
  await rename(pending, path)
  return { file, bytes }
}

export async function prepareOfficeTools(cache = officeToolsCache) {
  const image = officeImage()
  await mkdir(cache, { recursive: true, mode: 0o700 })
  const wheels = []
  for (const entry of lock.wheels) wheels.push(await wheel(entry, cache))
  return { image, wheels }
}

export async function installOfficeTools(provider, handle, wheels) {
  const { run, files } = withBlocks(provider, ["run", "files"], "The Cloud sandbox")
  const made = await run(handle, { command: `mkdir -p ${wheelFolder}`, timeoutMs: 30_000 })
  if (made.exitCode !== 0) throw new Error("The Office tools folder could not be created in the Cloud sandbox.")
  for (const { file, bytes } of wheels) await files.write(handle, `${wheelFolder}/${file}`, bytes, { timeoutMs: 120_000 })
  const installed = await run(handle, { command: install, timeoutMs: 300_000 })
  if (installed.exitCode !== 0) throw new Error(`The Office tools could not be installed in the Cloud sandbox: ${installed.stderr.slice(-400)}`)
}
