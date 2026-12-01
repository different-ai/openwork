/**
 * Large skill supporting files in Config export/import:
 * - Exports stay JSON when inline skill files fit within 5 MiB, and switch
 *   automatically to a streaming .zip archive (blob.json + deduplicated
 *   assets/<sha256>) when larger (including >32 MiB org exports with a full
 *   30 MiB skill).
 * - Imports upload attachments individually (<=10 MiB each, SHA-256 verified)
 *   into org-scoped skill_file_blob and fail before review on any missing or
 *   corrupted file, with nothing dropped silently.
 * - Inline JSON skill files stay backward-compatible, and non-admin members
 *   cannot attach existing skill_file_blob rows by hash.
 */
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { after, test } from "node:test"
import { inflateRawSync } from "node:zlib"
import { and, eq } from "@openwork-ee/den-db/drizzle"
import { ConfigApplyRunTable, ConfigBlobExportTable, ConfigChangeRequestTable, ConfigObjectVersionTable, SkillFileBlobTable } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import {
  CONFIG_ARCHIVE_ASSETS_PREFIX,
  CONFIG_ARCHIVE_BLOB_ENTRY,
  CONFIG_BLOB_MAX_BYTES,
  CONFIG_SKILL_FILE_MAX_BYTES,
  collectConfigSkillFileRefs,
  configBlobSchema,
  type ConfigBlob,
} from "@openwork/types/den/config-blobs"
import { bootDen, field, list, summary, text, type Call, type Session } from "./harness.js"
import { SKILL_FILES_MAX_COUNT } from "../../src/skill-files.js"

const MiB = 1024 * 1024
const den = await bootDen()
after(() => den.close())
const { db } = await import("../../src/db.js")
const { runConfigBlobWorkerOnce } = await import("../../src/config-blobs/worker.js")
const { storeSkillFileBlob } = await import("../../src/skill-file-blobs.js")
const { itemRev } = await import("../../src/config-blobs/engine/canonical.js")

function expectStatus(call: Call, code: number) {
  assert.equal(call.status, code, summary(call))
  return call.body
}

function stringList(value: unknown): string[] {
  assert.ok(Array.isArray(value), `expected array, got ${JSON.stringify(value)}`)
  return value.map((item) => {
    assert.equal(typeof item, "string")
    return item
  })
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex")
}

function deterministicBytes(size: number, seed: number): Uint8Array {
  const out = new Uint8Array(size)
  let state = seed >>> 0
  for (let i = 0; i < size; i += 4) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    out[i] = state & 0xff
    if (i + 1 < size) out[i + 1] = (state >>> 8) & 0xff
    if (i + 2 < size) out[i + 2] = (state >>> 16) & 0xff
    if (i + 3 < size) out[i + 3] = (state >>> 24) & 0xff
  }
  out[0] = 0x00 // guarantee binary (contains NUL byte)
  return out
}

function deterministicText(size: number, marker: string): Uint8Array {
  const line = `Synthetic reference line for ${marker}.\n`
  const repeats = Math.ceil(size / line.length)
  return new Uint8Array(Buffer.from(line.repeat(repeats).slice(0, size), "utf8"))
}

async function rawRequest(
  auth: { session?: Session; apiKey?: string },
  orgId: string,
  method: "GET" | "POST" | "PUT",
  path: string,
  options: { body?: Uint8Array | string; contentType?: string; accept?: string } = {},
) {
  const headers = new Headers({ origin: "http://localhost:3005", "x-openwork-org-id": orgId })
  if (auth.session) {
    headers.set("authorization", `Bearer ${auth.session.token}`)
    if (auth.session.cookie) headers.set("cookie", auth.session.cookie)
  }
  if (auth.apiKey) headers.set("x-api-key", auth.apiKey)
  if (options.contentType) headers.set("content-type", options.contentType)
  if (options.accept) headers.set("accept", options.accept)
  const body = options.body instanceof Uint8Array ? new Uint8Array(options.body) : options.body
  const response = await den.app.request(new URL(path, "http://127.0.0.1:8790").toString(), { method, headers, body })
  const bytes = new Uint8Array(await response.arrayBuffer())
  const contentType = (response.headers.get("content-type") ?? "").toLowerCase()
  const json = contentType.includes("json") ? JSON.parse(Buffer.from(bytes).toString("utf8")) : null
  return { status: response.status, headers: response.headers, contentType, bytes, json }
}

function readZipEntries(bytes: Uint8Array): Map<string, Uint8Array> {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let end = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      end = i
      break
    }
  }
  assert.ok(end >= 0, "valid ZIP end-of-central-directory record")
  const count = buf.readUInt16LE(end + 10)
  let offset = buf.readUInt32LE(end + 16)
  const entries = new Map<string, Uint8Array>()
  for (let i = 0; i < count; i += 1) {
    assert.equal(buf.readUInt32LE(offset), 0x02014b50)
    const method = buf.readUInt16LE(offset + 10)
    const compressedSize = buf.readUInt32LE(offset + 20)
    const uncompressedSize = buf.readUInt32LE(offset + 24)
    const nameLength = buf.readUInt16LE(offset + 28)
    const extraLength = buf.readUInt16LE(offset + 30)
    const commentLength = buf.readUInt16LE(offset + 32)
    const localOffset = buf.readUInt32LE(offset + 42)
    const name = buf.toString("utf8", offset + 46, offset + 46 + nameLength)
    offset += 46 + nameLength + extraLength + commentLength

    assert.equal(buf.readUInt32LE(localOffset), 0x04034b50)
    const dataStart = localOffset + 30 + buf.readUInt16LE(localOffset + 26) + buf.readUInt16LE(localOffset + 28)
    const raw = buf.subarray(dataStart, dataStart + compressedSize)
    const content = method === 0
      ? new Uint8Array(raw)
      : new Uint8Array(inflateRawSync(raw, { maxOutputLength: Math.max(1, uncompressedSize) }))
    assert.equal(content.byteLength, uncompressedSize)
    entries.set(name, content)
  }
  return entries
}

async function settle(api: ReturnType<typeof den.as>, id: string) {
  for (let i = 0; i < 30; i += 1) {
    await runConfigBlobWorkerOnce()
    const body = expectStatus(await api("GET", `/v1/config-blobs/change-requests/${id}`), 200)
    const state = field(body, "changeRequest", "status")
    if (!["uploaded", "analyzing", "queued", "applying", "stale"].includes(String(state))) return body
  }
  throw new Error("Config request did not settle")
}

