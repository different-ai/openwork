import { deflateRaw } from "node:zlib"
import { promisify } from "node:util"
import {
  CONFIG_ARCHIVE_ASSETS_PREFIX,
  CONFIG_ARCHIVE_BLOB_ENTRY,
  CONFIG_BLOB_MAX_BYTES,
  collectConfigSkillFileRefs,
  flattenConfigAreas,
  nestConfigAreas,
  type ConfigBlob,
  type ConfigBlobArea,
  type ConfigSkillFileRef,
} from "@openwork/types/den/config-blobs"
import { checkSkillFileBlobs, readLegacyInlineSkillFiles, readSkillFileBytesBySha256 } from "../skill-file-blobs.js"
import { skillFileText, skillFilesFromPayload } from "../skill-files.js"

const deflateRawAsync = promisify(deflateRaw)

const DOS_TIME = 0
const DOS_DATE = (0 << 9) | (1 << 5) | 1
const UTF8_NAMES = 1 << 11
const ZIP32_MAX_ENTRIES = 0xffff
const ZIP32_MAX_OFFSET = 0xffff_ffff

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

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export class ConfigArchiveError extends Error {
  constructor(
    readonly status: 413 | 502,
    readonly code: "export_too_large" | "skill_file_unavailable",
    message: string,
  ) {
    super(message)
    this.name = "ConfigArchiveError"
  }
}

function hasUtf8Bom(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
}

function inlineBlobFiles(blob: ConfigBlob, bytesByHash: ReadonlyMap<string, Uint8Array>): ConfigBlob {
  const flat = flattenConfigAreas(blob.areas)
  const skills = flat.areas["plugins.skills"]
  if (!skills) return blob
  const items = skills.items.map((item) => {
    if (item.spec.type !== "skill" || !isPlainRecord(item.spec.content)) return item
    const payload = isPlainRecord(item.spec.content.payload) ? item.spec.content.payload : null
    const entries = skillFilesFromPayload(payload)
    if (!payload || entries.length === 0) return item
    const files: Array<{ path: string; text: string } | { path: string; base64: string }> = []
    for (const entry of entries) {
      const bytes = entry.inline ?? bytesByHash.get(entry.sha256)
      if (!bytes) {
        throw new ConfigArchiveError(502, "skill_file_unavailable", `Skill supporting file "${entry.path}" could not be read for export.`)
      }
      const text = hasUtf8Bom(bytes) ? null : skillFileText(bytes)
      files.push(text !== null ? { path: entry.path, text } : { path: entry.path, base64: Buffer.from(bytes).toString("base64") })
    }
    return {
      ...item,
      spec: {
        ...item.spec,
        content: {
          ...item.spec.content,
          payload: { ...payload, files },
        },
      },
    }
  })
  const nextAreas: Partial<Record<keyof typeof flat.areas, ConfigBlobArea>> = {
    ...flat.areas,
    "plugins.skills": { ...skills, items },
  }
  return { ...blob, areas: nestConfigAreas(nextAreas) }
}

