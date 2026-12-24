import { isDeepStrictEqual } from "node:util"
import { and, desc, eq, inArray, isNull } from "@openwork-ee/den-db/drizzle"
import {
  ConfigObjectTable as objects, ConfigObjectVersionTable as versions,
  DriveEntryTable as entries, McpAppStorageTable as stores,
} from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import {
  MCP_APP_CONFIG_SCHEMA_VERSION, mcpAppCompiledRevisionSchema, mcpAppRevisionIdSchema, mcpAppSourceSchema,
} from "@openwork/types/mcp-app"
import { z } from "zod"
import { db } from "../db.js"
import { digest, sourceDigest } from "../mcp-app-integrity.js"
import type { StorageDatabaseRef } from "../mcp-app-storage/backend.js"
import { getMcpAppStorageBackend } from "../mcp-app-storage/index.js"
import { authorize, type Caller, type Tx } from "./connection.js"
import { newEntry, packagePath, readFile, ready, savePackage, type Entry } from "./files.js"
import { changeDatabase, type SavedDatabase } from "./artifact-sqlite.js"
import { DriveError, hash, MANAGED_LIMIT } from "./model.js"

type Version = typeof versions.$inferSelect
type Revision = Pick<Version, "id" | "organizationId" | "configObjectId" | "createdAt" | "createdByOrgMembershipId" | "normalizedPayloadJson" | "rawSourceText">
const manifestSchema = z.strictObject({
  format: z.literal(1), organizationId: z.string(), memberId: z.string(), appId: z.string(),
  schema: z.literal(MCP_APP_CONFIG_SCHEMA_VERSION), revisionId: mcpAppRevisionIdSchema,
  createdAt: z.iso.datetime(), createdByOrgMembershipId: z.string(),
  source: mcpAppSourceSchema, app: mcpAppCompiledRevisionSchema,
  database: z.strictObject({
    name: z.literal("database.sqlite"), sizeBytes: z.int().positive().max(MANAGED_LIMIT),
    sha256: z.string().regex(/^[a-f0-9]{64}$/), generation: z.int().positive(), rowCount: z.int().nonnegative(),
  }).nullable(),
})
type Manifest = z.infer<typeof manifestSchema>
export type DriveArtifact = {
  folder: Entry; source: Entry; database: Entry | null; manifest: Manifest; version: Version
}

const unavailable = () => new DriveError(503, "The saved artifact could not be verified. Check the Drive connection and try again.")
export const changed = () => new DriveError(409, "This artifact changed. Reopen it and try again.")
export const byArtifact = (ref: StorageDatabaseRef) => and(
  eq(entries.organizationId, normalizeDenTypeId("organization", ref.organizationId)),
  eq(entries.kind, "artifact"), eq(entries.resourceId, ref.appId), eq(entries.state, "ready"),
)

function verify(value: unknown, folder: Entry) {
  const parsed = manifestSchema.safeParse(value)
  if (!parsed.success) throw unavailable()
  const manifest = parsed.data
  const { app, source } = manifest
  if (manifest.organizationId !== folder.organizationId || manifest.memberId !== folder.memberId
    || manifest.appId !== folder.resourceId || (app.storage && !manifest.database)
    || sourceDigest({ ...app, ...source }) !== app.sourceDigest
    || digest(app.html) !== app.resourceDigest || Buffer.byteLength(app.html) !== app.htmlBytes) throw unavailable()
  return manifest
}

function projection(folder: Entry, manifest: Manifest): Version {
  return {
    id: normalizeDenTypeId("configObjectVersion", manifest.revisionId),
    organizationId: folder.organizationId,
    configObjectId: normalizeDenTypeId("configObject", manifest.appId),
    createdAt: new Date(manifest.createdAt),
    createdByOrgMembershipId: normalizeDenTypeId("member", manifest.createdByOrgMembershipId),
    createdVia: "cloud", isDeletedVersion: false, schemaVersion: manifest.schema,
    normalizedPayloadJson: manifest.app, rawSourceText: JSON.stringify(manifest.source),
    connectorSyncEventId: null, sourceRevisionRef: null,
  }
}

