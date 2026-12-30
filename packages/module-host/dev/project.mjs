import { lstat, realpath, stat } from "node:fs/promises"
import { basename, join } from "node:path"
import { review } from "../source/build.mjs"

export async function project(path) {
  const folder = await realpath(path).catch(() => null)
  if (folder && (await stat(folder)).isFile() && basename(folder).endsWith(".json")) return folder
  if (folder) {
    const candidates = []
    for (const relative of ["deployment.json", "modular/deployment.json"]) {
      const file = join(folder, relative)
      if ((await lstat(file).catch(() => null))?.isFile()) candidates.push(file)
    }
    if (candidates.length === 1) return realpath(candidates[0])
    if (candidates.length > 1) throw new Error("Both deployment.json and modular/deployment.json exist. Give the exact file to review.")
  }
  throw new Error("Choose a reviewed app directory with deployment.json or name its deployment JSON file.")
}

export async function build(file) {
  const files = new Set()
  const result = await review(file, { watch: files })
  if (result.metadata.organizationId !== "local") throw new Error('Account previews require a local deployment with organizationId "local".')
  const { clients, services } = result.metadata
  if (services.some(source => !source.functions && source.id !== "dictation")) {
    throw new Error("Use named server functions for local previews. Only the built-in dictation service supports legacy handlers here.")
  }
  if (clients.some(client => client.id === "composer")) throw new Error("The composer source is reserved for local recording.")
  return { ...result, files: [...files] }
}

export async function fingerprintFiles(files) {
  const stamps = []
  for (const path of files) {
    const f = await stat(path, { bigint: true }).catch(() => null)
    stamps.push(f ? [f.ino, f.mtimeNs, f.size].join(".") : "-")
  }
  return stamps.join("|")
}
