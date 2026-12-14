import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { BILLING_PLAN_TIERS, lowestPlanWith, planName, planTierRank } from "@openwork/types/den/billing-plans"

process.env.OPENWORK_DEV_MODE ??= "1"
process.env.DB_MODE ??= "mysql"
process.env.DATABASE_URL ??= "mysql://root:password@127.0.0.1:3306/openwork_den"
process.env.DEN_DB_ENCRYPTION_KEY ??= "local-dev-db-encryption-key-please-change-1234567890"
process.env.BETTER_AUTH_SECRET ??= "local-dev-secret-not-for-production-use!!"
process.env.BETTER_AUTH_URL ??= "http://localhost:8790"

const { checkEntitlement, getOrganizationEntitlements, planIncludesHeadlessAutomations } = await import("../src/entitlements.js")
const { isAdminSetPlan, planLimitReachedMessage } = await import("../src/organization-plan.js")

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
    if (!scim.ok) assert.equal(scim.response.message, "SCIM provisioning requires an Enterprise plan. Talk to us at openworklabs.com/enterprise.")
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
