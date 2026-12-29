import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync, type Stats } from "node:fs"
import { join, resolve } from "node:path"
import { moduleManifest, type ModuleManifest } from "#module-schema"
import { CliError } from "./io.ts"
import { isRecord } from "./json.ts"

const MAX_FILE_BYTES = 1024 * 1024

function invalid(message: string): never {
  throw new CliError("invalid_module_source", message)
}

function sameFile(left: Stats, right: Stats): boolean {
  return left.dev === right.dev && left.ino === right.ino
}

function sourcePath(value: string): string[] {
  const parts = value.replace(/^\.\//, "").split("/")
  if (parts.some((part) => !part || /[. ]$|[:\\\u0000-\u001f]/.test(part))) {
    invalid("Module file references must be relative paths inside the module directory, without '..' or drive names.")
  }
  return parts
}

export function moduleReader(directory: string) {
  const selected = resolve(directory)
  let root: string
  let rootStats: Stats
  try {
    rootStats = lstatSync(selected)
    if (!rootStats.isDirectory()) invalid("The module directory must be a directory, not a symlink.")
    root = realpathSync(selected)
    if (!sameFile(rootStats, lstatSync(root))) invalid("The module directory changed while it was being read.")
  } catch (error) {
    if (error instanceof CliError) throw error
    invalid("Could not open the module directory.")
  }

  function read(reference: string): string
  function read(reference: string, optional: true): string | undefined
  function read(reference: string, optional?: true): string | undefined {
    const parts = sourcePath(reference)
    const label = JSON.stringify(reference)
    try {
      const directories = [{ path: root, stats: rootStats }]
      let path = root
      for (const part of parts.slice(0, -1)) {
        path = join(path, part)
        const stats = lstatSync(path)
        if (!stats.isDirectory()) invalid(`Module file ${label} uses a symlink or a non-directory path.`)
        directories.push({ path, stats })
      }
      const file = parts.at(-1)
      if (!file) invalid("A module file name is required.")
      path = join(path, file)
      const checkDirectories = () => {
        for (const entry of directories) {
          const found = lstatSync(entry.path)
          if (!found.isDirectory() || !sameFile(entry.stats, found)) invalid(`The path to module file ${label} changed while it was being read.`)
        }
      }
      const expected = lstatSync(path)
      if (!expected.isFile() || expected.nlink !== 1) invalid(`Module file ${label} must be a regular file, not a symlink or hard link.`)
      const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
      try {
        checkDirectories()
        const before = fstatSync(fd)
        if (!before.isFile() || before.nlink !== 1 || !sameFile(expected, before)) invalid(`Module file ${label} changed while it was being opened.`)
        if (before.size > MAX_FILE_BYTES) invalid(`Module file ${label} exceeds 1 MiB.`)
        const bytes = Buffer.alloc(before.size + 1)
        let size = 0
        while (size < bytes.length) {
          const count = readSync(fd, bytes, size, bytes.length - size, null)
          if (!count) break
          size += count
        }
        const after = fstatSync(fd)
        checkDirectories()
        if (size !== before.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs || !sameFile(before, lstatSync(path))) {
          invalid(`Module file ${label} changed while it was being read.`)
        }
        return new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, size))
      } finally {
        closeSync(fd)
      }
    } catch (error) {
      if (error instanceof CliError) throw error
      if (optional && error instanceof Error && "code" in error && error.code === "ENOENT") return undefined
      invalid(`Could not read module file ${label} as UTF-8.`)
    }
  }

  return read
}

export function packageModule(directory: string): ModuleManifest {
  const read = moduleReader(directory)
  const text = read("openwork.json")
  let source: unknown
  try {
    source = JSON.parse(text)
  } catch {
    invalid("openwork.json is not valid JSON.")
  }
  if (isRecord(source) && isRecord(source.server)) {
    const entries: [string, unknown][] = []
    let expandedBytes = Buffer.byteLength(text)
    for (const [id, body] of Object.entries(source.server)) {
      if (isRecord(body) && Object.keys(body).length === 1 && typeof body.file === "string") {
        const expanded = read(body.file)
        expandedBytes += Buffer.byteLength(expanded)
        if (expandedBytes > MAX_FILE_BYTES) invalid("The expanded module exceeds 1 MiB.")
        entries.push([id, expanded])
      } else {
        entries.push([id, body])
      }
    }
    source = { ...source, server: Object.fromEntries(entries) }
  }
  const parsed = moduleManifest.safeParse(source)
  if (!parsed.success) {
    invalid(`Invalid openwork.json: ${parsed.error.issues.map((issue) => `${issue.path.join(".") || "manifest"}: ${issue.message}`).join("; ")}`)
  }
  return parsed.data
}
