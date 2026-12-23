import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { BILLING_PLAN_TIERS, isPlanCheckoutTier, lowestPlanWith, planName, planTierRank, quotePlan } from "@openwork/types/den/billing-plans"

process.env.OPENWORK_DEV_MODE ??= "1"
process.env.DB_MODE ??= "mysql"
process.env.DATABASE_URL ??= "mysql://root:password@127.0.0.1:3306/openwork_den"
process.env.DEN_DB_ENCRYPTION_KEY ??= "local-dev-db-encryption-key-please-change-1234567890"
process.env.BETTER_AUTH_SECRET ??= "local-dev-secret-not-for-production-use!!"
process.env.BETTER_AUTH_URL ??= "http://localhost:8790"

const { checkEntitlement, getOrganizationEntitlements, planIncludesHeadlessAutomations } = await import("../src/entitlements.js")
const { isAdminSetPlan, planLimitReachedMessage } = await import("../src/organization-plan.js")
const { planTierForSubscription, reconcileOrganizationPlan } = await import("../src/billing-plans.js")

const gated = { gatingEnabled: true }
const metadataFor = (tier: string) => ({ plan: { tier, source: "manual" } })

describe("plan catalog keeps each plan's features", () => {
  test("Free has no plan features", () => {
    assert.deepEqual(getOrganizationEntitlements(metadataFor("free"), gated), {
      sso: false, desktopPolicies: false, orgControls: false, analytics: false, auditLogs: false, scim: false,
    })
    assert.equal(planIncludesHeadlessAutomations(metadataFor("free"), gated), false)
  })

  test("Team has SSO and headless automations only", () => {
    assert.deepEqual(getOrganizationEntitlements(metadataFor("team"), gated), {
      sso: true, desktopPolicies: false, orgControls: false, analytics: false, auditLogs: false, scim: false,
    })
    assert.equal(planIncludesHeadlessAutomations(metadataFor("team"), gated), true)
  })

  test("Enterprise has every feature", () => {
    assert.deepEqual(getOrganizationEntitlements(metadataFor("enterprise"), gated), {
      sso: true, desktopPolicies: true, orgControls: true, analytics: true, auditLogs: true, scim: true,
    })
    assert.equal(planIncludesHeadlessAutomations(metadataFor("enterprise"), gated), true)
  })

  test("an unknown tier is read as Free", () => {
    assert.equal(getOrganizationEntitlements(metadataFor("platinum"), gated).sso, false)
  })

  test("with gating off every plan has every feature except audit logs", () => {
    const entitlements = getOrganizationEntitlements(metadataFor("free"), { gatingEnabled: false })
    assert.equal(entitlements.sso && entitlements.desktopPolicies && entitlements.scim, true)
    assert.equal(planIncludesHeadlessAutomations(metadataFor("free"), { gatingEnabled: false }), true)
  })
})