async function createLargeSkill(
  owner: Session,
  orgId: string,
  name: string,
  markdown: string,
  files: ReadonlyArray<{ path: string; bytes: Uint8Array }>,
): Promise<string> {
  // Seed skill_file_blob directly and create the skill with normalizedPayloadJson
  // via the Config import path so we can build a full 30 MiB skill without
  // base64-encoding 40 MiB into a single JSON POST.
  const api = den.as(owner, orgId)
  const storedRefs: Array<{ path: string; sha256: string; size: number }> = []
  for (const file of files) {
    const stored = await storeSkillFileBlob(orgId, file.bytes)
    storedRefs.push({ path: file.path, sha256: stored.sha256, size: stored.size })
  }
  const blob = {
    format: "openwork.config-blob",
    formatVersion: 1,
    scope: ["plugins.skills", "plugins.plugins"],
    areas: {
      plugins: {
        skills: {
          specVersion: 1,
          items: [{
            id: `cob_seed_${name.replace(/[^a-z0-9]/g, "")}`,
            name,
            spec: {
              type: "skill",
              archived: false,
              content: { rawSourceText: markdown, payload: { files: storedRefs }, schemaVersion: null },
              access: { orgWide: "viewer", teams: { viewer: [], editor: [], manager: [] }, members: { viewer: [], editor: [], manager: [] } },
              origin: "cloud",
              managedBy: "manual",
            },
          }],
        },
        plugins: {
          specVersion: 1,
          items: [{
            id: `plg_seed_${name.replace(/[^a-z0-9]/g, "")}`,
            name,
            spec: {
              archived: false,
              description: null,
              components: [{ $ref: `plugins.skills/cob_seed_${name.replace(/[^a-z0-9]/g, "")}`, name }],
              access: { orgWide: "viewer", teams: { viewer: [], editor: [], manager: [] }, members: { viewer: [], editor: [], manager: [] } },
              managedBy: "manual",
            },
          }],
        },
      },
    },
  }
  const submitted = expectStatus(await api("POST", "/v1/config-blobs/change-requests", { blob, mode: "merge" }), 202)
  const id = text(field(submitted, "changeRequest", "id"), "seed request id")
  const analyzed = await settle(api, id)
  assert.equal(field(analyzed, "changeRequest", "status"), "needs_review", JSON.stringify(analyzed))
  const plan = expectStatus(await api("GET", `/v1/config-blobs/change-requests/${id}/plan`), 200)
  assert.equal(field(plan, "plan", "summary", "blocking"), 0, JSON.stringify(plan))
  expectStatus(await api("POST", `/v1/config-blobs/change-requests/${id}/apply`, { planHash: text(field(plan, "plan", "planHash"), "seed planHash") }), 200)
  const applied = await settle(api, id)
  assert.equal(field(applied, "changeRequest", "status"), "applied", JSON.stringify(applied))
  const skillItem = list(field(applied, "report", "items")).find((item) => item.area === "plugins.skills")
  assert.ok(skillItem && typeof skillItem.localId === "string")
  return skillItem.localId
}

