import type { Hono } from "hono"
import { describeRoute } from "hono-openapi"
import { z } from "zod"
import { ManagedModelsPolicyError } from "@openwork/types/den/managed-models-policy"
import {
  billingNotConfiguredErrorSchema,
  billingNotConfiguredMessage,
  BILLING_CHECKOUT_RETURN_KINDS,
  checkoutStartResponseSchema,
  parseBillingReturnTo,
  planChangeConfirmationSchema,
  planChangePreviewSchema,
  planChangeRequestSchema,
  planChangeResultSchema,
  planCheckoutRequestSchema,
  planName,
  type BillingCheckoutReturnKind,
  type BillingNotConfiguredProduct,
  type BillingReturnTo,
  type ChatSetup,
} from "@openwork/types/den/billing-plans"
import {
  assertBillingProductConfigured,
  billingNotConfiguredProductForError,
  chatBillingOffers,
  chatInvitationCost,
  createInferenceCheckoutSession,
  createInferencePortalSession,
  createOpenWorkWebCheckout,
  createPlanCheckout,
  createSeatCheckoutSession,
  getOpenWorkWebBillingSummary,
  getOrgBillingSummary,
  listOrganizationInvoices,
  changePlan,
  PlanSubscriptionExistsError,
  previewPlanChange,
  syncStripeCheckoutSession,
} from "../../stripe-billing.js"
import { PlanChangeError } from "../../stripe-plan-change.js"
import { CheckoutPendingError } from "../../product-billing.js"
import {
  BILLING_INVOICES_DEFAULT_PAGE_SIZE,
  billingInvoicesQuerySchema,
  billingInvoicesResponseSchema,
} from "@openwork/types/den/billing-invoices"
import { checkoutReturnUrls, defaultCheckoutReturnPageUrl } from "../../billing-plans.js"
import { orgMemberRoute, orgPermissionRoute, queryValidator } from "../../middleware/index.js"
import { forbiddenSchema, invalidRequestSchema, jsonResponse, notFoundSchema, unauthorizedSchema } from "../../openapi.js"
import { getRequiredUserEmail } from "../../user.js"
import { env } from "../../env.js"
import { isOpenWorkWebAvailableForOrganization } from "../../openwork-web-availability.js"
import { getCloudChatAccess } from "../../openwork-web-runtime-access.js"
import { chatCellCapabilities } from "../../remote-sessions/chat-cell.js"
import { organizationAllowsComputerWork } from "../../computers/policy.js"
import { memberCloudComputersAvailable } from "../cloud/index.js"
import { getOrganizationPlanState } from "../../organization-plan-state.js"
import { withPrimaryReads } from "../../read-routing.js"
import { captureProductEvent } from "../../product-analytics.js"
import type { OrgRouteVariables } from "./shared.js"
import { hasPermission, orgAccessFailureStatus, permissionFailureHeaders, requirePermission } from "./shared.js"

const INFERENCE_SUBSCRIPTION_EXISTS_PORTAL_REQUIRED_MESSAGE = "OpenWork Models is already subscribed for this organization. Updating its payment method needs the “Open the billing portal” permission, so ask someone who has it, such as the owner."

const billingSummaryQuerySchema = z.object({
  includePortalUrl: z.literal("false").optional(),
})
const stripeBillingResponseSchema = z.object({}).passthrough().meta({ ref: "OrgStripeBillingResponse" })
const stripeCheckoutResponseSchema = checkoutStartResponseSchema.meta({ ref: "OrgStripeCheckoutResponse" })
const billingNotConfiguredSchema = billingNotConfiguredErrorSchema.meta({ ref: "BillingNotConfiguredError" })
const subscriptionExistsSchema = z.object({ error: z.literal("stripe_subscription_exists"), message: z.string() }).meta({ ref: "StripeSubscriptionExistsError" })
const planChangeRefusedSchema = z.object({
  error: z.enum(["no_plan_subscription", "payment_pending", "same_plan", "unknown_plan_price", "no_paid_seats", "preview_changed", "protected_enterprise"]),
  message: z.string(),
}).meta({ ref: "PlanChangeRefusedError" })