function latest(version: Version, reader: Tx | typeof db.$primary) {
  return reader.select().from(versions).where(and(eq(versions.organizationId, version.organizationId),
    eq(versions.configObjectId, version.configObjectId))).orderBy(desc(versions.createdAt), desc(versions.id)).limit(1)
}

export async function lockActiveArtifact(tx: Tx, version: Version) {
  const [active] = await tx.select({ id: objects.id }).from(objects).where(and(
    eq(objects.organizationId, version.organizationId), eq(objects.id, version.configObjectId),
    eq(objects.objectType, "app"), eq(objects.status, "active"), isNull(objects.deletedAt),
  )).for("update")
  if (!active) throw unavailable()
}

async function repairProjection(artifact: DriveArtifact) {
  const { folder, version, source } = artifact
  const [existing] = await latest(version, db.$primary)
  if (existing?.isDeletedVersion) throw unavailable()
  if (existing?.id === version.id && existing.schemaVersion === version.schemaVersion &&
    existing.rawSourceText === version.rawSourceText && isDeepStrictEqual(existing.normalizedPayloadJson, version.normalizedPayloadJson)) return
  await db.transaction(async tx => {
    const [locked] = await tx.select({ id: entries.id }).from(entries).where(and(ready(folder), eq(entries.id, source.id))).for("update")
    if (!locked) throw changed()
    await lockActiveArtifact(tx, version)
    const [current] = await latest(version, tx).for("update")
    if (current?.isDeletedVersion) throw unavailable()
    if (current?.id === version.id) {
      await tx.update(versions).set({
        normalizedPayloadJson: version.normalizedPayloadJson, rawSourceText: version.rawSourceText, schemaVersion: version.schemaVersion,
      }).where(eq(versions.id, version.id))
    } else {
      if (current && current.createdAt >= version.createdAt) throw changed()
      await tx.insert(versions).values(version)
    }
  })
}

export async function loadDriveArtifact(ref: StorageDatabaseRef): Promise<DriveArtifact | null> {
  const [folder] = await db.$primary.select().from(entries).where(byArtifact(ref)).limit(1)
  return folder ? readArtifactPackage(ref, folder) : null
}

export async function recoverDriveCatalog(organizationId: Version["organizationId"], ids: string[]) {
  const revisions = new Map<string, Version | null>()
  if (!ids.length) return revisions
  const folders = await db.$primary.select().from(entries).where(and(
    eq(entries.organizationId, organizationId), eq(entries.kind, "artifact"), eq(entries.state, "ready"), inArray(entries.resourceId, ids),
  ))
  for (const folder of folders) {
    const appId = folder.resourceId
    if (!appId) continue
    try {
      const artifact = await readArtifactPackage({ organizationId, appId }, folder)
      revisions.set(appId, artifact.version)
    } catch (error) {
      if (!(error instanceof DriveError)) throw error
      revisions.set(appId, null)
    }
  }
  return revisions
}

async function readArtifactPackage(ref: StorageDatabaseRef, folder: Entry) {
  const files = await db.$primary.select().from(entries).where(and(ready(folder), eq(entries.kind, "data"), eq(entries.resourceId, folder.id)))
  const source = files.find(row => row.path === folder.path + "/app.json")
  const database = files.find(row => row.path === folder.path + "/database.sqlite") ?? null
  if (!source?.sha256) throw unavailable()
  await authorize(folder)
  const backend = getMcpAppStorageBackend()
  const cache = backend?.kind === "workerd" ? backend.driveApp : undefined
  const cached = await cache?.(ref, source.sha256).catch(() => null)
  const hit = cached && cached.length === source.sizeBytes && hash(cached) === source.sha256
  const bytes = hit ? cached : await readFile(folder, source, folder)
  let manifest: Manifest
  try {
    manifest = verify(JSON.parse(new TextDecoder().decode(bytes)), folder)
  } catch {
    throw unavailable()
  }
  if (manifest.database ? !database || database.sha256 !== manifest.database.sha256 ||
    database.sizeBytes !== manifest.database.sizeBytes : database !== null) throw unavailable()
  const artifact = { folder, source, database, manifest, version: projection(folder, manifest) }
  await repairProjection(artifact)
  if (!hit) await cache?.(ref, source.sha256, bytes).catch(() => null)
  return artifact
}