test("exports >32 MiB org with a 30 MiB skill as one .zip, imports into a second org, verifies bytes, and supports revert", async () => {
  const source = await den.createOrg(await den.signUp("Source Admin"), "Large export source")
  const target = await den.createOrg(await den.signUp("Target Admin"), "Large export target")
  const targetApi = den.as(target.owner, target.orgId)

  // Build 42 MiB of skill supporting files (>32 MiB proxy limit):
  // - Skill A: exact 30 MiB ceiling (3 × 10 MiB files: two binary + one text)
  // - Skill B: 12 MiB (2 × 6 MiB binary) + 1 deduplicated 10 MiB file shared with Skill A
  const partA1 = deterministicBytes(10 * MiB, 101)
  const partA2 = deterministicBytes(10 * MiB, 202)
  const partA3 = deterministicText(10 * MiB, "thirty-mib-skill-text")
  const partB1 = deterministicBytes(6 * MiB, 303)
  const partB2 = deterministicBytes(6 * MiB, 404)

  const skillA = `large-skill-a-${den.stamp}`
  const skillB = `large-skill-b-${den.stamp}`
  const mdA = `---\nname: ${skillA}\ndescription: Synthetic 30 MiB skill.\n---\n\nUse assets/part-1.bin, assets/part-2.bin, and references/part-3.txt.`
  const mdB = `---\nname: ${skillB}\ndescription: Synthetic 12 MiB skill with shared file.\n---\n\nUse assets/extra-1.bin, assets/extra-2.bin, and assets/shared.bin.`

  await createLargeSkill(source.owner, source.orgId, skillA, mdA, [
    { path: "assets/part-1.bin", bytes: partA1 },
    { path: "assets/part-2.bin", bytes: partA2 },
    { path: "references/part-3.txt", bytes: partA3 },
  ])
  await createLargeSkill(source.owner, source.orgId, skillB, mdB, [
    { path: "assets/extra-1.bin", bytes: partB1 },
    { path: "assets/extra-2.bin", bytes: partB2 },
    { path: "assets/shared.bin", bytes: partA1 }, // deduplicated with partA1
  ])

  // Auto-export switches to .zip because skill files exceed 5 MiB.
  const exported = await rawRequest({ session: source.owner }, source.orgId, "GET", "/v1/config-blobs/export?areas=members.people,plugins.plugins,plugins.skills", {
    accept: "application/zip, application/json",
  })
  assert.equal(exported.status, 200)
  assert.equal(exported.contentType, "application/zip")
  assert.match(exported.headers.get("content-disposition") ?? "", /\.zip"$/)

  const entries = readZipEntries(exported.bytes)
  const blobJsonBytes = entries.get(CONFIG_ARCHIVE_BLOB_ENTRY)
  assert.ok(blobJsonBytes, "archive contains blob.json")
  assert.ok(blobJsonBytes.byteLength < CONFIG_BLOB_MAX_BYTES, "blob.json stays compact under 5 MiB")
  const parsedBlob = configBlobSchema.parse(JSON.parse(Buffer.from(blobJsonBytes).toString("utf8")))
  const blob: ConfigBlob = {
    ...parsedBlob,
    areas: Object.fromEntries(
      Object.entries(parsedBlob.areas).filter((entry): entry is [string, ConfigBlob["areas"][string]] => typeof entry[1] === "object" && entry[1] !== null && !Array.isArray(entry[1])),
    ),
  }
  const collected = collectConfigSkillFileRefs(blob)
  assert.equal(collected.conflict, null)
  // 5 unique files (42 MiB unique, 52 MiB total across both skills due to deduplicated 10 MiB partA1)
  assert.equal(collected.refs.length, 5)
  assert.equal(collected.refs.reduce((sum, ref) => sum + ref.size, 0), 42 * MiB)
  assert.equal(collected.totalBytes, 52 * MiB)

  // Stored export base in DB holds only compact refs (no base64 bytes).
  const [savedExport] = await db.select({ blob: ConfigBlobExportTable.blob }).from(ConfigBlobExportTable)
    .where(and(
      eq(ConfigBlobExportTable.organizationId, normalizeDenTypeId("organization", source.orgId)),
      eq(ConfigBlobExportTable.baseHash, blob.baseHash ?? ""),
    ))
    .limit(1)
  assert.ok(savedExport)
  assert.ok(Buffer.byteLength(JSON.stringify(savedExport.blob), "utf8") < 64 * 1024)

  // Cross-org isolation: target org has none of the 5 hashes yet.
  const checkBefore = expectStatus(await targetApi("POST", "/v1/config-blobs/skill-files/check", { files: collected.refs }), 200)
  assert.deepEqual(field(checkBefore, "present"), [])
  assert.equal(stringList(field(checkBefore, "missing")).length, 5)

  // Submitting before uploading attachments fails immediately before review.
  const incomplete = expectStatus(await targetApi("POST", "/v1/config-blobs/change-requests", { blob, mode: "merge" }), 400)
  assert.equal(field(incomplete, "error"), "missing_skill_files")
  assert.equal(list(field(incomplete, "missing")).length, 6) // 6 skill file references across both skills

  // Upload each unique asset individually (<=10 MiB each), verifying archive contents.
  for (const ref of collected.refs) {
    const assetBytes = entries.get(`${CONFIG_ARCHIVE_ASSETS_PREFIX}${ref.sha256}`)
    assert.ok(assetBytes, `archive contains assets/${ref.sha256}`)
    assert.equal(assetBytes.byteLength, ref.size)
    assert.equal(sha256(assetBytes), ref.sha256)
    const uploaded = await rawRequest({ session: target.owner }, target.orgId, "PUT", `/v1/config-blobs/skill-files/${ref.sha256}`, {
      contentType: "application/octet-stream",
      body: assetBytes,
    })
    assert.equal(uploaded.status, 200, JSON.stringify(uploaded.json))
    assert.deepEqual(uploaded.json, { sha256: ref.sha256, size: ref.size })
  }

  const checkAfter = expectStatus(await targetApi("POST", "/v1/config-blobs/skill-files/check", { files: collected.refs }), 200)
  assert.equal(stringList(field(checkAfter, "present")).length, 5)
  assert.deepEqual(field(checkAfter, "missing"), [])

  // Submit blob.json, analyze, approve, and apply in target org.
  const submitted = expectStatus(await targetApi("POST", "/v1/config-blobs/change-requests", { blob, mode: "merge", title: "Import 42 MiB skills" }), 202)
  const requestId = text(field(submitted, "changeRequest", "id"), "request id")
  const analyzed = await settle(targetApi, requestId)
  assert.equal(field(analyzed, "changeRequest", "status"), "needs_review", JSON.stringify(analyzed))
  const plan = expectStatus(await targetApi("GET", `/v1/config-blobs/change-requests/${requestId}/plan`), 200)
  assert.equal(field(plan, "plan", "summary", "blocking"), 0, JSON.stringify(plan))
  expectStatus(await targetApi("POST", `/v1/config-blobs/change-requests/${requestId}/apply`, { planHash: text(field(plan, "plan", "planHash"), "planHash") }), 200)
  const applied = await settle(targetApi, requestId)
  assert.equal(field(applied, "changeRequest", "status"), "applied", JSON.stringify(applied))

  // Verify stored change request JSON columns stayed compact (no attachment bytes).
  const [crRow] = await db.select({ blob: ConfigChangeRequestTable.blob, plan: ConfigChangeRequestTable.plan, execution: ConfigChangeRequestTable.execution })
    .from(ConfigChangeRequestTable)
    .where(eq(ConfigChangeRequestTable.id, normalizeDenTypeId("configChangeRequest", requestId)))
    .limit(1)
  assert.ok(crRow)
  for (const col of [crRow.blob, crRow.plan, crRow.execution]) {
    assert.ok(Buffer.byteLength(JSON.stringify(col), "utf8") < 128 * 1024)
  }

  // Verify skills load via MCP and every stored file matches source bytes bit-for-bit.
  const targetToken = await den.mintMcpToken(target.owner, target.orgId)
  const loadedA = await den.callMcpTool(targetToken, "get_skill", { name: skillA })
  assert.equal(loadedA.isError, false, loadedA.raw.slice(0, 300))
  assert.deepEqual(list(field(loadedA.structured, "files")).map((f) => [f.path, f.size]), [
    ["assets/part-1.bin", 10 * MiB],
    ["assets/part-2.bin", 10 * MiB],
    ["references/part-3.txt", 10 * MiB],
  ])
  const loadedText = await den.callMcpTool(targetToken, "get_skill", { name: skillA, file: "references/part-3.txt" })
  assert.equal(loadedText.isError, false)
  assert.equal(Buffer.byteLength(loadedText.text, "utf8"), 10 * MiB)
  assert.equal(sha256(new Uint8Array(Buffer.from(loadedText.text, "utf8"))), sha256(partA3))

  const targetOrgId = normalizeDenTypeId("organization", target.orgId)
  for (const expected of [partA1, partA2, partA3, partB1, partB2]) {
    const hash = sha256(expected)
    const [row] = await db.select({ size: SkillFileBlobTable.size, bytes: SkillFileBlobTable.bytes })
      .from(SkillFileBlobTable)
      .where(and(eq(SkillFileBlobTable.organizationId, targetOrgId), eq(SkillFileBlobTable.sha256, hash)))
      .limit(1)
    assert.ok(row, `target skill_file_blob has ${hash}`)
    assert.equal(row.size, expected.byteLength)
    assert.equal(sha256(row.bytes), hash)
  }

  // Update the 30 MiB skill via Config import and confirm Revert works cleanly without overflowing before_snapshot.
  const targetExport = await rawRequest({ session: target.owner }, target.orgId, "GET", "/v1/config-blobs/export?areas=plugins.skills")
  assert.equal(targetExport.status, 200)
  assert.equal(targetExport.contentType, "application/zip")
  const targetBlob = JSON.parse(Buffer.from(readZipEntries(targetExport.bytes).get(CONFIG_ARCHIVE_BLOB_ENTRY)!).toString("utf8"))
  const skillItems = list(field(targetBlob, "areas", "plugins", "skills", "items"))
  const targetSkillA = skillItems.find((item) => item.name === skillA)
  assert.ok(targetSkillA && typeof targetSkillA.spec === "object" && targetSkillA.spec !== null)
  const content = field(targetSkillA, "spec", "content")
  assert.ok(typeof content === "object" && content !== null && !Array.isArray(content))
  Object.assign(content, { rawSourceText: `${mdA}\n\nUpdated paragraph.` })

  const updateSub = expectStatus(await targetApi("POST", "/v1/config-blobs/change-requests", { blob: targetBlob, mode: "merge", title: "Update 30 MiB skill" }), 202)
  const updateId = text(field(updateSub, "changeRequest", "id"), "update request id")
  const updateAnalyzed = await settle(targetApi, updateId)
  assert.equal(field(updateAnalyzed, "changeRequest", "status"), "needs_review")
  const updatePlan = expectStatus(await targetApi("GET", `/v1/config-blobs/change-requests/${updateId}/plan`), 200)
  expectStatus(await targetApi("POST", `/v1/config-blobs/change-requests/${updateId}/apply`, { planHash: text(field(updatePlan, "plan", "planHash"), "update planHash") }), 200)
  const updateApplied = await settle(targetApi, updateId)
  assert.equal(field(updateApplied, "changeRequest", "status"), "applied")

  // Before-snapshot downloads as a .zip because the 30 MiB skill exceeds 5 MiB.
  const snapshotResp = await rawRequest({ session: target.owner }, target.orgId, "GET", `/v1/config-blobs/change-requests/${updateId}/before-snapshot`)
  assert.equal(snapshotResp.status, 200)
  assert.equal(snapshotResp.contentType, "application/zip")

  // Revert restores the original SKILL.md while preserving all 30 MiB of attachments.
  const reverted = expectStatus(await targetApi("POST", `/v1/config-blobs/change-requests/${updateId}/revert`), 201)
  const revertId = text(field(reverted, "changeRequest", "id"), "revert id")
  const revertAnalyzed = await settle(targetApi, revertId)
  assert.equal(field(revertAnalyzed, "changeRequest", "status"), "needs_review")
  const revertPlan = expectStatus(await targetApi("GET", `/v1/config-blobs/change-requests/${revertId}/plan`), 200)
  assert.equal(field(revertPlan, "plan", "summary", "blocking"), 0, JSON.stringify(revertPlan))
  expectStatus(await targetApi("POST", `/v1/config-blobs/change-requests/${revertId}/apply`, { planHash: text(field(revertPlan, "plan", "planHash"), "revert planHash") }), 200)
  const revertApplied = await settle(targetApi, revertId)
  assert.equal(field(revertApplied, "changeRequest", "status"), "applied")
  const afterRevert = await den.callMcpTool(targetToken, "get_skill", { name: skillA })
  assert.equal(afterRevert.text.includes("Updated paragraph."), false)
  assert.equal(list(field(afterRevert.structured, "files")).length, 3)
})

test("small exports remain inline JSON, format=zip is supported, and inline imports stay backward-compatible", async () => {
  const source = await den.createOrg(await den.signUp("Small Source"), "Small JSON org")
  const target = await den.createOrg(await den.signUp("Small Target"), "Small JSON target")
  const sourceApi = den.as(source.owner, source.orgId)
  const targetApi = den.as(target.owner, target.orgId)
  const name = `small-inline-${den.stamp}`
  const guide = "# Guide\nSmall inline proof.\n"
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x42])

  expectStatus(await sourceApi("POST", "/v1/plugins", {
    name,
    components: [{
      type: "skill",
      input: {
        rawSourceText: `---\nname: ${name}\ndescription: Small skill.\n---\n\nSee references/guide.md.`,
        normalizedPayloadJson: {
          files: [
            { path: "references/guide.md", text: guide },
            { path: "assets/icon.png", base64: Buffer.from(png).toString("base64") },
          ],
        },
      },
    }],
  }), 201)

  // Auto export stays JSON with inline files (include members.people so owner resolves in target).
  const jsonExport = await rawRequest({ session: source.owner }, source.orgId, "GET", "/v1/config-blobs/export?areas=members.people,plugins.plugins,plugins.skills")
  assert.equal(jsonExport.status, 200)
  assert.match(jsonExport.contentType, /application\/json/)
  assert.match(jsonExport.headers.get("content-disposition") ?? "", /\.json"$/)
  const exportedSkill = list(field(jsonExport.json, "areas", "plugins", "skills", "items")).find((item) => item.name === name)
  assert.ok(exportedSkill)
  const exportedFiles = list(field(exportedSkill, "spec", "content", "payload", "files"))
  assert.deepEqual(exportedFiles, [
    { path: "assets/icon.png", base64: Buffer.from(png).toString("base64") },
    { path: "references/guide.md", text: guide },
  ])

  // Explicit format=zip packages even a small export into a .zip.
  const zipExport = await rawRequest({ session: source.owner }, source.orgId, "GET", "/v1/config-blobs/export?areas=plugins.plugins,plugins.skills&format=zip")
  assert.equal(zipExport.status, 200)
  assert.equal(zipExport.contentType, "application/zip")
  const zipEntries = readZipEntries(zipExport.bytes)
  assert.ok(zipEntries.has(CONFIG_ARCHIVE_BLOB_ENTRY))
  assert.ok(zipEntries.has(`${CONFIG_ARCHIVE_ASSETS_PREFIX}${sha256(png)}`))

  // Import the inline JSON directly without calling /skill-files/*, then re-import and confirm unchanged.
  const submitted = expectStatus(await targetApi("POST", "/v1/config-blobs/change-requests", { blob: jsonExport.json, mode: "merge" }), 202)
  const id = text(field(submitted, "changeRequest", "id"), "request id")
  const analyzed = await settle(targetApi, id)
  assert.equal(field(analyzed, "changeRequest", "status"), "needs_review")
  const plan = expectStatus(await targetApi("GET", `/v1/config-blobs/change-requests/${id}/plan`), 200)
  assert.equal(field(plan, "plan", "summary", "blocking"), 0)
  expectStatus(await targetApi("POST", `/v1/config-blobs/change-requests/${id}/apply`, { planHash: text(field(plan, "plan", "planHash"), "planHash") }), 200)
  const applied = await settle(targetApi, id)
  assert.equal(field(applied, "changeRequest", "status"), "applied")

  const dryRun = expectStatus(await targetApi("POST", "/v1/config-blobs/change-requests?dryRun=true", { blob: jsonExport.json, mode: "merge" }), 200)
  assert.equal(field(dryRun, "plan", "summary", "update"), 0, JSON.stringify(dryRun))
  assert.equal(field(dryRun, "plan", "summary", "create"), 0, JSON.stringify(dryRun))
})

