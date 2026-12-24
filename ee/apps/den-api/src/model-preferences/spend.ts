import type { GatewayUsageScope } from "@openwork-ee/den-db/gateway-usage-limits"
import { normalizeDenTypeId, type DenTypeId } from "@openwork-ee/utils/typeid"
import type { GatewayUsageStatus } from "@openwork/types/den/gateway-usage-limits"
import type { PreferenceMember, SpendCheck } from "@openwork/types/den/model-preferences"

export function createPreferenceSpend(reads: {
  status: (scope: GatewayUsageScope) => Promise<GatewayUsageStatus>
  hasExternalBudget: (scope: GatewayUsageScope, providerId: DenTypeId<"inferenceProvider">) => Promise<boolean>
}) {
  return async (member: PreferenceMember, providerId: string): Promise<SpendCheck> => {
    const unverified: SpendCheck = { state: "unverified", buckets: [] }
    try {
      const scope = {
        organizationId: normalizeDenTypeId("organization", member.organizationId),
        memberId: normalizeDenTypeId("member", member.memberId),
      }
      const provider = normalizeDenTypeId("inferenceProvider", providerId)
      const [status, external] = await Promise.all([
        reads.status(scope),
        reads.hasExternalBudget(scope, provider),
      ])
      if (external || status.organizationId !== scope.organizationId || status.memberId !== scope.memberId ||
        !status.providers || status.coverage.captureEnabled !== true) return unverified

      const governing = status.providers.find((entry) => entry.providerId === provider) ?? status
      return {
        state: governing.state === "blocked" ? "blocked" : "ok",
        buckets: governing.buckets.map(({ policyName, timeframe, usedMicroUsd, allowanceMicroUsd, hardLimit }) => ({
          name: policyName, timeframe, usedMicroUsd, allowanceMicroUsd, hardLimit,
        })),
      }
    } catch {
      return unverified
    }
  }
}

export const preferenceSpend = createPreferenceSpend({
  async status(scope) {
    const [{ db }, { createGatewayUsageLimits }] = await Promise.all([
      import("../db.js"), import("@openwork-ee/den-db/gateway-usage-limits"),
    ])
    return createGatewayUsageLimits(db).getStatus(scope)
  },
  async hasExternalBudget(scope, providerId) {
    const [{ db }, { and, eq }, { GatewayProviderTable: provider }, catalog] = await Promise.all([
      import("../db.js"), import("@openwork-ee/den-db/drizzle"), import("@openwork-ee/den-db/schema"), import("@openwork-ee/gateway-catalog"),
    ])
    const [row] = await db.$primary.select({ kind: provider.provider_id, settings: provider.settings }).from(provider)
      .where(and(eq(provider.id, providerId), eq(provider.organization_id, scope.organizationId), eq(provider.status, "active"))).limit(1)
    if (!row) throw new Error("spend_provider_unavailable")
    if (catalog.isTrueFoundryProviderId(row.kind)) {
      return catalog.trueFoundryBudgetAuthority(row.settings) === "provider" || !catalog.trueFoundryTracksUsageCosts(row.settings)
    }
    if (!catalog.isLiteLlmProviderId(row.kind)) return false

    const [{ withPrimaryReads }, { readMemberExternalBudgets }] = await Promise.all([
      import("../read-routing.js"), import("../routes/org/gateway-usage.js"),
    ])
    const budgets = await withPrimaryReads(() => readMemberExternalBudgets(scope.organizationId, scope.memberId))
    return budgets.some((budget) => budget.providerId === providerId)
  },
})
