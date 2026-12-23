import { createHash } from "node:crypto"
import { closeSync, fstatSync, openSync, readFileSync, readSync } from "node:fs"
import { inflateRawSync } from "node:zlib"
import { CliError } from "./io.ts"

const BLOB_ENTRY = "blob.json"
const ASSETS_PREFIX = "assets/"
const MAX_BLOB_BYTES = 5 * 1024 * 1024
const MAX_SKILL_FILE_BYTES = 10 * 1024 * 1024
const SHA256_RE = /^[a-f0-9]{64}$/

const CRC_TABLE = new Uint32Array(256)
for (let index = 0; index < 256; index += 1) {
  let value = index
  for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
  CRC_TABLE[index] = value >>> 0
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (const byte of bytes) crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex")
}

export type ZipEntry = {
  name: string
  flags: number
  method: number
  crc: number
  compressedSize: number
  size: number
  externalAttributes: number
  localOffset: number
}

export type ConfigSkillFileRef = { sha256: string; size: number }

export type ConfigInput =
  | { kind: "json"; blob: unknown }
  | {
    kind: "zip"
    blob: unknown
    archivePath: string
    refs: ConfigSkillFileRef[]
    entriesByHash: Map<string, ZipEntry>
  }

type ByteReader = {
  size: number
  read(start: number, length: number): Buffer
}

function bufferReader(bytes: Uint8Array): ByteReader {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return {
    size: buf.length,
    read: (start, length) => buf.subarray(start, start + length),
  }
}

function fileReader(fd: number, size: number): ByteReader {
  return {
    size,
    read(start, length) {
      const buf = Buffer.allocUnsafe(length)
      let total = 0
      while (total < length) {
        const read = readSync(fd, buf, total, length - total, start + total)
        if (read <= 0) throw new CliError("invalid_config_file", "Unexpected end of config archive.")
        total += read
      }
      return buf
    },
  }
}

function isZipMagic(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 4) return false
  return bytes[0] === 0x50 && bytes[1] === 0x4b && (
    (bytes[2] === 0x03 && bytes[3] === 0x04)
    || (bytes[2] === 0x05 && bytes[3] === 0x06)
  )
}

function isSymlink(entry: ZipEntry): boolean {
  return ((entry.externalAttributes >>> 16) & 0o170000) === 0o120000
}

function readCentralDirectory(reader: ByteReader): ZipEntry[] {
  const minimum = 22
  if (reader.size < minimum) throw new CliError("invalid_config_file", "This file is not a valid ZIP archive.")
  const tailStart = Math.max(0, reader.size - minimum - 0xffff)
  const tail = reader.read(tailStart, reader.size - tailStart)
  let end = -1
  for (let index = tail.length - minimum; index >= 0; index -= 1) {
    if (tail.readUInt32LE(index) === 0x06054b50) {
      end = index
      break
    }
  }
  if (end < 0) throw new CliError("invalid_config_file", "This file is not a valid ZIP archive.")
  if (tail.readUInt16LE(end + 4) !== 0 || tail.readUInt16LE(end + 6) !== 0) {
    throw new CliError("invalid_config_file", "Split ZIP archives are not supported.")
  }
  const count = tail.readUInt16LE(end + 10)
  const directorySize = tail.readUInt32LE(end + 12)
  const directoryOffset = tail.readUInt32LE(end + 16)
  if (count === 0xffff || directoryOffset === 0xffffffff || directorySize === 0xffffffff) {
    throw new CliError("invalid_config_file", "ZIP64 archives are not supported.")
  }
  if (directoryOffset + directorySize > reader.size) {
    throw new CliError("invalid_config_file", "This config archive is damaged.")
  }
  const directory = reader.read(directoryOffset, directorySize)
  const entries: ZipEntry[] = []
  let offset = 0
  for (let index = 0; index < count; index += 1) {
    if (offset + 46 > directory.length || directory.readUInt32LE(offset) !== 0x02014b50) {
      throw new CliError("invalid_config_file", "This config archive is damaged.")
    }
    const nameLength = directory.readUInt16LE(offset + 28)
    const extraLength = directory.readUInt16LE(offset + 30)
    const commentLength = directory.readUInt16LE(offset + 32)
    if (offset + 46 + nameLength + extraLength + commentLength > directory.length) {
      throw new CliError("invalid_config_file", "This config archive is damaged.")
    }
    entries.push({
      name: directory.toString("utf8", offset + 46, offset + 46 + nameLength).replaceAll("\\", "/"),
      flags: directory.readUInt16LE(offset + 8),
      method: directory.readUInt16LE(offset + 10),
      crc: directory.readUInt32LE(offset + 16),
      compressedSize: directory.readUInt32LE(offset + 20),
      size: directory.readUInt32LE(offset + 24),
      externalAttributes: directory.readUInt32LE(offset + 38),
      localOffset: directory.readUInt32LE(offset + 42),
    })
    offset += 46 + nameLength + extraLength + commentLength
  }
  return entries
}

