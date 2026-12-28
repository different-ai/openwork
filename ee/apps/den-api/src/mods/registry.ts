import { and, eq, isNull } from "@openwork-ee/den-db/drizzle"
import { MemberTable, OrganizationExtensionsTable as table, OrganizationTable } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId, type DenTypeId } from "@openwork-ee/utils/typeid"
import { extensionSet, type InstalledExtension } from "@openwork/types/extension-manifest"
import { db } from "../db.js"
import { organizationFeatureEnabled } from "../features.js"
import { resolvePermissionsForMember } from "../permissions/resolve.js"

export type Actor = { organizationId: string; userId: string; memberId?: string }
export type Snapshot = { revision: number; extensions: InstalledExtension[] }

export async function activeMember(actor: Actor) {
  const [member] = await db.$primary.select({ id: MemberTable.id }).from(MemberTable).where(and(
    eq(MemberTable.organizationId, normalizeDenTypeId("organization", actor.organizationId)),
    eq(MemberTable.userId, normalizeDenTypeId("user", actor.userId)), isNull(MemberTable.removedAt),
  )).limit(1)
  return member && (!actor.memberId || member.id === actor.memberId) ? member.id : null
}

export async function snapshot(organizationId: string): Promise<Snapshot> {
  const id = normalizeDenTypeId("organization", organizationId)
  const [row] = await db.$primary.select().from(table).where(eq(table.organizationId, id)).limit(1)
  return row ? { revision: row.revision, extensions: extensionSet.parse(row.extensions) } : { revision: 0, extensions: [] }
}

export async function runtimeEnabled(organizationId: string) {
  return organizationFeatureEnabled(organizationId, "extensionRuntime", { database: db.$primary })
}

export async function replace(organizationId: DenTypeId<"organization">, updatedBy: DenTypeId<"member">,
  expectedRevision: number, extensions: InstalledExtension[]) {
  return db.transaction(async tx => {
    const [org] = await tx.select({ id: OrganizationTable.id }).from(OrganizationTable)
      .where(eq(OrganizationTable.id, organizationId)).limit(1).for("update")
    if (!org || !await organizationFeatureEnabled(organizationId, "extensionRuntime", { database: tx, lock: "share" })) return null
    const permissions = await resolvePermissionsForMember({ organizationId, memberId: updatedBy, database: tx })
    if (!(permissions.isOwner || permissions.isAdmin) || !permissions.has("agent_permissions.manage")) return null
    const [previous] = await tx.select({ revision: table.revision }).from(table)
      .where(eq(table.organizationId, organizationId)).limit(1).for("update")
    if ((previous?.revision ?? 0) !== expectedRevision) return null
    const values = { revision: expectedRevision + 1, extensions, updatedBy }
    if (previous) await tx.update(table).set(values).where(eq(table.organizationId, organizationId))
    else await tx.insert(table).values({ ...values, organizationId })
    return { revision: values.revision }
  })
}
