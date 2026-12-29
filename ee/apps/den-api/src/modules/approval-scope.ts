import { createHash } from "node:crypto"
import { and, desc, eq, isNull, or } from "@openwork-ee/den-db/drizzle"
import type { FeatureDatabase } from "@openwork-ee/den-db/organization-features"
import { FeatureChangeTable as changes, MemberTable, OrganizationExtensionsTable as registry } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { organizationFeatureEnabled } from "../features.js"

export function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex")
}

export async function moduleApprovalScope(database: FeatureDatabase, organizationId: string, memberId: string) {
  const org = normalizeDenTypeId("organization", organizationId)
  const member = normalizeDenTypeId("member", memberId)
  const [row] = await database.select({ userId: MemberTable.userId, revision: registry.revision })
    .from(MemberTable).innerJoin(registry, eq(registry.organizationId, MemberTable.organizationId))
    .where(and(eq(MemberTable.id, member), eq(MemberTable.organizationId, org), isNull(MemberTable.removedAt),
      eq(MemberTable.isSetupAgent, false))).limit(1)
  if (!row?.userId || await organizationFeatureEnabled(org, "openworkModules", { database, userId: row.userId }) !== true) return null
  const [latest] = await database.select({ id: changes.id }).from(changes).where(and(
    eq(changes.feature_key, "openworkModules"), or(eq(changes.scope, "everyone"),
      and(eq(changes.organization_id, org), or(eq(changes.scope, "organization"), eq(changes.member_id, member)))),
  )).orderBy(desc(changes.id)).limit(1)
  return { revision: row.revision, prefix: `module:${digest([org, member, row.revision, latest?.id]).slice(0, 16)}:` as const }
}
