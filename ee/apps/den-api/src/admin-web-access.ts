import { and, eq } from "@openwork-ee/den-db/drizzle"
import { OrganizationTable, OrgSubscriptionTable } from "@openwork-ee/den-db/schema"
import { readOrganizationMetadata } from "@openwork/types/den/managed-models-policy"
import { z } from "zod"
import { ORGANIZATION_AUDIT_ACTIONS } from "./audit-events.js"
import { logLegacyOrChanges, writeLegacyOrChangesInTx, type LegacyAuditRecord } from "./audit/domain/legacy.js"
import { complimentaryAccessEvent } from "./audit/domain/organization-settings.js"
import type { AuditChangeCapture } from "./audit/request-capture.js"
import { db } from "./db.js"
import { hasOpenWorkWebComplimentaryAccess, setOpenWorkWebComplimentaryAccess } from "./openwork-web-access.js"
import { readAdminOpenWorkWebAccess } from "./routes/admin/openwork-web-access-state.js"
import { isOngoingOpenWorkWebSubscriptionStatus, organizationHasOngoingOpenWorkWebSubscription } from "./stripe-billing.js"

export const webAccessInput = z.object({
  enabled: z.boolean(),
  reason: z.string().trim().min(3).max(500),
})

export async function setAdminWebAccess(
  organizationId: typeof OrganizationTable.$inferSelect.id,
  input: z.infer<typeof webAccessInput>,
  actorUserId: NonNullable<LegacyAuditRecord["actorUserId"]>,
  capture: AuditChangeCapture | null,
) {
  if (input.enabled && await organizationHasOngoingOpenWorkWebSubscription(organizationId)) {
    return "subscription_exists" as const
  }

  const result = await db.transaction(async (tx) => {
    const organizations = await tx
      .select({ id: OrganizationTable.id, metadata: OrganizationTable.metadata })
      .from(OrganizationTable)
      .where(eq(OrganizationTable.id, organizationId))
      .limit(1)
      .for("update")
    const organization = organizations[0]
    if (!organization) {
      return "not_found" as const
    }

    const webSubscriptions = await tx
      .select({
        status: OrgSubscriptionTable.status,
        stripe_price_id: OrgSubscriptionTable.stripe_price_id,
        payment_failed: OrgSubscriptionTable.payment_failed,
      })
      .from(OrgSubscriptionTable)
      .where(and(
        eq(OrgSubscriptionTable.organization_id, organizationId),
        eq(OrgSubscriptionTable.type, "web"),
      ))
      .limit(1)
      .for("update")
    const webSubscription = webSubscriptions[0] ?? null
    if (input.enabled && webSubscription && isOngoingOpenWorkWebSubscriptionStatus(webSubscription.status)) {
      return "subscription_exists" as const
    }

    const metadata = setOpenWorkWebComplimentaryAccess(organization.metadata, input.enabled)
    const previousAccess = hasOpenWorkWebComplimentaryAccess(readOrganizationMetadata(organization.metadata))

    await tx
      .update(OrganizationTable)
      .set({ metadata })
      .where(eq(OrganizationTable.id, organizationId))
    const audit = await writeLegacyOrChangesInTx(tx, capture, {
      organizationId,
      actorUserId,
      action: input.enabled
        ? ORGANIZATION_AUDIT_ACTIONS.openWorkWebComplimentaryAccessGranted
        : ORGANIZATION_AUDIT_ACTIONS.openWorkWebComplimentaryAccessRevoked,
      payload: {
        reason: input.reason,
        complimentaryAccess: input.enabled,
      },
    }, [complimentaryAccessEvent(organizationId, previousAccess, input.enabled, input.reason.trim().length > 0)])

    return { metadata, webSubscription, audit }
  })
  if (typeof result === "string") return result
  logLegacyOrChanges(capture, result.audit)
  return readAdminOpenWorkWebAccess(result.metadata, result.webSubscription)
}