test("rejects corrupted/oversized uploads, missing refs before review, over-limit skills, and unauthorized callers", async () => {
  const { owner, orgId } = await den.createOrg(await den.signUp("Security Admin"), "Security check org")
  const member = await den.newMember(owner, orgId, "Regular Member")
  const adminApi = den.as(owner, orgId)

  const sample = new Uint8Array(Buffer.from("synthetic file payload", "utf8"))
  const validHash = sha256(sample)
  const wrongHash = "a".repeat(64)

  // Digest mismatch is rejected.
  const mismatch = await rawRequest({ session: owner }, orgId, "PUT", `/v1/config-blobs/skill-files/${wrongHash}`, {
    contentType: "application/octet-stream",
    body: sample,
  })
  assert.equal(mismatch.status, 400)
  assert.equal(field(mismatch.json, "error"), "sha256_mismatch")

  // File larger than 10 MiB is rejected with 413.
  const tooLarge = new Uint8Array(CONFIG_SKILL_FILE_MAX_BYTES + 1)
  const oversized = await rawRequest({ session: owner }, orgId, "PUT", `/v1/config-blobs/skill-files/${sha256(tooLarge)}`, {
    contentType: "application/octet-stream",
    body: tooLarge,
  })
  assert.equal(oversized.status, 413)
  assert.equal(field(oversized.json, "error"), "skill_file_too_large")

  // Regular member without sharing.manage_all cannot check or upload config skill files.
  assert.equal(
    (await rawRequest({ session: member }, orgId, "POST", "/v1/config-blobs/skill-files/check", {
      contentType: "application/json",
      body: JSON.stringify({ files: [{ sha256: validHash, size: sample.byteLength }] }),
    })).status,
    403,
  )
  assert.equal(
    (await rawRequest({ session: member }, orgId, "PUT", `/v1/config-blobs/skill-files/${validHash}`, {
      contentType: "application/octet-stream",
      body: sample,
    })).status,
    403,
  )

  // Config tokens respect scope (config:submit) and area (plugins.skills).
  const exportOnlyKey = expectStatus(await adminApi("POST", "/v1/api-keys", {
    name: "export-only",
    type: "config",
    scopes: ["config:export"],
  }), 201)
  const exportOnlyToken = text(field(exportOnlyKey, "key"), "export-only token")
  assert.equal(
    (await rawRequest({ apiKey: exportOnlyToken }, orgId, "PUT", `/v1/config-blobs/skill-files/${validHash}`, {
      contentType: "application/octet-stream",
      body: sample,
    })).status,
    403,
  )

  const mcpOnlyKey = expectStatus(await adminApi("POST", "/v1/api-keys", {
    name: "mcp-only-submit",
    type: "config",
    scopes: ["config:submit"],
    areas: ["connectors.mcp"],
  }), 201)
  const mcpOnlyToken = text(field(mcpOnlyKey, "key"), "mcp-only token")
  assert.equal(
    (await rawRequest({ apiKey: mcpOnlyToken }, orgId, "POST", "/v1/config-blobs/skill-files/check", {
      contentType: "application/json",
      body: JSON.stringify({ files: [{ sha256: validHash, size: sample.byteLength }] }),
    })).status,
    403,
  )

  // Upload valid file as admin, then verify a regular member CANNOT attach it by hash via POST /v1/plugins.
  const stored = await rawRequest({ session: owner }, orgId, "PUT", `/v1/config-blobs/skill-files/${validHash}`, {
    contentType: "application/octet-stream",
    body: sample,
  })
  assert.equal(stored.status, 200)
  const stolenAttempt = await den.as(member, orgId)("POST", "/v1/plugins", {
    name: `hash-oracle-${den.stamp}`,
    components: [{
      type: "skill",
      input: {
        rawSourceText: `---\nname: hash-oracle-${den.stamp}\ndescription: Should be refused.\n---\n\nBody.`,
        normalizedPayloadJson: { files: [{ path: "stolen.txt", sha256: validHash, size: sample.byteLength }] },
      },
    }],
  })
  assert.equal(stolenAttempt.status, 400, summary(stolenAttempt))
  assert.equal(field(stolenAttempt.body, "error"), "invalid_skill_files")

  // Skill exceeding 30 MiB total or >500 files is rejected before review.
  const makeSkillBlob = (files: unknown[]) => ({
    format: "openwork.config-blob",
    formatVersion: 1,
    scope: ["plugins.skills"],
    areas: {
      plugins: {
        skills: {
          specVersion: 1,
          items: [{
            name: `overlimit-${den.stamp}`,
            spec: {
              type: "skill",
              content: {
                rawSourceText: `---\nname: overlimit-${den.stamp}\ndescription: Over limit.\n---\n\nBody.`,
                payload: { files },
              },
            },
          }],
        },
      },
    },
  })
  const overTotal = expectStatus(await adminApi("POST", "/v1/config-blobs/change-requests", {
    blob: makeSkillBlob([
      { path: "a.bin", sha256: "1".repeat(64), size: 10 * MiB },
      { path: "b.bin", sha256: "2".repeat(64), size: 10 * MiB },
      { path: "c.bin", sha256: "3".repeat(64), size: 10 * MiB },
      { path: "d.bin", sha256: "4".repeat(64), size: 1 },
    ]),
    mode: "merge",
  }), 400)
  assert.equal(field(overTotal, "error"), "invalid_skill_files")

  const overCount = expectStatus(await adminApi("POST", "/v1/config-blobs/change-requests", {
    blob: makeSkillBlob(Array.from({ length: SKILL_FILES_MAX_COUNT + 1 }, (_, i) => ({
      path: `files/f-${i}.txt`,
      sha256: validHash,
      size: sample.byteLength,
    }))),
    mode: "merge",
  }), 400)
  assert.equal(field(overCount, "error"), "invalid_skill_files")

  // Dry-run validates limits without requiring uploads, while real submit rejects missing blobs.
  const missingRefBlob = makeSkillBlob([{ path: "missing.bin", sha256: "f".repeat(64), size: 1024 }])
  const dryRunMissing = expectStatus(await adminApi("POST", "/v1/config-blobs/change-requests?dryRun=true", { blob: missingRefBlob, mode: "merge" }), 200)
  assert.deepEqual(field(dryRunMissing, "errors"), [])
  const submitMissing = expectStatus(await adminApi("POST", "/v1/config-blobs/change-requests", { blob: missingRefBlob, mode: "merge" }), 400)
  assert.equal(field(submitMissing, "error"), "missing_skill_files")

  // If a stored blob disappears before background analysis runs, the request becomes invalid (never needs_review).
  const validRefBlob = makeSkillBlob([{ path: "vanishing.txt", sha256: validHash, size: sample.byteLength }])
  const queued = expectStatus(await adminApi("POST", "/v1/config-blobs/change-requests", { blob: validRefBlob, mode: "merge" }), 202)
  const queuedId = text(field(queued, "changeRequest", "id"), "queued id")
  await db.delete(SkillFileBlobTable).where(and(
    eq(SkillFileBlobTable.organizationId, normalizeDenTypeId("organization", orgId)),
    eq(SkillFileBlobTable.sha256, validHash),
  ))
  const failedAnalysis = await settle(adminApi, queuedId)
  assert.equal(field(failedAnalysis, "changeRequest", "status"), "invalid", JSON.stringify(failedAnalysis))
  assert.match(stringList(field(failedAnalysis, "changeRequest", "errors")).join("\n"), /incomplete|missing/i)
})

