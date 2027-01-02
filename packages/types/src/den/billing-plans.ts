import { z } from "zod";

/**
 * Plans, per-person prices, checkout return targets and the billing response
 * shapes Den API sends and Den web reads (ENG-874). One module so the server
 * and the browser can never disagree about a price or a safe return path.
 */

export const BILLING_PLAN_TIERS = ["free", "team", "enterprise"] as const;
export type BillingPlanTier = (typeof BILLING_PLAN_TIERS)[number];
export const BILLING_PLAN_SOURCES = ["default", "stripe", "manual", "grandfathered"] as const;
export type BillingPlanSource = (typeof BILLING_PLAN_SOURCES)[number];

/**
 * Plans a billing admin can buy by card. Enterprise is also sold as a contract
 * that a platform admin sets in /admin › Billing and OpenWork invoices.
 */
export const PLAN_CHECKOUT_TIERS = ["team", "enterprise"] as const;
export type PlanCheckoutTier = (typeof PLAN_CHECKOUT_TIERS)[number];

/** Team: $10 for every person once the workspace passes its free people. */
export const TEAM_PLAN_UNIT_AMOUNT = 1000;
/** Enterprise bought by card: $25 for every person. */
export const ENTERPRISE_PLAN_UNIT_AMOUNT = 2500;
export const PLAN_CURRENCY = "usd";
export const PLAN_INTERVAL = "month";
/** Most people one plan checkout may add on top of the people already counted. */
export const PLAN_MAX_ADD_PEOPLE = 50;

/** What a plan can include. The first six are the organization entitlements Den reports; `headlessAutomations` runs automations without a desktop. */
export const PLAN_FEATURES = ["sso", "desktopPolicies", "orgControls", "analytics", "auditLogs", "scim", "headlessAutomations"] as const;
export type PlanFeature = (typeof PLAN_FEATURES)[number];

export type BillingPlanDefinition = {
  name: string;
  rank: number;
  features: readonly PlanFeature[];
  unitAmount: number | null;
};

/**
 * Every plan in one place: its name, its order, and what it includes. Code
 * that needs to know about a plan reads it here instead of comparing tier
 * names, so adding a plan is one entry.
 */
export const BILLING_PLANS: Readonly<Record<BillingPlanTier, BillingPlanDefinition>> = {
  free: { name: "Free", rank: 0, features: [], unitAmount: null },
  team: { name: "Team", rank: 1, features: ["sso", "headlessAutomations"], unitAmount: TEAM_PLAN_UNIT_AMOUNT },
  enterprise: {
    name: "Enterprise",
    rank: 2,
    features: ["sso", "desktopPolicies", "orgControls", "analytics", "auditLogs", "scim", "headlessAutomations"],
    unitAmount: ENTERPRISE_PLAN_UNIT_AMOUNT,
  },
};

export function isBillingPlanTier(value: unknown): value is BillingPlanTier {
  return typeof value === "string" && BILLING_PLAN_TIERS.some((tier) => tier === value);
}

/** The plan's display name, such as "Team". */
export function planName(tier: BillingPlanTier): string {
  return BILLING_PLANS[tier].name;
}

/** free < team < enterprise. */
export function planTierRank(tier: BillingPlanTier): number {
  return BILLING_PLANS[tier].rank;
}

export function planIncludes(tier: BillingPlanTier, feature: PlanFeature): boolean {
  return BILLING_PLANS[tier].features.includes(feature);
}

/** The cheapest plan that includes the feature, or null when no plan does. */
export function lowestPlanWith(feature: PlanFeature): BillingPlanTier | null {
  const tiers = BILLING_PLAN_TIERS.filter((tier) => planIncludes(tier, feature));
  return tiers.sort((a, b) => planTierRank(a) - planTierRank(b))[0] ?? null;
}

export function isPlanCheckoutTier(value: unknown): value is PlanCheckoutTier {
  return PLAN_CHECKOUT_TIERS.some((tier) => tier === value);
}

/** A card plan's price per person per month in cents. */
export function planUnitAmount(plan: PlanCheckoutTier): number {
  return BILLING_PLANS[plan].unitAmount ?? 0;
}

function wholeCount(value: number, max = Number.MAX_SAFE_INTEGER): number {
  return Number.isFinite(value) ? Math.min(max, Math.max(0, Math.floor(value))) : 0;
}

export type PlanQuote = { people: number; unitAmount: number; monthlyTotal: number };

/**
 * What a plan costs per month: every counted person (joined and invited) plus
 * the people being added, at the plan's per-person price. Never fewer than one.
 */
export function quotePlan(input: {
  plan: PlanCheckoutTier;
  people: number;
  addPeople?: number;
}): PlanQuote {
  const people = Math.max(1, wholeCount(input.people) + wholeCount(input.addPeople ?? 0, PLAN_MAX_ADD_PEOPLE));
  const unitAmount = planUnitAmount(input.plan);
  return { people, unitAmount, monthlyTotal: people * unitAmount };
}