const encoded = (manifest: Manifest) => new TextEncoder().encode(JSON.stringify(manifest))
type DatabaseChange = { head: SavedDatabase; bytes: Uint8Array<ArrayBuffer> }

async function commit<T>(
  folder: Entry, current: DriveArtifact | null, manifest: Manifest, database: DatabaseChange | null, apply: (tx: Tx) => Promise<T>,
) {
  const changes = [{ path: "app.json", bytes: encoded(manifest), expected: current?.source.id ?? null }]
  if (database) changes.push({ path: database.head.name, bytes: database.bytes, expected: current?.database?.id ?? null })
  let result!: T
  const [source, saved] = await savePackage(folder, changes, {
    create: !current,
    async apply(tx) {
      result = await apply(tx)
      if (current && current.manifest.revisionId !== manifest.revisionId) {
        await tx.update(entries).set(labels(manifest)).where(eq(entries.id, folder.id))
      }
    },
  })
  return { result, artifact: { folder, source, database: saved ?? current?.database ?? null, manifest, version: projection(folder, manifest) } }
}

function labels({ app }: Manifest) {
  return { title: app.title.slice(0, 255), preview: (app.description || app.textFallback).slice(0, 360) }
}

export async function commitArtifactRevision<T>(
  target: Caller | DriveArtifact | null, revision: Revision, apply: (tx: Tx) => Promise<T>,
) {
  if (!target) return db.transaction(apply)
  const current = "folder" in target ? target : null
  const folder = "folder" in target ? target.folder : {
    ...newEntry(target, packagePath("artifact", revision.configObjectId), "artifact"), resourceId: revision.configObjectId,
  }
  const app = mcpAppCompiledRevisionSchema.parse(revision.normalizedPayloadJson)
  const initial = app.storage && !current?.database ? await changeDatabase(null, []) : null
  const manifest = verify({
    format: 1, organizationId: revision.organizationId, memberId: folder.memberId, appId: revision.configObjectId,
    revisionId: revision.id, schema: MCP_APP_CONFIG_SCHEMA_VERSION, createdAt: revision.createdAt.toISOString(),
    createdByOrgMembershipId: revision.createdByOrgMembershipId, source: JSON.parse(revision.rawSourceText ?? "{}"),
    app, database: initial?.head ?? current?.manifest.database ?? null,
  }, folder)
  const saved = await commit({ ...folder, ...labels(manifest) }, current, manifest, initial, apply)
  return saved.result
}

export async function commitDatabase(current: DriveArtifact, database: DatabaseChange, backend: string) {
  const { version, folder, manifest } = current
  const saved = await commit(folder, current, { ...manifest, database: database.head }, database, async tx => {
    await lockActiveArtifact(tx, version)
    const [latestVersion] = await latest(version, tx).for("update")
    if (!latestVersion || latestVersion.id !== version.id || latestVersion.isDeletedVersion) throw changed()
    const [claim] = await tx.select().from(stores).where(and(
      eq(stores.organizationId, version.organizationId), eq(stores.configObjectId, version.configObjectId),
    )).for("update")
    if (!claim || claim.deletedAt || claim.backend !== backend || ["copying", "activating", "releasing"].includes(claim.migrationState)) throw changed()
    await tx.update(stores).set({ sizeBytes: database.head.sizeBytes, rowCount: database.head.rowCount })
      .where(eq(stores.configObjectId, version.configObjectId))
  })
  return saved.artifact
}