const PLAN_CHANGE_MESSAGES: Record<PlanChangeError["reason"], string> = {
  no_plan_subscription: "This organization has no active plan paid by card. Start a plan from Billing.",
  payment_pending: "Stripe is still collecting this organization's last plan payment. Update the payment method from Billing.",
  same_plan: "This organization is already on that plan.",
  unknown_plan_price: "This organization's plan has a custom price. Contact OpenWork to change it.",
  protected_enterprise: "This workspace has an existing Enterprise agreement. Contact OpenWork to change plans.",
  no_paid_seats: "This subscription has no paid seats. Contact OpenWork to change plans.",
  preview_changed: "The price preview has changed or expired. Close this dialog and review the new price before switching.",
}
const stripeCheckoutSyncRequestSchema = z.object({
  sessionId: z.string().trim().min(1).max(255),
  receiptContext: z.object({
    kind: z.enum(BILLING_CHECKOUT_RETURN_KINDS).nullable(),
    returnTo: z.string().max(256).nullable(),
    chatReference: z.string().uuid().optional(),
  }).optional(),
  intent: z.enum(["check", "withdraw", "claim"]).optional(),
})
const stripeCheckoutSyncResponseSchema = z.object({
  synced: z.boolean(),
  state: z.enum(["open", "pending", "confirmed", "expired", "failed", "superseded"]).optional(),
  claimed: z.boolean().optional(),
}).meta({ ref: "OrgStripeCheckoutSyncResponse" })
const stripePortalResponseSchema = z.object({ url: z.string() }).meta({ ref: "OrgStripePortalResponse" })
const managedModelsPolicyErrorSchema = z.object({
  error: z.enum(["managed_models_disabled_for_dpa", "managed_models_disabled_for_hipaa", "managed_models_policy_unavailable"]),
  message: z.string(),
})
const openWorkWebUnavailableSchema = z.object({
  error: z.literal("openwork_web_not_available"),
  message: z.string(),
}).meta({ ref: "OpenWorkWebUnavailableError" })

const retiredPolarBillingStatus = {
  featureGateEnabled: false,
  hasActivePlan: true,
  checkoutRequired: false,
  portalUrl: null,
  price: null,
  subscription: null,
  invoices: [],
}

function planChangeFailure(error: unknown, plan: BillingNotConfiguredProduct) {
  if (error instanceof PlanChangeError) {
    return { refused: { error: error.reason, message: PLAN_CHANGE_MESSAGES[error.reason] } }
  }
  const notConfigured = billingNotConfiguredProductForError(error, plan)
  if (notConfigured) return { notConfigured }
  throw error
}

function billingNotConfiguredResponse(product: BillingNotConfiguredProduct) {
  return { error: "billing_not_configured" as const, product, message: billingNotConfiguredMessage(product) }
}

function openWorkWebUnavailableResponse(): { error: "openwork_web_not_available"; message: string } {
  return {
    error: "openwork_web_not_available",
    message: "OpenWork Web is not available for this organization.",
  }
}

function getRequestOrigin(c: { req: { raw: Request } }) {
  const url = new URL(c.req.raw.url)
  const forwardedProto = c.req.raw.headers.get("x-forwarded-proto")?.split(",")[0]?.trim()
  const forwardedHost = c.req.raw.headers.get("x-forwarded-host")?.split(",")[0]?.trim()
  if (forwardedHost) {
    return `${forwardedProto || url.protocol.replace(/:$/, "")}://${forwardedHost}`
  }
  return `${url.protocol}//${url.host}`
}

function billingReturnUrl(c: { req: { raw: Request } }) {
  return `${getRequestOrigin(c)}/dashboard/billing`
}

function checkoutSuccessUrl(c: { req: { raw: Request } }) {
  return env.stripe.billingSuccessUrl ?? `${getRequestOrigin(c)}/dashboard/billing/stripe/checking?session_id={CHECKOUT_SESSION_ID}&return=models`
}

function openWorkWebCheckoutSuccessUrl(c: { req: { raw: Request } }) {
  const fallback = `${getRequestOrigin(c)}/dashboard/billing/stripe/checking?session_id={CHECKOUT_SESSION_ID}&return=web`
  const configured = env.stripe.billingSuccessUrl
  if (!configured) {
    return fallback
  }
  try {
    const url = new URL(configured, getRequestOrigin(c))
    url.pathname = "/dashboard/billing/stripe/checking"
    url.searchParams.set("session_id", "{CHECKOUT_SESSION_ID}")
    url.searchParams.set("return", "web")
    url.hash = ""
    return url.toString().replace("%7BCHECKOUT_SESSION_ID%7D", "{CHECKOUT_SESSION_ID}")
  } catch {
    return fallback
  }
}