/** Show "Back to OpenWork Desktop" after paying instead of returning to a Den page. */
export const BILLING_RETURN_DESKTOP = "desktop";
export type BillingReturnTo = typeof BILLING_RETURN_DESKTOP | `/dashboard/${string}`;
export const BILLING_RETURN_TO_MAX_LENGTH = 256;
/** Which product a Stripe return page is confirming. */
export const BILLING_CHECKOUT_RETURN_KINDS = ["models", "web", "seat", "plan"] as const;
export type BillingCheckoutReturnKind = (typeof BILLING_CHECKOUT_RETURN_KINDS)[number];

const RETURN_TO_PARSE_BASE = "https://den.invalid";

function isDashboardPath(value: string): value is `/dashboard/${string}` {
  return value.startsWith("/dashboard/");
}

/**
 * The only places a checkout may send someone back to: `desktop`, or a Den
 * dashboard path (optionally with a query). Anything else (other origins,
 * protocol-relative `//`, backslashes, dot segments, encoded or control
 * characters, fragments, over 256 characters) is refused with `null`, and the
 * caller falls back to its own default.
 */
export function parseBillingReturnTo(value: unknown): BillingReturnTo | null {
  if (typeof value !== "string" || value.length === 0 || value.length > BILLING_RETURN_TO_MAX_LENGTH) return null;
  if (value === BILLING_RETURN_DESKTOP) return BILLING_RETURN_DESKTOP;
  if (!isDashboardPath(value)) return null;
  if (value.includes("//") || value.includes("\\") || value.includes("#")) return null;
  if (!/^[\x21-\x7e]+$/.test(value)) return null;
  let parsed: URL;
  try {
    parsed = new URL(value, RETURN_TO_PARSE_BASE);
  } catch {
    return null;
  }
  if (parsed.origin !== RETURN_TO_PARSE_BASE || `${parsed.pathname}${parsed.search}` !== value) return null;
  return isDashboardPath(parsed.pathname) ? value : null;
}

/** Appends query parameters to a validated dashboard path. */
export function withReturnParams(path: `/dashboard/${string}`, params: Record<string, string>): string {
  const url = new URL(path, RETURN_TO_PARSE_BASE);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return `${url.pathname}${url.search}`;
}

export const BILLING_NOT_CONFIGURED_PRODUCTS = ["seat", "inference", "web", "team", "enterprise", "portal", "checkout"] as const;
export type BillingNotConfiguredProduct = (typeof BILLING_NOT_CONFIGURED_PRODUCTS)[number];

const BILLING_NOT_CONFIGURED_MESSAGES: Record<BillingNotConfiguredProduct, string> = {
  inference: "OpenWork Models isn't sold on this deployment.",
  seat: "Paid seats aren't sold on this deployment.",
  web: "OpenWork Web isn't sold on this deployment.",
  team: "The Team plan isn't sold on this deployment.",
  enterprise: "The Enterprise plan isn't sold by card on this deployment.",
  portal: "Billing isn't set up on this deployment.",
  checkout: "Billing isn't set up on this deployment.",
};

export function billingNotConfiguredMessage(product: BillingNotConfiguredProduct): string {
  return BILLING_NOT_CONFIGURED_MESSAGES[product];
}

export const billingNotConfiguredErrorSchema = z.object({
  error: z.literal("billing_not_configured"),
  product: z.enum(BILLING_NOT_CONFIGURED_PRODUCTS),
  message: z.string(),
});
export type BillingNotConfiguredError = z.infer<typeof billingNotConfiguredErrorSchema>;

export const chatProductSchema = z.enum(["web", "inference"]);
export const chatOfferSchema = z.object({
  product: chatProductSchema,
  quantity: z.number().int().positive(),
  unitAmount: z.number().int().positive(),
  otherMonthlyTotal: z.number().int().nonnegative(),
  currency: z.literal("usd"),
  interval: z.literal("month"),
});
export type ChatOffer = z.infer<typeof chatOfferSchema>;
export const chatCheckoutSchema = chatOfferSchema.extend({ reference: z.string().uuid() });
export type ChatCheckout = z.infer<typeof chatCheckoutSchema>;
export const chatSetupSchema = z.object({
  offers: z.array(chatOfferSchema),
  canManageBilling: z.boolean(),
  canManageConnections: z.boolean(),
  canStartComputer: z.boolean(),
  canResumeFiles: z.boolean(),
  invitations: z.object({
    people: z.number().int().nonnegative(),
    userLimit: z.number().int().positive().nullable(),
    additionalMonthly: z.number().int().nonnegative().nullable(),
    billingRequired: z.boolean(),
  }).nullable(),
});
export type ChatSetup = z.infer<typeof chatSetupSchema>;
export const chatReceiptSchema = z.object({
  synced: z.boolean(),
  state: z.enum(["open", "pending", "confirmed", "expired", "failed", "superseded"]),
  claimed: z.boolean().optional(),
});
export type ChatReceipt = z.infer<typeof chatReceiptSchema>;

