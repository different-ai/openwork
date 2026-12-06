import { and, eq, inArray } from "@openwork-ee/den-db/drizzle"
import { ConfigObjectTable, ConfigObjectVersionTable, SkillFileBlobTable } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { db } from "./db.js"
import { sha256Hex, skillFileText, skillFilesFromPayload, type SkillFileBody, type SkillFileEntry } from "./skill-files.js"

const CHECK_BATCH_SIZE = 500

export async function storeSkillFileBlob(organizationId: string, bytes: Uint8Array): Promise<{ sha256: string; size: number }> {
  const orgId = normalizeDenTypeId("organization", organizationId)
  const sha256 = sha256Hex(bytes)
  const size = bytes.byteLength
  await db.insert(SkillFileBlobTable)
    .values({ organizationId: orgId, sha256, size, bytes })
    .onDuplicateKeyUpdate({ set: { size, bytes } })
  return { sha256, size }
}

export async function storeSkillFileBodies(organizationId: string, files: readonly SkillFileBody[]): Promise<SkillFileEntry[]> {
  const orgId = normalizeDenTypeId("organization", organizationId)
  const entries = files.map((file) => ({ path: file.path, sha256: sha256Hex(file.bytes), size: file.bytes.byteLength, bytes: file.bytes }))
  const wanted = [...new Set(entries.map((entry) => entry.sha256))]
  const present = new Set<string>()
  if (wanted.length > 0) {
    const rows = await db.$primary.select({ sha256: SkillFileBlobTable.sha256 }).from(SkillFileBlobTable)
      .where(and(eq(SkillFileBlobTable.organizationId, orgId), inArray(SkillFileBlobTable.sha256, wanted)))
    for (const row of rows) present.add(row.sha256)
  }
  for (const entry of entries) {
    if (present.has(entry.sha256)) continue
    await db.insert(SkillFileBlobTable)
      .values({ organizationId: orgId, sha256: entry.sha256, size: entry.size, bytes: entry.bytes })
      .onDuplicateKeyUpdate({ set: { size: entry.size } })
    present.add(entry.sha256)
  }
  return entries.map(({ path, sha256, size }) => ({ path, sha256, size }))
}

export async function checkSkillFileBlobs(
  organizationId: string,
  files: readonly { sha256: string; size: number }[],
): Promise<{ present: string[]; missing: string[] }> {
  const orgId = normalizeDenTypeId("organization", organizationId)
  const wanted = new Map<string, number>()
  for (const file of files) {
    if (!wanted.has(file.sha256)) wanted.set(file.sha256, file.size)
  }
  const hashes = [...wanted.keys()]
  if (hashes.length === 0) return { present: [], missing: [] }
  const found = new Map<string, number>()
  for (let offset = 0; offset < hashes.length; offset += CHECK_BATCH_SIZE) {
    const batch = hashes.slice(offset, offset + CHECK_BATCH_SIZE)
    const rows = await db.$primary
      .select({ sha256: SkillFileBlobTable.sha256, size: SkillFileBlobTable.size })
      .from(SkillFileBlobTable)
      .where(and(eq(SkillFileBlobTable.organizationId, orgId), inArray(SkillFileBlobTable.sha256, batch)))
    for (const row of rows) found.set(row.sha256, row.size)
  }
  const present: string[] = []
  const missing: string[] = []
  for (const [sha256, expectedSize] of wanted) {
    if (found.get(sha256) === expectedSize) present.push(sha256)
    else missing.push(sha256)
  }
  return { present, missing }
}

export type MissingSkillFile = {
  sha256: string
  size: number
  path?: string
  reason: "missing" | "size_mismatch" | "corrupted"
}