function appendSeatCheckoutParams(input: string) {
  const separator = input.includes("?") ? "&" : "?"
  const sessionParam = input.includes("session_id=") ? "" : "&session_id={CHECKOUT_SESSION_ID}"
  return `${input}${separator}stripe_checkout=seat${sessionParam}`
}

function seatCheckoutReturnUrl(c: { req: { raw: Request } }) {
  const configured = env.stripe.billingSuccessUrl ?? env.stripe.billingCancelUrl
  if (!configured) {
    return billingReturnUrl(c)
  }

  try {
    const url = new URL(configured, getRequestOrigin(c))
    if (url.pathname.includes("/dashboard/billing")) {
      url.pathname = "/dashboard/billing"
    }
    url.search = ""
    url.hash = ""
    return url.toString()
  } catch {
    return billingReturnUrl(c)
  }
}

function seatCheckoutSuccessUrl(c: { req: { raw: Request } }) {
  return appendSeatCheckoutParams(seatCheckoutReturnUrl(c))
}

function checkoutCancelUrl(c: { req: { raw: Request } }) {
  return env.stripe.billingCancelUrl ?? billingReturnUrl(c)
}

function checkoutReturnOrigin(c: { req: { raw: Request } }) {
  const configured = env.stripe.billingSuccessUrl
  if (configured) {
    try {
      return new URL(configured, getRequestOrigin(c)).origin
    } catch {
    }
  }
  return getRequestOrigin(c)
}

function planCheckoutDefaults(c: { req: { raw: Request } }) {
  return {
    successUrl: defaultCheckoutReturnPageUrl(checkoutReturnOrigin(c), "plan"),
    cancelUrl: `${checkoutReturnOrigin(c)}/dashboard/billing?checkout=canceled`,
  }
}

function openWorkWebCheckoutCancelUrl(c: { req: { raw: Request } }) {
  const configured = env.stripe.billingCancelUrl
  try {
    const url = new URL(configured ?? getRequestOrigin(c), getRequestOrigin(c))
    url.pathname = "/dashboard/web"
    url.search = ""
    url.searchParams.set("stripe_checkout", "web")
    url.searchParams.set("canceled", "1")
    url.hash = ""
    return url.toString()
  } catch {
    return `${getRequestOrigin(c)}/dashboard/web?stripe_checkout=web&canceled=1`
  }
}