export const planCheckoutRequestSchema = z.object({
  type: z.enum(["inference", "seat", "web", "plan"]).optional(),
  plan: z.enum(PLAN_CHECKOUT_TIERS).optional(),
  addPeople: z.number().int().min(0).max(PLAN_MAX_ADD_PEOPLE).optional(),
  returnTo: z.string().max(2048).optional(),
  chatCheckout: chatCheckoutSchema.optional(),
});
export type PlanCheckoutRequest = z.infer<typeof planCheckoutRequestSchema>;

export const checkoutStartResponseSchema = z.object({
  url: z.string(),
  sessionId: z.string().optional(),
  completed: z.boolean().optional(),
});
export type CheckoutStartResponse = z.infer<typeof checkoutStartResponseSchema>;

/** Who pays for the organization's plan: nobody (Free, or set by a platform admin and invoiced), or a plan subscription in Stripe. */
export const PLAN_PAID_BY = ["none", "stripe"] as const;
export type PlanPaidBy = (typeof PLAN_PAID_BY)[number];

/** A calendar date, `YYYY-MM-DD`, such as the optional end of a plan a platform admin set. */
export const planEndDateSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, "Use a date such as 2026-11-22.");

/**
 * An organization's plan as every check sees it: the one rule that decides how
 * many users it may have. `userLimit` is null when nothing limits it (a paid
 * Stripe plan bills every user, or the deployment does not gate seats).
 * `endsAt` is display only: nothing changes when it passes.
 */
export const organizationPlanStateSchema = z.object({
  tier: z.enum(BILLING_PLAN_TIERS),
  source: z.enum(BILLING_PLAN_SOURCES),
  contracted: z.boolean().optional(),
  paidBy: z.enum(PLAN_PAID_BY),
  users: z.number().int().nonnegative(),
  userLimit: z.number().int().positive().nullable(),
  seats: z.number().int().positive().nullable(),
  endsAt: planEndDateSchema.nullable(),
  ended: z.boolean(),
}).meta({ ref: "OrganizationPlanState" });
export type OrganizationPlanState = z.infer<typeof organizationPlanStateSchema>;

export const billingPlanSummarySchema = z.object({
  tier: z.enum(BILLING_PLAN_TIERS),
  source: z.enum(BILLING_PLAN_SOURCES),
  contracted: z.boolean().optional(),
  people: z.number().int(),
  joined: z.number().int(),
  invited: z.number().int(),
  freeSeatCount: z.number().int(),
  userLimit: z.number().int().nullable().default(null),
  endsAt: z.string().nullable().default(null),
});
export type BillingPlanSummary = z.infer<typeof billingPlanSummarySchema>;

const planOfferSchema = z.object({
  available: z.boolean(),
  unitAmount: z.number().int(),
  currency: z.string(),
  interval: z.string(),
});
export const billingPlansSchema = z.object({
  team: planOfferSchema,
  enterprise: planOfferSchema,
});
export type BillingPlans = z.infer<typeof billingPlansSchema>;
export type BillingPlanOffer = z.infer<typeof planOfferSchema>;

/** Attached to the 402 an invitation gets when the workspace has used its free people. */
export const seatPlanQuoteSchema = z.object({
  plan: z.literal("team"),
  people: z.number().int(),
  joined: z.number().int(),
  invited: z.number().int(),
  unitAmount: z.number().int(),
  monthlyTotal: z.number().int(),
  currency: z.string(),
  interval: z.string(),
  available: z.boolean(),
});
export type SeatPlanQuote = z.infer<typeof seatPlanQuoteSchema>;

export const planChangeRequestSchema = z.object({
  plan: z.enum(PLAN_CHECKOUT_TIERS),
});
export type PlanChangeRequest = z.infer<typeof planChangeRequestSchema>;

export const planChangeConfirmationSchema = planChangeRequestSchema.extend({
  prorationDate: z.number().int().positive(),
  people: z.number().int().positive(),
  amountDueNow: z.number().int().nonnegative(),
  creditAmount: z.number().int().nonnegative(),
});
export type PlanChangeConfirmation = z.infer<typeof planChangeConfirmationSchema>;

export const planChangePreviewSchema = planChangeConfirmationSchema.extend({
  from: z.enum(PLAN_CHECKOUT_TIERS),
  unitAmount: z.number().int(),
  monthlyTotal: z.number().int(),
  previousMonthlyTotal: z.number().int(),
  currency: z.string(),
  interval: z.string(),
  nextChargeAt: z.string().nullable(),
}).meta({ ref: "PlanChangePreview" });
export type PlanChangePreview = z.infer<typeof planChangePreviewSchema>;

export const planChangeResultSchema = z.object({
  plan: z.enum(BILLING_PLAN_TIERS),
  pendingPayment: z.boolean(),
}).meta({ ref: "PlanChangeResult" });
export type PlanChangeResult = z.infer<typeof planChangeResultSchema>;
