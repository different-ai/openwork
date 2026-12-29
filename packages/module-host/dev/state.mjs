import { constants } from "node:fs"
import { chmod, lstat, mkdir, mkdtemp, open, realpath, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fingerprint } from "../protocol.mjs"

async function privateFolder(folder) {
  await mkdir(folder, { mode: 0o700, recursive: true })
  const state = await lstat(folder)
  if (!state.isDirectory() || (process.getuid && state.uid !== process.getuid())) throw new Error("Unsafe preview directory.")
  await chmod(folder, 0o700)
  return folder
}

export async function workspaceState(home, file, { organizationId, userId, memberId }) {
  const address = fingerprint([await realpath(file), organizationId, userId, memberId])
  const storage = await privateFolder(resolve(home, ".local/state/openwork/module-previews"))
  const folder = await privateFolder(join(storage, address))
  const database = join(folder, "modules.sqlite")
  const handle = await open(database, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600)
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.nlink !== 1 || (process.getuid && stat.uid !== process.getuid())) throw new Error("Unsafe preview database.")
    await handle.chmod(0o600)
  } finally { await handle.close() }
  const root = await mkdtemp(join(tmpdir(), "openwork-preview-"))
  const close = () => rm(root, { recursive: true, force: true })
  try {
    for (const path of ["home", "state", "workspace", "config/openwork", "config/opencode", "data/openwork", "data/opencode", "cache"]) {
      await mkdir(join(root, path), { recursive: true, mode: 0o700 })
    }
    return { root, database, localAccount: { userId, organizationId, installation: "dev-" + address.slice(0, 32) }, close }
  } catch (error) {
    await close()
    throw error
  }
}
