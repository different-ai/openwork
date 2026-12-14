import type { AuditEntitlement } from "@openwork/types/den/audit"
import {
  BILLING_PLAN_SOURCES,
  BILLING_PLAN_TIERS,
  isBillingPlanTier,
  lowestPlanWith,
  planIncludes,
  type BillingPlanSource,
  type BillingPlanTier,
} from "@openwork/types/den/billing-plans"
import { env } from "./env.js"

export const PLAN_TIERS = BILLING_PLAN_TIERS
export type PlanTier = BillingPlanTier

export const PLAN_SOURCES = BILLING_PLAN_SOURCES
export type PlanSource = BillingPlanSource

export type OrganizationPlan = {
  tier: PlanTier
  source: PlanSource
  grandfatheredAt?: string
}

export const ENTITLEMENT_KEYS = ["sso", "desktopPolicies", "orgControls", "analytics", "auditLogs", "scim"] as const
export type EntitlementKey = (typeof ENTITLEMENT_KEYS)[number]

export type OrganizationEntitlements = Record<EntitlementKey, boolean>

export type EnterprisePlanRequiredError = {
  error: "enterprise_plan_required"
  feature: EntitlementKey
  plan: BillingPlanTier
  message: string
}

const ENTITLEMENT_FEATURE_LABELS: Record<EntitlementKey, string> = {
  sso: "SSO / SAML",
  desktopPolicies: "Desktop policies",
  orgControls: "Enforced SSO and desktop version controls",
  analytics: "Usage analytics",
  auditLogs: "Audit logs",
  scim: "SCIM provisioning",
}

type MetadataInput = Record<string, unknown> | string | null | undefined

export function enterpriseSoldByCard(): boolean {
  return Boolean(env.stripe.secretKey && env.stripe.enterprisePriceId)
}

type EntitlementOptions = {
  gatingEnabled?: boolean
  enterpriseSoldByCard?: boolean
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

function parseMetadata(input: MetadataInput): Record<string, unknown> {
  if (!input) {
    return {}
  }

  if (typeof input === "string") {
    try {
      const parsed = JSON.parse(input) as unknown
      return isRecord(parsed) ? parsed : {}
    } catch {
      return {}
    }
  }

  return isRecord(input) ? input : {}
}

function isPlanSource(value: unknown): value is PlanSource {
  return typeof value === "string" && PLAN_SOURCES.some((source) => source === value)
}

export function parseOrganizationPlan(metadata: MetadataInput): OrganizationPlan {
  const parsed = parseMetadata(metadata)
  const plan = isRecord(parsed.plan) ? parsed.plan : {}

  return {
    tier: isBillingPlanTier(plan.tier) ? plan.tier : "free",
    source: isPlanSource(plan.source) ? plan.source : "default",
    ...(typeof plan.grandfatheredAt === "string" ? { grandfatheredAt: plan.grandfatheredAt } : {}),
  }
}

export function isSandboxGrantedEnterprisePlan(metadata: MetadataInput): boolean {
  const parsed = parseMetadata(metadata)
  const plan = isRecord(parsed.plan) ? parsed.plan : {}
  const sandboxPlanEndsAt = typeof parsed.sandboxPlanEndsAt === "string" ? parsed.sandboxPlanEndsAt : null
  return (
    plan.tier === "enterprise"
    && plan.source === "manual"
    && sandboxPlanEndsAt !== null
    && plan.endsAt === sandboxPlanEndsAt
  )
}

export function getAuditEntitlement(
  metadata: MetadataInput,
  selfHostedEnabled = env.auditSelfHostedEnabled,
  deployment = env.features.deployment,
): AuditEntitlement {
  if (selfHostedEnabled) return { enabled: true, source: "self_hosted" }
  const plan = parseOrganizationPlan(metadata)
  const excludedGrant = plan.source === "grandfathered" && deployment !== "self_hosted"
  if (planIncludes(plan.tier, "auditLogs") && !excludedGrant && !isSandboxGrantedEnterprisePlan(metadata)) {
    return { enabled: true, source: "enterprise_plan" }
  }
  return { enabled: false, source: "none" }
}

export function getOrganizationEntitlements(
  metadata: MetadataInput,
  options: EntitlementOptions = {},
): OrganizationEntitlements {
  const gatingEnabled = options.gatingEnabled ?? env.planGatingEnabled
  const tier = parseOrganizationPlan(metadata).tier
  const entitled = (key: EntitlementKey) => !gatingEnabled || planIncludes(tier, key)

  return {
    sso: entitled("sso"),
    desktopPolicies: entitled("desktopPolicies"),
    orgControls: entitled("orgControls"),
    analytics: entitled("analytics"),
    auditLogs: getAuditEntitlement(metadata).enabled,
    scim: entitled("scim"),
  }
}

export function planIncludesHeadlessAutomations(metadata: MetadataInput, options: EntitlementOptions = {}): boolean {
  const gatingEnabled = options.gatingEnabled ?? env.planGatingEnabled
  return !gatingEnabled || planIncludes(parseOrganizationPlan(metadata).tier, "headlessAutomations")
}

export function checkEntitlement(
  metadata: MetadataInput,
  key: EntitlementKey,
  options: EntitlementOptions = {},
): { ok: true } | { ok: false; status: 402; response: EnterprisePlanRequiredError } {
  if (getOrganizationEntitlements(metadata, options)[key]) {
    return { ok: true }
  }

  const plan = lowestPlanWith(key) ?? "enterprise"
  const soldByCard = options.enterpriseSoldByCard ?? enterpriseSoldByCard()
  const label = ENTITLEMENT_FEATURE_LABELS[key]
  return {
    ok: false,
    status: 402,
    response: {
      error: "enterprise_plan_required",
      feature: key,
      plan,
      message:
        plan === "team"
          ? `${label} requires a Team or Enterprise plan. Upgrade at openworklabs.com/pricing.`
          : soldByCard
            ? `${label} requires an Enterprise plan. Upgrade at openworklabs.com/pricing.`
            : `${label} requires an Enterprise plan. Talk to us at openworklabs.com/enterprise.`,
    },
  }
}
