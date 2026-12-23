import { randomUUID } from "node:crypto"
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import { dirname, join, resolve } from "node:path"

export function diskWorkspaceStore(directory) {
  const root = resolve(directory)
  const pathOf = key => {
    if (typeof key !== "string" || !/^[A-Za-z0-9._/-]+$/.test(key) || key.split("/").some(part => part === "" || part === "." || part === "..")) {
      throw new Error("invalid_workspace_key")
    }
    return join(root, key)
  }
  return {
    async put(key, bytes) {
      const path = pathOf(key)
      await mkdir(dirname(path), { recursive: true, mode: 0o700 })
      const pending = `${path}.${randomUUID()}.pending`
      await writeFile(pending, bytes, { mode: 0o600 })
      await rename(pending, path)
    },
    async get(key) {
      try {
        return new Uint8Array(await readFile(pathOf(key)))
      } catch (error) {
        if (error.code === "ENOENT") return null
        throw error
      }
    },
    async delete(key) {
      await rm(pathOf(key), { force: true })
    },
  }
}
