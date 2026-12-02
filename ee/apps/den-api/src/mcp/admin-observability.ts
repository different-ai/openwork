import { and, count, desc, eq, gte, inArray, isNotNull, isNull, lte, or, sql } from "@openwork-ee/den-db/drizzle"
import {
  AuthUserTable,
  AutomationRunEventTable,
  AutomationRunTable,
  AutomationTable,
  CloudCodingPullRequestTable,
  CloudCodingPushApprovalTable,
  HARNESS_FEEDBACK_THEMES,
  HarnessFeedbackGroupTable,
  HarnessFeedbackReportTable,
  MemberTable,
  OrganizationTable,
  PersonalAgentChatTurnTable,
  PersonalAgentConversationTable,
  PersonalAgentRevisionTable,
  PersonalAgentTable,
  SupportTriageThreadTable,
  WorkflowRunTable,
} from "@openwork-ee/den-db/schema"
import { isDenTypeId, normalizeDenTypeId, type DenTypeId } from "@openwork-ee/utils/typeid"
import { z } from "zod"
import { db } from "../db.js"
import { env } from "../env.js"
import { harnessFeedbackOrganizationIds } from "../harness-feedback/access.js"
import { listHarnessFeedback, readHarnessFeedbackGroup } from "../harness-feedback/repository.js"
import { personalAgentSpend } from "../personal-agents/spend.js"

const DAY_MS = 86_400_000

function fromUnixMs(epochMs: number) {
  return sql`from_unixtime(${epochMs / 1000})`
}

function microsToUsd(micros: number | null | undefined): number | null {
  if (micros === null || micros === undefined || !Number.isFinite(micros)) return null
  return Math.round((micros / 1_000_000) * 10_000) / 10_000
}

