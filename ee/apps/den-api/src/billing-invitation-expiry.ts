import { listOrganizationsWithInvitationsExpiredBetween } from "./billing-users.js"
import { env } from "./env.js"
import { appLogger } from "./observability/logger.js"
import { captureException } from "./observability/runtime.js"
import { reconcileEnterpriseSeatsOnce, syncOrganizationBillingQuantities } from "./stripe-billing.js"

const BILLING_INVITATION_EXPIRY_INTERVAL_MS = 60 * 60 * 1000
const BILLING_INVITATION_EXPIRY_LOOKBACK_MS = 26 * 60 * 60 * 1000

const logger = appLogger.child({ component: "billing_invitation_expiry" })
let running: Promise<void> | null = null

export async function syncBillingForExpiredInvitationsOnce(now = new Date()) {
  if (!env.stripe.secretKey) {
    return { organizations: 0, failures: 0 }
  }
  const organizationIds = await listOrganizationsWithInvitationsExpiredBetween({
    since: new Date(now.getTime() - BILLING_INVITATION_EXPIRY_LOOKBACK_MS),
    until: now,
  })
  let failures = 0
  for (const organizationId of organizationIds) {
    try {
      await syncOrganizationBillingQuantities({ organizationId })
    } catch (error) {
      failures += 1
      logger.warn("failed to sync billing after invitations expired", { organization_id: organizationId, error })
    }
  }
  return { organizations: organizationIds.length, failures }
}

export function startBillingInvitationExpiryLoop(intervalMs = BILLING_INVITATION_EXPIRY_INTERVAL_MS) {
  if (!env.stripe.secretKey) {
    return async () => undefined
  }

  let nextEnterpriseCheck = 0
  const run = () => {
    if (running) {
      return
    }
    running = syncBillingForExpiredInvitationsOnce()
      .catch((error) => {
        logger.error("billing invitation expiry sync failed", { error })
        captureException(error, { component: "billing_invitation_expiry" })
      })
      .then(async () => {
        const now = Date.now()
        if (now < nextEnterpriseCheck) return
        await reconcileEnterpriseSeatsOnce()
        nextEnterpriseCheck = now + 24 * 60 * 60 * 1000
      })
      .catch((error) => {
        logger.error("enterprise seat reconciliation failed", { error })
        captureException(error, { component: "enterprise_seats" })
      })
      .finally(() => {
        running = null
      })
  }

  const timer = setInterval(run, intervalMs)
  timer.unref()
  run()
  return async () => {
    clearInterval(timer)
    await running
  }
}
