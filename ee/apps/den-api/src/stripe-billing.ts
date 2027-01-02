import { recordFreeAutoPurchase } from "./free-auto-purchases.js"
import { FREE_AUTO_CONVERSION_WINDOW_DAYS } from "@openwork-ee/den-db"
import Stripe from "stripe"
import { nextContractPlan, paymentState } from "./contract-grace.js"
import { alertEnterprisePaymentFailure } from "./enterprise-payment-alert.js"
import { contractInput, prepareContract, issueContract } from "./contract-checkout.js"
import { adoptionQuote, contractDigest, contractPlan } from "./enterprise-contract.js"
import { readOrganizationMetadata } from "@openwork/types/den/managed-models-policy"
import { freeInferenceOrganizationAllowed } from "@openwork/types/den/inference"
import { cache } from "./cache.js"
import { contractPortal } from "./contract-portal.js"
import { preparePlanCheckout } from "./stripe-plan-checkout.js"
import { CheckoutPendingError, currentCheckouts, withProductBilling, type BillingProduct, type ProductBilling } from "./product-billing.js"
import { expireCheckout, prepareProductCheckout } from "./stripe-product-checkout.js"
import { resolvePermissionsForMember } from "./permissions/resolve.js"
import { and, eq, isNotNull, isNull, sql } from "@openwork-ee/den-db/drizzle"
import { reconcileEnterpriseSeats } from "./enterprise-seats.js"
import { getOrganizationFeatures, organizationFeatureEnabled } from "./features.js"
import {
  MemberTable,
  OrgSubscriptionStatus,
  OrgSubscriptionType,
  OrgSubscriptionTable,
  OrganizationTable,
} from "@openwork-ee/den-db/schema"
import { createDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import type { PermissionDatabase } from "@openwork-ee/den-db/permissions"
import { ManagedModelsPolicyError } from "@openwork/types/den/managed-models-policy"
import { db } from "./db.js"
import { withDeadlockRetry } from "./utils/deadlock-retry.js"
import { env } from "./env.js"
import { hasActiveInferenceUpstream, memberHasOpenWorkInferenceAccess, readInferenceMetadata, repairMemberInferenceAccessIfNeeded, setInferenceEnabled } from "./inference.js"
import { canOfferChatModels, cloudPaidMember } from "./remote-sessions/cloud-paid.js"
import { chatCellCapabilities, type ChatCellCapabilities } from "./remote-sessions/chat-cell.js"
import { assertOrganizationManagedModelsAllowed, updateOrganizationMetadata } from "./organization-metadata.js"
import { appLogger } from "./observability/logger.js"
import { captureProductEvent } from "./product-analytics.js"
import { isOpenWorkWebAvailable } from "./openwork-web-availability.js"
import { hasOpenWorkWebComplimentaryAccess, resolveOpenWorkWebAccess } from "./openwork-web-access.js"
import { parseOrganizationPlan } from "./entitlements.js"
import {
  billingNotConfiguredMessage,
  ENTERPRISE_PLAN_UNIT_AMOUNT,
  PLAN_CURRENCY,
  PLAN_INTERVAL,
  planUnitAmount,
  quotePlan,
  TEAM_PLAN_UNIT_AMOUNT,
  type BillingNotConfiguredProduct,
  type BillingPlans,
  type BillingPlanSummary,
  type ChatCheckout,
  type ChatOffer,
  type BillingCheckoutReturnKind,
  type PlanChangeConfirmation,
  type PlanChangePreview,
  type PlanChangeResult,
  type PlanCheckoutTier,
  type SeatPlanQuote,
} from "@openwork/types/den/billing-plans"
import {
  PER_PERSON_PRICING_MODEL,
  PLAN_OPENWORK_PRODUCT,
  planPriceId,
  planTierForSubscription,
  reconcileOrganizationPlan,
  seatPlanPricing,
  type PlanPriceIds,
} from "./billing-plans.js"
import { applyCardSwitch, hasProtectedEnterprise, matchesCardPrice, PlanChangeError, quoteCardSwitch } from "./stripe-plan-change.js"
import { normalizeUserCount, OPENWORK_WEB_QUANTITY_DEFINITION, type OrganizationBillingQuantities } from "./billing-quantities.js"
import { billingUserCondition, getOrganizationBillingQuantities } from "./billing-users.js"
import { getOrganizationPlanState } from "./organization-plan-state.js"
import { serializeInvoicePage, type OrganizationInvoicePage } from "./billing-invoices.js"
import { personAddRefusal } from "./organization-plan.js"

type OrgId = typeof OrganizationTable.$inferSelect.id
type MemberId = typeof MemberTable.$inferSelect.id
type OrgSubscriptionStatusValue = (typeof OrgSubscriptionStatus)[number]
type OrgSubscriptionTypeValue = (typeof OrgSubscriptionType)[number]

const STRIPE_API_VERSION = "2026-04-22.dahlia"
const INFERENCE_SUBSCRIPTION_TYPE = "inference" as const
const SEAT_SUBSCRIPTION_TYPE = "seat" as const
const WEB_SUBSCRIPTION_TYPE = "web" as const
const ENTERPRISE_SUBSCRIPTION_TYPE = "enterprise" as const
export const OPENWORK_WEB_UNIT_AMOUNT = 5000
const MODELS_UNIT_AMOUNT = 1000
export const OPENWORK_WEB_CURRENCY = "usd" as const
export const OPENWORK_WEB_INTERVAL = "month" as const
const ACTIVE_STATUSES = new Set<OrgSubscriptionStatusValue>(["active", "trialing"])
const ONGOING_STATUSES = new Set<OrgSubscriptionStatusValue>(["active", "trialing", "incomplete", "past_due", "unpaid", "paused"])
const RECOVERABLE_STATUSES = new Set<OrgSubscriptionStatusValue>(["past_due", "incomplete"])
const INFERENCE_DISABLING_STATUSES = new Set<OrgSubscriptionStatusValue>(["canceled", "unpaid", "incomplete_expired", "paused", "expired"])
const logger = appLogger.child({ component: "stripe_billing" })

export type StripeCheckoutSubscriptionType = typeof INFERENCE_SUBSCRIPTION_TYPE | typeof SEAT_SUBSCRIPTION_TYPE | typeof WEB_SUBSCRIPTION_TYPE

let stripeClient: Stripe | null = null

function stripe() {
  if (!env.stripe.secretKey) {
    throw new Error("stripe_secret_key_missing")
  }
  if (!stripeClient) {
    stripeClient = new Stripe(env.stripe.secretKey, {
      apiVersion: STRIPE_API_VERSION as any,
    })
  }
  return stripeClient
}

function requireInferencePriceId() {
  if (!env.stripe.inferencePriceId) {
    throw new Error("stripe_inference_price_id_missing")
  }
  return env.stripe.inferencePriceId
}

function requireSeatPriceId() {
  if (!env.stripe.seatPriceId) {
    throw new Error("stripe_seat_price_id_missing")
  }
  return env.stripe.seatPriceId
}

function planPrices(): PlanPriceIds {
  return { team: env.stripe.seatPriceId, enterprise: env.stripe.enterprisePriceId }
}

function requirePlanPriceId(plan: PlanCheckoutTier) {
  const priceId = planPriceId(plan, planPrices())
  if (!priceId) {
    throw new Error(plan === "enterprise" ? "stripe_enterprise_price_id_missing" : "stripe_seat_price_id_missing")
  }
  return priceId
}

function requireOpenWorkWebPriceId() {
  const priceId = env.stripe.openworkWebPriceId
  if (!isOpenWorkWebAvailable() || !priceId) {
    throw new Error("stripe_openwork_web_not_available")
  }
  return priceId
}

function requirePriceIdForSubscriptionType(subscriptionType: StripeCheckoutSubscriptionType) {
  switch (subscriptionType) {
    case INFERENCE_SUBSCRIPTION_TYPE:
      return requireInferencePriceId()
    case SEAT_SUBSCRIPTION_TYPE:
      return requireSeatPriceId()
    case WEB_SUBSCRIPTION_TYPE:
      return requireOpenWorkWebPriceId()
  }
}

export class BillingNotConfiguredError extends Error {
  readonly product: BillingNotConfiguredProduct

  constructor(product: BillingNotConfiguredProduct) {
    super(billingNotConfiguredMessage(product))
    this.name = "BillingNotConfiguredError"
    this.product = product
  }
}

export function isBillingProductConfigured(product: BillingNotConfiguredProduct) {
  if (!env.stripe.secretKey) return false
  switch (product) {
    case "inference":
      return Boolean(env.stripe.inferencePriceId)
    case "seat":
    case "team":
      return Boolean(env.stripe.seatPriceId)
    case "enterprise":
      return Boolean(env.stripe.enterprisePriceId)
    case "web":
      return Boolean(env.stripe.openworkWebPriceId)
    case "portal":
    case "checkout":
      return true
  }
}

export function assertBillingProductConfigured(product: BillingNotConfiguredProduct) {
  if (!isBillingProductConfigured(product)) throw new BillingNotConfiguredError(product)
}

export function billingNotConfiguredProductForError(error: unknown, fallback: BillingNotConfiguredProduct): BillingNotConfiguredProduct | null {
  if (error instanceof BillingNotConfiguredError) return error.product
  if (!(error instanceof Error)) return null
  switch (error.message) {
    case "stripe_secret_key_missing":
      return fallback
    case "stripe_inference_price_id_missing":
      return "inference"
    case "stripe_seat_price_id_missing":
      return fallback === "team" ? "team" : "seat"
    case "stripe_enterprise_price_id_missing":
      return "enterprise"
    case "stripe_openwork_web_not_available":
    case "stripe_openwork_web_price_contract_invalid":
      return "web"
    default:
      return null
  }
}

function fromUnixSeconds(value: number | null | undefined) {
  return typeof value === "number" ? new Date(value * 1000) : null
}

function subscriptionStatus(value: string | null | undefined): OrgSubscriptionStatusValue {
  switch (value) {
    case "incomplete":
    case "incomplete_expired":
    case "trialing":
    case "active":
    case "past_due":
    case "canceled":
    case "unpaid":
    case "paused":
      return value
    default:
      return "expired"
  }
}

export function subscriptionPrecedence(status: string | null | undefined) {
  const normalized = subscriptionStatus(status)
  if (ACTIVE_STATUSES.has(normalized)) return 3
  if (ONGOING_STATUSES.has(normalized)) return 2
  return 1
}

export function shouldReplaceTrackedSubscription(input: {
  incomingStatus: string | null | undefined
  trackedStatus: string | null | undefined
}) {
  return subscriptionPrecedence(input.incomingStatus) > subscriptionPrecedence(input.trackedStatus)
}

function customerIdFromSubscription(subscription: Stripe.Subscription) {
  return typeof subscription.customer === "string" ? subscription.customer : subscription.customer.id
}

function firstSubscriptionItem(subscription: Stripe.Subscription) {
  return subscription.items.data[0] ?? null
}

function unixSecondsField(source: object | null, key: "current_period_start" | "current_period_end") {
  if (!source) return null
  const value: unknown = Reflect.get(source, key)
  return typeof value === "number" ? value : null
}

function subscriptionPeriod(subscription: Stripe.Subscription, item: Stripe.SubscriptionItem | null) {
  return {
    start: fromUnixSeconds(unixSecondsField(subscription, "current_period_start") ?? unixSecondsField(item, "current_period_start")),
    end: fromUnixSeconds(unixSecondsField(subscription, "current_period_end") ?? unixSecondsField(item, "current_period_end")),
  }
}

function parseSubscriptionType(value: string | null | undefined): OrgSubscriptionTypeValue | null {
  switch (value) {
    case INFERENCE_SUBSCRIPTION_TYPE:
      return INFERENCE_SUBSCRIPTION_TYPE
    case SEAT_SUBSCRIPTION_TYPE:
    case "seats":
      return SEAT_SUBSCRIPTION_TYPE
    case WEB_SUBSCRIPTION_TYPE:
    case "openwork_web":
      return WEB_SUBSCRIPTION_TYPE
    case ENTERPRISE_SUBSCRIPTION_TYPE:
    case "openwork_enterprise":
      return ENTERPRISE_SUBSCRIPTION_TYPE
    default:
      return null
  }
}

function getBillingMetadata(metadata: Stripe.Metadata | null | undefined) {
  const orgId = metadata?.org_id?.trim() ?? ""
  const orgMemberId = metadata?.created_by_org_member_id?.trim() ?? ""
  return {
    organizationId: orgId || null,
    orgMemberId: orgMemberId || null,
    subscriptionType: parseSubscriptionType(metadata?.subscription_type?.trim()),
  }
}

function getSubscriptionMetadata(subscription: Stripe.Subscription) {
  return getBillingMetadata(subscription.metadata)
}

function subscriptionTypeFromStripeSubscription(subscription: Stripe.Subscription, item: Stripe.SubscriptionItem | null) {
  const metadataType = getSubscriptionMetadata(subscription).subscriptionType
  if (metadataType) {
    return metadataType
  }

  const priceId = typeof item?.price?.id === "string" ? item.price.id : null
  if (priceId && (priceId === env.stripe.seatPriceId || priceId === env.stripe.enterprisePriceId)) {
    return SEAT_SUBSCRIPTION_TYPE
  }
  if (env.stripe.openworkWebPriceId && priceId === env.stripe.openworkWebPriceId) {
    return WEB_SUBSCRIPTION_TYPE
  }
  return INFERENCE_SUBSCRIPTION_TYPE
}

async function activeMemberCount(organizationId: OrgId) {
  const [row] = await db
    .select({ count: sql<number>`count(*)` })
    .from(MemberTable)
    .where(and(eq(MemberTable.organizationId, organizationId), billingUserCondition()))
  return Math.max(0, Number(row?.count ?? 0))
}

async function joinedMemberCount(organizationId: OrgId, database: SubscriptionReader = db) {
  const [row] = await database
    .select({ count: sql<number>`count(*)` })
    .from(MemberTable)
    .where(and(
      eq(MemberTable.organizationId, organizationId),
      isNotNull(MemberTable.joinedAt),
      billingUserCondition(),
    ))
  return normalizeUserCount(Number(row?.count ?? 0))
}

export async function getOrganizationPeopleCounts(organizationId: OrgId) {
  const [people, joined] = await Promise.all([activeMemberCount(organizationId), joinedMemberCount(organizationId)])
  return { people, joined: Math.min(joined, people), invited: Math.max(0, people - joined) }
}

async function organizationOpenWorkWebComplimentaryAccess(organizationId: OrgId) {
  const rows = await db
    .select({ metadata: OrganizationTable.metadata })
    .from(OrganizationTable)
    .where(eq(OrganizationTable.id, organizationId))
    .limit(1)
  return hasOpenWorkWebComplimentaryAccess(rows[0]?.metadata)
}

export function isEligibleOpenWorkWebSubscriptionStatus(status: string | null | undefined) {
  return status === "active" || status === "trialing"
}

export function isOngoingOpenWorkWebSubscriptionStatus(status: string | null | undefined) {
  return typeof status === "string" && ONGOING_STATUSES.has(subscriptionStatus(status)) && status !== "expired"
}

export function isRecoverableSubscriptionStatus(status: string | null | undefined) {
  return RECOVERABLE_STATUSES.has(subscriptionStatus(status))
}

export function isInferenceDisablingSubscriptionStatus(status: string | null | undefined) {
  return INFERENCE_DISABLING_STATUSES.has(subscriptionStatus(status))
}

export function openWorkWebPaymentStatus(status: string | null | undefined, paymentFailed = false) {
  if (paymentFailed) {
    return "payment_failed" as const
  }
  switch (status) {
    case "active":
      return "paid" as const
    case "trialing":
      return "trialing" as const
    case "past_due":
      return "past_due" as const
    case "unpaid":
      return "unpaid" as const
    case "incomplete":
      return "incomplete" as const
    case "paused":
      return "paused" as const
    default:
      return "inactive" as const
  }
}

export { isSeatBillingGateEnabled } from "./organization-plan.js"

type SubscriptionReader = typeof db | typeof db.$primary

async function findOrgSubscriptionByType(organizationId: OrgId, subscriptionType: OrgSubscriptionTypeValue, database: SubscriptionReader = db) {
  return database
    .select()
    .from(OrgSubscriptionTable)
    .where(and(
      eq(OrgSubscriptionTable.organization_id, organizationId),
      eq(OrgSubscriptionTable.type, subscriptionType),
    ))
    .limit(1)
    .then((rows) => rows[0] ?? null)
}

async function findInferenceSubscriptionByOrg(organizationId: OrgId, database: SubscriptionReader = db) {
  return findOrgSubscriptionByType(organizationId, INFERENCE_SUBSCRIPTION_TYPE, database)
}

async function findSeatSubscriptionByOrg(organizationId: OrgId, database: SubscriptionReader = db) {
  return findOrgSubscriptionByType(organizationId, SEAT_SUBSCRIPTION_TYPE, database)
}

async function findWebSubscriptionByOrg(organizationId: OrgId, database: SubscriptionReader = db) {
  return findOrgSubscriptionByType(organizationId, WEB_SUBSCRIPTION_TYPE, database)
}

async function findOrgSubscriptionByStripeId(stripeSubscriptionId: string, database: SubscriptionReader = db) {
  return database
    .select()
    .from(OrgSubscriptionTable)
    .where(eq(OrgSubscriptionTable.stripe_subscription_id, stripeSubscriptionId))
    .limit(1)
    .then((rows) => rows[0] ?? null)
}

export async function cancelOrganizationSubscriptions(input: { organizationId: OrgId }) {
  if (!env.stripe.secretKey) {
    return
  }

  const rows = await db
    .select({
      id: OrgSubscriptionTable.id,
      stripeSubscriptionId: OrgSubscriptionTable.stripe_subscription_id,
    })
    .from(OrgSubscriptionTable)
    .where(eq(OrgSubscriptionTable.organization_id, input.organizationId))

  for (const row of rows) {
    if (!row.stripeSubscriptionId) {
      continue
    }

    try {
      await stripe().subscriptions.cancel(row.stripeSubscriptionId)
    } catch (error) {
      logger.warn("failed to cancel Stripe subscription during organization deletion", {
        organization_id: input.organizationId,
        org_subscription_id: row.id,
        stripe_subscription_id: row.stripeSubscriptionId,
        error,
      })
    }
  }
}

async function findInferenceSubscriptionByStripeId(stripeSubscriptionId: string) {
  const row = await findOrgSubscriptionByStripeId(stripeSubscriptionId)
  return row?.type === INFERENCE_SUBSCRIPTION_TYPE ? row : null
}

async function findStripeCustomerIdByOrg(organizationId: string) {
  return db
    .select({ stripeCustomerId: OrgSubscriptionTable.stripe_customer_id })
    .from(OrgSubscriptionTable)
    .where(eq(OrgSubscriptionTable.organization_id, organizationId as OrgId))
    .limit(1)
    .then((rows) => rows[0]?.stripeCustomerId ?? null)
}

function stripeSearchLiteral(value: string) {
  return value.replace(/\\/g, "\\\\").replace(/'/g, "\\'")
}

async function findStripeCustomerIdByOrgMetadata(organizationId: string) {
  try {
    const customers = await stripe().customers.search({
      query: `metadata['org_id']:'${stripeSearchLiteral(organizationId)}'`,
      limit: 1,
    })
    return customers.data[0]?.id ?? null
  } catch (error) {
    logger.warn("failed to search Stripe customers by org metadata", { organization_id: organizationId, error })
    return null
  }
}

async function stripeCustomerBelongsToOrganization(customerId: string, organizationId: string) {
  try {
    const customer = await stripe().customers.retrieve(customerId)
    return !customer.deleted && customer.metadata.org_id?.trim() === organizationId
  } catch (error) {
    logger.warn("failed to verify Stripe customer organization metadata", {
      organization_id: organizationId,
      stripe_customer_id: customerId,
      error,
    })
    return false
  }
}

export async function organizationHasActiveInferenceSubscription(organizationId: OrgId) {
  const row = await findInferenceSubscriptionByOrg(organizationId)
  return Boolean(row && ACTIVE_STATUSES.has(row.status))
}

export async function organizationHasOngoingInferenceSubscription(organizationId: OrgId) {
  const row = await findInferenceSubscriptionByOrg(organizationId)
  return Boolean(row && ONGOING_STATUSES.has(row.status))
}

export async function organizationHasActiveSeatSubscription(organizationId: OrgId) {
  const row = await findSeatSubscriptionByOrg(organizationId)
  return Boolean(row && ACTIVE_STATUSES.has(row.status))
}

async function syncOrganizationPlanFromSubscriptions(organizationId: OrgId, seatSubscription?: Stripe.Subscription) {
  const seatRow = await findSeatSubscriptionByOrg(organizationId, db.$primary)
  const seatTier = planTierForSubscription({
    priceId: seatRow?.stripe_price_id ?? null,
    prices: planPrices(),
    metadata: seatSubscription?.metadata,
  })
  await updateOrganizationMetadata(organizationId, (current) => {
    if (contractPlan(current.plan)) return current
    const next = reconcileOrganizationPlan({
      current: parseOrganizationPlan(current),
      status: seatRow?.status ?? "canceled",
      tier: seatTier,
      legacyWithoutCharge: Boolean(seatRow && seatRow.quantity < 1),
    })
    if (!next) return current
    return { ...current, plan: next }
  })
}

function isPlanSubscriptionType(type: OrgSubscriptionTypeValue) {
  return type === SEAT_SUBSCRIPTION_TYPE
}

function isEligibleOpenWorkWebSubscriptionRow(row: Awaited<ReturnType<typeof findWebSubscriptionByOrg>>) {
  return Boolean(
    row
    && isEligibleOpenWorkWebSubscriptionStatus(row.status)
    && env.stripe.openworkWebPriceId
    && row.stripe_price_id === env.stripe.openworkWebPriceId
    && row.payment_failed !== true,
  )
}

function isOngoingConfiguredOpenWorkWebSubscriptionRow(row: Awaited<ReturnType<typeof findWebSubscriptionByOrg>>) {
  return Boolean(
    row
    && isOngoingOpenWorkWebSubscriptionStatus(row.status)
    && env.stripe.openworkWebPriceId
    && row.stripe_price_id === env.stripe.openworkWebPriceId,
  )
}

export async function organizationHasEligibleOpenWorkWebSubscription(organizationId: OrgId) {
  return isEligibleOpenWorkWebSubscriptionRow(await findWebSubscriptionByOrg(organizationId))
}

export async function organizationHasOngoingOpenWorkWebSubscription(organizationId: OrgId) {
  let row = await findWebSubscriptionByOrg(organizationId)
  if (row?.stripe_subscription_id) {
    row = await refreshOrgSubscriptionFromStripe(row.stripe_subscription_id)
  }
  return Boolean(row && isOngoingOpenWorkWebSubscriptionStatus(row.status))
}

export async function getOrganizationSeatAddEligibility(organizationId: OrgId) {
  const [plan, { seats }, hasActiveSeatSubscription] = await Promise.all([
    getOrganizationPlanState(organizationId),
    getOrganizationBillingQuantities(organizationId),
    organizationHasActiveSeatSubscription(organizationId),
  ])
  if (!plan) throw new Error("organization_not_found")
  const refusal = personAddRefusal(plan)
  return {
    allowed: refusal === null,
    reason: refusal,
    plan,
    currentCount: plan.users,
    freeSeatCount: seats.free,
    billableSeatCount: seats.chargeable,
    hasActiveSeatSubscription,
  }
}

async function latestInvoice(subscription: Stripe.Subscription) {
  const id = stripeResourceId(subscription.latest_invoice)
  if (!id) return null
  const invoice = await stripe().invoices.retrieve(id)
  return invoice.id === id && stripeResourceId(invoice.parent?.subscription_details?.subscription) === subscription.id
    && (!invoice.customer || stripeResourceId(invoice.customer) === customerIdFromSubscription(subscription)) ? invoice : null
}

async function accessStatus(subscription: Stripe.Subscription, type: OrgSubscriptionTypeValue) {
  const status = subscriptionStatus(subscription.status)
  if (type !== INFERENCE_SUBSCRIPTION_TYPE || status !== "active") return status
  const invoice = await latestInvoice(subscription)
  if (invoice?.billing_reason && invoice.billing_reason !== "subscription_create") return status
  return invoice?.status === "paid" ? status : "incomplete"
}

export async function upsertOrgSubscriptionFromStripe(subscription: Stripe.Subscription, eventId?: string | null) {
  const item = firstSubscriptionItem(subscription)
  const metadata = getSubscriptionMetadata(subscription)
  if (!metadata.organizationId) {
    return null
  }

  const organizationId = metadata.organizationId as OrgId
  const subscriptionType = subscriptionTypeFromStripeSubscription(subscription, item)
  const status = await accessStatus(subscription, subscriptionType)
  const written = await withDeadlockRetry(() => writeOrgSubscriptionFromStripe({ subscription, item, organizationId, status, subscriptionType, eventId }))
  if (written.ignored) {
    return written.existingSubscription
  }
  const { existingSubscription } = written
  const sameSubscription = existingSubscription?.stripe_subscription_id === subscription.id
  const wasActive = Boolean(sameSubscription && existingSubscription && ACTIVE_STATUSES.has(existingSubscription.status))
  if (ACTIVE_STATUSES.has(status) && !wasActive) {
    captureProductEvent({
      event: "den_subscription_started",
      organizationId,
      actor: { memberId: metadata.orgMemberId },
      properties: { type: subscriptionType },
      dedupe: { key: subscription.id, at: fromUnixSeconds(subscription.start_date) ?? new Date() },
    })
  }
  if (status === "canceled" && sameSubscription && existingSubscription?.status !== "canceled") {
    captureProductEvent({
      event: "den_subscription_ended",
      organizationId,
      actor: { memberId: metadata.orgMemberId },
      properties: { type: subscriptionType, reason: subscription.cancellation_details?.reason ?? "unknown" },
      dedupe: { key: subscription.id, at: fromUnixSeconds(subscription.ended_at ?? subscription.canceled_at) ?? new Date() },
    })
  }

  if (subscriptionType === INFERENCE_SUBSCRIPTION_TYPE) {
    if (INFERENCE_DISABLING_STATUSES.has(status)) {
      await setInferenceEnabled({ organizationId, enabled: false })
    } else if (ACTIVE_STATUSES.has(status) && !wasActive) {
      await activatePurchasedInference(organizationId)
    }
  }
  if (isPlanSubscriptionType(subscriptionType)) {
    await syncOrganizationPlanFromSubscriptions(organizationId, subscriptionType === SEAT_SUBSCRIPTION_TYPE ? subscription : undefined)
  }

  if (subscriptionType === ENTERPRISE_SUBSCRIPTION_TYPE) {
    await syncContractAccess(organizationId)
    if (status === "active") await trySyncEnterpriseSeats(organizationId)
  }
  return findOrgSubscriptionByStripeId(subscription.id, db.$primary)
}

async function writeOrgSubscriptionFromStripe(input: {
  subscription: Stripe.Subscription
  item: ReturnType<typeof firstSubscriptionItem>
  organizationId: OrgId
  status: ReturnType<typeof subscriptionStatus>
  subscriptionType: ReturnType<typeof subscriptionTypeFromStripeSubscription>
  eventId?: string | null
}) {
  const { subscription, item, organizationId, status, subscriptionType, eventId } = input
  const metadata = getSubscriptionMetadata(subscription)
  const existingSubscription = await findOrgSubscriptionByType(organizationId, subscriptionType, db.$primary)
  const sameSubscription = existingSubscription?.stripe_subscription_id === subscription.id

  if (existingSubscription && !sameSubscription) {
    const trackedStatus = await currentStripeSubscriptionStatus(existingSubscription.stripe_subscription_id)
      ?? existingSubscription.status
    if (!shouldReplaceTrackedSubscription({ incomingStatus: status, trackedStatus })) {
      logger.warn("ignoring Stripe subscription that does not outrank the organization's tracked subscription", {
        organization_id: organizationId,
        subscription_type: subscriptionType,
        tracked_stripe_subscription_id: existingSubscription.stripe_subscription_id,
        tracked_status: trackedStatus,
        incoming_stripe_subscription_id: subscription.id,
        incoming_status: status,
        event_id: eventId ?? null,
      })
      return { ignored: true as const, existingSubscription }
    }
    logger.info("replacing the organization's tracked Stripe subscription", {
      organization_id: organizationId,
      subscription_type: subscriptionType,
      previous_stripe_subscription_id: existingSubscription.stripe_subscription_id,
      previous_status: trackedStatus,
      stripe_subscription_id: subscription.id,
      status,
      event_id: eventId ?? null,
    })
  }

  const existingWebSubscription = subscriptionType === WEB_SUBSCRIPTION_TYPE ? existingSubscription : null
  const sameWebSubscription = subscriptionType === WEB_SUBSCRIPTION_TYPE && sameSubscription
  const paymentFailed = subscriptionType === WEB_SUBSCRIPTION_TYPE
    ? sameWebSubscription
      ? existingWebSubscription?.payment_failed ?? status === "active"
      : status === "active"
    : false
  const quantity = item?.quantity ?? 0
  const priceId = typeof item?.price?.id === "string" ? item.price.id : null
  const period = subscriptionPeriod(subscription, item)
  const now = new Date()
  const values = {
    id: createDenTypeId("orgSubscription"),
    organization_id: organizationId,
    created_by_org_membership_id: metadata.orgMemberId as MemberId | null,
    type: subscriptionType,
    status,
    stripe_customer_id: customerIdFromSubscription(subscription),
    stripe_subscription_id: subscription.id,
    stripe_price_id: priceId,
    stripe_subscription_item_id: item?.id ?? null,
    quantity,
    current_period_start: period.start,
    current_period_end: period.end,
    cancel_at_period_end: subscription.cancel_at_period_end,
    payment_failed: paymentFailed,
    canceled_at: fromUnixSeconds(subscription.canceled_at),
    ended_at: fromUnixSeconds(subscription.ended_at),
    last_event_id: eventId ?? null,
    created_at: now,
    updated_at: now,
  }

  await db.insert(OrgSubscriptionTable).values(values).onDuplicateKeyUpdate({
    set: {
      created_by_org_membership_id: values.created_by_org_membership_id,
      status: values.status,
      stripe_customer_id: values.stripe_customer_id,
      stripe_subscription_id: values.stripe_subscription_id,
      stripe_price_id: values.stripe_price_id,
      stripe_subscription_item_id: values.stripe_subscription_item_id,
      quantity: values.quantity,
      ...(subscriptionType === ENTERPRISE_SUBSCRIPTION_TYPE && !sameSubscription ? { minimum_quantity: 0 } : {}),
      current_period_start: values.current_period_start,
      current_period_end: values.current_period_end,
      cancel_at_period_end: values.cancel_at_period_end,
      ...(subscriptionType !== WEB_SUBSCRIPTION_TYPE || !sameWebSubscription
        ? { payment_failed: values.payment_failed }
        : {}),
      canceled_at: values.canceled_at,
      ended_at: values.ended_at,
      last_event_id: values.last_event_id,
      updated_at: now,
    },
  })

  return { ignored: false as const, existingSubscription }
}

async function currentStripeSubscriptionStatus(stripeSubscriptionId: string) {
  try {
    const subscription = await stripe().subscriptions.retrieve(stripeSubscriptionId)
    return subscriptionStatus(subscription.status)
  } catch (error) {
    logger.warn("failed to retrieve the tracked Stripe subscription; falling back to the stored status", {
      stripe_subscription_id: stripeSubscriptionId,
      error,
    })
    return null
  }
}

export async function upsertInferenceSubscriptionFromStripe(subscription: Stripe.Subscription, eventId?: string | null) {
  return upsertOrgSubscriptionFromStripe(subscription, eventId)
}

export async function refreshOrgSubscriptionFromStripe(stripeSubscriptionId: string) {
  if (!env.stripe.secretKey) {
    return findOrgSubscriptionByStripeId(stripeSubscriptionId)
  }

  const existing = await findOrgSubscriptionByStripeId(stripeSubscriptionId, db.$primary)
  const subscription = await stripe().subscriptions.retrieve(stripeSubscriptionId)
  const item = firstSubscriptionItem(subscription)
  const status = await accessStatus(subscription, existing?.type ?? subscriptionTypeFromStripeSubscription(subscription, item))
  const quantity = item?.quantity ?? 0
  const priceId = typeof item?.price?.id === "string" ? item.price.id : null
  const paymentFailed = existing?.type === WEB_SUBSCRIPTION_TYPE
    ? existing.payment_failed
    : false
  const period = subscriptionPeriod(subscription, item)

  await db
    .update(OrgSubscriptionTable)
    .set({
      status,
      stripe_customer_id: customerIdFromSubscription(subscription),
      stripe_price_id: priceId,
      stripe_subscription_item_id: item?.id ?? null,
      quantity,
      current_period_start: period.start,
      current_period_end: period.end,
      cancel_at_period_end: subscription.cancel_at_period_end,
      ...(existing?.type !== WEB_SUBSCRIPTION_TYPE ? { payment_failed: paymentFailed } : {}),
      canceled_at: fromUnixSeconds(subscription.canceled_at),
      ended_at: fromUnixSeconds(subscription.ended_at),
      updated_at: new Date(),
    })
    .where(eq(OrgSubscriptionTable.stripe_subscription_id, subscription.id))

  const row = await findOrgSubscriptionByStripeId(subscription.id, db.$primary)
  if (row && isPlanSubscriptionType(row.type)) {
    await syncOrganizationPlanFromSubscriptions(row.organization_id)
  }
  return row
}

export async function findOrCreateStripeCustomer(input: {
  email: string
  name: string
  organizationId?: string | null
  metadata?: Stripe.MetadataParam
  existingCustomerId?: string | null
}) {
  const existingCustomerId = input.existingCustomerId?.trim()
  if (existingCustomerId) {
    const organizationId = input.organizationId?.trim()
    if (!organizationId || await stripeCustomerBelongsToOrganization(existingCustomerId, organizationId)) {
      return existingCustomerId
    }
  }

  const organizationId = input.organizationId?.trim()
  if (organizationId) {
    const dbCustomerId = await findStripeCustomerIdByOrg(organizationId)
    if (dbCustomerId && await stripeCustomerBelongsToOrganization(dbCustomerId, organizationId)) {
      return dbCustomerId
    }

    const stripeCustomerId = await findStripeCustomerIdByOrgMetadata(organizationId)
    if (stripeCustomerId && await stripeCustomerBelongsToOrganization(stripeCustomerId, organizationId)) {
      return stripeCustomerId
    }

    const email = input.email.trim()
    if (!email) {
      throw new Error("stripe_customer_email_missing")
    }

    const customer = await stripe().customers.create({
      email,
      name: input.name,
      metadata: {
        ...input.metadata,
        org_id: organizationId,
      },
    }, {
      idempotencyKey: `openwork-org-customer:${organizationId}`,
    })
    return customer.id
  }

  const email = input.email.trim()
  if (!email) {
    throw new Error("stripe_customer_email_missing")
  }

  const existing = await stripe().customers.list({ email, limit: 1 })
  if (existing.data[0]) {
    return existing.data[0].id
  }

  const customer = await stripe().customers.create({
    email,
    name: input.name,
    metadata: input.metadata,
  })
  return customer.id
}

async function validateProductPrice(product: BillingProduct, priceId: string) {
  const price = await stripe().prices.retrieve(priceId)
  if (
    !price.active
    || price.type !== "recurring"
    || price.billing_scheme !== "per_unit"
    || price.transform_quantity !== null
    || price.id !== priceId
    || price.unit_amount !== (product === "web" ? OPENWORK_WEB_UNIT_AMOUNT : MODELS_UNIT_AMOUNT)
    || price.currency.toLowerCase() !== OPENWORK_WEB_CURRENCY
    || price.recurring?.interval !== OPENWORK_WEB_INTERVAL
    || price.recurring.interval_count !== 1
    || price.recurring.usage_type !== "licensed"
  ) {
    throw new BillingNotConfiguredError(product)
  }
}

function chatProductUnitAmount(row: BillingSubscriptionRow) {
  if (!ACTIVE_STATUSES.has(row.status) || row.payment_failed || !row.stripe_price_id) return null
  if (row.type === "web" && isEligibleOpenWorkWebSubscriptionRow(row)) return OPENWORK_WEB_UNIT_AMOUNT
  if (row.type === "inference" && row.stripe_price_id === env.stripe.inferencePriceId) return MODELS_UNIT_AMOUNT
  return null
}

function existingChatTotal(row: BillingSubscriptionRow | null, quantity: number) {
  if (!row || !ONGOING_STATUSES.has(row.status)) return 0
  const amount = chatProductUnitAmount(row)
  return amount !== null && row.quantity === quantity && quantity > 0 ? amount * quantity : null
}

export async function chatInvitationCost(organizationId: OrgId, tx?: PermissionDatabase) {
  const query = (tx ?? db.$primary).select().from(OrgSubscriptionTable)
    .where(eq(OrgSubscriptionTable.organization_id, organizationId))
  const subscriptions = await (tx ? query.for("share") : query)
  let increase = 0
  for (const row of subscriptions) {
    if (!ONGOING_STATUSES.has(row.status)) continue
    if (!ACTIVE_STATUSES.has(row.status) || row.payment_failed || row.type === "enterprise") return null
    const unitAmount = chatProductUnitAmount(row)
    if (unitAmount !== null) increase += unitAmount
    else if (row.type === "seat" && row.stripe_price_id && (row.stripe_price_id === env.stripe.seatPriceId ||
      row.stripe_price_id === env.stripe.enterprisePriceId)) increase += seatPlanPricing(row.stripe_price_id, planPrices()).unitAmount
    else return null
  }
  return increase
}

async function chatBuyerCapabilities(organizationId: OrgId, memberId: MemberId) {
  const [member] = await db.$primary.select({ userId: MemberTable.userId }).from(MemberTable)
    .where(and(eq(MemberTable.organizationId, organizationId), eq(MemberTable.id, memberId), eq(MemberTable.openworkWeb, true),
      isNull(MemberTable.removedAt), isNotNull(MemberTable.joinedAt), eq(MemberTable.isSetupAgent, false))).limit(1)
  if (!member?.userId) return null
  const features = await getOrganizationFeatures(organizationId, { database: db.$primary, userId: member.userId })
  if (!features.cloudChats) return null
  const cell = await chatCellCapabilities({ organizationId, userId: member.userId })
  return cell && { ...cell, fileContinuation: cell.fileContinuation && features.computers }
}

export async function chatBillingOffers(organizationId: OrgId, memberId: MemberId, cell: ChatCellCapabilities): Promise<ChatOffer[]> {
  if (!env.gatewayOrigin || !isOpenWorkWebAvailable()) return []
  const [quantities, web, models, [org]] = await Promise.all([
    getOrganizationBillingQuantities(organizationId),
    findWebSubscriptionByOrg(organizationId, db.$primary),
    findInferenceSubscriptionByOrg(organizationId, db.$primary),
    db.$primary.select({ metadata: OrganizationTable.metadata }).from(OrganizationTable).where(eq(OrganizationTable.id, organizationId)),
  ])
  if (!org) return []
  const offers: ChatOffer[] = []
  const terms = { currency: "usd", interval: "month" } as const
  const modelsTotal = existingChatTotal(models, quantities.models.quantity)
  const webTotal = existingChatTotal(web, quantities.web.quantity)
  if (cell.fileContinuation && modelsTotal !== null && isBillingProductConfigured("web") && quantities.web.quantity > 0
    && !hasOpenWorkWebComplimentaryAccess(org.metadata) && (!web || !ONGOING_STATUSES.has(web.status))) {
    offers.push({ product: "web", ...terms, quantity: quantities.web.quantity, unitAmount: OPENWORK_WEB_UNIT_AMOUNT,
      otherMonthlyTotal: modelsTotal })
  }
  if (cell.refreshModels && webTotal !== null && isBillingProductConfigured("inference") && (!models || !ONGOING_STATUSES.has(models.status))
    && await canOfferChatModels({ organizationId, memberId }).catch(() => false)) {
    offers.push({ product: "inference", ...terms, quantity: quantities.models.quantity, unitAmount: MODELS_UNIT_AMOUNT,
      otherMonthlyTotal: webTotal })
  }
  return offers
}

async function assertProductAvailable(customer: string, organizationId: OrgId, product: BillingProduct) {
  if (product === "inference") await assertOrganizationManagedModelsAllowed(organizationId)
  const refuse = () => { throw new Error(product === "web" ? "stripe_openwork_web_subscription_exists" : "stripe_inference_subscription_exists") }
  const tracked = await findOrgSubscriptionByType(organizationId, product, db.$primary)
  if (tracked && tracked.stripe_customer_id !== customer && ONGOING_STATUSES.has(tracked.status)) refuse()
  for await (const sub of stripe().subscriptions.list({ customer, status: "all", limit: 100 })) {
    if (subscriptionTypeFromStripeSubscription(sub, firstSubscriptionItem(sub)) !== product
      || !ONGOING_STATUSES.has(subscriptionStatus(sub.status))) continue
    if (getSubscriptionMetadata(sub).organizationId !== organizationId) throw new CheckoutPendingError()
    if (product === "inference" && INFERENCE_DISABLING_STATUSES.has(subscriptionStatus(sub.status))) {
      await stripe().subscriptions.cancel(sub.id, {
        prorate: false, invoice_now: false,
        cancellation_details: { comment: "Superseded by a new OpenWork Models checkout after collection stopped." },
      })
      continue
    }
    await upsertOrgSubscriptionFromStripe(sub)
    refuse()
  }
}

export async function createOrgSubscriptionCheckoutSession(input: {
  subscriptionType: StripeCheckoutSubscriptionType
  organizationId: OrgId
  orgMemberId: MemberId
  email: string
  name: string
  successUrl: string
  cancelUrl: string
  chatCheckout?: ChatCheckout
}) {
  if (input.subscriptionType === INFERENCE_SUBSCRIPTION_TYPE) {
    await assertOrganizationManagedModelsAllowed(input.organizationId)
  }
  const priceId = requirePriceIdForSubscriptionType(input.subscriptionType)
  const openworkProduct = input.subscriptionType === SEAT_SUBSCRIPTION_TYPE
    ? "openwork_seats"
    : input.subscriptionType === WEB_SUBSCRIPTION_TYPE
      ? "openwork_web"
      : "openwork_models"
  const metadata = {
    org_id: input.organizationId,
    created_by_org_member_id: input.orgMemberId,
    openwork_product: openworkProduct,
    subscription_type: input.subscriptionType,
    ...(input.chatCheckout && { chat_return: input.chatCheckout.reference }),
  }
  const product = input.subscriptionType
  if (product !== SEAT_SUBSCRIPTION_TYPE) {
    return withProductBilling(input.organizationId, product, async billing => {
      await validateProductPrice(product, priceId)
      const quantities = await getOrganizationBillingQuantities(input.organizationId)
      const quantity = product === "web" ? quantities.web.quantity : quantities.models.quantity
      if (quantity < 1) throw new CheckoutPendingError()
      const customer = await findOrCreateStripeCustomer({
        organizationId: input.organizationId, email: input.email, name: input.name,
        existingCustomerId: billing.current.customerId,
        metadata: { org_id: input.organizationId, created_by_org_member_id: input.orgMemberId, openwork_product: openworkProduct },
      })
      const checkQuote = async () => {
        const permissions = await resolvePermissionsForMember({ organizationId: input.organizationId, memberId: input.orgMemberId })
        if (!permissions.has("billing.manage") || (input.chatCheckout && (!permissions.has("billing.view")
          || (product === "inference" && !permissions.has("inference.view"))))) throw new CheckoutPendingError()
        if (product === "web" && await organizationOpenWorkWebComplimentaryAccess(input.organizationId)) throw new CheckoutPendingError()
        if (input.chatCheckout) {
          const cell = await chatBuyerCapabilities(input.organizationId, input.orgMemberId)
          if (!cell) throw new CheckoutPendingError()
          const offer = (await chatBillingOffers(input.organizationId, input.orgMemberId, cell)).find(entry => entry.product === product)
          if (!offer || offer.unitAmount !== input.chatCheckout.unitAmount || offer.otherMonthlyTotal !== input.chatCheckout.otherMonthlyTotal
            || offer.quantity !== input.chatCheckout.quantity || offer.quantity !== quantity) throw new CheckoutPendingError()
        } else {
          const counts = await getOrganizationBillingQuantities(input.organizationId)
          if ((product === "web" ? counts.web.quantity : counts.models.quantity) !== quantity) throw new CheckoutPendingError()
        }
      }
      const session = await prepareProductCheckout(stripe(), billing, { ...input, customer, product, quantity, priceId, metadata }, async () => {
        await assertProductAvailable(customer, input.organizationId, product)
        await checkQuote()
      })
      try {
        await checkQuote()
      } catch (error) {
        await expireCheckout(stripe(), session)
        await billing.save({ expiresAt: null })
        throw error
      }
      return session
    })
  }

  const customer = await findOrCreateStripeCustomer({
    organizationId: input.organizationId,
    email: input.email,
    name: input.name,
    metadata: {
      org_id: input.organizationId,
      created_by_org_member_id: input.orgMemberId,
      openwork_product: openworkProduct,
    },
  })

  return stripe().checkout.sessions.create({
    mode: "setup",
    customer,
    currency: "usd",
    success_url: input.successUrl,
    cancel_url: input.cancelUrl,
    client_reference_id: input.organizationId,
    metadata,
    setup_intent_data: { metadata },
  })
}

function planSubscriptionMetadata(input: { organizationId: OrgId; orgMemberId: MemberId; plan: PlanCheckoutTier }) {
  return {
    org_id: input.organizationId,
    created_by_org_member_id: input.orgMemberId,
    openwork_product: PLAN_OPENWORK_PRODUCT,
    subscription_type: SEAT_SUBSCRIPTION_TYPE,
    plan_tier: input.plan,
    pricing_model: PER_PERSON_PRICING_MODEL,
  }
}

export type PlanCheckoutResult = { kind: "checkout"; url: string }

export class PlanSubscriptionExistsError extends Error {
  readonly reason: "same_plan" | "payment_pending" | "checkout_pending"

  constructor(reason: PlanSubscriptionExistsError["reason"]) {
    super("stripe_plan_subscription_exists")
    this.name = "PlanSubscriptionExistsError"
    this.reason = reason
  }
}

export async function createEnterpriseContract(organizationId: OrgId, terms: ReturnType<typeof contractInput.parse>) {
  if (env.features.deployment !== "cloud" || !env.stripe.secretKey) return null
  const existing = await stripe().customers.search({ query: `metadata['org_id']:'${stripeSearchLiteral(organizationId)}'`, limit: 2 })
  if (existing.has_more || existing.data.length !== 1 || existing.data[0]?.id !== terms.customerId) return null
  const joined = await joinedMemberCount(organizationId, db.$primary)
  const preview = await prepareContract(stripe(), { organizationId, terms, joined,
    excludedPrices: [...Object.values(planPrices()), env.stripe.inferencePriceId, env.stripe.openworkWebPriceId] })
  if (!preview || (terms.confirm && preview.confirmation !== terms.confirm)) return null
  const allowed = await db.transaction(async (tx) => {
    const [org] = await tx.select({ metadata: OrganizationTable.metadata }).from(OrganizationTable)
      .where(eq(OrganizationTable.id, organizationId)).limit(1).for("update")
    const metadata = readOrganizationMetadata(org?.metadata)
    const plan = parseOrganizationPlan(metadata)
    if (!org || plan.tier !== "enterprise" || plan.source !== "manual" || metadata.sandboxPlanEndsAt || metadata.deletionInProgress) return false
    const subscriptions = await tx.select().from(OrgSubscriptionTable).where(eq(OrgSubscriptionTable.organization_id, organizationId)).for("update")
    if (subscriptions.some((s) => ONGOING_STATUSES.has(s.status) && (s.type === "enterprise" || s.type === "seat" || s.stripe_customer_id !== terms.customerId))) return false
    const now = Date.now()
    if (typeof metadata.contractReservedUntil === "number" && metadata.contractReservedUntil > now) return false
    if (terms.confirm) {
      await tx.update(OrganizationTable).set({ metadata: { ...metadata, contractReservedUntil: now + 25 * 3600_000 } }).where(eq(OrganizationTable.id, organizationId))
    }
    return true
  })
  if (!allowed) return null
  if (!terms.confirm) return { ...preview, issued: false }
  const result = await issueContract(stripe(), preview, env.webUrl)
  return { ...preview, issued: true, ...result }
}

export async function adoptEnterpriseContract(organizationId: OrgId, input: { subscriptionId: string; confirm?: string }) {
  const row = await findOrgSubscriptionByType(organizationId, ENTERPRISE_SUBSCRIPTION_TYPE, db.$primary)
  if (env.features.deployment !== "cloud" || !env.stripe.secretKey || !row?.stripe_subscription_item_id || !row.stripe_price_id
    || row.stripe_subscription_id !== input.subscriptionId || row.status !== "active" || row.payment_failed) return null
  const quote = await adoptionQuote(stripe(), {
    organizationId, subscriptionId: input.subscriptionId, customerId: row.stripe_customer_id, itemId: row.stripe_subscription_item_id,
    priceId: row.stripe_price_id, selfServePrices: Object.values(planPrices()),
  })
  if (!quote || quote.quantity !== row.quantity) return null
  const result = await db.transaction(async (tx) => {
    const [org] = await tx.select({ metadata: OrganizationTable.metadata }).from(OrganizationTable)
      .where(eq(OrganizationTable.id, organizationId)).limit(1).for("update")
    const subscriptions = await tx.select().from(OrgSubscriptionTable).where(eq(OrgSubscriptionTable.organization_id, organizationId)).for("update")
    const metadata = readOrganizationMetadata(org?.metadata)
    const plan = parseOrganizationPlan(metadata)
    const current = subscriptions.find((subscription) => subscription.id === row.id)
    if (!org || !current || current.updated_at.getTime() !== row.updated_at.getTime() || current.stripe_subscription_id !== input.subscriptionId
      || plan.tier !== "enterprise" || plan.source !== "manual" || metadata.sandboxPlanEndsAt || metadata.deletionInProgress
      || subscriptions.some((s) => s.type === "seat" && ONGOING_STATUSES.has(s.status))) return null
    const confirmation = contractDigest([organizationId, input.subscriptionId, row.updated_at, metadata.plan, quote])
    if (input.confirm === undefined) return { quote, confirmation, applied: false }
    if (input.confirm !== confirmation) return null
    const next = { ...readOrganizationMetadata(metadata.plan), source: "stripe", contractRef: contractDigest(input.subscriptionId), endsAt: quote.end }
    await tx.update(OrganizationTable).set({ metadata: { ...metadata, plan: next } }).where(eq(OrganizationTable.id, organizationId))
    await tx.update(OrgSubscriptionTable).set({ minimum_quantity: quote.minimum }).where(eq(OrgSubscriptionTable.id, row.id))
    return { quote, confirmation, applied: true }
  })
  if (result?.applied) await cache.inventory.bump([organizationId])
  return result
}

async function assertCardPlanAllowed(organizationId: OrgId) {
  const [enterprise, [organization]] = await Promise.all([
    findOrgSubscriptionByType(organizationId, ENTERPRISE_SUBSCRIPTION_TYPE, db.$primary),
    db.$primary.select({ metadata: OrganizationTable.metadata }).from(OrganizationTable).where(eq(OrganizationTable.id, organizationId)).limit(1),
  ])
  const ongoing = Boolean(enterprise && ONGOING_STATUSES.has(enterprise.status)) || contractPlan(readOrganizationMetadata(organization?.metadata).plan)
  if (hasProtectedEnterprise(parseOrganizationPlan(organization?.metadata), ongoing)) throw new PlanChangeError("protected_enterprise")
}

async function validateCardTarget(plan: PlanCheckoutTier, priceId: string) {
  const price = await stripe().prices.retrieve(priceId)
  if (!price.active || !matchesCardPrice(price, plan)) throw new BillingNotConfiguredError(plan)
}

async function refuseSecondPlanSubscription(stripeSubscriptionId: string): Promise<never> {
  const subscription = await stripe().subscriptions.retrieve(stripeSubscriptionId)
  await upsertOrgSubscriptionFromStripe(subscription)
  throw new PlanSubscriptionExistsError(ACTIVE_STATUSES.has(subscriptionStatus(subscription.status)) ? "same_plan" : "payment_pending")
}

export async function createPlanCheckout(input: {
  organizationId: OrgId
  orgMemberId: MemberId
  email: string
  name: string
  plan: PlanCheckoutTier
  addPeople: number
  successUrl: string
  cancelUrl: string
}): Promise<PlanCheckoutResult> {
  assertBillingProductConfigured(input.plan)
  const priceId = requirePlanPriceId(input.plan)
  const metadata = planSubscriptionMetadata(input)
  await assertCardPlanAllowed(input.organizationId)
  if (input.plan === "enterprise") await validateCardTarget(input.plan, priceId)

  const tracked = await findSeatSubscriptionByOrg(input.organizationId, db.$primary)
  if (tracked?.stripe_subscription_id && ONGOING_STATUSES.has(tracked.status)) {
    return refuseSecondPlanSubscription(tracked.stripe_subscription_id)
  }

  const customer = await findOrCreateStripeCustomer({
    organizationId: input.organizationId,
    email: input.email,
    name: input.name,
    metadata: {
      org_id: input.organizationId,
      created_by_org_member_id: input.orgMemberId,
      openwork_product: PLAN_OPENWORK_PRODUCT,
    },
  })

  const quantity = quotePlan({ plan: input.plan, people: await activeMemberCount(input.organizationId), addPeople: input.addPeople }).people
  const checkout = await preparePlanCheckout(stripe(), {
    ...input, customer, quantity, priceId,
    assertNoSubscription: async () => {
      for await (const subscription of stripe().subscriptions.list({ customer, status: "all", limit: 100 })) {
        if (!ONGOING_STATUSES.has(subscriptionStatus(subscription.status))) continue
        const type = subscriptionTypeFromStripeSubscription(subscription, firstSubscriptionItem(subscription))
        if (type === ENTERPRISE_SUBSCRIPTION_TYPE) throw new PlanChangeError("protected_enterprise")
        if (type !== SEAT_SUBSCRIPTION_TYPE) continue
        if (getSubscriptionMetadata(subscription).organizationId !== input.organizationId) throw new PlanSubscriptionExistsError("checkout_pending")
        await refuseSecondPlanSubscription(subscription.id)
      }
    },
  })
  if (!checkout) throw new PlanSubscriptionExistsError("checkout_pending")
  if (checkout.url) return { kind: "checkout", url: checkout.url }
  const session = await stripe().checkout.sessions.create({
    mode: "subscription",
    customer,
    allow_promotion_codes: true,
    line_items: [{ price: priceId, quantity }],
    success_url: input.successUrl,
    cancel_url: input.cancelUrl,
    client_reference_id: input.organizationId,
    metadata,
    subscription_data: { metadata },
  }, { idempotencyKey: checkout.idempotencyKey }).catch((error: unknown) => {
    if (error instanceof Stripe.errors.StripeIdempotencyError
      || (error instanceof Stripe.errors.StripeError && error.code === "idempotency_key_in_use")) {
      throw new PlanSubscriptionExistsError("checkout_pending")
    }
    throw error
  })
  if (!session.url) {
    throw new Error("stripe_checkout_url_missing")
  }
  return { kind: "checkout", url: session.url }
}

export async function createInferenceCheckoutSession(input: Omit<Parameters<typeof createOrgSubscriptionCheckoutSession>[0], "subscriptionType">) {
  return createOrgSubscriptionCheckoutSession({ ...input, subscriptionType: INFERENCE_SUBSCRIPTION_TYPE })
}

export async function createSeatCheckoutSession(input: Omit<Parameters<typeof createOrgSubscriptionCheckoutSession>[0], "subscriptionType">) {
  return createOrgSubscriptionCheckoutSession({ ...input, subscriptionType: SEAT_SUBSCRIPTION_TYPE })
}

export async function createOpenWorkWebCheckout(input: Omit<Parameters<typeof createOrgSubscriptionCheckoutSession>[0], "subscriptionType">) {
  return createOrgSubscriptionCheckoutSession({ ...input, subscriptionType: WEB_SUBSCRIPTION_TYPE })
}

async function resolveOrganizationStripeCustomerId(organizationId: OrgId) {
  const storedCustomerId = await findStripeCustomerIdByOrg(organizationId)
  return storedCustomerId && await stripeCustomerBelongsToOrganization(storedCustomerId, organizationId)
    ? storedCustomerId
    : await findStripeCustomerIdByOrgMetadata(organizationId)
}

export async function listOrganizationInvoices(input: { organizationId: OrgId; limit: number; startingAfter?: string | null }): Promise<OrganizationInvoicePage> {
  const stripeCustomerId = await resolveOrganizationStripeCustomerId(input.organizationId)
  if (!stripeCustomerId) return { invoices: [], hasMore: false, nextCursor: null }
  const page = await stripe().invoices.list({
    customer: stripeCustomerId,
    limit: input.limit,
    ...(input.startingAfter ? { starting_after: input.startingAfter } : {}),
  })
  return serializeInvoicePage(page.data, page.has_more)
}

export async function createStripePortalSession(input: { organizationId: OrgId; returnUrl: string }) {
  const stripeCustomerId = await resolveOrganizationStripeCustomerId(input.organizationId)
  if (!stripeCustomerId) {
    throw new Error("stripe_customer_missing")
  }
  const contract = await findOrgSubscriptionByType(input.organizationId, ENTERPRISE_SUBSCRIPTION_TYPE, db.$primary)
  const configuration = contract && ONGOING_STATUSES.has(contract.status)
    ? await contractPortal(stripe(), {
      organizationId: input.organizationId, customer: stripeCustomerId, subscriptionId: contract.stripe_subscription_id,
    }).catch(() => { throw new BillingNotConfiguredError("portal") })
    : undefined
  return stripe().billingPortal.sessions.create({
    ...(configuration ? { configuration } : {}),
    customer: stripeCustomerId,
    return_url: input.returnUrl,
  })
}

export async function createInferencePortalSession(input: { organizationId: OrgId; returnUrl: string }) {
  return createStripePortalSession(input)
}

function serializeSubscription(row: Awaited<ReturnType<typeof findOrgSubscriptionByStripeId>>) {
  return row ? {
    id: row.id,
    status: row.status,
    paymentStatus: openWorkWebPaymentStatus(row.status, row.payment_failed),
    stripeCustomerId: row.stripe_customer_id,
    stripeSubscriptionId: row.stripe_subscription_id,
    stripePriceId: row.stripe_price_id,
    quantity: row.quantity,
    currentPeriodStart: row.current_period_start?.toISOString() ?? null,
    currentPeriodEnd: row.current_period_end?.toISOString() ?? null,
    cancelAtPeriodEnd: row.cancel_at_period_end,
    canceledAt: row.canceled_at?.toISOString() ?? null,
    endedAt: row.ended_at?.toISOString() ?? null,
  } : null
}

function serializeOpenWorkWebSubscription(row: Awaited<ReturnType<typeof findWebSubscriptionByOrg>>) {
  return row ? {
    status: row.status,
    paymentStatus: openWorkWebPaymentStatus(row.status, row.payment_failed),
    quantity: row.quantity,
    currentPeriodStart: row.current_period_start?.toISOString() ?? null,
    currentPeriodEnd: row.current_period_end?.toISOString() ?? null,
    cancelAtPeriodEnd: row.cancel_at_period_end,
    canceledAt: row.canceled_at?.toISOString() ?? null,
    endedAt: row.ended_at?.toISOString() ?? null,
  } : null
}

async function loadOpenWorkWebBillingSummary(organizationId: OrgId, loadedQuantities?: OrganizationBillingQuantities) {
  const [row, quantities, complimentaryAccess] = await Promise.all([
    findWebSubscriptionByOrg(organizationId),
    loadedQuantities ?? getOrganizationBillingQuantities(organizationId),
    organizationOpenWorkWebComplimentaryAccess(organizationId),
  ])
  const quantity = quantities.web.quantity
  const hasEligibleSubscription = isEligibleOpenWorkWebSubscriptionRow(row)
  const access = resolveOpenWorkWebAccess({
    deploymentAvailable: isOpenWorkWebAvailable(),
    hasEligibleSubscription,
    complimentaryAccess,
  })
  return {
    row,
    summary: {
      configured: isOpenWorkWebAvailable()
        && Boolean(env.stripe.secretKey && env.stripe.openworkWebPriceId),
      unitAmount: OPENWORK_WEB_UNIT_AMOUNT,
      currency: OPENWORK_WEB_CURRENCY,
      interval: OPENWORK_WEB_INTERVAL,
      quantityDefinition: OPENWORK_WEB_QUANTITY_DEFINITION,
      quantityDescription: "Every organization member and pending invitation that has not expired and has OpenWork Web (everyone, unless an admin chooses who gets Web).",
      quantity,
      expectedMonthlyTotal: quantity * OPENWORK_WEB_UNIT_AMOUNT,
      hasEligibleSubscription,
      ...access,
      subscription: serializeOpenWorkWebSubscription(row),
    },
  }
}

export async function getOpenWorkWebAccess(organizationId: OrgId) {
  const [row, complimentaryAccess] = await Promise.all([
    findWebSubscriptionByOrg(organizationId),
    organizationOpenWorkWebComplimentaryAccess(organizationId),
  ])
  return resolveOpenWorkWebAccess({
    deploymentAvailable: isOpenWorkWebAvailable(),
    hasEligibleSubscription: isEligibleOpenWorkWebSubscriptionRow(row),
    complimentaryAccess,
  })
}

export async function getOpenWorkWebBillingSummary(organizationId: OrgId) {
  return (await loadOpenWorkWebBillingSummary(organizationId)).summary
}

export function billingPlanOffers(): BillingPlans {
  return {
    team: {
      available: isBillingProductConfigured("team"),
      unitAmount: TEAM_PLAN_UNIT_AMOUNT,
      currency: PLAN_CURRENCY,
      interval: PLAN_INTERVAL,
    },
    enterprise: {
      available: isBillingProductConfigured("enterprise"),
      unitAmount: ENTERPRISE_PLAN_UNIT_AMOUNT,
      currency: PLAN_CURRENCY,
      interval: PLAN_INTERVAL,
    },
  }
}

async function currentCardPlan(organizationId: OrgId) {
  const row = await findSeatSubscriptionByOrg(organizationId, db.$primary)
  if (!row?.stripe_subscription_id || !ONGOING_STATUSES.has(row.status)) throw new PlanChangeError("no_plan_subscription")
  const subscription = await stripe().subscriptions.retrieve(row.stripe_subscription_id)
  const status = subscriptionStatus(subscription.status)
  if (!ACTIVE_STATUSES.has(status) || subscription.pending_update) {
    throw new PlanChangeError(ONGOING_STATUSES.has(status) ? "payment_pending" : "no_plan_subscription")
  }
  const item = firstSubscriptionItem(subscription)
  if (!item) throw new PlanChangeError("no_plan_subscription")
  const prices = planPrices()
  const from: PlanCheckoutTier | null = item.price.id === prices.enterprise ? "enterprise" : item.price.id === prices.team ? "team" : null
  if (!from || !matchesCardPrice(item.price, from) || subscription.items.data.length !== 1
    || subscription.items.has_more || getSubscriptionMetadata(subscription).subscriptionType !== SEAT_SUBSCRIPTION_TYPE) {
    throw new PlanChangeError("unknown_plan_price")
  }
  return { subscription, item, from }
}

async function cardPlanChange(input: { organizationId: OrgId; plan: PlanCheckoutTier }) {
  assertBillingProductConfigured(input.plan)
  const priceId = requirePlanPriceId(input.plan)
  await assertCardPlanAllowed(input.organizationId)
  const current = await currentCardPlan(input.organizationId)
  if (current.from === input.plan) throw new PlanChangeError("same_plan")
  await validateCardTarget(input.plan, priceId)
  const change = { customer: customerIdFromSubscription(current.subscription), subscription: current.subscription.id, item: current.item, priceId }
  return { ...current, change }
}

export async function previewPlanChange(input: { organizationId: OrgId; plan: PlanCheckoutTier }): Promise<PlanChangePreview> {
  const { subscription, item, from, change } = await cardPlanChange(input)
  const { amounts } = await quoteCardSwitch(stripe(), change)
  const { people } = amounts
  const unitAmount = planUnitAmount(input.plan)
  const previousUnitAmount = item.price.unit_amount ?? planUnitAmount(from)
  const nextChargeAt = subscriptionPeriod(subscription, item).end
  return {
    from,
    plan: input.plan,
    ...amounts,
    unitAmount,
    monthlyTotal: people * unitAmount,
    previousMonthlyTotal: people * previousUnitAmount,
    currency: PLAN_CURRENCY,
    interval: PLAN_INTERVAL,
    nextChargeAt: nextChargeAt ? nextChargeAt.toISOString() : null,
  }
}

export async function changePlan(input: PlanChangeConfirmation & { organizationId: OrgId }): Promise<PlanChangeResult> {
  const { change } = await cardPlanChange(input)
  const updated = await applyCardSwitch(stripe(), change, input)
  await upsertOrgSubscriptionFromStripe(updated)
  const [organization] = await db.$primary.select({ metadata: OrganizationTable.metadata })
    .from(OrganizationTable).where(eq(OrganizationTable.id, input.organizationId)).limit(1)
  return { plan: parseOrganizationPlan(organization?.metadata).tier, pendingPayment: Boolean(updated.pending_update) }
}

export async function getSeatPlanQuote(input: { organizationId: OrgId; currentCount: number }): Promise<SeatPlanQuote> {
  const counts = await getOrganizationPeopleCounts(input.organizationId)
  const quote = quotePlan({ plan: "team", people: input.currentCount, addPeople: 1 })
  return {
    plan: "team",
    people: quote.people,
    joined: counts.joined,
    invited: counts.invited,
    unitAmount: quote.unitAmount,
    monthlyTotal: quote.monthlyTotal,
    currency: PLAN_CURRENCY,
    interval: PLAN_INTERVAL,
    available: isBillingProductConfigured("team"),
  }
}

export async function getOrgBillingSummary(input: {
  organizationId: OrgId
  includePortalUrl?: boolean
  returnUrl: string
}) {
  const quantities = await getOrganizationBillingQuantities(input.organizationId)
  const [row, seatRow, webBillingState] = await Promise.all([
    findInferenceSubscriptionByOrg(input.organizationId),
    findSeatSubscriptionByOrg(input.organizationId),
    loadOpenWorkWebBillingSummary(input.organizationId, quantities),
  ])
  const webRow = webBillingState.row
  const seatCounts = quantities.seats
  const [peopleCounts, organizationPlan] = await Promise.all([
    getOrganizationPeopleCounts(input.organizationId),
    getOrganizationPlanState(input.organizationId),
  ])
  const plan: BillingPlanSummary = {
    tier: organizationPlan?.tier ?? "free",
    source: organizationPlan?.source ?? "default",
    ...(organizationPlan?.contracted ? { contracted: true } : {}),
    people: peopleCounts.people,
    joined: peopleCounts.joined,
    invited: peopleCounts.invited,
    freeSeatCount: seatCounts.free,
    userLimit: organizationPlan?.userLimit ?? null,
    endsAt: organizationPlan?.endsAt ?? null,
  }
  const hasActiveSubscription = Boolean(row && ACTIVE_STATUSES.has(row.status))
  const hasActiveSeatSubscription = Boolean(seatRow && ACTIVE_STATUSES.has(seatRow.status))
  const hasEligibleWebSubscription = isEligibleOpenWorkWebSubscriptionRow(webRow)
  let portalUrl: string | null = null
  if (input.includePortalUrl && (row?.stripe_customer_id || seatRow?.stripe_customer_id || webRow?.stripe_customer_id)) {
    try {
      portalUrl = (await createInferencePortalSession({ organizationId: input.organizationId, returnUrl: input.returnUrl })).url
    } catch (error) {
      logger.warn("failed to create billing portal session", { organization_id: input.organizationId, error })
    }
  }

  return {
    stripe: {
      configured: Boolean(env.stripe.secretKey && env.stripe.inferencePriceId),
      priceId: env.stripe.inferencePriceId ?? null,
      unitAmount: MODELS_UNIT_AMOUNT,
      currency: "usd",
      interval: "month",
      memberCount: quantities.models.users,
      hasActiveSubscription,
      portalUrl,
      subscription: serializeSubscription(row),
      seats: {
        configured: isBillingProductConfigured(hasActiveSeatSubscription && seatRow?.stripe_price_id === env.stripe.enterprisePriceId ? "enterprise" : "team"),
        ...seatPlanPricing(hasActiveSeatSubscription ? seatRow?.stripe_price_id ?? null : null, planPrices()),
        currency: PLAN_CURRENCY,
        interval: PLAN_INTERVAL,
        freeSeatCount: quantities.seats.free,
        seatsFreeAdditional: quantities.seats.additionalFree,
        billableSeatCount: quantities.seats.chargeable,
        hasActiveSubscription: hasActiveSeatSubscription,
        subscription: serializeSubscription(seatRow),
      },
      web: {
        ...webBillingState.summary,
        priceId: env.stripe.openworkWebPriceId ?? null,
        hasEligibleSubscription: hasEligibleWebSubscription,
        portalUrl,
        subscription: serializeSubscription(webRow),
      },
    },
    plan,
    plans: billingPlanOffers(),
  }
}

type BillingSubscriptionRow = NonNullable<Awaited<ReturnType<typeof findOrgSubscriptionByType>>>

function stripeQuantityForSubscription(row: BillingSubscriptionRow, quantities: OrganizationBillingQuantities) {
  switch (row.type) {
    case SEAT_SUBSCRIPTION_TYPE:
      return quantities.seats.chargeable
    case WEB_SUBSCRIPTION_TYPE:
      return quantities.web.quantity
    case INFERENCE_SUBSCRIPTION_TYPE:
      return quantities.models.quantity
    default:
      return null
  }
}

function subscriptionFollowsUserCount(row: BillingSubscriptionRow | null): row is BillingSubscriptionRow {
  if (!row || !row.stripe_subscription_item_id) return false
  if (row.type === WEB_SUBSCRIPTION_TYPE) return isEligibleOpenWorkWebSubscriptionRow(row)
  return ACTIVE_STATUSES.has(row.status)
}

async function syncSubscriptionQuantity(row: BillingSubscriptionRow | null, quantities: OrganizationBillingQuantities, billing?: ProductBilling) {
  if (!subscriptionFollowsUserCount(row) || !row.stripe_subscription_item_id) {
    return
  }
  const quantity = stripeQuantityForSubscription(row, quantities)
  if (quantity === null || (row.type === WEB_SUBSCRIPTION_TYPE && quantity < 1)) {
    return
  }
  if (row.quantity === quantity) {
    return
  }
  const updated = await stripe().subscriptionItems.update(row.stripe_subscription_item_id, {
    quantity,
    proration_behavior: "create_prorations",
  }, billing ? { idempotencyKey: `openwork-quantity:${row.stripe_subscription_item_id}:${billing.current.adjustmentRevision}:${quantity}` } : undefined)
  if (updated.id !== row.stripe_subscription_item_id || updated.quantity !== quantity) throw new Error("stripe_quantity_mismatch")
  if (billing) await billing.save({ adjustmentRevision: billing.current.adjustmentRevision + 1 })
  await db
    .update(OrgSubscriptionTable)
    .set({ quantity, updated_at: new Date() })
    .where(and(eq(OrgSubscriptionTable.id, row.id), eq(OrgSubscriptionTable.stripe_subscription_item_id, row.stripe_subscription_item_id)))
}

async function syncEnterpriseSeats(organizationId: OrgId) {
  if (!env.stripe.secretKey) return
  const row = await findOrgSubscriptionByType(organizationId, ENTERPRISE_SUBSCRIPTION_TYPE, db.$primary)
  if (!row?.stripe_subscription_item_id || !row.stripe_price_id || row.status !== "active" || row.payment_failed || row.cancel_at_period_end) return
  const result = await reconcileEnterpriseSeats({
    stripe: stripe(), organizationId, subscriptionId: row.stripe_subscription_id,
    itemId: row.stripe_subscription_item_id, customerId: row.stripe_customer_id,
    priceId: row.stripe_price_id, selfServePrices: Object.values(planPrices()), revision: row.updated_at.getTime(),
    countJoined: () => joinedMemberCount(organizationId, db.$primary),
    stillEligible: async () => {
      if (!await organizationFeatureEnabled(organizationId, "enterpriseSeatSync", { database: db.$primary })) return false
      const [seat, current] = await Promise.all([
        findSeatSubscriptionByOrg(organizationId, db.$primary),
        findOrgSubscriptionByType(organizationId, ENTERPRISE_SUBSCRIPTION_TYPE, db.$primary),
      ])
      return !(seat && ONGOING_STATUSES.has(seat.status)) && current?.stripe_subscription_id === row.stripe_subscription_id
        && current.updated_at.getTime() === row.updated_at.getTime() && current.status === "active"
    },
  })
  if (!result || (result.quantity === row.quantity && result.minimum_quantity === row.minimum_quantity)) return
  await db.update(OrgSubscriptionTable).set({ ...result, updated_at: new Date() }).where(and(
    eq(OrgSubscriptionTable.id, row.id),
    eq(OrgSubscriptionTable.stripe_subscription_item_id, row.stripe_subscription_item_id),
    eq(OrgSubscriptionTable.updated_at, row.updated_at),
  ))
}

async function syncContractAccess(organizationId: OrgId) {
  if (env.features.deployment !== "cloud") return
  const [org] = await db.$primary.select({ metadata: OrganizationTable.metadata }).from(OrganizationTable)
    .where(eq(OrganizationTable.id, organizationId)).limit(1)
  const stored = readOrganizationMetadata(org?.metadata).plan
  if (!contractPlan(stored)) return
  const row = await findOrgSubscriptionByType(organizationId, ENTERPRISE_SUBSCRIPTION_TYPE, db.$primary)
  if (!row || readOrganizationMetadata(stored).contractRef !== contractDigest(row.stripe_subscription_id)) return
  const enabled = await organizationFeatureEnabled(organizationId, "enterprisePaymentGrace", { database: db.$primary })
  const state = enabled ? paymentState(await stripe().subscriptions.retrieve(row.stripe_subscription_id, { expand: ["latest_invoice"] }), row.stripe_customer_id, organizationId) : null
  if (!nextContractPlan(readOrganizationMetadata(stored), row.stripe_subscription_id, state, enabled, Date.now())) return
  const changed = await db.transaction(async (tx) => {
    const [current] = await tx.select({ metadata: OrganizationTable.metadata }).from(OrganizationTable)
      .where(eq(OrganizationTable.id, organizationId)).limit(1).for("update")
    const metadata = readOrganizationMetadata(current?.metadata)
    const subscriptions = await tx.select().from(OrgSubscriptionTable).where(eq(OrgSubscriptionTable.organization_id, organizationId)).for("update")
    const contract = subscriptions.find((s) => s.id === row.id)
    if (!contract || contract.updated_at.getTime() !== row.updated_at.getTime() || contract.stripe_subscription_id !== row.stripe_subscription_id
      || subscriptions.some((s) => s.type === "seat" && ONGOING_STATUSES.has(s.status))) return false
    const active = await organizationFeatureEnabled(organizationId, "enterprisePaymentGrace", { database: tx, lock: "share" })
    if (enabled !== active) return false
    const plan = nextContractPlan(readOrganizationMetadata(metadata.plan), row.stripe_subscription_id, state, active, Date.now())
    if (!plan) return false
    await tx.update(OrganizationTable).set({ metadata: { ...metadata, plan } }).where(eq(OrganizationTable.id, organizationId))
    return true
  })
  if (changed) await cache.inventory.bump([organizationId])
}

export async function reconcileEnterpriseSeatsOnce() {
  if (!env.stripe.secretKey) return
  const rows = await db.$primary.select({ organizationId: OrgSubscriptionTable.organization_id })
    .from(OrgSubscriptionTable).where(eq(OrgSubscriptionTable.type, ENTERPRISE_SUBSCRIPTION_TYPE))
  for (const { organizationId } of rows) {
    try {
      await syncContractAccess(organizationId)
      await syncEnterpriseSeats(organizationId)
    } catch (error) {
      logger.warn("enterprise seat reconciliation failed", { organization_id: organizationId, error })
    }
  }
}

export async function syncOrganizationBillingQuantities(input: { organizationId: OrgId }) {
  if (!env.stripe.secretKey) {
    return
  }
  const [quantities, seatRow, inferenceRow, webRow, checkouts] = await Promise.all([
    getOrganizationBillingQuantities(input.organizationId),
    findSeatSubscriptionByOrg(input.organizationId, db.$primary),
    findInferenceSubscriptionByOrg(input.organizationId, db.$primary),
    findWebSubscriptionByOrg(input.organizationId, db.$primary),
    currentCheckouts(input.organizationId),
  ])
  await syncSubscriptionQuantity(seatRow, quantities)
  await Promise.all(([INFERENCE_SUBSCRIPTION_TYPE, WEB_SUBSCRIPTION_TYPE] as const).map(async product => {
    const row = product === "web" ? webRow : inferenceRow
    if (!row && !checkouts.some(entry => entry.product === product && (entry.expiresAt || entry.leaseOwner))) return
    await withProductBilling(input.organizationId, product, async billing => {
      await withdrawInvalidQuote(billing)
      await reconcileProduct(billing)
    })
  }))
  if (!seatRow || !ONGOING_STATUSES.has(seatRow.status)) await trySyncEnterpriseSeats(input.organizationId)
}

async function trySyncEnterpriseSeats(organizationId: OrgId) {
  try {
    await syncEnterpriseSeats(organizationId)
  } catch (error) {
    logger.warn("enterprise seat sync failed; daily reconciliation will retry", { organization_id: organizationId, error })
  }
}

async function reconcileProduct(billing: ProductBilling, subscriptionId?: string) {
  const { organizationId, product } = billing.current
  const row = await findOrgSubscriptionByType(organizationId, product, db.$primary)
  if (!row || (subscriptionId && subscriptionId !== row.stripe_subscription_id)) return
  await syncSubscriptionQuantity(row, await getOrganizationBillingQuantities(organizationId), billing)
}

async function withdrawInvalidQuote(billing: ProductBilling) {
  const { organizationId, product, memberId, sessionId, expiresAt, quantity } = billing.current
  if (!expiresAt || !sessionId || !memberId) return
  const counts = await getOrganizationBillingQuantities(organizationId)
  const allowed = await resolvePermissionsForMember({ organizationId, memberId })
  if (allowed.has("billing.manage") && (product === "web" ? counts.web.quantity : counts.models.quantity) === quantity) return
  const session = await stripe().checkout.sessions.retrieve(sessionId)
  if (session.metadata?.org_id !== organizationId || session.metadata.subscription_type !== product
    || session.metadata.created_by_org_member_id !== memberId) throw new CheckoutPendingError()
  if (session.status === "open") await expireCheckout(stripe(), session)
  await billing.save({ expiresAt: null })
}

export async function recheckMemberCheckouts(organizationId: OrgId, memberId: MemberId) {
  if (!env.stripe.secretKey) return
  for (const entry of await currentCheckouts(organizationId)) {
    if (entry.expiresAt && entry.memberId === memberId) await withProductBilling(organizationId, entry.product, withdrawInvalidQuote)
  }
}

async function createSeatSubscriptionFromSetupCheckoutSession(session: Stripe.Checkout.Session, eventId: string) {
  if (typeof session.setup_intent !== "string" || typeof session.customer !== "string") {
    return null
  }

  const metadata = getBillingMetadata(session.metadata)
  if (metadata.subscriptionType !== SEAT_SUBSCRIPTION_TYPE || !metadata.organizationId) {
    return null
  }

  const protectedPlan = await assertCardPlanAllowed(normalizeDenTypeId("organization", metadata.organizationId))
    .then(() => false).catch((error: unknown) => {
      if (error instanceof PlanChangeError) return true
      throw error
    })
  if (protectedPlan) return null
  const existingSeatSubscription = await findSeatSubscriptionByOrg(metadata.organizationId as OrgId, db.$primary)
  if (existingSeatSubscription && ACTIVE_STATUSES.has(existingSeatSubscription.status)) {
    return existingSeatSubscription
  }

  const setupIntent = await stripe().setupIntents.retrieve(session.setup_intent)
  const paymentMethod = typeof setupIntent.payment_method === "string"
    ? setupIntent.payment_method
    : setupIntent.payment_method?.id ?? null

  if (!paymentMethod) {
    throw new Error("stripe_setup_payment_method_missing")
  }

  const subscription = await stripe().subscriptions.create(
    {
      customer: session.customer,
      default_payment_method: paymentMethod,
      items: [{ price: requireSeatPriceId(), quantity: 0 }],
      metadata: {
        org_id: metadata.organizationId,
        created_by_org_member_id: metadata.orgMemberId ?? "",
        openwork_product: "openwork_seats",
        subscription_type: SEAT_SUBSCRIPTION_TYPE,
      },
    },
    { idempotencyKey: `openwork-seat-subscription-${session.id}` },
  )

  const row = await upsertOrgSubscriptionFromStripe(subscription, eventId)
  await syncSubscriptionQuantity(row, await getOrganizationBillingQuantities(metadata.organizationId as OrgId))
  return row
}

export async function syncSeatCheckoutSession(input: { organizationId: OrgId; sessionId: string }) {
  const session = await stripe().checkout.sessions.retrieve(input.sessionId)
  const metadata = getBillingMetadata(session.metadata)
  if (metadata.subscriptionType !== SEAT_SUBSCRIPTION_TYPE) {
    return null
  }
  if (metadata.organizationId !== input.organizationId) {
    throw new Error("stripe_checkout_session_org_mismatch")
  }
  if (session.status !== "complete") {
    return null
  }
  return createSeatSubscriptionFromSetupCheckoutSession(session, `checkout-session-sync:${session.id}`)
}

type CheckoutReceipt = {
  organizationId: OrgId
  memberId: MemberId
  sessionId: string
  receiptContext?: { kind: BillingCheckoutReturnKind | null; returnTo: string | null; chatReference?: string }
  intent?: "check" | "withdraw" | "claim"
}

function receiptMismatch(): never {
  throw new Error("stripe_checkout_session_org_mismatch")
}

function verifyReceipt(input: CheckoutReceipt, session: Stripe.Checkout.Session) {
  const metadata = getBillingMetadata(session.metadata)
  if (session.id !== input.sessionId || session.client_reference_id !== input.organizationId
    || metadata.organizationId !== input.organizationId || metadata.orgMemberId !== input.memberId) receiptMismatch()
  const context = input.receiptContext
  if (!context?.chatReference && (input.intent === "withdraw" || input.intent === "claim")) receiptMismatch()
  if (context) {
    const kind = metadata.subscriptionType === "inference" ? "models" : metadata.subscriptionType === "web" ? "web"
      : metadata.subscriptionType === "seat" && session.mode === "setup" ? "seat"
        : metadata.subscriptionType === "seat" && session.metadata?.openwork_product === PLAN_OPENWORK_PRODUCT ? "plan" : null
    if (!kind || kind !== context.kind || !session.success_url) receiptMismatch()
    const stored = new URL(session.success_url)
    if (stored.searchParams.get("return") !== kind || stored.searchParams.get("returnTo") !== context.returnTo
      || stored.searchParams.get("checkout_ref") !== (context.chatReference ?? null)
      || session.metadata?.chat_return !== context.chatReference) receiptMismatch()
    if (context.chatReference && (stored.origin !== env.gatewayOrigin || context.returnTo !== null)) receiptMismatch()
  }
  return metadata.subscriptionType
}

export async function syncStripeCheckoutSession(input: CheckoutReceipt) {
  const session = await stripe().checkout.sessions.retrieve(input.sessionId)
  const type = verifyReceipt(input, session)
  if (type === "web" || type === "inference") {
    return withProductBilling(input.organizationId, type, async billing => {
      const { current } = billing
      if (current.sessionId && current.sessionId !== session.id) return { synced: false, state: "superseded" as const }
      if (input.receiptContext?.chatReference && (current.sessionId !== session.id || current.memberId !== input.memberId)) receiptMismatch()
      const fresh = await stripe().checkout.sessions.retrieve(session.id)
      verifyReceipt(input, fresh)
      if (fresh.status === "open" && input.intent === "withdraw") {
        await expireCheckout(stripe(), fresh)
        await billing.save({ expiresAt: null })
        return { synced: false, state: "expired" as const }
      }
      if (fresh.status === "open") return { synced: false, state: "open" as const }
      if (current.expiresAt) await billing.save({ expiresAt: null })
      if (fresh.status === "expired") return { synced: false, state: "expired" as const }
      if (fresh.status !== "complete" || typeof fresh.subscription !== "string") return { synced: false, state: "pending" as const }
      const subscription = await stripe().subscriptions.retrieve(fresh.subscription)
      const metadata = getSubscriptionMetadata(subscription)
      if (metadata.organizationId !== input.organizationId || metadata.subscriptionType !== type
        || metadata.orgMemberId !== input.memberId || customerIdFromSubscription(subscription) !== stripeResourceId(fresh.customer)
        || firstSubscriptionItem(subscription)?.price.id !== requirePriceIdForSubscriptionType(type)
        || subscription.metadata.chat_return !== fresh.metadata?.chat_return) receiptMismatch()
      const row = await syncCompletedPurchase(subscription, fresh, `checkout-session-sync:${session.id}`, new Date())
      if (!row || row.stripe_subscription_id !== subscription.id || row.type !== type) return { synced: false, state: "superseded" as const }
      if (row.status === "canceled" || row.status === "incomplete_expired") return { synced: false, state: "failed" as const }
      await reconcileProduct(billing, subscription.id)
      if (!ACTIVE_STATUSES.has(row.status) || (type === "web" && !isEligibleOpenWorkWebSubscriptionRow(row))) {
        return { synced: false, state: "pending" as const }
      }
      if (type === "inference") {
        const buyer = { organizationId: input.organizationId, memberId: input.memberId }
        await assertOrganizationManagedModelsAllowed(input.organizationId)
        await repairMemberInferenceAccessIfNeeded(buyer, { primary: true })
        if (!await memberHasOpenWorkInferenceAccess(buyer) || (fresh.metadata?.chat_return && !await cloudPaidMember(buyer))) {
          return { synced: false, state: "pending" as const }
        }
      }
      if (fresh.metadata?.chat_return) {
        const cell = await chatBuyerCapabilities(input.organizationId, input.memberId)
        if (!(type === "web" ? cell?.fileContinuation : cell?.refreshModels)) return { synced: false, state: "pending" as const }
      }
      const claimed = input.intent === "claim" && !current.claimedAt
      if (claimed) await billing.save({ claimedAt: new Date() })
      return { synced: true, state: "confirmed" as const, ...(input.intent === "claim" && { claimed }) }
    })
  }
  if (type !== "seat" || input.receiptContext?.chatReference) receiptMismatch()
  if (session.status !== "complete") return { synced: false }
  const eventId = `checkout-session-sync:${session.id}`
  if (session.mode === "setup") return { synced: Boolean(await createSeatSubscriptionFromSetupCheckoutSession(session, eventId)) }
  if (typeof session.subscription !== "string") return { synced: false }
  const subscription = await stripe().subscriptions.retrieve(session.subscription)
  if (getSubscriptionMetadata(subscription).organizationId !== input.organizationId
    || getSubscriptionMetadata(subscription).subscriptionType !== "seat") receiptMismatch()
  const row = await syncCurrentStripeSubscription(subscription.id, eventId)
  return { synced: Boolean(row && row.stripe_subscription_id === subscription.id && ACTIVE_STATUSES.has(row.status)) }
}

async function syncCompletedPurchase(subscription: Stripe.Subscription, session: Stripe.Checkout.Session, eventId: string, paidAt: Date) {
  let row = await syncCurrentStripeSubscription(subscription.id, eventId)
  if (row?.stripe_subscription_id !== subscription.id) return null
  if (row.type === WEB_SUBSCRIPTION_TYPE) {
    row = await syncOpenWorkWebPaymentStateFromCurrentInvoice({ row, stripeSubscriptionId: subscription.id, eventId })
  }
  if (row?.type === INFERENCE_SUBSCRIPTION_TYPE && ACTIVE_STATUSES.has(row.status)) {
    await activatePurchasedInference(row.organization_id)
  }
  if (session.payment_status === "paid" && (session.amount_total ?? 0) > 0 && row && ACTIVE_STATUSES.has(row.status) && !row.payment_failed) {
    await recordFreeAutoPurchase({ subscription, row, paidAt })
  }
  return row
}

async function activatePurchasedInference(organizationId: OrgId) {
  try {
    const [org] = await db.$primary.select({ metadata: OrganizationTable.metadata }).from(OrganizationTable)
      .where(eq(OrganizationTable.id, organizationId))
    if (!org || !freeInferenceOrganizationAllowed(org.metadata)
      || (readInferenceMetadata(org.metadata) && await hasActiveInferenceUpstream(organizationId))) return
    await setInferenceEnabled({ organizationId, enabled: true, source: "purchase" })
  } catch (error) {
    if (error instanceof ManagedModelsPolicyError && error.status === 403) return
    throw error
  }
}

async function syncCurrentStripeSubscription(stripeSubscriptionId: string, eventId: string) {
  const subscription = await stripe().subscriptions.retrieve(stripeSubscriptionId)
  const item = firstSubscriptionItem(subscription)
  const metadata = getSubscriptionMetadata(subscription)
  const subscriptionType = subscriptionTypeFromStripeSubscription(subscription, item)

  if (subscriptionType === WEB_SUBSCRIPTION_TYPE && metadata.organizationId) {
    const existing = await findWebSubscriptionByOrg(metadata.organizationId as OrgId, db.$primary)
    if (existing?.stripe_subscription_id && existing.stripe_subscription_id !== subscription.id) {
      const refreshedExisting = await refreshOrgSubscriptionFromStripe(existing.stripe_subscription_id)
      if (isOngoingConfiguredOpenWorkWebSubscriptionRow(refreshedExisting)) {
        return refreshedExisting
      }
    }
  }

  return upsertOrgSubscriptionFromStripe(subscription, eventId)
}

async function syncOpenWorkWebPaymentStateFromCurrentInvoice(input: {
  row: Awaited<ReturnType<typeof findOrgSubscriptionByStripeId>>
  stripeSubscriptionId: string
  eventId: string
}) {
  if (
    !input.row
    || input.row.type !== WEB_SUBSCRIPTION_TYPE
    || input.row.stripe_subscription_id !== input.stripeSubscriptionId
  ) {
    return input.row
  }

  const subscription = await stripe().subscriptions.retrieve(input.stripeSubscriptionId)
  if (subscription.id !== input.stripeSubscriptionId) {
    return input.row
  }

  const currentInvoice = await latestInvoice(subscription)
  const paymentFailed = currentInvoice?.status !== "paid"
  await db
    .update(OrgSubscriptionTable)
    .set({ payment_failed: paymentFailed, last_event_id: input.eventId, updated_at: new Date() })
    .where(and(eq(OrgSubscriptionTable.id, input.row.id), eq(OrgSubscriptionTable.stripe_subscription_id, subscription.id)))

  return { ...input.row, payment_failed: paymentFailed }
}

function stripeResourceId(resource: string | { id: string } | null | undefined) {
  return typeof resource === "string" ? resource : resource?.id ?? null
}

async function expireNonWebSubscriptionAfterPaymentFailure(
  row: NonNullable<Awaited<ReturnType<typeof findOrgSubscriptionByStripeId>>>,
  eventId: string,
) {
  await db
    .update(OrgSubscriptionTable)
    .set({ status: "expired", last_event_id: eventId, updated_at: new Date() })
    .where(eq(OrgSubscriptionTable.id, row.id))
  if (row.type === INFERENCE_SUBSCRIPTION_TYPE) {
    await setInferenceEnabled({ organizationId: row.organization_id, enabled: false })
  }
  if (isPlanSubscriptionType(row.type)) {
    await syncOrganizationPlanFromSubscriptions(row.organization_id)
  }
}

async function recordPaidInvoiceConversion(subscription: Stripe.Subscription, row: typeof OrgSubscriptionTable.$inferSelect | null, invoiceId: string) {
  if (Date.now() - subscription.created * 1000 > FREE_AUTO_CONVERSION_WINDOW_DAYS * 86_400_000) return
  try {
    const invoice = await stripe().invoices.retrieve(invoiceId)
    if (invoice.status === "paid" && invoice.amount_paid > 0
      && stripeResourceId(invoice.parent?.subscription_details?.subscription) === subscription.id) {
      await recordFreeAutoPurchase({ subscription, row, paidAt: fromUnixSeconds(invoice.status_transitions.paid_at) ?? new Date() })
    }
  } catch { logger.warn("Free Auto paid invoice behavior could not be recorded.") }
}

async function syncPaymentStateFromInvoiceEvent(input: {
  invoice: Stripe.Invoice
  eventType: "invoice.paid" | "invoice.payment_failed"
  eventId: string
}) {
  const subscriptionId = stripeResourceId(input.invoice.parent?.subscription_details?.subscription)
  if (!subscriptionId) {
    return null
  }

  const subscription = await stripe().subscriptions.retrieve(subscriptionId)
  const subscriptionType = subscriptionTypeFromStripeSubscription(subscription, firstSubscriptionItem(subscription))
  if (subscriptionType !== WEB_SUBSCRIPTION_TYPE) {
    const row = await syncCurrentStripeSubscription(subscription.id, input.eventId)
    if (input.eventType === "invoice.payment_failed" && env.features.deployment === "cloud" && env.stripe.enterpriseAlertWebhook
      && subscriptionType === ENTERPRISE_SUBSCRIPTION_TYPE && row?.type === ENTERPRISE_SUBSCRIPTION_TYPE
      && row.stripe_subscription_id === subscription.id && stripeResourceId(subscription.latest_invoice) === input.invoice.id) {
      await alertEnterprisePaymentFailure({
        webhook: env.stripe.enterpriseAlertWebhook, invoice: await stripe().invoices.retrieve(input.invoice.id),
        latestInvoiceId: stripeResourceId(subscription.latest_invoice), cache: cache.billingAlerts, send: fetch,
      })
    }
    if (input.eventType === "invoice.paid") {
      await recordPaidInvoiceConversion(subscription, row, input.invoice.id)
    }
    return row
  }

  const latestInvoiceId = stripeResourceId(subscription.latest_invoice)
  if (!latestInvoiceId || latestInvoiceId !== input.invoice.id) {
    return null
  }

  const currentInvoice = await latestInvoice(subscription)
  if (!currentInvoice) {
    return null
  }

  const paymentFailed = currentInvoice.status === "paid"
    ? false
    : input.eventType === "invoice.payment_failed"
      ? true
      : null
  if (paymentFailed === null) {
    return null
  }

  const row = await syncCurrentStripeSubscription(subscription.id, input.eventId)
  if (!row || row.type !== WEB_SUBSCRIPTION_TYPE || row.stripe_subscription_id !== subscription.id) {
    return null
  }

  await db
    .update(OrgSubscriptionTable)
    .set({ payment_failed: paymentFailed, last_event_id: input.eventId, updated_at: new Date() })
    .where(and(eq(OrgSubscriptionTable.id, row.id), eq(OrgSubscriptionTable.stripe_subscription_id, subscription.id)))

  if (currentInvoice.status === "paid" && currentInvoice.amount_paid > 0) {
    await recordFreeAutoPurchase({ subscription, row, paidAt: fromUnixSeconds(currentInvoice.status_transitions.paid_at) ?? new Date() })
  }
  return { ...row, payment_failed: paymentFailed }
}

export type StripeWebhookOrganizationHook = (organizationId: OrgId, phase: "before" | "after") => Promise<boolean>

export class StripeWebhookAuditBlockedError extends Error {
  constructor() {
    super("stripe_webhook_audit_unavailable")
    this.name = "StripeWebhookAuditBlockedError"
  }
}

function stripeEventSubscriptionId(event: Stripe.Event): string | null {
  switch (event.type) {
    case "checkout.session.async_payment_failed":
    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded":
      return stripeResourceId(event.data.object.subscription)
    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.deleted":
      return event.data.object.id
    case "invoice.paid":
    case "invoice.payment_failed":
      return stripeResourceId(event.data.object.parent?.subscription_details?.subscription)
    default:
      return null
  }
}

async function stripeEventOrganizationId(event: Stripe.Event): Promise<OrgId | null> {
  const subscriptionId = stripeEventSubscriptionId(event)
  if (subscriptionId) {
    const row = await findOrgSubscriptionByStripeId(subscriptionId, db.$primary)
    if (row) return row.organization_id
  }
  if ((event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") && event.data.object.mode === "setup") {
    const metadata = getBillingMetadata(event.data.object.metadata)
    let metadataOrganizationId: OrgId | null = null
    try { metadataOrganizationId = metadata.organizationId ? normalizeDenTypeId("organization", metadata.organizationId) : null } catch { metadataOrganizationId = null }
    if (metadata.subscriptionType === SEAT_SUBSCRIPTION_TYPE && metadataOrganizationId) {
      const row = await findSeatSubscriptionByOrg(metadataOrganizationId, db.$primary)
      if (row && typeof event.data.object.customer === "string" && row.stripe_customer_id === event.data.object.customer) return row.organization_id
    }
  }
  return null
}

export async function handleStripeWebhook(input: { payload: string; signature: string | null }, options: { onOrganization?: StripeWebhookOrganizationHook } = {}) {
  if (!env.stripe.webhookSecret) {
    throw new Error("stripe_webhook_secret_missing")
  }
  if (!input.signature) {
    throw new Error("stripe_signature_missing")
  }

  const event = stripe().webhooks.constructEvent(input.payload, input.signature, env.stripe.webhookSecret)
  let attributed = false
  if (options.onOrganization) {
    const organizationId = await stripeEventOrganizationId(event)
    if (organizationId) {
      if (!(await options.onOrganization(organizationId, "before"))) throw new StripeWebhookAuditBlockedError()
      attributed = true
    }
  }
  const subscriptionId = stripeEventSubscriptionId(event)
  const subscription = subscriptionId ? await stripe().subscriptions.retrieve(subscriptionId) : null
  const metadata = subscription && getSubscriptionMetadata(subscription)
  if (metadata?.organizationId && (metadata.subscriptionType === "web" || metadata.subscriptionType === "inference")) {
    await withProductBilling(normalizeDenTypeId("organization", metadata.organizationId), metadata.subscriptionType, async billing => {
      await applyStripeWebhookEvent(event)
      if (event.type === "checkout.session.completed" && event.data.object.id === billing.current.sessionId) {
        await billing.save({ expiresAt: null })
      }
      await reconcileProduct(billing, subscriptionId ?? undefined)
    })
  } else {
    await applyStripeWebhookEvent(event)
  }
  if (options.onOrganization && !attributed) {
    const organizationId = await stripeEventOrganizationId(event)
    if (organizationId) await options.onOrganization(organizationId, "after")
  }
  return { received: true, type: event.type }
}

async function applyStripeWebhookEvent(event: Stripe.Event) {
  switch (event.type) {
    case "checkout.session.async_payment_failed": {
      const session = event.data.object as Stripe.Checkout.Session
      if (typeof session.subscription === "string") {
        const subscription = await stripe().subscriptions.retrieve(session.subscription)
        let row = await syncCurrentStripeSubscription(subscription.id, event.id)
        if (row?.type === WEB_SUBSCRIPTION_TYPE) {
          row = await syncOpenWorkWebPaymentStateFromCurrentInvoice({
            row,
            stripeSubscriptionId: subscription.id,
            eventId: event.id,
          })
        } else if (row && row.stripe_subscription_id === subscription.id) {
          if (row.type === INFERENCE_SUBSCRIPTION_TYPE && (await latestInvoice(subscription))?.status === "paid") break
          await expireNonWebSubscriptionAfterPaymentFailure(row, event.id)
        }
      }
      break
    }
    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded": {
      const session = event.data.object as Stripe.Checkout.Session
      if (session.mode === "setup") {
        await createSeatSubscriptionFromSetupCheckoutSession(session, event.id)
      } else if (typeof session.subscription === "string") {
        const subscription = await stripe().subscriptions.retrieve(session.subscription)
        await syncCompletedPurchase(subscription, session, event.id, new Date(event.created * 1000))
      }
      break
    }
    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.deleted": {
      await syncCurrentStripeSubscription(event.data.object.id, event.id)
      break
    }
    case "invoice.paid":
    case "invoice.payment_failed": {
      await syncPaymentStateFromInvoiceEvent({
        invoice: event.data.object as Stripe.Invoice,
        eventType: event.type,
        eventId: event.id,
      })
      break
    }
  }
}
