import { and, eq, gte, inArray, lt } from "@openwork-ee/den-db/drizzle"
import { AutomationRunTable, AutomationTable } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { gatewayUsagePeriod } from "@openwork/types/den/gateway-usage-limits"
import type { PersonalAgentSpend } from "@openwork/types/den/personal-agents"
import { db } from "../db.js"
import { organizationFeatureEnabled } from "../features.js"
import { personalAgentOrgPolicy } from "./permissions-policy.js"

export type PersonalAgentBudgets = { agentId: string; ownerBudgetMicros: number | null; adminBudgetMicros: number | null; adminWeeklyBudgetMicros: number | null }

function lowest(limits: readonly (number | null)[]): number | null {
  const set = limits.filter((limit) => limit !== null)
  return set.length ? Math.min(...set) : null
}

export async function personalAgentSpend(organizationId: string, agents: readonly PersonalAgentBudgets[]): Promise<Map<string, PersonalAgentSpend>> {
  if (!agents.length) return new Map()
  const now = new Date()
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1))
  const weekly = await organizationFeatureEnabled(organizationId, "agentWeeklyBudgets")
  const week = weekly ? gatewayUsagePeriod("week", now) : null
  const from = week && week.start < start ? week.start : start
  const until = week && week.end > end ? week.end : end
  const [policy, runs] = await Promise.all([
    personalAgentOrgPolicy(organizationId),
    db.$primary.select({ agentId: AutomationTable.agent_id, usage: AutomationRunTable.usage, createdAt: AutomationRunTable.created_at })
      .from(AutomationTable).innerJoin(AutomationRunTable, eq(AutomationRunTable.automation_id, AutomationTable.id))
      .where(and(eq(AutomationTable.organization_id, normalizeDenTypeId("organization", organizationId)),
        inArray(AutomationTable.agent_id, agents.map(({ agentId }) => normalizeDenTypeId("personalAgent", agentId))),
        gte(AutomationRunTable.created_at, from), lt(AutomationRunTable.created_at, until))),
  ])
  const totals = new Map<string, { monthMicros: number; weekMicros: number; unpricedTokens: number }>()
  for (const run of runs) {
    if (!run.agentId) continue
    const total = totals.get(run.agentId) ?? { monthMicros: 0, weekMicros: 0, unpricedTokens: 0 }
    const inMonth = run.createdAt >= start && run.createdAt < end
    const inWeek = week !== null && run.createdAt >= week.start && run.createdAt < week.end
    if (run.usage.costMicros !== null) {
      if (inMonth) total.monthMicros += run.usage.costMicros
      if (inWeek) total.weekMicros += run.usage.costMicros
    } else if (inMonth) {
      total.unpricedTokens += (run.usage.inputTokens ?? 0) + (run.usage.outputTokens ?? 0)
    }
    totals.set(run.agentId, total)
  }
  return new Map(agents.map(({ agentId, ownerBudgetMicros, adminBudgetMicros, adminWeeklyBudgetMicros }) => {
    const budgetMicros = lowest([ownerBudgetMicros, adminBudgetMicros, policy?.monthly_budget_micros ?? null])
    const { monthMicros, weekMicros, unpricedTokens } = totals.get(agentId) ?? { monthMicros: 0, weekMicros: 0, unpricedTokens: 0 }
    const spend: PersonalAgentSpend = { monthMicros, unpricedTokens, budgetMicros, ownerBudgetMicros, adminBudgetMicros, overBudget: budgetMicros !== null && monthMicros >= budgetMicros }
    if (!week) return [agentId, spend]
    const weeklyBudgetMicros = lowest([adminWeeklyBudgetMicros, policy?.weekly_budget_micros ?? null])
    return [agentId, { ...spend, weekMicros, weeklyBudgetMicros, adminWeeklyBudgetMicros, overWeeklyBudget: weeklyBudgetMicros !== null && weekMicros >= weeklyBudgetMicros }]
  }))
}