export function registerOrgBillingRoutes<T extends { Variables: OrgRouteVariables }>(app: Hono<T>) {
  app.get(
    "/v1/billing/web",
    describeRoute({
      tags: ["Organizations"],
      hide: true,
      summary: "Get OpenWork Web billing eligibility",
      responses: {
        200: jsonResponse("OpenWork Web billing eligibility returned successfully.", stripeBillingResponseSchema),
        401: jsonResponse("The caller must be an organization member.", unauthorizedSchema),
        404: jsonResponse("OpenWork Web is not available for this organization.", openWorkWebUnavailableSchema),
      },
    }),
    orgMemberRoute(),
    async (c) => {
      const payload = c.get("organizationContext")
      if (!isOpenWorkWebAvailableForOrganization(payload.organization.metadata)) {
        return c.json(openWorkWebUnavailableResponse(), 404)
      }
      const [web, chat] = await Promise.all([
        getOpenWorkWebBillingSummary(payload.organization.id),
        payload.features.cloudChats && getCloudChatAccess(payload.organization.id, { memberId: payload.currentMember.id }),
      ])
      const memberHasAccess = web.hasAccess && payload.currentMember.openworkWeb
      const memberCanChat = Boolean(chat && chat.hasAccess)
      const showOffers = c.req.query("offers") === "true"
      const cell = memberCanChat && (showOffers || c.req.query("chat") === "true")
        ? await chatCellCapabilities({ organizationId: payload.organization.id, userId: payload.currentMember.userId })
        : undefined
      let setup: ChatSetup | undefined
      if (memberCanChat && showOffers) {
        const org = payload.organization.id
        const [canInvite, canView, canBuy, canManageConnections, canStartComputer, canViewModels] = await Promise.all([
          hasPermission(c, "invitations.manage"), hasPermission(c, "billing.view"), hasPermission(c, "billing.manage"),
          hasPermission(c, "connections.manage"),
          payload.features.computers && memberCloudComputersAvailable() && organizationAllowsComputerWork(org),
          hasPermission(c, "inference.view"),
        ])
        const canManageBilling = canView && canBuy
        const [offers, plan, additionalMonthly] = await withPrimaryReads(() => Promise.all([
          canManageBilling && cell ? chatBillingOffers(org, payload.currentMember.id, cell) : [],
          canInvite ? getOrganizationPlanState(org) : null,
          canInvite ? chatInvitationCost(org) : null,
        ]))
        setup = {
          canManageBilling, canManageConnections, canStartComputer: Boolean(canStartComputer && cell?.fileContinuation),
          canResumeFiles: Boolean(payload.features.computers && cell?.fileContinuation),
          offers: offers.filter(offer => offer.product === "web" ? canStartComputer : canViewModels),
          invitations: plan && additionalMonthly !== null && (additionalMonthly === 0 || canManageBilling) ? {
            people: plan.users, userLimit: plan.userLimit,
            billingRequired: plan.tier === "free" && plan.userLimit !== null && plan.users >= plan.userLimit,
            additionalMonthly,
          } : null,
        }
      }
      c.header("Cache-Control", "no-store")
      return c.json({ billing: { stripe: { web: { ...web, memberHasAccess, memberCanChat, chatReady: cell === undefined ? undefined : !!cell, setup } } } })
    },
  )

  app.get(
    "/v1/billing",
    describeRoute({
      tags: ["Organizations"],
      hide: true,
      summary: "Get organization billing status",
      responses: {
        200: jsonResponse("Organization billing status returned successfully.", stripeBillingResponseSchema),
        400: jsonResponse("The requested billing summary option is invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to read billing settings.", unauthorizedSchema),
      },
    }),
    orgPermissionRoute("billing.view"),
    queryValidator(billingSummaryQuerySchema),
    async (c) => {
      const user = c.get("user")
      const payload = c.get("organizationContext")
      const email = getRequiredUserEmail(user)
      const includePortalUrl = c.req.valid("query").includePortalUrl !== "false"
        && (await requirePermission(c, "billing_portal.use")).ok
      c.header("Cache-Control", "private, no-store")
      const billing = await getOrgBillingSummary({
        organizationId: payload.organization.id,
        includePortalUrl,
        returnUrl: billingReturnUrl(c),
      })
      const polar = email ? retiredPolarBillingStatus : null

      return c.json({ billing: { ...billing, polar } })
    },
  )

  app.post(
    "/v1/billing/stripe/checkout",
    describeRoute({
      tags: ["Organizations"],
      hide: true,
      summary: "Create a Stripe Checkout session for OpenWork Models, seats, OpenWork Web or a plan",
      description: "type `plan` with `plan` team or enterprise starts per-person billing for every counted person plus `addPeople`. A workspace that already pays for a plan by card switches with POST /v1/billing/plan/change instead. `returnTo` (`desktop` or a `/dashboard/...` path) chooses where the Den return page sends the buyer; anything else is ignored.",
      responses: {
        200: jsonResponse("Stripe Checkout session created successfully.", stripeCheckoutResponseSchema),
        400: jsonResponse("The checkout request was invalid.", z.object({ error: z.literal("invalid_request") }).passthrough()),
        401: jsonResponse("The caller must be signed in to start billing.", unauthorizedSchema),
        403: jsonResponse("Billing access is denied. When an OpenWork Models subscription already exists, the billing portal URL returned instead of a checkout needs the Open the billing portal permission and a recent sign-in.", z.union([forbiddenSchema, managedModelsPolicyErrorSchema])),
        404: jsonResponse("OpenWork Web is not available for this organization.", openWorkWebUnavailableSchema),
        409: jsonResponse("The organization already pays for this plan or product.", subscriptionExistsSchema),
        503: jsonResponse("This deployment does not sell the product (missing Stripe key or price), or Managed Models policy is unavailable.", z.union([billingNotConfiguredSchema, managedModelsPolicyErrorSchema])),
      },
    }),
    orgPermissionRoute("billing.manage"),
    async (c) => {
      const user = c.get("user")
      const email = getRequiredUserEmail(user)
      if (!email) {
        return c.json({ error: "user_email_required" }, 400)
      }
      const body = await c.req.json().catch(() => ({}))
      const parsed = planCheckoutRequestSchema.safeParse(body)
      if (!parsed.success) {
        return c.json({ error: "invalid_request", details: parsed.error }, 400)
      }
      const payload = c.get("organizationContext")
      const subscriptionType = parsed.data.type ?? "inference"
      const returnTo: BillingReturnTo | null = parseBillingReturnTo(parsed.data.returnTo)
      const origin = checkoutReturnOrigin(c)
      const chatCheckout = parsed.data.chatCheckout
      if (chatCheckout && (chatCheckout.product !== subscriptionType || parsed.data.returnTo !== undefined
        || !env.gatewayOrigin || !payload.features.cloudChats || !await hasPermission(c, "billing.view")
        || (subscriptionType === "inference" && !await hasPermission(c, "inference.view"))
        || (subscriptionType === "web" && (!payload.features.computers || !memberCloudComputersAvailable()
          || !await organizationAllowsComputerWork(payload.organization.id)))
        || !(await getCloudChatAccess(payload.organization.id, { memberId: payload.currentMember.id })).hasAccess)) {
        return c.json({ error: "invalid_request", message: "Return to the original chat to review this purchase." }, 400)
      }

      if (subscriptionType === "plan") {
        const plan = parsed.data.plan
        if (!plan) {
          return c.json({ error: "invalid_request", message: "Choose the plan to buy: team or enterprise." }, 400)
        }
        const urls = checkoutReturnUrls({ origin, kind: "plan", returnTo, defaults: planCheckoutDefaults(c) })
        const result = await createPlanCheckout({
          organizationId: payload.organization.id,
          orgMemberId: payload.currentMember.id,
          email,
          name: user.name ?? email,
          plan,
          addPeople: parsed.data.addPeople ?? 0,
          successUrl: urls.successUrl,
          cancelUrl: urls.cancelUrl,
        }).catch((error: unknown) => {
          if (error instanceof PlanSubscriptionExistsError || error instanceof PlanChangeError) return error
          const product = billingNotConfiguredProductForError(error, plan)
          if (product) return { notConfigured: product }
          throw error
        })
        if (result instanceof PlanChangeError) {
          return c.json({ error: "stripe_subscription_exists" as const, message: PLAN_CHANGE_MESSAGES[result.reason] }, 409)
        }
        if (result instanceof PlanSubscriptionExistsError) {
          if (result.reason === "checkout_pending") {
            return c.json({ error: "stripe_subscription_exists" as const, message: "We couldn't confirm a single checkout for this workspace. Check Billing before starting another payment." }, 409)
          }
          return c.json({
            error: "stripe_subscription_exists" as const,
            message: result.reason === "same_plan"
              ? `This organization already pays for a plan by card. Switch to ${planName(plan)} from Billing.`
              : "Stripe is still collecting this organization's plan payment. Update the payment method from Billing.",
          }, 409)
        }
        if ("notConfigured" in result) {
          return c.json(billingNotConfiguredResponse(result.notConfigured), 503)
        }
        captureProductEvent({
          event: "den_checkout_started",
          organizationId: payload.organization.id,
          actor: { userId: payload.currentMember.userId },
          properties: { type: "plan" },
        })
        return c.json({ url: result.url })
      }

      if (subscriptionType === "web" && !isOpenWorkWebAvailableForOrganization(payload.organization.metadata)) {
        return c.json(openWorkWebUnavailableResponse(), 404)
      }
      const product: BillingNotConfiguredProduct = subscriptionType
      try {
        assertBillingProductConfigured(product)
      } catch {
        return c.json(billingNotConfiguredResponse(product), 503)
      }
      if (subscriptionType === "web") {
        const webBilling = await getOpenWorkWebBillingSummary(payload.organization.id)
        if (webBilling.complimentaryAccess) {
          return c.json({
            error: "openwork_web_complimentary_access_exists",
            message: "OpenWork Web is already included for this organization without a Stripe subscription.",
          }, 409)
        }
      }
      const createCheckoutSession = subscriptionType === "seat"
        ? createSeatCheckoutSession
        : subscriptionType === "web"
          ? createOpenWorkWebCheckout
          : createInferenceCheckoutSession
      const returnKind: BillingCheckoutReturnKind = subscriptionType === "inference" ? "models" : subscriptionType
      const urls = chatCheckout ? {
        successUrl: `${env.gatewayOrigin}/?checkout_ref=${chatCheckout.reference}&return=${returnKind}&session_id={CHECKOUT_SESSION_ID}`,
        cancelUrl: `${env.gatewayOrigin}/?checkout_ref=${chatCheckout.reference}&return=${returnKind}&checkout=canceled`,
      } : checkoutReturnUrls({
        origin,
        kind: returnKind,
        returnTo,
        defaults: {
          successUrl: subscriptionType === "seat"
            ? seatCheckoutSuccessUrl(c)
            : subscriptionType === "web"
              ? openWorkWebCheckoutSuccessUrl(c)
              : checkoutSuccessUrl(c),
          cancelUrl: subscriptionType === "web" ? openWorkWebCheckoutCancelUrl(c) : checkoutCancelUrl(c),
        },
      })
      const session = await createCheckoutSession({
        organizationId: payload.organization.id,
        orgMemberId: payload.currentMember.id,
        email,
        name: user.name ?? email,
        successUrl: urls.successUrl,
        cancelUrl: urls.cancelUrl,
        chatCheckout,
      }).catch((error) => {
        if (error instanceof CheckoutPendingError) return "pending" as const
        if (error instanceof ManagedModelsPolicyError) return error
        if (error instanceof Error && error.message === "stripe_openwork_web_subscription_exists") {
          return "subscription_exists" as const
        }
        if (error instanceof Error && error.message === "stripe_inference_subscription_exists") {
          return "inference_subscription_exists" as const
        }
        const notConfigured = billingNotConfiguredProductForError(error, product)
        if (notConfigured) return { notConfigured }
        throw error
      })
      if (session instanceof ManagedModelsPolicyError) {
        return c.json({ error: session.code, message: session.message }, session.status)
      }
      if (session === "pending" || (chatCheckout && session === "inference_subscription_exists")) {
        return c.json({
          error: "stripe_subscription_exists" as const,
          message: "Billing changed or a payment is already in progress. Check the current details before trying again.",
        }, 409)
      }
      if (session === "subscription_exists") {
        return c.json({
          error: "stripe_subscription_exists",
          message: "OpenWork Web is already subscribed for this organization. Manage it from Billing.",
        }, 409)
      }
      if (session === "inference_subscription_exists") {
        const portalAccess = await requirePermission(c, "billing_portal.use")
        if (!portalAccess.ok) {
          const failure = portalAccess.response.error === "forbidden"
            ? { ...portalAccess.response, message: INFERENCE_SUBSCRIPTION_EXISTS_PORTAL_REQUIRED_MESSAGE }
            : portalAccess.response
          return c.json(failure, orgAccessFailureStatus(failure), permissionFailureHeaders(failure))
        }
        const portal = await createInferencePortalSession({
          organizationId: payload.organization.id,
          returnUrl: billingReturnUrl(c),
        }).catch(() => null)
        if (portal?.url) {
          return c.json({ url: portal.url })
        }
        return c.json({
          error: "stripe_subscription_exists",
          message: "OpenWork Models is already subscribed for this organization. Update the payment method from Billing.",
        }, 409)
      }
      if ("notConfigured" in session) {
        return c.json(billingNotConfiguredResponse(session.notConfigured), 503)
      }
      if (!session.url) {
        throw new Error("stripe_checkout_url_missing")
      }
      captureProductEvent({
        event: "den_checkout_started",
        organizationId: payload.organization.id,
        actor: { userId: payload.currentMember.userId },
        properties: { type: subscriptionType },
      })
      return c.json({ url: session.url, ...(chatCheckout && { sessionId: session.id }) })
    },
  )

  app.get(
    "/v1/billing/plan/change",
    describeRoute({
      tags: ["Organizations"],
      hide: true,
      summary: "Preview switching the card plan",
      description: "Shows the monthly total, amount due after balances, and new account credit. Confirm within five minutes using the preview's plan, people, prorationDate, amountDueNow and creditAmount.",
      responses: {
        200: jsonResponse("What the switch costs.", planChangePreviewSchema),
        400: jsonResponse("The plan was missing or unknown.", z.object({ error: z.literal("invalid_request") }).passthrough()),
        401: jsonResponse("The caller must be signed in to manage billing.", unauthorizedSchema),
        409: jsonResponse("The workspace cannot switch plans by card now.", planChangeRefusedSchema),
        503: jsonResponse("This deployment does not sell the plan by card.", billingNotConfiguredSchema),
      },
    }),
    orgPermissionRoute("billing.manage"),
    async (c) => {
      const parsed = planChangeRequestSchema.safeParse({ plan: c.req.query("plan") })
      if (!parsed.success) {
        return c.json({ error: "invalid_request", message: "Choose the plan to switch to: team or enterprise." }, 400)
      }
      const payload = c.get("organizationContext")
      const result = await previewPlanChange({ organizationId: payload.organization.id, plan: parsed.data.plan })
        .catch((error: unknown) => planChangeFailure(error, parsed.data.plan))
      if ("refused" in result) return c.json(result.refused, 409)
      if ("notConfigured" in result) return c.json(billingNotConfiguredResponse(result.notConfigured), 503)
      return c.json(result)
    },
  )

  app.post(
    "/v1/billing/plan/change",
    describeRoute({
      tags: ["Organizations"],
      hide: true,
      summary: "Switch the card plan",
      description: "Confirms the preview on the existing subscription. A changed or expired quote requires another preview. When the charge needs another payment step, the switch waits for it and `pendingPayment` is true.",
      responses: {
        200: jsonResponse("The plan after the switch.", planChangeResultSchema),
        400: jsonResponse("The plan confirmation was missing or invalid.", z.object({ error: z.literal("invalid_request") }).passthrough()),
        401: jsonResponse("The caller must be signed in to manage billing.", unauthorizedSchema),
        409: jsonResponse("The workspace cannot switch plans by card now.", planChangeRefusedSchema),
        503: jsonResponse("This deployment does not sell the plan by card.", billingNotConfiguredSchema),
      },
    }),
    orgPermissionRoute("billing.manage"),
    async (c) => {
      const parsed = planChangeConfirmationSchema.safeParse(await c.req.json().catch(() => ({})))
      if (!parsed.success) {
        return c.json({ error: "invalid_request", message: "Review the price before confirming this plan change." }, 400)
      }
      const payload = c.get("organizationContext")
      const result = await changePlan({ organizationId: payload.organization.id, ...parsed.data })
        .catch((error: unknown) => planChangeFailure(error, parsed.data.plan))
      if ("refused" in result) return c.json(result.refused, 409)
      if ("notConfigured" in result) return c.json(billingNotConfiguredResponse(result.notConfigured), 503)
      return c.json(result)
    },
  )

  app.post(
    "/v1/billing/stripe/portal",
    describeRoute({
      tags: ["Organizations"],
      hide: true,
      summary: "Create Stripe billing portal session for OpenWork Models",
      responses: {
        200: jsonResponse("Stripe billing portal session created successfully.", stripePortalResponseSchema),
        401: jsonResponse("The caller must be signed in to manage billing.", unauthorizedSchema),
        403: jsonResponse("The caller needs the Open the billing portal permission and a recent sign-in.", forbiddenSchema),
        404: jsonResponse("The organization has no Stripe billing account yet.", notFoundSchema),
        503: jsonResponse("This deployment does not sell anything through Stripe.", billingNotConfiguredSchema),
      },
    }),
    orgPermissionRoute("billing_portal.use"),
    async (c) => {
      const payload = c.get("organizationContext")
      try {
        assertBillingProductConfigured("portal")
      } catch {
        return c.json(billingNotConfiguredResponse("portal"), 503)
      }
      const session = await createInferencePortalSession({
        organizationId: payload.organization.id,
        returnUrl: billingReturnUrl(c),
      }).catch((error: unknown) => {
        if (error instanceof Error && error.message === "stripe_customer_missing") return "customer_missing" as const
        if (billingNotConfiguredProductForError(error, "portal")) return "not_configured" as const
        throw error
      })
      if (session === "customer_missing") {
        return c.json({ error: "stripe_customer_not_found", message: "This organization has no Stripe billing account yet. Start a subscription first." }, 404)
      }
      if (session === "not_configured") {
        return c.json(billingNotConfiguredResponse("portal"), 503)
      }
      return c.json({ url: session.url })
    },
  )

  app.get(
    "/v1/billing/stripe/invoices",
    describeRoute({
      tags: ["Organizations"],
      hide: true,
      summary: "List the organization's Stripe invoices",
      description: "Finalized invoices, newest first, with Stripe's hosted invoice page and PDF links. Drafts are not listed. An organization without a Stripe billing account gets an empty list. Page with `cursor` (the previous page's `nextCursor`).",
      responses: {
        200: jsonResponse("Invoices returned successfully.", billingInvoicesResponseSchema.meta({ ref: "OrgStripeInvoicesResponse" })),
        400: jsonResponse("The query was invalid.", z.object({ error: z.literal("invalid_request") }).passthrough()),
        401: jsonResponse("The caller must be signed in to see invoices.", unauthorizedSchema),
        403: jsonResponse("The caller needs the View invoices permission and a recent sign-in.", forbiddenSchema),
        503: jsonResponse("This deployment does not sell anything through Stripe.", billingNotConfiguredSchema),
      },
    }),
    orgPermissionRoute("billing_invoices.view"),
    async (c) => {
      const parsed = billingInvoicesQuerySchema.safeParse({
        limit: c.req.query("limit"),
        cursor: c.req.query("cursor"),
      })
      if (!parsed.success) {
        return c.json({ error: "invalid_request", details: parsed.error }, 400)
      }
      try {
        assertBillingProductConfigured("portal")
      } catch {
        return c.json(billingNotConfiguredResponse("portal"), 503)
      }
      const payload = c.get("organizationContext")
      const page = await listOrganizationInvoices({
        organizationId: payload.organization.id,
        limit: parsed.data.limit ?? BILLING_INVOICES_DEFAULT_PAGE_SIZE,
        startingAfter: parsed.data.cursor ?? null,
      }).catch((error: unknown) => {
        if (billingNotConfiguredProductForError(error, "portal")) return "not_configured" as const
        if (error instanceof Error && error.message.includes("No such invoice")) return "invalid_cursor" as const
        throw error
      })
      if (page === "not_configured") {
        return c.json(billingNotConfiguredResponse("portal"), 503)
      }
      if (page === "invalid_cursor") {
        return c.json({ error: "invalid_request", message: "That page of invoices is no longer available. Start from the first page." }, 400)
      }
      c.header("Cache-Control", "no-store")
      return c.json(page)
    },
  )

  app.post(
    "/v1/billing/stripe/checkout/sync",
    describeRoute({
      tags: ["Organizations"],
      hide: true,
      summary: "Sync a completed Stripe Checkout session",
      responses: {
        200: jsonResponse("Stripe Checkout session synced successfully.", stripeCheckoutSyncResponseSchema),
        401: jsonResponse("The caller must be signed in to sync billing.", unauthorizedSchema),
        403: jsonResponse("The caller needs the Start a subscription permission and a recent sign-in.", forbiddenSchema),
        503: jsonResponse("Managed Models policy is unavailable, or this deployment does not sell anything through Stripe (product `checkout`).", z.union([managedModelsPolicyErrorSchema, billingNotConfiguredSchema])),
      },
    }),
    orgPermissionRoute("billing.manage"),
    async (c) => {
      const body = await c.req.json().catch(() => ({}))
      const parsed = stripeCheckoutSyncRequestSchema.safeParse(body)
      if (!parsed.success) {
        return c.json({ error: "invalid_request", details: parsed.error }, 400)
      }
      try {
        assertBillingProductConfigured("checkout")
      } catch {
        return c.json(billingNotConfiguredResponse("checkout"), 503)
      }
      const payload = c.get("organizationContext")
      const row = await syncStripeCheckoutSession({
        organizationId: payload.organization.id,
        memberId: payload.currentMember.id,
        ...parsed.data,
      }).catch((error) => {
        if (error instanceof CheckoutPendingError) return { synced: false, state: "pending" as const }
        if (error instanceof ManagedModelsPolicyError) return error
        if (error instanceof Error && (error.message === "stripe_checkout_session_org_mismatch" || error.message.includes("No such checkout.session"))) {
          return "org_mismatch"
        }
        if (billingNotConfiguredProductForError(error, "checkout")) return "not_configured"
        throw error
      })
      if (row instanceof ManagedModelsPolicyError) {
        return c.json({ error: row.code, message: row.message }, row.status)
      }
      if (row === "org_mismatch") {
        return c.json({ error: "stripe_checkout_session_not_found" }, 404)
      }
      if (row === "not_configured") {
        return c.json(billingNotConfiguredResponse("checkout"), 503)
      }
      return c.json(row)
    },
  )
}
