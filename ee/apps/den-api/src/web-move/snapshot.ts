import { createHash } from "node:crypto"
import { mkdtempDisposable, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { shellQuote } from "@openwork/sandbox"
import { z } from "zod"
import { MoveFailure } from "./move.js"

export type HistorySource = {
  runtime: string
  volume: string
  run(command: string): Promise<string>
  read(path: string): Promise<Uint8Array>
}

const manifest = z.array(z.strictObject({
  path: z.string().startsWith("/").endsWith(".db").or(z.string().startsWith("/").endsWith(".db-wal")),
  name: z.string().regex(/^[0-2]\.db(-wal)?$/),
  bytes: z.number().int().positive().max(512 * 1024 * 1024),
  sha: z.string().regex(/^[0-9a-f]{64}$/),
})).max(6)

const scan = String.raw`
const fs = require("node:fs")
const { join, isAbsolute } = require("node:path")
const { createHash } = require("node:crypto")
const [runtime, volume, backup] = process.argv.slice(1)
const hash = bytes => createHash("sha256").update(bytes).digest("hex")
const roots = [
  process.env.OPENWORK_ENGINE_STATE_PATH || join(process.env.XDG_DATA_HOME || join(process.env.HOME, ".local", "share"), "opencode"),
  join(runtime, "opencode-v1", "state"),
  join(runtime, "opencode-v2", "state"),
]
const files = []
for (const [i, root] of roots.entries()) {
  const database = join(root, "opencode.db")
  for (const suffix of ["", "-wal", "-journal"]) {
    const path = database + suffix
    const stat = fs.lstatSync(path, { throwIfNoEntry: false })
    if (!stat) continue
    if (!isAbsolute(path) || !stat.isFile() || fs.realpathSync(path) !== path || stat.size > 536870912) throw Error("invalid_file")
    if (!stat.size) continue
    if (suffix && (suffix !== "-wal" || files.at(-1)?.path !== database)) throw Error("unsettled_database")
    files.push({ path, name: i + ".db" + suffix, bytes: stat.size, sha: hash(fs.readFileSync(path)) })
  }
}
if (backup) {
  if (backup !== hash(JSON.stringify(files))) throw Error("changed")
  const base = join(volume, "web-history-backups")
  if (!fs.statSync(volume).isDirectory() || fs.realpathSync(volume) !== volume) throw Error("missing_volume")
  function directory(dir) {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { mode: 0o700 })
    if (fs.realpathSync(dir) !== dir || !fs.lstatSync(dir).isDirectory()) throw Error("invalid_directory")
    return dir
  }
  directory(base)
  const first = directory(join(base, backup))
  const partial = files.some(file => {
    const stat = fs.lstatSync(join(first, file.name), { throwIfNoEntry: false })
    return stat?.isFile() && stat.size === 0
  })
  const destination = partial ? directory(join(first, "retry")) : first
  for (const file of files) {
    const target = join(destination, file.name)
    if (!fs.existsSync(target)) {
      const bytes = fs.readFileSync(file.path)
      if (hash(bytes) !== file.sha) throw Error("changed")
      fs.writeFileSync(target, bytes, { flag: "wx", mode: 0o600 })
    }
    if (!fs.lstatSync(target).isFile() || hash(fs.readFileSync(target)) !== file.sha) throw Error("backup_mismatch")
  }
}
process.stdout.write(JSON.stringify(files))
`

export async function captureSource(source: HistorySource) {
  async function snapshot(backup = "") {
    const command = ["node", "-e", scan, "--", source.runtime, source.volume, backup].map(shellQuote).join(" ")
    const result = await source.run(command)
    const files = manifest.parse(JSON.parse(result))
    if (!files.length) throw new MoveFailure("missing_database")
    const digest = createHash("sha256").update(JSON.stringify(files)).digest("hex")
    return { files, digest }
  }

  const { files, digest } = await snapshot()
  const directory = await mkdtempDisposable(join(tmpdir(), "web-move-"))
  async function check(backup = "") {
    if ((await snapshot(backup)).digest !== digest) throw new MoveFailure("source_changed")
  }
  try {
    const databases: string[] = []
    for (const file of files) {
      const bytes = await source.read(file.path)
      if (bytes.length !== file.bytes || createHash("sha256").update(bytes).digest("hex") !== file.sha) {
        throw new MoveFailure("download_mismatch")
      }
      const target = join(directory.path, file.name)
      await writeFile(target, bytes, { flag: "wx", mode: 0o600 })
      if (file.name.endsWith(".db")) databases.push(target)
    }
    await check()
    return { databases, check: () => check(), backup: () => check(digest), [Symbol.asyncDispose]: () => directory.remove() }
  } catch (error) {
    await directory.remove()
    throw error
  }
}

export async function withCapturedSource<T>(source: HistorySource, visit: (copy: Awaited<ReturnType<typeof captureSource>>) => Promise<T>) {
  await using copy = await captureSource(source)
  return await visit(copy)
}
