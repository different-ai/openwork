import { and, eq, isNull } from "@openwork-ee/den-db/drizzle"
import { lockFeatureForMutation, type FeatureDatabase } from "@openwork-ee/den-db/organization-features"
import { MemberTable, OrganizationExtensionsTable as ModuleRegistryTable, OrganizationTable } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { moduleChange, moduleSet, type ModuleChange, type ModuleManifest } from "@openwork/types/modules"
import { db } from "../db.js"
import { env } from "../env.js"
import { organizationFeatureEnabled } from "../features.js"
import { roleIncludesPrivileged } from "../organization-member-guards.js"
import { resolvePermissionsForMember } from "../permissions/resolve.js"
import { withPrimaryReads } from "../read-routing.js"

export type Actor = { organizationId: string; userId: string; memberId: string }
type Snapshot = { revision: number; modules: ModuleManifest[] }

const feature = "openworkModules"
const maxRevision = 0xffff_ffff

export function normalizeActor(actor: Actor) {
  return {
    organizationId: normalizeDenTypeId("organization", actor.organizationId),
    userId: normalizeDenTypeId("user", actor.userId),
    memberId: normalizeDenTypeId("member", actor.memberId),
  }
}

export async function activeMember(database: FeatureDatabase, actor: ReturnType<typeof normalizeActor>, lock?: "update") {
  const query = database.select({ role: MemberTable.role }).from(MemberTable).where(and(
    eq(MemberTable.id, actor.memberId),
    eq(MemberTable.organizationId, actor.organizationId),
    eq(MemberTable.userId, actor.userId),
    isNull(MemberTable.removedAt),
    eq(MemberTable.isSetupAgent, false),
  )).limit(1)
  const [member] = await (lock ? query.for(lock) : query)
  return member
}

export async function snapshot(organizationId: string): Promise<Snapshot> {
  const [row] = await db.$primary.select({ revision: ModuleRegistryTable.revision, extensions: ModuleRegistryTable.extensions })
    .from(ModuleRegistryTable).where(eq(ModuleRegistryTable.organizationId, normalizeDenTypeId("organization", organizationId))).limit(1)
  return row ? { revision: row.revision, modules: moduleSet.parse(row.extensions) } : { revision: 0, modules: [] }
}

export async function moduleAccess(actor: Actor, access: "use" | "source" = "use"): Promise<boolean> {
  const subject = normalizeActor(actor)
  const member = await activeMember(db.$primary, subject)
  if (!member) return false
  if (access === "source") {
    if (!roleIncludesPrivileged(member.role)) return false
    const permissions = await withPrimaryReads(() => resolvePermissionsForMember(subject))
    if (!permissions.has("agent_permissions.manage")) return false
  }
  return await organizationFeatureEnabled(subject.organizationId, feature, { database: db.$primary, userId: subject.userId }) === true
}

export async function assertCurrent(actor: Actor, revision: number): Promise<void> {
  if (!await moduleAccess(actor)) throw new Error("forbidden")
  const subject = normalizeActor(actor)
  const [row] = await db.$primary.select({ revision: ModuleRegistryTable.revision }).from(ModuleRegistryTable)
    .where(eq(ModuleRegistryTable.organizationId, subject.organizationId)).limit(1)
  if ((row?.revision ?? 0) !== revision) throw new Error("revision_conflict")
}

export async function lockModuleAdministrator(tx: Parameters<typeof lockFeatureForMutation>[0], subject: ReturnType<typeof normalizeActor>) {
  const { organizationId, memberId } = subject
  const [organization] = await tx.select({ id: OrganizationTable.id }).from(OrganizationTable)
    .where(eq(OrganizationTable.id, organizationId)).limit(1).for("update")
  if (!organization) throw new Error("forbidden")

  const member = await activeMember(tx, subject, "update")
  if (!member || !roleIncludesPrivileged(member.role)) throw new Error("forbidden")
  const permissions = await resolvePermissionsForMember({ organizationId, memberId, database: tx })
  if (!permissions.has("agent_permissions.manage")) throw new Error("forbidden")
}

export async function change(actor: Actor, input: ModuleChange): Promise<{ revision: number } | null> {
  const { expectedRevision, manifest, moduleId } = moduleChange.parse(input)
  const subject = normalizeActor(actor)
  const { organizationId, memberId, userId } = subject

  return db.transaction(async (tx) => {
    await lockModuleAdministrator(tx, subject)

    const [previous] = await tx.select({ revision: ModuleRegistryTable.revision, extensions: ModuleRegistryTable.extensions })
      .from(ModuleRegistryTable).where(eq(ModuleRegistryTable.organizationId, organizationId)).limit(1).for("update")
    if ((previous?.revision ?? 0) !== expectedRevision) return null
    if (expectedRevision >= maxRevision) throw new Error("module_revision_limit")

    const modules = previous ? moduleSet.parse(previous.extensions) : []
    const index = modules.findIndex((module) => module.id === moduleId)
    if (index === -1) {
      if (manifest) modules.push(manifest)
    } else if (manifest) {
      modules[index] = manifest
    } else {
      modules.splice(index, 1)
    }
    const extensions = moduleSet.parse(modules)

    if (await lockFeatureForMutation(tx, organizationId, userId, feature, env.features) !== true) {
      throw new Error("feature_disabled")
    }
    const revision = expectedRevision + 1
    const values = { revision, extensions, updatedBy: memberId }
    if (previous) await tx.update(ModuleRegistryTable).set(values).where(eq(ModuleRegistryTable.organizationId, organizationId))
    else await tx.insert(ModuleRegistryTable).values({ organizationId, ...values })
    return { revision }
  })
}
