import { randomUUID } from "node:crypto"
import { and, eq, isNull } from "@openwork-ee/den-db/drizzle"
import { DriveConnectionTable as connections, DriveEntryTable, MemberTable, OrganizationTable } from "@openwork-ee/den-db/schema"
import { z } from "zod"
import { db } from "../db.js"
import { env } from "../env.js"
import { organizationFeatureEnabled } from "../features.js"
import type { OrganizationContext } from "../orgs.js"
import { DriveError, normalizePrefix } from "./model.js"
import { storage, storageOrigin } from "./s3.js"

export type Owner = Pick<typeof DriveEntryTable.$inferSelect, "organizationId" | "memberId">
export type Caller = Owner & { userId: OrganizationContext["currentMember"]["userId"] }
export type Connection = typeof connections.$inferSelect
export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]
export const callerOf = (ctx: OrganizationContext): Caller => ({
  organizationId: ctx.organization.id, memberId: ctx.currentMember.id, userId: ctx.currentMember.userId,
})
export const root = (target: Connection) => [target.prefix, target.organizationId].filter(Boolean).join("/")
const privateNetwork = env.devMode || env.features.deployment === "self_hosted"
export const provider = (target: Connection) => storage(target, privateNetwork)
export const unavailable = () => new DriveError(404, "My Drive is unavailable. Contact your administrator.")

export const connectionInput = z.strictObject({
  revision: z.uuid().nullable(),
  enabled: z.boolean(),
  endpoint: z.string().trim().min(1).max(512),
  bucket: z.string().trim().min(3).max(63).regex(/^[a-z0-9][a-z0-9.-]*[a-z0-9]$/).refine(s => !s.includes("..")),
  prefix: z.string().max(162),
  region: z.string().trim().min(1).max(64).regex(/^[a-zA-Z0-9-]+$/),
  pathStyle: z.boolean(),
  directUploads: z.boolean(),
  quotaBytes: z.int().min(1024 ** 2).max(1024 ** 4),
  accessKeyId: z.string().trim().min(1).max(256).regex(/^[\w+=,.@-]+$/).optional(),
  secretAccessKey: z.string().min(1).max(2048).optional(),
})

export function publicConnection(row: Connection | null) {
  if (!row) return null
  const { revision, enabled, endpoint, bucket, prefix, region, pathStyle, directUploads, quotaBytes } = row
  return { revision, enabled, endpoint, bucket, prefix, region, pathStyle, directUploads, quotaBytes }
}

export async function driveConnected(organizationId: Owner["organizationId"]) {
  const [row] = await db.$primary.select({ enabled: connections.enabled }).from(connections).where(eq(connections.organizationId, organizationId)).limit(1)
  return row?.enabled === true
}

export async function driveFeatures<T extends { personalDrives?: boolean }>(organizationId: Owner["organizationId"], features: T) {
  return features.personalDrives && !await driveConnected(organizationId) ? { ...features, personalDrives: false } : features
}

export async function readConnection(organizationId: Owner["organizationId"], database: Tx | typeof db.$primary = db.$primary) {
  const [row] = await database.select().from(connections).where(eq(connections.organizationId, organizationId)).limit(1)
  return row ?? null
}

export async function saveConnection(caller: Caller, input: z.infer<typeof connectionInput>) {
  const { organizationId } = caller
  const prior = await readConnection(organizationId)
  const accessKeyId = input.accessKeyId ?? prior?.accessKeyId
  const secretAccessKey = input.secretAccessKey ?? prior?.secretAccessKey
  if (!accessKeyId || !secretAccessKey || !!input.accessKeyId !== !!input.secretAccessKey) {
    throw new DriveError(400, "Enter both the access key and secret key.")
  }
  const next: Connection = {
    ...input, organizationId, prefix: normalizePrefix(input.prefix), revision: randomUUID(),
    accessKeyId, secretAccessKey, updatedAt: new Date(),
  }
  storageOrigin(next, privateNetwork)
  next.endpoint = new URL(next.endpoint).origin
  const changed = prior && (["endpoint", "bucket", "prefix", "region", "pathStyle"] as const).some(k => next[k] !== prior[k])
  if (changed && !input.accessKeyId) throw new DriveError(400, "Re-enter both keys for the new storage location.")
  if (!prior || changed || next.enabled || input.accessKeyId) await provider(next).probe(root(next), next.directUploads)
  return db.transaction(async tx => {
    await tx.select({ id: OrganizationTable.id }).from(OrganizationTable).where(eq(OrganizationTable.id, organizationId)).for("update")
    const [current] = await tx.select().from(connections).where(eq(connections.organizationId, organizationId)).for("update")
    if ((current?.revision ?? null) !== input.revision || (prior?.revision ?? null) !== input.revision) {
      throw new DriveError(409, "Someone changed the connection. Refresh settings and try again.")
    }
    if (changed) {
      const [entry] = await tx.select({ id: DriveEntryTable.id }).from(DriveEntryTable).where(eq(DriveEntryTable.organizationId, organizationId)).limit(1)
      if (entry) throw new DriveError(409, "This location already holds Drive data. Keep the current location or migrate its files first.")
    }
    if (current) await tx.update(connections).set(next).where(eq(connections.organizationId, organizationId))
    else await tx.insert(connections).values(next)
    return publicConnection(next)
  })
}

export async function activeCaller(owner: Owner, tx?: Tx): Promise<Caller> {
  const query = (tx ?? db.$primary).select({ userId: MemberTable.userId }).from(MemberTable).where(and(
    eq(MemberTable.organizationId, owner.organizationId), eq(MemberTable.id, owner.memberId), isNull(MemberTable.removedAt),
  )).limit(1)
  const [member] = await (tx ? query.for("update") : query)
  if (!member?.userId || ("userId" in owner && owner.userId !== member.userId)) throw unavailable()
  return { ...owner, userId: member.userId }
}

export async function enabledConnection(caller: Caller) {
  if (!await organizationFeatureEnabled(caller.organizationId, "personalDrives", { userId: caller.userId })) return null
  const config = await readConnection(caller.organizationId)
  return config?.enabled ? config : null
}

export async function authorize(owner: Owner, tx?: Tx) {
  const caller = await activeCaller(owner, tx)
  if (!await organizationFeatureEnabled(owner.organizationId, "personalDrives", {
    userId: caller.userId, database: tx ?? db.$primary, ...(tx && { lock: "share" as const }),
  })) throw unavailable()
  const [connection] = tx
    ? await tx.select().from(connections).where(eq(connections.organizationId, caller.organizationId)).for("share")
    : [await readConnection(caller.organizationId)]
  if (!connection?.enabled) throw unavailable()
  return connection
}