function isMissingTable(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false
  if ("code" in error && error.code === "ER_NO_SUCH_TABLE") return true
  if ("message" in error && typeof error.message === "string" && /table '.*' doesn't exist/i.test(error.message)) return true
  return "cause" in error ? isMissingTable(error.cause) : false
}

async function safeTable<T>(fallback: T, query: () => Promise<T>): Promise<T> {
  try {
    return await query()
  } catch (error) {
    if (isMissingTable(error)) return fallback
    throw error
  }
}

async function resolveOptionalOrg(org?: string): Promise<DenTypeId<"organization"> | null> {
  const input = org?.trim()
  if (!input) return null
  if (isDenTypeId("organization", input)) {
    const id = normalizeDenTypeId("organization", input)
    const [found] = await db.select({ id: OrganizationTable.id }).from(OrganizationTable).where(eq(OrganizationTable.id, id)).limit(1)
    if (!found) throw new Error(`No organization matching "${org}".`)
    return found.id
  }
  const matches = await db.select({ id: OrganizationTable.id, slug: OrganizationTable.slug, name: OrganizationTable.name })
    .from(OrganizationTable)
    .where(or(eq(OrganizationTable.slug, input), sql`${OrganizationTable.name} LIKE ${`%${input}%`}`))
    .limit(5)
  const exact = matches.find((row) => row.slug.toLowerCase() === input.toLowerCase() || row.name.toLowerCase() === input.toLowerCase())
  if (exact) return exact.id
  if (matches.length === 1 && matches[0]) return matches[0].id
  if (matches.length > 1) {
    throw new Error(`Multiple organizations match "${org}": ${matches.map((row) => `${row.name} (${row.id})`).join(", ")}. Pass an exact org_... id or slug.`)
  }
  throw new Error(`No organization matching "${org}".`)
}

export const reviewInboxInputSchema = z.object({
  org: z.string().trim().min(1).max(200).optional().describe("Optional organization id (org_...), slug or name. Omit to inspect harness-enabled organizations (plus platform-wide triage counts)."),
  allOrgs: z.boolean().optional().describe("When true and org is omitted, include pending push approvals and failing routines across all organizations."),
  limit: z.number().int().min(1).max(100).default(25).describe("Maximum items per section (1-100, default 25)."),
})

export async function readAdminReviewInbox(input: z.infer<typeof reviewInboxInputSchema>) {
  const targetOrgId = await resolveOptionalOrg(input.org)
  const harnessOrgIds = await safeTable<DenTypeId<"organization">[]>([], () => harnessFeedbackOrganizationIds())
  const scopedOrgIds = targetOrgId ? [targetOrgId] : input.allOrgs ? null : harnessOrgIds
  const now = new Date()
  const webBase = env.webUrl.replace(/\/+$/, "")

  const [pendingApprovals, failingAutomations, pausedOrCappedAgents, harnessBacklog, supportBacklog] = await Promise.all([
    safeTable([], async () => {
      if (scopedOrgIds && scopedOrgIds.length === 0) return []
      const rows = await db.select({
        id: CloudCodingPushApprovalTable.id,
        organizationId: CloudCodingPushApprovalTable.organizationId,
        taskId: CloudCodingPushApprovalTable.taskId,
        repositoryFullName: CloudCodingPushApprovalTable.repositoryFullName,
        branch: CloudCodingPushApprovalTable.branch,
        baseBranch: CloudCodingPushApprovalTable.baseBranch,
        title: CloudCodingPushApprovalTable.title,
        authorName: CloudCodingPushApprovalTable.authorName,
        status: CloudCodingPushApprovalTable.status,
        summary: CloudCodingPushApprovalTable.summary,
        createdAt: CloudCodingPushApprovalTable.createdAt,
        expiresAt: CloudCodingPushApprovalTable.expiresAt,
      }).from(CloudCodingPushApprovalTable).where(and(
        scopedOrgIds ? inArray(CloudCodingPushApprovalTable.organizationId, scopedOrgIds) : undefined,
        inArray(CloudCodingPushApprovalTable.status, ["pending", "approved"]),
        gte(CloudCodingPushApprovalTable.expiresAt, fromUnixMs(now.getTime())),
      )).orderBy(desc(CloudCodingPushApprovalTable.createdAt)).limit(input.limit)
      return rows.map((row) => ({
        approvalId: row.id,
        organizationId: row.organizationId,
        taskId: row.taskId,
        status: row.status,
        repository: row.repositoryFullName,
        branch: row.branch,
        baseBranch: row.baseBranch,
        title: row.title,
        requestedBy: row.authorName,
        fileCount: row.summary.fileCount,
        tests: row.summary.tests,
        requestedAt: row.createdAt.toISOString(),
        expiresAt: row.expiresAt.toISOString(),
        approvalUrl: `${webBase}/dashboard/cloud-coding/approvals/${row.id}`,
      }))
    }),
    safeTable([], async () => {
      if (scopedOrgIds && scopedOrgIds.length === 0) return []
      const since = new Date(now.getTime() - 7 * DAY_MS)
      const failedRuns = await db.select({
        automationId: AutomationTable.id,
        organizationId: AutomationTable.organization_id,
        name: AutomationTable.name,
        state: AutomationTable.state,
        agentId: AutomationTable.agent_id,
        needsAttentionReason: AutomationTable.needs_attention_reason,
        runId: AutomationRunTable.id,
        error: AutomationRunTable.error,
        finishedAt: AutomationRunTable.finished_at,
        createdAt: AutomationRunTable.created_at,
      }).from(AutomationRunTable)
        .innerJoin(AutomationTable, eq(AutomationTable.id, AutomationRunTable.automation_id))
        .where(and(
          scopedOrgIds ? inArray(AutomationTable.organization_id, scopedOrgIds) : undefined,
          isNull(AutomationTable.archived_at),
          eq(AutomationRunTable.status, "failed"),
          gte(AutomationRunTable.created_at, fromUnixMs(since.getTime())),
        ))
        .orderBy(desc(AutomationRunTable.created_at))
        .limit(input.limit * 4)

      const grouped = new Map<string, {
        automationId: string
        organizationId: string
        name: string
        kind: "agent_routine" | "automation"
        agentId: string | null
        state: string
        needsAttentionReason: unknown
        failedRunsLast7d: number
        latestFailedRunId: string
        latestErrorCode: string | null
        latestFailedAt: string
      }>()
      for (const row of failedRuns) {
        const existing = grouped.get(row.automationId)
        if (existing) {
          existing.failedRunsLast7d += 1
          continue
        }
        grouped.set(row.automationId, {
          automationId: row.automationId,
          organizationId: row.organizationId,
          name: row.name,
          kind: row.agentId ? "agent_routine" : "automation",
          agentId: row.agentId,
          state: row.state,
          needsAttentionReason: row.needsAttentionReason ?? null,
          failedRunsLast7d: 1,
          latestFailedRunId: row.runId,
          latestErrorCode: row.error?.code ?? null,
          latestFailedAt: (row.finishedAt ?? row.createdAt).toISOString(),
        })
      }
      return [...grouped.values()].slice(0, input.limit)
    }),
    safeTable([], async () => {
      if (scopedOrgIds && scopedOrgIds.length === 0) return []
      const agents = await db.select({
        id: PersonalAgentTable.id,
        organizationId: PersonalAgentTable.organization_id,
        name: PersonalAgentTable.name,
        pausedAt: PersonalAgentTable.paused_at,
        adminBudgetMicros: PersonalAgentTable.admin_monthly_budget_micros,
        ownerBudgetMicros: PersonalAgentRevisionTable.monthly_budget_micros,
      }).from(PersonalAgentTable)
        .innerJoin(PersonalAgentRevisionTable, eq(PersonalAgentRevisionTable.id, PersonalAgentTable.current_revision_id))
        .where(and(
          scopedOrgIds ? inArray(PersonalAgentTable.organization_id, scopedOrgIds) : undefined,
          eq(PersonalAgentTable.state, "active"),
        ))
        .limit(200)
      const byOrg = new Map<string, typeof agents>()
      for (const agent of agents) {
        const list = byOrg.get(agent.organizationId) ?? []
        list.push(agent)
        byOrg.set(agent.organizationId, list)
      }
      const attention: Array<{
        agentId: string
        organizationId: string
        name: string
        paused: boolean
        overBudget: boolean
        monthlySpendUsd: number | null
        monthlyBudgetUsd: number | null
      }> = []
      for (const [orgId, orgAgents] of byOrg) {
        const spendMap = await personalAgentSpend(orgId, orgAgents.map((agent) => ({
          agentId: agent.id,
          ownerBudgetMicros: agent.ownerBudgetMicros,
          adminBudgetMicros: agent.adminBudgetMicros,
        })))
        for (const agent of orgAgents) {
          const spend = spendMap.get(agent.id)
          const paused = agent.pausedAt !== null
          const overBudget = spend?.overBudget === true
          if (!paused && !overBudget) continue
          attention.push({
            agentId: agent.id,
            organizationId: orgId,
            name: agent.name,
            paused,
            overBudget,
            monthlySpendUsd: microsToUsd(spend?.monthMicros),
            monthlyBudgetUsd: microsToUsd(spend?.budgetMicros),
          })
        }
      }
      return attention.slice(0, input.limit)
    }),
    safeTable({ pending: 0, needsReview: 0, failedNotifyGroups: 0 }, async () => {
      const orgFilter = targetOrgId ? [targetOrgId] : harnessOrgIds
      if (orgFilter.length === 0) return { pending: 0, needsReview: 0, failedNotifyGroups: 0 }
      const [[reportsRow], [groupsRow]] = await Promise.all([
        db.select({
          pending: count(sql`case when ${HarnessFeedbackReportTable.state} = 'pending' then 1 end`),
          needsReview: count(sql`case when ${HarnessFeedbackReportTable.state} = 'needs_review' then 1 end`),
        }).from(HarnessFeedbackReportTable).where(inArray(HarnessFeedbackReportTable.organizationId, orgFilter)),
        db.select({
          failedNotifyGroups: count(sql`case when ${HarnessFeedbackGroupTable.notifyState} = 'failed' then 1 end`),
        }).from(HarnessFeedbackGroupTable).where(inArray(HarnessFeedbackGroupTable.organizationId, orgFilter)),
      ])
      return {
        pending: reportsRow?.pending ?? 0,
        needsReview: reportsRow?.needsReview ?? 0,
        failedNotifyGroups: groupsRow?.failedNotifyGroups ?? 0,
      }
    }),
    safeTable({ pending: 0, needsReview: 0, failedDelivery: 0 }, async () => {
      const [row] = await db.select({
        pending: count(sql`case when ${SupportTriageThreadTable.status} in ('pending', 'processing') then 1 end`),
        needsReview: count(sql`case when ${SupportTriageThreadTable.category} = 'needs_review' then 1 end`),
        failedDelivery: count(sql`case when ${SupportTriageThreadTable.status} = 'failed' or ${SupportTriageThreadTable.slackState} = 'failed' then 1 end`),
      }).from(SupportTriageThreadTable)
      return {
        pending: row?.pending ?? 0,
        needsReview: row?.needsReview ?? 0,
        failedDelivery: row?.failedDelivery ?? 0,
      }
    }),
  ])

  return {
    generatedAt: now.toISOString(),
    scope: targetOrgId ? { kind: "organization", organizationId: targetOrgId } : input.allOrgs ? { kind: "all_organizations" } : { kind: "harness_enabled_organizations", organizationIds: harnessOrgIds },
    summary: {
      pendingPushApprovals: pendingApprovals.length,
      failingRoutinesAndAutomations: failingAutomations.length,
      attentionAgents: pausedOrCappedAgents.length,
      harnessNeedsReview: harnessBacklog.needsReview,
      harnessPendingClassification: harnessBacklog.pending,
      harnessFailedNotifications: harnessBacklog.failedNotifyGroups,
      supportTriageNeedsReview: supportBacklog.needsReview,
    },
    pendingPushApprovals: pendingApprovals,
    failingRoutinesAndAutomations: failingAutomations,
    attentionAgents: pausedOrCappedAgents,
    triageBacklog: {
      harnessFeedback: { ...harnessBacklog, adminUrl: `${webBase}/admin/harness-feedback` },
      supportTriage: { ...supportBacklog, adminUrl: `${webBase}/admin/support-triage` },
    },
  }
}

export const harnessIssuesInputSchema = z.object({
  org: z.string().trim().min(1).max(200).optional().describe("Optional harness-enabled organization id, slug or name."),
  groupId: z.string().trim().min(1).max(64).optional().describe("Optional group id (hfg_...) to decrypt and return individual symptom and workaround reports."),
  theme: z.enum(HARNESS_FEEDBACK_THEMES).optional().describe("Optional theme filter."),
  category: z.string().trim().min(1).max(64).optional().describe("Optional category filter (e.g. tool_error, tool_confusing, instructions_wrong, missing_capability)."),
  since: z.string().datetime().optional().describe("Optional ISO timestamp (such as a deploy or PR merge time) to count how many reports arrived after that point."),
  limit: z.number().int().min(1).max(100).default(50).describe("Maximum issue groups to return (1-100, default 50)."),
})

export async function readAdminHarnessIssues(input: z.infer<typeof harnessIssuesInputSchema>) {
  const enabledOrgIds = await safeTable<DenTypeId<"organization">[]>([], () => harnessFeedbackOrganizationIds())
  const requestedOrgId = await resolveOptionalOrg(input.org)
  if (requestedOrgId && !enabledOrgIds.includes(requestedOrgId)) {
    return {
      enabledOrganizations: enabledOrgIds,
      note: `Organization ${requestedOrgId} does not have harness feedback enabled.`,
      summary: { groups: 0, reports: 0, ungrouped: 0, pending: 0, needsReview: 0, reportsLast24h: 0 },
      themes: [],
      groups: [],
    }
  }
  const targetOrgIds = requestedOrgId ? [requestedOrgId] : enabledOrgIds
  if (targetOrgIds.length === 0) {
    return {
      enabledOrganizations: [],
      summary: { groups: 0, reports: 0, ungrouped: 0, pending: 0, needsReview: 0, reportsLast24h: 0 },
      themes: [],
      groups: [],
    }
  }

  const selectedGroupId = input.groupId && isDenTypeId("harnessFeedbackGroup", input.groupId)
    ? normalizeDenTypeId("harnessFeedbackGroup", input.groupId)
    : undefined
  if (input.groupId && !selectedGroupId) {
    throw new Error("Invalid groupId: expected hfg_... from den_harness_issues.")
  }

  const now = new Date()
  const sinceDate = input.since ? new Date(input.since) : null
  const last24h = new Date(now.getTime() - DAY_MS)
  const last7d = new Date(now.getTime() - 7 * DAY_MS)

  const [listed, [windowCounts], recentByGroup] = await Promise.all([
    listHarnessFeedback(targetOrgIds, selectedGroupId, input.theme),
    db.select({
      needsReview: count(sql`case when ${HarnessFeedbackReportTable.state} = 'needs_review' then 1 end`),
      last24h: count(sql`case when ${HarnessFeedbackReportTable.createdAt} >= ${fromUnixMs(last24h.getTime())} then 1 end`),
      last7d: count(sql`case when ${HarnessFeedbackReportTable.createdAt} >= ${fromUnixMs(last7d.getTime())} then 1 end`),
    }).from(HarnessFeedbackReportTable).where(inArray(HarnessFeedbackReportTable.organizationId, targetOrgIds)),
    db.select({
      groupId: HarnessFeedbackReportTable.groupId,
      reportsLast7d: count(sql`case when ${HarnessFeedbackReportTable.createdAt} >= ${fromUnixMs(last7d.getTime())} then 1 end`),
      reportsSince: sinceDate
        ? count(sql`case when ${HarnessFeedbackReportTable.createdAt} >= ${fromUnixMs(sinceDate.getTime())} then 1 end`)
        : sql<number>`0`,
    }).from(HarnessFeedbackReportTable)
      .where(and(inArray(HarnessFeedbackReportTable.organizationId, targetOrgIds), isNotNull(HarnessFeedbackReportTable.groupId)))
      .groupBy(HarnessFeedbackReportTable.groupId),
  ])

  const countsByGroup = new Map(recentByGroup.map((row) => [row.groupId, row]))
  const groups = listed.groups
    .filter((group) => !input.category || group.category === input.category)
    .slice(0, input.limit)
    .map((group) => {
      const recent = countsByGroup.get(group.id)
      const daysQuiet = Math.max(0, Math.floor((now.getTime() - Date.parse(group.lastSeenAt)) / DAY_MS))
      const sinceCount = Number(recent?.reportsSince ?? 0)
      return {
        ...group,
        reportsLast7d: recent?.reportsLast7d ?? 0,
        daysQuiet,
        ...(sinceDate ? {
          reportsSinceCutoff: sinceCount,
          stillHappeningSinceCutoff: sinceCount > 0,
        } : {}),
      }
    })

  let selectedGroup = null
  if (selectedGroupId) {
    const ownerOrg = listed.groups.find((entry) => entry.id === selectedGroupId)?.organizationId ?? targetOrgIds[0]
    if (ownerOrg) {
      const detail = await readHarnessFeedbackGroup(ownerOrg, selectedGroupId)
      if (detail) {
        selectedGroup = {
          groupId: selectedGroupId,
          organizationId: ownerOrg,
          linearIssueIdentifier: detail.linearIssueIdentifier,
          linearIssueUrl: detail.linearIssueUrl,
          reports: detail.reports,
        }
      }
    }
  }

  return {
    enabledOrganizations: targetOrgIds,
    summary: {
      ...listed.summary,
      needsReview: windowCounts?.needsReview ?? 0,
      reportsLast24h: windowCounts?.last24h ?? 0,
      reportsLast7d: windowCounts?.last7d ?? 0,
    },
    themes: listed.themes,
    groups,
    ...(selectedGroup ? { selectedGroup } : {}),
  }
}

export const agentsHealthInputSchema = z.object({
  org: z.string().trim().min(1).max(200).optional().describe("Optional organization id (org_...), slug or name."),
  agentId: z.string().trim().min(1).max(64).optional().describe("Optional personal agent id (pga_...) to focus on one agent."),
  runId: z.string().trim().min(1).max(64).optional().describe("Optional automation/routine run id (atr_...) to inspect step-by-step tool outcomes without exposing prompt text."),
  days: z.number().int().min(1).max(90).default(7).describe("Lookback window in days (1-90, default 7)."),
  limit: z.number().int().min(1).max(100).default(50).describe("Max agents to list (1-100, default 50)."),
})

export async function readAdminAgentsHealth(input: z.infer<typeof agentsHealthInputSchema>) {
  const organizationId = await resolveOptionalOrg(input.org)
  const filterAgentId = input.agentId ? (isDenTypeId("personalAgent", input.agentId) ? normalizeDenTypeId("personalAgent", input.agentId) : (() => { throw new Error("Invalid agentId (expected pga_...).") })()) : null
  const filterRunId = input.runId ? (isDenTypeId("automationRun", input.runId) ? normalizeDenTypeId("automationRun", input.runId) : (() => { throw new Error("Invalid runId (expected atr_...).") })()) : null
  const now = new Date()
  const since = new Date(now.getTime() - input.days * DAY_MS)

  const agents = await safeTable([], () =>
    db.select({
      id: PersonalAgentTable.id,
      organizationId: PersonalAgentTable.organization_id,
      ownerMemberId: PersonalAgentTable.owner_member_id,
      name: PersonalAgentTable.name,
      state: PersonalAgentTable.state,
      pausedAt: PersonalAgentTable.paused_at,
      adminBudgetMicros: PersonalAgentTable.admin_monthly_budget_micros,
      ownerBudgetMicros: PersonalAgentRevisionTable.monthly_budget_micros,
      ownerName: AuthUserTable.name,
      ownerEmail: AuthUserTable.email,
      orgName: OrganizationTable.name,
      updatedAt: PersonalAgentTable.updated_at,
    }).from(PersonalAgentTable)
      .innerJoin(PersonalAgentRevisionTable, eq(PersonalAgentRevisionTable.id, PersonalAgentTable.current_revision_id))
      .innerJoin(OrganizationTable, eq(OrganizationTable.id, PersonalAgentTable.organization_id))
      .leftJoin(MemberTable, eq(MemberTable.id, PersonalAgentTable.owner_member_id))
      .leftJoin(AuthUserTable, eq(AuthUserTable.id, MemberTable.userId))
      .where(and(
        organizationId ? eq(PersonalAgentTable.organization_id, organizationId) : undefined,
        filterAgentId ? eq(PersonalAgentTable.id, filterAgentId) : eq(PersonalAgentTable.state, "active"),
      ))
      .orderBy(desc(PersonalAgentTable.updated_at))
      .limit(input.limit),
  )

  const agentIds = agents.map((agent) => agent.id)
  const [routines, recentRuns, chatTurnStats] = agentIds.length === 0
    ? [[], [], []]
    : await Promise.all([
        safeTable([], () =>
          db.select({
            id: AutomationTable.id,
            agentId: AutomationTable.agent_id,
            name: AutomationTable.name,
            state: AutomationTable.state,
            nextDueAt: AutomationTable.next_due_at,
            latestRunAt: AutomationTable.latest_run_at,
          }).from(AutomationTable).where(and(inArray(AutomationTable.agent_id, agentIds), isNull(AutomationTable.archived_at))),
        ),
        safeTable([], () =>
          db.select({
            id: AutomationRunTable.id,
            automationId: AutomationRunTable.automation_id,
            agentId: AutomationTable.agent_id,
            routineName: AutomationTable.name,
            status: AutomationRunTable.status,
            error: AutomationRunTable.error,
            usage: AutomationRunTable.usage,
            modelId: AutomationRunTable.model_id,
            engineReceipt: AutomationRunTable.engine_receipt,
            startedAt: AutomationRunTable.started_at,
            finishedAt: AutomationRunTable.finished_at,
            createdAt: AutomationRunTable.created_at,
          }).from(AutomationRunTable)
            .innerJoin(AutomationTable, eq(AutomationTable.id, AutomationRunTable.automation_id))
            .where(and(inArray(AutomationTable.agent_id, agentIds), gte(AutomationRunTable.created_at, fromUnixMs(since.getTime()))))
            .orderBy(desc(AutomationRunTable.created_at))
            .limit(1000),
        ),
        safeTable([], () =>
          db.select({
            agentId: PersonalAgentConversationTable.agent_id,
            total: count(),
            succeeded: count(sql`case when ${PersonalAgentChatTurnTable.status} = 'succeeded' then 1 end`),
            failed: count(sql`case when ${PersonalAgentChatTurnTable.status} = 'failed' then 1 end`),
          }).from(PersonalAgentChatTurnTable)
            .innerJoin(PersonalAgentConversationTable, eq(PersonalAgentConversationTable.id, PersonalAgentChatTurnTable.conversation_id))
            .where(and(inArray(PersonalAgentConversationTable.agent_id, agentIds), gte(PersonalAgentChatTurnTable.created_at, fromUnixMs(since.getTime()))))
            .groupBy(PersonalAgentConversationTable.agent_id),
        ),
      ])

  const spendByAgent = new Map<string, Awaited<ReturnType<typeof personalAgentSpend>> extends Map<string, infer V> ? V : never>()
  const agentsByOrg = new Map<string, typeof agents>()
  for (const agent of agents) {
    const list = agentsByOrg.get(agent.organizationId) ?? []
    list.push(agent)
    agentsByOrg.set(agent.organizationId, list)
  }
  for (const [orgId, orgAgents] of agentsByOrg) {
    const map = await personalAgentSpend(orgId, orgAgents.map((agent) => ({
      agentId: agent.id,
      ownerBudgetMicros: agent.ownerBudgetMicros,
      adminBudgetMicros: agent.adminBudgetMicros,
    })))
    for (const [id, entry] of map) spendByAgent.set(id, entry)
  }

  const chatByAgent = new Map(chatTurnStats.map((row) => [row.agentId, row]))
  const routinesByAgent = new Map<string, Array<(typeof routines)[number]>>()
  for (const routine of routines) {
    if (!routine.agentId) continue
    const list = routinesByAgent.get(routine.agentId) ?? []
    list.push(routine)
    routinesByAgent.set(routine.agentId, list)
  }
  const runsByAgent = new Map<string, Array<(typeof recentRuns)[number]>>()
  for (const run of recentRuns) {
    if (!run.agentId) continue
    const list = runsByAgent.get(run.agentId) ?? []
    list.push(run)
    runsByAgent.set(run.agentId, list)
  }

  let totalSucceeded = 0
  let totalFailed = 0
  let totalRunning = 0
  let totalCostMicros = 0

  const agentSummaries = agents.map((agent) => {
    const agentRoutines = routinesByAgent.get(agent.id) ?? []
    const agentRuns = runsByAgent.get(agent.id) ?? []
    const chat = chatByAgent.get(agent.id)
    const spend = spendByAgent.get(agent.id)
    let succeeded = 0
    let failed = 0
    let running = 0
    let durationSum = 0
    let durationCount = 0
    let windowCostMicros = 0
    for (const run of agentRuns) {
      if (run.status === "succeeded") succeeded += 1
      else if (run.status === "failed") failed += 1
      else if (run.status === "running" || run.status === "claimed" || run.status === "queued") running += 1
      if (run.startedAt && run.finishedAt) {
        const ms = run.finishedAt.getTime() - run.startedAt.getTime()
        if (ms >= 0) {
          durationSum += ms
          durationCount += 1
        }
      }
      if (typeof run.usage?.costMicros === "number") windowCostMicros += run.usage.costMicros
    }
    totalSucceeded += succeeded
    totalFailed += failed
    totalRunning += running
    totalCostMicros += windowCostMicros
    const latestFailed = agentRuns.find((run) => run.status === "failed")
    return {
      agentId: agent.id,
      name: agent.name,
      organization: { id: agent.organizationId, name: agent.orgName },
      owner: { memberId: agent.ownerMemberId, name: agent.ownerName ?? null, email: agent.ownerEmail ?? null },
      state: agent.pausedAt ? "paused" : agent.state,
      monthlySpendUsd: microsToUsd(spend?.monthMicros),
      monthlyBudgetUsd: microsToUsd(spend?.budgetMicros),
      overBudget: spend?.overBudget === true,
      routines: agentRoutines.map((routine) => ({
        routineId: routine.id,
        name: routine.name,
        state: routine.state,
        latestRunAt: routine.latestRunAt?.toISOString() ?? null,
        nextDueAt: routine.nextDueAt?.toISOString() ?? null,
      })),
      routineRunsWindow: {
        total: agentRuns.length,
        succeeded,
        failed,
        running,
        avgDurationMs: durationCount > 0 ? Math.round(durationSum / durationCount) : null,
        costUsd: microsToUsd(windowCostMicros),
        latestRunId: agentRuns[0]?.id ?? null,
        latestRunAt: agentRuns[0]?.createdAt.toISOString() ?? null,
        latestFailure: latestFailed ? {
          runId: latestFailed.id,
          routineName: latestFailed.routineName,
          errorCode: latestFailed.error?.code ?? null,
          at: (latestFailed.finishedAt ?? latestFailed.createdAt).toISOString(),
        } : null,
      },
      standingChatTurnsWindow: {
        total: chat?.total ?? 0,
        succeeded: chat?.succeeded ?? 0,
        failed: chat?.failed ?? 0,
      },
    }
  })

  let runDetail = null
  if (filterRunId) {
    const [run] = await safeTable([], () =>
      db.select({
        id: AutomationRunTable.id,
        automationId: AutomationRunTable.automation_id,
        automationName: AutomationTable.name,
        organizationId: AutomationTable.organization_id,
        agentId: AutomationTable.agent_id,
        status: AutomationRunTable.status,
        trigger: AutomationRunTable.trigger,
        executionTarget: AutomationRunTable.execution_target,
        modelId: AutomationRunTable.model_id,
        error: AutomationRunTable.error,
        usage: AutomationRunTable.usage,
        startedAt: AutomationRunTable.started_at,
        finishedAt: AutomationRunTable.finished_at,
        createdAt: AutomationRunTable.created_at,
      }).from(AutomationRunTable)
        .innerJoin(AutomationTable, eq(AutomationTable.id, AutomationRunTable.automation_id))
        .where(and(
          eq(AutomationRunTable.id, filterRunId),
          organizationId ? eq(AutomationTable.organization_id, organizationId) : undefined,
        ))
        .limit(1),
    )
    if (run) {
      const events = await safeTable([], () =>
        db.select({
          sequence: AutomationRunEventTable.sequence,
          attempt: AutomationRunEventTable.attempt,
          eventType: AutomationRunEventTable.event_type,
          payload: AutomationRunEventTable.payload,
          createdAt: AutomationRunEventTable.created_at,
        }).from(AutomationRunEventTable)
          .where(and(
            eq(AutomationRunEventTable.run_id, run.id),
            inArray(AutomationRunEventTable.event_type, ["capability_execution", "warning", "terminal"]),
          ))
          .orderBy(AutomationRunEventTable.attempt, AutomationRunEventTable.sequence)
          .limit(200),
      )
      runDetail = {
        runId: run.id,
        automationId: run.automationId,
        automationName: run.automationName,
        organizationId: run.organizationId,
        agentId: run.agentId,
        status: run.status,
        trigger: run.trigger,
        executionTarget: run.executionTarget,
        modelId: run.modelId,
        errorCode: run.error?.code ?? null,
        durationMs: run.startedAt && run.finishedAt ? Math.max(0, run.finishedAt.getTime() - run.startedAt.getTime()) : null,
        usage: {
          inputTokens: run.usage?.inputTokens ?? null,
          outputTokens: run.usage?.outputTokens ?? null,
          costUsd: microsToUsd(run.usage?.costMicros),
        },
        startedAt: run.startedAt?.toISOString() ?? null,
        finishedAt: run.finishedAt?.toISOString() ?? null,
        stepTimeline: events.map((event) => ({
          attempt: event.attempt,
          sequence: event.sequence,
          type: event.eventType,
          tool: typeof event.payload.name === "string" ? event.payload.name : null,
          connectorName: typeof event.payload.connectorName === "string" ? event.payload.connectorName : null,
          status: typeof event.payload.status === "string" ? event.payload.status : null,
          code: typeof event.payload.code === "string" ? event.payload.code : null,
          at: event.createdAt.toISOString(),
        })),
      }
    }
  }

  return {
    windowDays: input.days,
    summary: {
      agentsListed: agentSummaries.length,
      pausedAgents: agentSummaries.filter((agent) => agent.state === "paused").length,
      overBudgetAgents: agentSummaries.filter((agent) => agent.overBudget).length,
      routineRunsSucceeded: totalSucceeded,
      routineRunsFailed: totalFailed,
      routineRunsActive: totalRunning,
      routineWindowCostUsd: microsToUsd(totalCostMicros),
    },
    agents: agentSummaries,
    ...(runDetail ? { runDetail } : {}),
  }
}

export const compoundingScorecardInputSchema = z.object({
  org: z.string().trim().min(1).max(200).optional().describe("Optional organization id (org_...), slug or name."),
  interval: z.enum(["day", "week"]).default("day").describe("Bucket interval: day or week."),
  periods: z.number().int().min(2).max(26).default(14).describe("Number of buckets to compare (2-26, default 14)."),
})

export async function readAdminCompoundingScorecard(input: z.infer<typeof compoundingScorecardInputSchema>) {
  const organizationId = await resolveOptionalOrg(input.org)
  const format = input.interval === "week" ? "%x-W%v" : "%Y-%m-%d"
  const spanDays = input.interval === "week" ? input.periods * 7 : input.periods
  const now = new Date()
  const since = new Date(now.getTime() - spanDays * DAY_MS)
  const sevenDaysAgo = new Date(now.getTime() - 7 * DAY_MS)

  const sinceSql = fromUnixMs(since.getTime())
  const sevenDaysAgoSql = fromUnixMs(sevenDaysAgo.getTime())

  const [automationBuckets, workflowBuckets, harnessBuckets, prBuckets, harnessHoldStats] = await Promise.all([
    safeTable([], () =>
      db.select({
        bucket: sql<string>`DATE_FORMAT(${AutomationRunTable.created_at}, ${format})`,
        total: count(),
        succeeded: count(sql`case when ${AutomationRunTable.status} = 'succeeded' then 1 end`),
        failed: count(sql`case when ${AutomationRunTable.status} = 'failed' then 1 end`),
        avgDurationMs: sql<number | null>`AVG(CASE WHEN ${AutomationRunTable.started_at} IS NOT NULL AND ${AutomationRunTable.finished_at} IS NOT NULL THEN TIMESTAMPDIFF(MICROSECOND, ${AutomationRunTable.started_at}, ${AutomationRunTable.finished_at}) / 1000 END)`,
      }).from(AutomationRunTable)
        .innerJoin(AutomationTable, eq(AutomationTable.id, AutomationRunTable.automation_id))
        .where(and(
          organizationId ? eq(AutomationTable.organization_id, organizationId) : undefined,
          gte(AutomationRunTable.created_at, sinceSql),
        ))
        .groupBy(sql`DATE_FORMAT(${AutomationRunTable.created_at}, ${format})`),
    ),
    safeTable([], () =>
      db.select({
        bucket: sql<string>`DATE_FORMAT(${WorkflowRunTable.created_at}, ${format})`,
        total: count(),
        succeeded: count(sql`case when ${WorkflowRunTable.status} = 'succeeded' then 1 end`),
        avgDurationMs: sql<number | null>`AVG(${WorkflowRunTable.duration_ms})`,
      }).from(WorkflowRunTable)
        .where(and(
          organizationId ? eq(WorkflowRunTable.organization_id, organizationId) : undefined,
          gte(WorkflowRunTable.created_at, sinceSql),
        ))
        .groupBy(sql`DATE_FORMAT(${WorkflowRunTable.created_at}, ${format})`),
    ),
    safeTable([], () =>
      db.select({
        bucket: sql<string>`DATE_FORMAT(${HarnessFeedbackReportTable.createdAt}, ${format})`,
        reports: count(),
      }).from(HarnessFeedbackReportTable)
        .where(and(
          organizationId ? eq(HarnessFeedbackReportTable.organizationId, organizationId) : undefined,
          gte(HarnessFeedbackReportTable.createdAt, sinceSql),
        ))
        .groupBy(sql`DATE_FORMAT(${HarnessFeedbackReportTable.createdAt}, ${format})`),
    ),
    safeTable([], () =>
      db.select({
        bucket: sql<string>`DATE_FORMAT(${CloudCodingPullRequestTable.openedAt}, ${format})`,
        opened: count(),
        merged: count(sql`case when ${CloudCodingPullRequestTable.state} = 'merged' then 1 end`),
      }).from(CloudCodingPullRequestTable)
        .where(and(
          organizationId ? eq(CloudCodingPullRequestTable.organizationId, organizationId) : undefined,
          gte(CloudCodingPullRequestTable.openedAt, sinceSql),
        ))
        .groupBy(sql`DATE_FORMAT(${CloudCodingPullRequestTable.openedAt}, ${format})`),
    ),
    safeTable({ totalGroups: 0, quietLast7d: 0, activeLast7d: 0 }, async () => {
      const enabledOrgIds = await harnessFeedbackOrganizationIds()
      const scopeIds = organizationId ? (enabledOrgIds.includes(organizationId) ? [organizationId] : []) : enabledOrgIds
      if (scopeIds.length === 0) return { totalGroups: 0, quietLast7d: 0, activeLast7d: 0 }
      const [row] = await db.select({
        totalGroups: count(),
        quietLast7d: count(sql`case when ${HarnessFeedbackGroupTable.lastSeenAt} < ${sevenDaysAgoSql} then 1 end`),
        activeLast7d: count(sql`case when ${HarnessFeedbackGroupTable.lastSeenAt} >= ${sevenDaysAgoSql} then 1 end`),
      }).from(HarnessFeedbackGroupTable).where(inArray(HarnessFeedbackGroupTable.organizationId, scopeIds))
      return {
        totalGroups: row?.totalGroups ?? 0,
        quietLast7d: row?.quietLast7d ?? 0,
        activeLast7d: row?.activeLast7d ?? 0,
      }
    }),
  ])

  const allKeys = new Set<string>([
    ...automationBuckets.map((r) => r.bucket),
    ...workflowBuckets.map((r) => r.bucket),
    ...harnessBuckets.map((r) => r.bucket),
    ...prBuckets.map((r) => r.bucket),
  ])
  const autoMap = new Map(automationBuckets.map((r) => [r.bucket, r]))
  const wfMap = new Map(workflowBuckets.map((r) => [r.bucket, r]))
  const hfMap = new Map(harnessBuckets.map((r) => [r.bucket, r]))
  const prMap = new Map(prBuckets.map((r) => [r.bucket, r]))

  const series = [...allKeys].sort().map((bucket) => {
    const auto = autoMap.get(bucket)
    const wf = wfMap.get(bucket)
    const hf = hfMap.get(bucket)
    const pr = prMap.get(bucket)
    const agentRuns = Number(auto?.total ?? 0)
    const workflowRuns = Number(wf?.total ?? 0)
    const combinedExecutions = agentRuns + workflowRuns
    const harnessReports = Number(hf?.reports ?? 0)
    return {
      period: bucket,
      agentAndRoutineRuns: agentRuns,
      agentSuccessRatePercent: agentRuns > 0 ? Math.round((Number(auto?.succeeded ?? 0) / agentRuns) * 1000) / 10 : null,
      agentAvgDurationMs: auto?.avgDurationMs !== null && auto?.avgDurationMs !== undefined ? Math.round(Number(auto.avgDurationMs)) : null,
      compiledWorkflowRuns: workflowRuns,
      workflowAvgDurationMs: wf?.avgDurationMs !== null && wf?.avgDurationMs !== undefined ? Math.round(Number(wf.avgDurationMs)) : null,
      fastGearSharePercent: combinedExecutions > 0 ? Math.round((workflowRuns / combinedExecutions) * 1000) / 10 : null,
      harnessReports,
      bumpsPer100Runs: combinedExecutions > 0 ? Math.round((harnessReports / combinedExecutions) * 10_000) / 100 : null,
      cloudCodingPrsOpened: Number(pr?.opened ?? 0),
      cloudCodingPrsMerged: Number(pr?.merged ?? 0),
    }
  })

  return {
    interval: input.interval,
    periods: input.periods,
    organizationId,
    harnessIssueHoldSummary: {
      ...harnessHoldStats,
      holdRatePercent: harnessHoldStats.totalGroups > 0
        ? Math.round((harnessHoldStats.quietLast7d / harnessHoldStats.totalGroups) * 1000) / 10
        : null,
      note: "quietLast7d counts classified harness issue groups with zero new reports in the last 7 days.",
    },
    series,
  }
}