async function packZipEntry(name: string, bytes: Uint8Array, offset: number): Promise<{
  local: Uint8Array
  central: Uint8Array
  nextOffset: number
}> {
  const nameBytes = Buffer.from(name, "utf8")
  const deflated = await deflateRawAsync(bytes, { level: 1 })
  const stored = deflated.length >= bytes.byteLength
  const data = stored ? bytes : new Uint8Array(deflated.buffer, deflated.byteOffset, deflated.byteLength)
  const checksum = crc32(bytes)

  const localLength = 30 + nameBytes.length + data.byteLength
  const nextOffset = offset + localLength
  if (offset > ZIP32_MAX_OFFSET || nextOffset > ZIP32_MAX_OFFSET) {
    throw new ConfigArchiveError(413, "export_too_large", "This export exceeds the 4 GiB archive limit. Export fewer areas at a time.")
  }

  const local = new Uint8Array(localLength)
  const localView = new DataView(local.buffer)
  localView.setUint32(0, 0x04034b50, true)
  localView.setUint16(4, 20, true)
  localView.setUint16(6, UTF8_NAMES, true)
  localView.setUint16(8, stored ? 0 : 8, true)
  localView.setUint16(10, DOS_TIME, true)
  localView.setUint16(12, DOS_DATE, true)
  localView.setUint32(14, checksum, true)
  localView.setUint32(18, data.byteLength, true)
  localView.setUint32(22, bytes.byteLength, true)
  localView.setUint16(26, nameBytes.length, true)
  local.set(nameBytes, 30)
  local.set(data, 30 + nameBytes.length)

  const central = new Uint8Array(46 + nameBytes.length)
  const centralView = new DataView(central.buffer)
  centralView.setUint32(0, 0x02014b50, true)
  centralView.setUint16(4, (3 << 8) | 20, true)
  centralView.setUint16(6, 20, true)
  centralView.setUint16(8, UTF8_NAMES, true)
  centralView.setUint16(10, stored ? 0 : 8, true)
  centralView.setUint16(12, DOS_TIME, true)
  centralView.setUint16(14, DOS_DATE, true)
  centralView.setUint32(16, checksum, true)
  centralView.setUint32(20, data.byteLength, true)
  centralView.setUint32(24, bytes.byteLength, true)
  centralView.setUint16(28, nameBytes.length, true)
  centralView.setUint32(38, (0o100644 << 16) >>> 0, true)
  centralView.setUint32(42, offset, true)
  central.set(nameBytes, 46)

  return { local, central, nextOffset }
}

function buildEndOfCentralDirectory(entryCount: number, directorySize: number, directoryOffset: number): Uint8Array {
  const end = new Uint8Array(22)
  const view = new DataView(end.buffer)
  view.setUint32(0, 0x06054b50, true)
  view.setUint16(8, entryCount, true)
  view.setUint16(10, entryCount, true)
  view.setUint32(12, directorySize, true)
  view.setUint32(16, directoryOffset, true)
  return end
}

function streamConfigArchive(
  organizationId: string,
  blobJson: Uint8Array,
  refs: readonly ConfigSkillFileRef[],
  legacyInlineByHash: ReadonlyMap<string, Uint8Array>,
): ReadableStream<Uint8Array> {
  const entryCount = 1 + refs.length
  const centrals: Uint8Array[] = []
  let offset = 0
  let index = -1

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        if (index === -1) {
          index = 0
          const packed = await packZipEntry(CONFIG_ARCHIVE_BLOB_ENTRY, blobJson, offset)
          centrals.push(packed.central)
          offset = packed.nextOffset
          controller.enqueue(packed.local)
          return
        }
        const ref = refs[index]
        if (ref !== undefined) {
          index += 1
          const bytes = await readSkillFileBytesBySha256(organizationId, ref.sha256, ref.size)
            ?? legacyInlineByHash.get(ref.sha256)
            ?? null
          if (!bytes || bytes.byteLength !== ref.size) {
            throw new ConfigArchiveError(502, "skill_file_unavailable", `Skill supporting file ${ref.sha256.slice(0, 12)} could not be read for export.`)
          }
          const packed = await packZipEntry(`${CONFIG_ARCHIVE_ASSETS_PREFIX}${ref.sha256}`, bytes, offset)
          centrals.push(packed.central)
          offset = packed.nextOffset
          controller.enqueue(packed.local)
          return
        }
        const directorySize = centrals.reduce((sum, part) => sum + part.byteLength, 0)
        if (directorySize > ZIP32_MAX_OFFSET) {
          throw new ConfigArchiveError(413, "export_too_large", "This export exceeds the archive directory limit. Export fewer areas at a time.")
        }
        for (const central of centrals) controller.enqueue(central)
        controller.enqueue(buildEndOfCentralDirectory(entryCount, directorySize, offset))
        controller.close()
      } catch (error) {
        controller.error(error)
      }
    },
  })
}