function checkEntryBounds(entry: ZipEntry, maxBytes: number): void {
  if (entry.size > maxBytes) {
    throw new CliError("invalid_config_file", `${entry.name} in this config archive exceeds the size limit.`)
  }
  const maxCompressed = entry.method === 0
    ? entry.size
    : entry.size + 65_536 + Math.ceil(entry.size * 0.05)
  if (entry.compressedSize > maxCompressed || entry.compressedSize > maxBytes + 65_536) {
    throw new CliError("invalid_config_file", `${entry.name} in this config archive has an invalid compressed size.`)
  }
}

function readEntryBytes(reader: ByteReader, entry: ZipEntry, maxBytes: number): Uint8Array {
  if (entry.flags & 1) throw new CliError("invalid_config_file", "Encrypted ZIP archives are not supported.")
  if (isSymlink(entry)) throw new CliError("invalid_config_file", `${entry.name} is a symbolic link; config archives hold files only.`)
  checkEntryBounds(entry, maxBytes)
  if (entry.localOffset + 30 > reader.size) throw new CliError("invalid_config_file", "This config archive is damaged.")
  const header = reader.read(entry.localOffset, 30)
  if (header.readUInt32LE(0) !== 0x04034b50) throw new CliError("invalid_config_file", "This config archive is damaged.")
  const start = entry.localOffset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28)
  if (start + entry.compressedSize > reader.size) throw new CliError("invalid_config_file", "This config archive is damaged.")
  const raw = reader.read(start, entry.compressedSize)
  let contents: Uint8Array
  if (entry.method === 0) {
    contents = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
  } else if (entry.method === 8) {
    try {
      const inflated = inflateRawSync(raw, { maxOutputLength: Math.max(1, entry.size) })
      contents = new Uint8Array(inflated.buffer, inflated.byteOffset, inflated.byteLength)
    } catch {
      throw new CliError("invalid_config_file", `${entry.name} in this config archive is damaged.`)
    }
  } else {
    throw new CliError("invalid_config_file", `${entry.name} uses an unsupported compression method.`)
  }
  if (contents.byteLength !== entry.size || crc32(contents) !== entry.crc) {
    throw new CliError("invalid_config_file", `${entry.name} in this config archive is damaged.`)
  }
  return contents
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function configFile(blob: unknown): unknown {
  if (!isRecord(blob) || !isRecord(blob.areas)) return blob
  const scope: string[] = []
  function visit(node: unknown, path: string) {
    if (!isRecord(node)) return
    if (Array.isArray(node.items)) scope.push(path)
    else for (const [key, child] of Object.entries(node)) visit(child, path ? `${path}.${key}` : key)
  }
  if (blob.scope === undefined) visit(blob.areas, "")
  return { format: "openwork.config-blob", formatVersion: 1, scope, ...blob }
}

function collectSkillFileRefs(blob: unknown): ConfigSkillFileRef[] {
  if (!isRecord(blob) || !isRecord(blob.areas)) return []
  const plugins = blob.areas.plugins
  if (!isRecord(plugins)) return []
  const skills = plugins.skills
  if (!isRecord(skills) || !Array.isArray(skills.items)) return []
  const byHash = new Map<string, number>()
  for (const item of skills.items) {
    if (!isRecord(item) || !isRecord(item.spec) || item.spec.type !== "skill") continue
    const content = item.spec.content
    if (!isRecord(content)) continue
    const payload = content.payload
    if (!isRecord(payload) || !Array.isArray(payload.files)) continue
    for (const file of payload.files) {
      if (!isRecord(file)) continue
      const { sha256, size } = file
      if (typeof sha256 !== "string" || !SHA256_RE.test(sha256) || typeof size !== "number" || !Number.isSafeInteger(size) || size < 0) continue
      const existing = byHash.get(sha256)
      if (existing !== undefined && existing !== size) {
        throw new CliError("invalid_config_file", `Conflicting sizes for skill file ${sha256}: ${existing} vs ${size} bytes.`)
      }
      if (existing === undefined) byHash.set(sha256, size)
    }
  }
  return [...byHash.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([sha256, size]) => ({ sha256, size }))
}

function parseBlobJson(bytes: Uint8Array, sourceLabel: string): unknown {
  try {
    return JSON.parse(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("utf8"))
  } catch {
    throw new CliError("invalid_config_file", `${sourceLabel} is not valid JSON.`)
  }
}