export async function verifyStoredSkillFiles(
  organizationId: string,
  refs: readonly { path?: string; sha256: string; size: number }[],
): Promise<{ ok: true } | { ok: false; missing: MissingSkillFile[] }> {
  const orgId = normalizeDenTypeId("organization", organizationId)
  const checked = new Map<string, "ok" | "missing" | "size_mismatch" | "corrupted">()
  const missing: MissingSkillFile[] = []
  for (const ref of refs) {
    const key = `${ref.sha256}:${ref.size}`
    let status = checked.get(key)
    if (status === undefined) {
      const [row] = await db.$primary
        .select({ size: SkillFileBlobTable.size, bytes: SkillFileBlobTable.bytes })
        .from(SkillFileBlobTable)
        .where(and(eq(SkillFileBlobTable.organizationId, orgId), eq(SkillFileBlobTable.sha256, ref.sha256)))
        .limit(1)
      if (!row) status = "missing"
      else if (row.size !== ref.size || row.bytes.byteLength !== ref.size) status = "size_mismatch"
      else if (sha256Hex(row.bytes) !== ref.sha256) status = "corrupted"
      else status = "ok"
      checked.set(key, status)
    }
    if (status !== "ok") {
      missing.push({ sha256: ref.sha256, size: ref.size, ...(ref.path ? { path: ref.path } : {}), reason: status })
    }
  }
  return missing.length === 0 ? { ok: true } : { ok: false, missing }
}

export async function readSkillFileBytesBySha256(
  organizationId: string,
  sha256: string,
  expectedSize?: number,
): Promise<Uint8Array | null> {
  const [row] = await db.$primary
    .select({ size: SkillFileBlobTable.size, bytes: SkillFileBlobTable.bytes })
    .from(SkillFileBlobTable)
    .where(and(eq(SkillFileBlobTable.organizationId, normalizeDenTypeId("organization", organizationId)), eq(SkillFileBlobTable.sha256, sha256)))
    .limit(1)
  if (!row) return null
  if (expectedSize !== undefined && (row.size !== expectedSize || row.bytes.byteLength !== expectedSize)) return null
  if (sha256Hex(row.bytes) !== sha256) return null
  return row.bytes
}

export async function storeInlineSkillFiles(organizationId: string, entries: readonly SkillFileEntry[]): Promise<SkillFileEntry[]> {
  const inline = entries.flatMap((entry) => entry.inline ? [{ path: entry.path, bytes: entry.inline }] : [])
  if (inline.length === 0) return entries.map(({ path, sha256, size }) => ({ path, sha256, size }))
  const stored = new Map((await storeSkillFileBodies(organizationId, inline)).map((entry) => [entry.path, entry]))
  return entries.map((entry) => stored.get(entry.path) ?? { path: entry.path, sha256: entry.sha256, size: entry.size })
}

export async function readLegacyInlineSkillFiles(
  organizationId: string,
  wantedHashes: readonly string[],
): Promise<Map<string, Uint8Array>> {
  const result = new Map<string, Uint8Array>()
  if (wantedHashes.length === 0) return result
  const remaining = new Set(wantedHashes)
  const orgId = normalizeDenTypeId("organization", organizationId)
  const rows = await db.$primary
    .select({ payload: ConfigObjectVersionTable.normalizedPayloadJson })
    .from(ConfigObjectVersionTable)
    .innerJoin(ConfigObjectTable, eq(ConfigObjectVersionTable.configObjectId, ConfigObjectTable.id))
    .where(and(eq(ConfigObjectTable.organizationId, orgId), eq(ConfigObjectTable.objectType, "skill")))
  for (const row of rows) {
    if (remaining.size === 0) break
    for (const entry of skillFilesFromPayload(row.payload)) {
      if (!entry.inline || !remaining.has(entry.sha256)) continue
      result.set(entry.sha256, entry.inline)
      remaining.delete(entry.sha256)
    }
  }
  return result
}

export async function readSkillFileBytes(organizationId: string, entry: SkillFileEntry): Promise<Uint8Array | null> {
  if (entry.inline) return entry.inline
  return readSkillFileBytesBySha256(organizationId, entry.sha256, entry.size)
}

export async function skillPayloadWithContents(organizationId: string, payload: Record<string, unknown> | null): Promise<Record<string, unknown> | null> {
  const entries = skillFilesFromPayload(payload)
  if (!payload || entries.length === 0) return payload
  const files: Array<{ path: string; text: string } | { path: string; base64: string }> = []
  for (const entry of entries) {
    const bytes = await readSkillFileBytes(organizationId, entry)
    if (!bytes) continue
    const text = skillFileText(bytes)
    files.push(text !== null ? { path: entry.path, text } : { path: entry.path, base64: Buffer.from(bytes).toString("base64") })
  }
  return { ...payload, files }
}