describe("plan catalog keeps names, order and upgrade messages", () => {
  test("names and ranks", () => {
    assert.deepEqual(BILLING_PLAN_TIERS.map(planName), ["Free", "Team", "Enterprise"])
    assert.deepEqual(BILLING_PLAN_TIERS.map(planTierRank), [0, 1, 2])
  })

  test("the cheapest plan with each feature", () => {
    assert.equal(lowestPlanWith("sso"), "team")
    assert.equal(lowestPlanWith("headlessAutomations"), "team")
    assert.equal(lowestPlanWith("scim"), "enterprise")
    assert.equal(lowestPlanWith("auditLogs"), "enterprise")
  })

  test("402 messages name the cheapest plan that unlocks the feature", () => {
    const sso = checkEntitlement(metadataFor("free"), "sso", gated)
    assert.equal(sso.ok, false)
    if (!sso.ok) assert.equal(sso.response.message, "SSO / SAML requires a Team or Enterprise plan. Upgrade at openworklabs.com/pricing.")
    const scim = checkEntitlement(metadataFor("team"), "scim", gated)
    assert.equal(scim.ok, false)
    if (!scim.ok) {
      assert.equal(scim.response.plan, "enterprise")
      assert.equal(scim.response.message, "SCIM provisioning requires an Enterprise plan. Talk to us at openworklabs.com/enterprise.")
    }
    if (!sso.ok) assert.equal(sso.response.plan, "team")
  })

  test("402 sends Enterprise buyers to pricing when Enterprise is sold by card", () => {
    const scim = checkEntitlement(metadataFor("team"), "scim", { ...gated, enterpriseSoldByCard: true })
    assert.equal(scim.ok, false)
    if (!scim.ok) assert.equal(scim.response.message, "SCIM provisioning requires an Enterprise plan. Upgrade at openworklabs.com/pricing.")
  })

  test("admin-set plans and their seat message", () => {
    assert.equal(isAdminSetPlan({ tier: "free", source: "manual" }), false)
    assert.equal(isAdminSetPlan({ tier: "team", source: "manual" }), true)
    assert.equal(isAdminSetPlan({ tier: "enterprise", source: "grandfathered" }), true)
    assert.equal(isAdminSetPlan({ tier: "enterprise", source: "stripe" }), false)
    assert.match(planLimitReachedMessage({ tier: "enterprise", userLimit: 12 }), /^Your Enterprise plan includes 12 users/)
    assert.match(planLimitReachedMessage({ tier: "team", userLimit: 8 }), /^Your Team plan includes 8 users/)
  })
})

describe("Enterprise bought by card", () => {
  const prices = { team: "price_team", enterprise: "price_enterprise" }

  test("Team and Enterprise are both sold by card, at $10 and $25 per person", () => {
    assert.equal(isPlanCheckoutTier("team"), true)
    assert.equal(isPlanCheckoutTier("enterprise"), true)
    assert.equal(isPlanCheckoutTier("free"), false)
    assert.deepEqual(quotePlan({ plan: "team", people: 4 }), { people: 4, unitAmount: 1000, monthlyTotal: 4000 })
    assert.deepEqual(quotePlan({ plan: "enterprise", people: 4, addPeople: 1 }), { people: 5, unitAmount: 2500, monthlyTotal: 12500 })
  })

  test("the subscription's price decides its plan, even after a switch left Team metadata behind", () => {
    const teamMetadata = { plan_tier: "team" }
    assert.equal(planTierForSubscription({ priceId: "price_enterprise", prices, metadata: teamMetadata }), "enterprise")
    assert.equal(planTierForSubscription({ priceId: "price_team", prices, metadata: { plan_tier: "enterprise" } }), "team")
  })

  test("an unknown price falls back to the checkout metadata", () => {
    assert.equal(planTierForSubscription({ priceId: "price_retired", prices, metadata: { plan_tier: "enterprise" } }), "enterprise")
    assert.equal(planTierForSubscription({ priceId: null, prices, metadata: undefined }), "team")
  })

  test("paying for Enterprise by card sets a Stripe-sourced Enterprise plan that cancelling removes", () => {
    const paid = { tier: "enterprise", source: "stripe" } as const
    assert.deepEqual(reconcileOrganizationPlan({ current: { tier: "free", source: "default" }, status: "active", tier: "enterprise", legacyWithoutCharge: false }), paid)
    assert.deepEqual(reconcileOrganizationPlan({ current: { tier: "team", source: "stripe" }, status: "active", tier: "enterprise", legacyWithoutCharge: false }), paid)
    assert.deepEqual(reconcileOrganizationPlan({ current: paid, status: "active", tier: "team", legacyWithoutCharge: false }), { tier: "team", source: "stripe" })
    assert.equal(isAdminSetPlan(paid), false)
    assert.deepEqual(reconcileOrganizationPlan({ current: paid, status: "canceled", tier: "enterprise", legacyWithoutCharge: false }), { tier: "free", source: "default" })
  })

  test("a contract Enterprise plan is never lowered by a card subscription", () => {
    const contract = { tier: "enterprise", source: "manual" } as const
    assert.equal(reconcileOrganizationPlan({ current: contract, status: "canceled", tier: "team", legacyWithoutCharge: false }), null)
  })
})