export function readConfigArchiveBlob(bytes: Uint8Array): { blob: unknown; assetCount: number } {
  const reader = bufferReader(bytes)
  const entries = readCentralDirectory(reader)
  const blobEntry = entries.find((entry) => entry.name === BLOB_ENTRY)
  if (!blobEntry) throw new CliError("invalid_config_file", "This config archive is missing blob.json.")
  if (blobEntry.size > MAX_BLOB_BYTES) throw new CliError("invalid_config_file", "blob.json in this config archive is larger than 5 MB.")
  const blob = parseBlobJson(readEntryBytes(reader, blobEntry, MAX_BLOB_BYTES), BLOB_ENTRY)
  const refs = collectSkillFileRefs(blob)
  return { blob, assetCount: refs.length }
}

export function readConfigInput(path: string): ConfigInput {
  let fd: number
  let size: number
  try {
    fd = openSync(path, "r")
    size = fstatSync(fd).size
  } catch {
    throw new CliError("file_not_found", `Could not read ${path}.`)
  }

  try {
    const header = Buffer.alloc(Math.min(4, size))
    if (header.length > 0) readSync(fd, header, 0, header.length, 0)
    const looksZip = isZipMagic(header) || path.toLowerCase().endsWith(".zip")
    if (!looksZip) {
      closeSync(fd)
      fd = -1
      let contents: string
      try {
        contents = readFileSync(path, "utf8")
      } catch {
        throw new CliError("file_not_found", `Could not read ${path}.`)
      }
      try {
        return { kind: "json", blob: configFile(JSON.parse(contents)) }
      } catch {
        throw new CliError("invalid_config_file", `${path} is not valid JSON.`)
      }
    }

    const reader = fileReader(fd, size)
    const entries = readCentralDirectory(reader)
    const blobEntry = entries.find((entry) => entry.name === BLOB_ENTRY)
    if (!blobEntry) throw new CliError("invalid_config_file", `${path} is not an OpenWork config archive (missing ${BLOB_ENTRY}).`)
    if (blobEntry.size > MAX_BLOB_BYTES) {
      throw new CliError("invalid_config_file", `${BLOB_ENTRY} in ${path} is larger than 5 MB.`)
    }
    const blob = parseBlobJson(readEntryBytes(reader, blobEntry, MAX_BLOB_BYTES), `${path} (${BLOB_ENTRY})`)
    const refs = collectSkillFileRefs(blob)

    const entriesByHash = new Map<string, ZipEntry>()
    for (const entry of entries) {
      if (!entry.name.startsWith(ASSETS_PREFIX)) continue
      const hash = entry.name.slice(ASSETS_PREFIX.length)
      if (!SHA256_RE.test(hash)) continue
      if (entriesByHash.has(hash)) {
        throw new CliError("invalid_config_file", `${path} has duplicate entries for skill file ${hash.slice(0, 12)}.`)
      }
      entriesByHash.set(hash, entry)
    }

    for (const ref of refs) {
      const entry = entriesByHash.get(ref.sha256)
      if (!entry) {
        throw new CliError("invalid_config_file", `${path} is incomplete: missing skill supporting file ${ref.sha256.slice(0, 12)}.`)
      }
      if (entry.size > MAX_SKILL_FILE_BYTES) {
        throw new CliError("invalid_config_file", `Skill supporting file ${ref.sha256.slice(0, 12)} exceeds 10 MiB.`)
      }
      if (entry.size !== ref.size) {
        throw new CliError("invalid_config_file", `Skill supporting file ${ref.sha256.slice(0, 12)} has an unexpected size in ${path}.`)
      }
      const bytes = readEntryBytes(reader, entry, MAX_SKILL_FILE_BYTES)
      if (sha256Hex(bytes) !== ref.sha256) {
        throw new CliError("invalid_config_file", `Skill supporting file ${ref.sha256.slice(0, 12)} in ${path} failed SHA-256 verification.`)
      }
    }

    return { kind: "zip", blob, archivePath: path, refs, entriesByHash }
  } finally {
    if (fd >= 0) closeSync(fd)
  }
}

export function readConfigArchiveAsset(archivePath: string, entry: ZipEntry, expectedSha256: string, expectedSize: number): Uint8Array {
  let fd: number
  let size: number
  try {
    fd = openSync(archivePath, "r")
    size = fstatSync(fd).size
  } catch {
    throw new CliError("file_not_found", `Could not read ${archivePath}.`)
  }
  try {
    const bytes = readEntryBytes(fileReader(fd, size), entry, MAX_SKILL_FILE_BYTES)
    if (bytes.byteLength !== expectedSize || sha256Hex(bytes) !== expectedSha256) {
      throw new CliError("invalid_config_file", `Skill supporting file ${expectedSha256.slice(0, 12)} in ${archivePath} failed SHA-256 verification.`)
    }
    return bytes
  } finally {
    closeSync(fd)
  }
}