test("pre-PR inline exports and before-snapshots re-import and restore without false drift, and UTF-8 BOM files stay exact", async () => {
  const { owner, orgId } = await den.createOrg(await den.signUp("Compat Admin"), "Legacy compat org")
  const api = den.as(owner, orgId)
  const name = `legacy-compat-${den.stamp}`
  const guide = "# Guide\nOriginal supporting file.\n"
  const icon = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x77])
  const originalMd = `---\nname: ${name}\ndescription: Compatibility check.\n---\n\nOriginal body.`
  const editedMd = `---\nname: ${name}\ndescription: Compatibility check.\n---\n\nEdited body.`

  // 1. UTF-8 BOM-prefixed files are exported as base64 in inline JSON and round-trip byte-for-byte.
  const bomName = `bom-compat-${den.stamp}`
  const bomBytes = new Uint8Array([0xef, 0xbb, 0xbf, ...Buffer.from("BOM text content\n", "utf8")])
  expectStatus(await api("POST", "/v1/plugins", {
    name: bomName,
    components: [{
      type: "skill",
      input: {
        rawSourceText: `---\nname: ${bomName}\ndescription: BOM check.\n---\n\nSee references/bom.txt.`,
        normalizedPayloadJson: {
          files: [{ path: "references/bom.txt", base64: Buffer.from(bomBytes).toString("base64") }],
        },
      },
    }],
  }), 201)
  const bomExport = await rawRequest({ session: owner }, orgId, "GET", "/v1/config-blobs/export?areas=members.people,plugins.plugins,plugins.skills")
  assert.equal(bomExport.status, 200)
  assert.match(bomExport.contentType, /application\/json/)
  const exportedBomSkill = list(field(bomExport.json, "areas", "plugins", "skills", "items")).find((item) => item.name === bomName)
  assert.ok(exportedBomSkill)
  assert.deepEqual(list(field(exportedBomSkill, "spec", "content", "payload", "files")), [
    { path: "references/bom.txt", base64: Buffer.from(bomBytes).toString("base64") },
  ])
  const bomTarget = await den.createOrg(await den.signUp("BOM Target"), "BOM target org")
  const bomSub = expectStatus(await den.as(bomTarget.owner, bomTarget.orgId)("POST", "/v1/config-blobs/change-requests", { blob: bomExport.json, mode: "merge" }), 202)
  const bomReqId = text(field(bomSub, "changeRequest", "id"), "bom req id")
  await settle(den.as(bomTarget.owner, bomTarget.orgId), bomReqId)
  const bomPlan = expectStatus(await den.as(bomTarget.owner, bomTarget.orgId)("GET", `/v1/config-blobs/change-requests/${bomReqId}/plan`), 200)
  expectStatus(await den.as(bomTarget.owner, bomTarget.orgId)("POST", `/v1/config-blobs/change-requests/${bomReqId}/apply`, { planHash: text(field(bomPlan, "plan", "planHash"), "bom planHash") }), 200)
  await settle(den.as(bomTarget.owner, bomTarget.orgId), bomReqId)
  const [bomRow] = await db.select({ bytes: SkillFileBlobTable.bytes, size: SkillFileBlobTable.size }).from(SkillFileBlobTable)
    .where(and(eq(SkillFileBlobTable.organizationId, normalizeDenTypeId("organization", bomTarget.orgId)), eq(SkillFileBlobTable.sha256, sha256(bomBytes))))
    .limit(1)
  assert.ok(bomRow, "BOM file stored under its exact original SHA-256")
  assert.equal(bomRow.size, bomBytes.byteLength)
  assert.deepEqual(new Uint8Array(bomRow.bytes), bomBytes)

  // 2. Pre-PR inline export & before-snapshot compatibility (text + binary supporting files).
  expectStatus(await api("POST", "/v1/plugins", {
    name,
    components: [{
      type: "skill",
      input: {
        rawSourceText: originalMd,
        normalizedPayloadJson: {
          files: [
            { path: "references/guide.md", text: guide },
            { path: "assets/icon.png", base64: Buffer.from(icon).toString("base64") },
          ],
        },
      },
    }],
  }), 201)

  const exported = await rawRequest({ session: owner }, orgId, "GET", "/v1/config-blobs/export?areas=plugins.skills")
  assert.equal(exported.status, 200)
  assert.match(exported.contentType, /application\/json/)
  const exportedItems = list(field(exported.json, "areas", "plugins", "skills", "items"))
  const exportedSkill = exportedItems.find((item) => item.name === name)
  assert.ok(exportedSkill)
  const skillId = text(exportedSkill.id, "skill id")

  // Simulate a pre-PR export whose item `rev` was hashed over inline files without comparableSpec.
  const legacyLayout = {
    derivedFields: ["creatorOnly"],
    informationalFields: ["description", "sourcePath", "origin", "managedBy", "source", "remoteApp"],
    informationalName: true,
    assignedKeys: true,
  }
  const prePrSpec = structuredClone(field(exportedSkill, "spec"))
  assert.ok(typeof prePrSpec === "object" && prePrSpec !== null && !Array.isArray(prePrSpec))
  const prePrRev = itemRev(legacyLayout, {
    name,
    key: typeof exportedSkill.key === "string" ? exportedSkill.key : null,
    spec: prePrSpec,
  })
  assert.notEqual(prePrRev, exportedSkill.rev, "pre-PR inline rev differs from post-PR reference rev")

  const makePrePrBlob = (spec: unknown, rev: string) => {
    const clone = structuredClone(exported.json)
    const items = list(field(clone, "areas", "plugins", "skills", "items")).filter((item) => item.name === name)
    assert.equal(items.length, 1)
    Object.assign(items[0]!, { rev, spec })
    const skillsArea = field(clone, "areas", "plugins", "skills")
    assert.ok(typeof skillsArea === "object" && skillsArea !== null && !Array.isArray(skillsArea))
    Object.assign(skillsArea, { items })
    return clone
  }

  // Case 1: Unedited pre-PR inline export re-imported into the same org plans as unchanged (no drift).
  const unchangedDry = expectStatus(await api("POST", "/v1/config-blobs/change-requests?dryRun=true", {
    blob: makePrePrBlob(prePrSpec, prePrRev),
    mode: "merge",
  }), 200)
  assert.equal(field(unchangedDry, "plan", "summary", "blocking"), 0, JSON.stringify(unchangedDry))
  assert.equal(field(unchangedDry, "plan", "summary", "unchanged"), 1, JSON.stringify(unchangedDry))

  // Case 2: Edited pre-PR inline export (target unchanged) plans as update with zero drift.
  const editedPrePrSpec = structuredClone(prePrSpec)
  const editedContent = field(editedPrePrSpec, "content")
  assert.ok(typeof editedContent === "object" && editedContent !== null && !Array.isArray(editedContent))
  Object.assign(editedContent, { rawSourceText: editedMd })
  const updateDry = expectStatus(await api("POST", "/v1/config-blobs/change-requests?dryRun=true", {
    blob: makePrePrBlob(editedPrePrSpec, prePrRev),
    mode: "merge",
  }), 200)
  assert.equal(field(updateDry, "plan", "summary", "blocking"), 0, JSON.stringify(updateDry))
  assert.equal(field(updateDry, "plan", "summary", "update"), 1, JSON.stringify(updateDry))

  // Apply the edit so we have a real change request with a before-snapshot.
  const appliedSub = expectStatus(await api("POST", "/v1/config-blobs/change-requests", {
    blob: makePrePrBlob(editedPrePrSpec, prePrRev),
    mode: "merge",
    title: "Edit skill",
  }), 202)
  const appliedId = text(field(appliedSub, "changeRequest", "id"), "applied id")
  await settle(api, appliedId)
  const appliedPlan = expectStatus(await api("GET", `/v1/config-blobs/change-requests/${appliedId}/plan`), 200)
  assert.equal(field(appliedPlan, "plan", "summary", "blocking"), 0, JSON.stringify(appliedPlan))
  expectStatus(await api("POST", `/v1/config-blobs/change-requests/${appliedId}/apply`, { planHash: text(field(appliedPlan, "plan", "planHash"), "applied planHash") }), 200)
  const appliedDone = await settle(api, appliedId)
  assert.equal(field(appliedDone, "changeRequest", "status"), "applied", JSON.stringify(appliedDone))

  // Case 3: Unedited pre-PR export after the target changed on the server plans as untouched (not drift).
  const untouchedDry = expectStatus(await api("POST", "/v1/config-blobs/change-requests?dryRun=true", {
    blob: makePrePrBlob(prePrSpec, prePrRev),
    mode: "merge",
  }), 200)
  assert.equal(field(untouchedDry, "plan", "summary", "blocking"), 0, JSON.stringify(untouchedDry))
  const untouchedItem = list(field(list(field(untouchedDry, "plan", "areas"))[0], "items")).find((item) => field(item, "blob", "name") === name)
  assert.ok(untouchedItem, JSON.stringify(untouchedDry))
  assert.equal(untouchedItem.op, "untouched")
  assert.deepEqual(untouchedItem.flags, [])

  // Case 4: Pre-PR before-snapshot (with inline files and pre-PR afterRev) restores without false drift.
  const prePrAfterRev = itemRev(legacyLayout, {
    name,
    key: typeof exportedSkill.key === "string" ? exportedSkill.key : null,
    spec: editedPrePrSpec,
  })
  const crId = normalizeDenTypeId("configChangeRequest", appliedId)
  await db.update(ConfigChangeRequestTable)
    .set({ beforeSnapshot: makePrePrBlob(prePrSpec, prePrRev) })
    .where(eq(ConfigChangeRequestTable.id, crId))
  const [runRow] = await db.select().from(ConfigApplyRunTable).where(eq(ConfigApplyRunTable.changeRequestId, crId)).limit(1)
  assert.ok(runRow)
  await db.update(ConfigApplyRunTable)
    .set({ report: { ...runRow.report, afterRevs: { [`plugins.skills/${skillId}`]: prePrAfterRev } } })
    .where(eq(ConfigApplyRunTable.id, runRow.id))

  const reverted = expectStatus(await api("POST", `/v1/config-blobs/change-requests/${appliedId}/revert`), 201)
  const revertId = text(field(reverted, "changeRequest", "id"), "revert id")
  const revertAnalyzed = await settle(api, revertId)
  assert.equal(field(revertAnalyzed, "changeRequest", "status"), "needs_review", JSON.stringify(revertAnalyzed))
  const revertPlan = expectStatus(await api("GET", `/v1/config-blobs/change-requests/${revertId}/plan`), 200)
  assert.equal(field(revertPlan, "plan", "summary", "blocking"), 0, JSON.stringify(revertPlan))
  assert.equal(field(revertPlan, "plan", "summary", "update"), 1, JSON.stringify(revertPlan))

  // Case 5: Updating and reverting a pre-#7604 skill whose supporting file only lives inline in config_object_version (not in skill_file_blob).
  const legacyName = `legacy-inline-db-${den.stamp}`
  const legacyText = "# Legacy inline file\nStored before skill_file_blob existed.\n"
  const legacyHash = sha256(new Uint8Array(Buffer.from(legacyText, "utf8")))
  expectStatus(await api("POST", "/v1/plugins", {
    name: legacyName,
    components: [{
      type: "skill",
      input: {
        rawSourceText: `---\nname: ${legacyName}\ndescription: Legacy inline DB skill.\n---\n\nOriginal.`,
        normalizedPayloadJson: { files: [{ path: "references/legacy.md", text: legacyText }] },
      },
    }],
  }), 201)
  const legacyExport = await rawRequest({ session: owner }, orgId, "GET", "/v1/config-blobs/export?areas=plugins.skills")
  const legacyItem = list(field(legacyExport.json, "areas", "plugins", "skills", "items")).find((item) => item.name === legacyName)
  assert.ok(legacyItem)
  const legacySkillId = normalizeDenTypeId("configObject", text(legacyItem.id, "legacy skill id"))
  // Rewrite DB version to legacy inline `{ path, text }` and remove its skill_file_blob row.
  await db.update(ConfigObjectVersionTable)
    .set({ normalizedPayloadJson: { files: [{ path: "references/legacy.md", text: legacyText }] } })
    .where(eq(ConfigObjectVersionTable.configObjectId, legacySkillId))
  await db.delete(SkillFileBlobTable)
    .where(and(eq(SkillFileBlobTable.organizationId, normalizeDenTypeId("organization", orgId)), eq(SkillFileBlobTable.sha256, legacyHash)))

  // Apply a Config update that replaces the skill's file, then revert it.
  const updateLegacyBlob = structuredClone(legacyExport.json)
  const legacySkillArea = field(updateLegacyBlob, "areas", "plugins", "skills")
  assert.ok(typeof legacySkillArea === "object" && legacySkillArea !== null && !Array.isArray(legacySkillArea))
  const updatedLegacyItem = list(field(legacySkillArea, "items")).find((item) => item.name === legacyName)
  assert.ok(updatedLegacyItem)
  const updatedLegacyContent = field(updatedLegacyItem, "spec", "content")
  assert.ok(typeof updatedLegacyContent === "object" && updatedLegacyContent !== null && !Array.isArray(updatedLegacyContent))
  Object.assign(updatedLegacyContent, {
    rawSourceText: `---\nname: ${legacyName}\ndescription: Legacy inline DB skill.\n---\n\nReplaced.`,
    payload: { files: [{ path: "references/new.md", text: "# New file\n" }] },
  })
  Object.assign(legacySkillArea, { items: [updatedLegacyItem] })

  const legacyUpdateSub = expectStatus(await api("POST", "/v1/config-blobs/change-requests", { blob: updateLegacyBlob, mode: "merge", title: "Replace legacy inline skill" }), 202)
  const legacyUpdateId = text(field(legacyUpdateSub, "changeRequest", "id"), "legacy update id")
  await settle(api, legacyUpdateId)
  const legacyUpdatePlan = expectStatus(await api("GET", `/v1/config-blobs/change-requests/${legacyUpdateId}/plan`), 200)
  assert.equal(field(legacyUpdatePlan, "plan", "summary", "blocking"), 0, JSON.stringify(legacyUpdatePlan))
  expectStatus(await api("POST", `/v1/config-blobs/change-requests/${legacyUpdateId}/apply`, { planHash: text(field(legacyUpdatePlan, "plan", "planHash"), "legacy update planHash") }), 200)
  const legacyUpdateApplied = await settle(api, legacyUpdateId)
  assert.equal(field(legacyUpdateApplied, "changeRequest", "status"), "applied", JSON.stringify(legacyUpdateApplied))

  const legacyReverted = expectStatus(await api("POST", `/v1/config-blobs/change-requests/${legacyUpdateId}/revert`), 201)
  const legacyRevertId = text(field(legacyReverted, "changeRequest", "id"), "legacy revert id")
  const legacyRevertAnalyzed = await settle(api, legacyRevertId)
  assert.equal(field(legacyRevertAnalyzed, "changeRequest", "status"), "needs_review", JSON.stringify(legacyRevertAnalyzed))
  const legacyRevertPlan = expectStatus(await api("GET", `/v1/config-blobs/change-requests/${legacyRevertId}/plan`), 200)
  assert.equal(field(legacyRevertPlan, "plan", "summary", "blocking"), 0, JSON.stringify(legacyRevertPlan))
  expectStatus(await api("POST", `/v1/config-blobs/change-requests/${legacyRevertId}/apply`, { planHash: text(field(legacyRevertPlan, "plan", "planHash"), "legacy revert planHash") }), 200)
  const legacyRevertApplied = await settle(api, legacyRevertId)
  assert.equal(field(legacyRevertApplied, "changeRequest", "status"), "applied", JSON.stringify(legacyRevertApplied))

  const mcpToken = await den.mintMcpToken(owner, orgId)
  const restoredFile = await den.callMcpTool(mcpToken, "get_skill", { name: legacyName, file: "references/legacy.md" })
  assert.equal(restoredFile.isError, false, restoredFile.raw.slice(0, 300))
  assert.equal(restoredFile.text, legacyText)
})