export type ConfigDownloadPayload =
  | { kind: "json"; json: string }
  | { kind: "zip"; stream: ReadableStream<Uint8Array> }

export async function serializeConfigBlobForDownload(input: {
  organizationId: string
  blob: ConfigBlob
  format: "auto" | "zip"
}): Promise<ConfigDownloadPayload> {
  const collected = collectConfigSkillFileRefs(input.blob)
  if (collected.conflict) {
    throw new ConfigArchiveError(502, "skill_file_unavailable", collected.conflict)
  }

  const prettyJson = JSON.stringify(input.blob, null, 2)
  const prettyBytes = Buffer.byteLength(prettyJson, "utf8")

  if (input.format !== "zip") {
    if (collected.refs.length === 0) {
      return { kind: "json", json: prettyJson }
    }
    if (prettyBytes + collected.totalBytes <= CONFIG_BLOB_MAX_BYTES) {
      const bytesByHash = new Map<string, Uint8Array>()
      const missingHashes: string[] = []
      for (const ref of collected.refs) {
        const bytes = await readSkillFileBytesBySha256(input.organizationId, ref.sha256, ref.size)
        if (bytes) bytesByHash.set(ref.sha256, bytes)
        else missingHashes.push(ref.sha256)
      }
      if (missingHashes.length > 0) {
        const legacy = await readLegacyInlineSkillFiles(input.organizationId, missingHashes)
        for (const [hash, bytes] of legacy) bytesByHash.set(hash, bytes)
      }
      for (const ref of collected.refs) {
        const bytes = bytesByHash.get(ref.sha256)
        if (!bytes || bytes.byteLength !== ref.size) {
          throw new ConfigArchiveError(502, "skill_file_unavailable", `Skill supporting file ${ref.sha256.slice(0, 12)} could not be read for export.`)
        }
      }
      const inlined = inlineBlobFiles(input.blob, bytesByHash)
      const inlinedJson = JSON.stringify(inlined, null, 2)
      if (Buffer.byteLength(inlinedJson, "utf8") <= CONFIG_BLOB_MAX_BYTES) {
        return { kind: "json", json: inlinedJson }
      }
    }
  }

  const compactJson = JSON.stringify(input.blob)
  const blobBytes = new Uint8Array(Buffer.from(compactJson, "utf8"))
  if (blobBytes.byteLength > CONFIG_BLOB_MAX_BYTES) {
    throw new ConfigArchiveError(
      413,
      "export_too_large",
      `This export's configuration metadata (${CONFIG_ARCHIVE_BLOB_ENTRY}) exceeds ${CONFIG_BLOB_MAX_BYTES / (1024 * 1024)} MiB. Export fewer areas at a time.`,
    )
  }

  if (1 + collected.refs.length > ZIP32_MAX_ENTRIES) {
    throw new ConfigArchiveError(413, "export_too_large", "This export has too many skill supporting files for one archive. Export fewer areas at a time.")
  }
  const presence = await checkSkillFileBlobs(input.organizationId, collected.refs)
  const legacyInlineByHash = presence.missing.length > 0
    ? await readLegacyInlineSkillFiles(input.organizationId, presence.missing)
    : new Map<string, Uint8Array>()
  const stillMissing = presence.missing.filter((hash) => {
    const found = legacyInlineByHash.get(hash)
    const expected = collected.refs.find((ref) => ref.sha256 === hash)?.size
    return !found || found.byteLength !== expected
  })
  if (stillMissing.length > 0) {
    throw new ConfigArchiveError(
      502,
      "skill_file_unavailable",
      `Could not export: ${stillMissing.length} skill supporting file${stillMissing.length === 1 ? " is" : "s are"} unavailable.`,
    )
  }

  return { kind: "zip", stream: streamConfigArchive(input.organizationId, blobBytes, collected.refs, legacyInlineByHash) }
}
