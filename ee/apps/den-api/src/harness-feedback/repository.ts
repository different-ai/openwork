import { randomUUID } from "node:crypto"
import { and, asc, desc, eq, gt, gte, inArray, isNotNull, isNull, lte, or, sql, count } from "@openwork-ee/den-db/drizzle"
import { HarnessFeedbackGroupTable as Groups, HarnessFeedbackOrganizationTable as Enabled, HarnessFeedbackReportTable as Reports, MemberTable, OrganizationTable } from "@openwork-ee/den-db/schema"
import { createDenTypeId, type DenTypeId } from "@openwork-ee/utils/typeid"
import { db } from "../db.js"
import { checkFixedWindowRateLimit } from "../utils/rate-limit.js"
import { harnessFeedbackOrganizationIds } from "./access.js"
import type { HarnessFeedbackIssueName } from "../llm/issue-naming-model.js"
import { harnessFeedbackCategoryLabel, type classifyHarnessFeedback } from "./classifier.js"
import { HARNESS_FEEDBACK_CANDIDATE_LIMIT, normalizeHarnessFeedbackTool } from "./grouping.js"
import { HARNESS_FEEDBACK_THEME_LABELS, type HarnessFeedbackTheme } from "./themes.js"

export type HarnessFeedbackIdentity = {
  organizationId: DenTypeId<"organization">
  userId: DenTypeId<"user">
  clientKind: typeof Reports.$inferInsert.clientKind
}

type ReportInput = Pick<typeof Reports.$inferInsert, "surface" | "tool" | "errorCode" | "symptom" | "workaround">
export const HARNESS_FEEDBACK_RATE_LIMIT = 10
const HOUR_MS = 60 * 60 * 1000
const DUPLICATE_WINDOW_MS = 5 * 60 * 1000
const PAGE_SIZE = 100

function activeMember(identity: HarnessFeedbackIdentity) {
  return and(eq(MemberTable.organizationId, identity.organizationId), eq(MemberTable.userId, identity.userId),
    isNull(MemberTable.removedAt), isNotNull(MemberTable.joinedAt))
}

export async function findHarnessFeedbackMember(identity: HarnessFeedbackIdentity) {
  const [member] = await db.$primary.select({ id: MemberTable.id }).from(MemberTable).where(activeMember(identity)).limit(1)
  return member?.id ?? null
}

export async function captureHarnessFeedback(identity: HarnessFeedbackIdentity, input: ReportInput) {
  const memberId = await findHarnessFeedbackMember(identity)
  if (!memberId) return { kind: "forbidden" } satisfies { kind: "forbidden" }
  const now = Date.now()
  const retryAfterSeconds = await checkFixedWindowRateLimit(`harness-feedback:${memberId}`, HARNESS_FEEDBACK_RATE_LIMIT, HOUR_MS, now)
  if (retryAfterSeconds !== null) return { kind: "limited", retryAfterSeconds } satisfies { kind: "limited"; retryAfterSeconds: number }
  return db.transaction(async (tx): Promise<{ kind: "forbidden" | "duplicate" | "stored" }> => {
    const [member] = await tx.select({ id: MemberTable.id }).from(MemberTable)
      .where(and(activeMember(identity), eq(MemberTable.id, memberId))).limit(1).for("update")
    if (!member) return { kind: "forbidden" }

    const tool = input.tool ?? null
    const recent = await tx.select({ tool: Reports.tool, symptom: Reports.symptom }).from(Reports).where(and(
      eq(Reports.organizationId, identity.organizationId), eq(Reports.memberId, memberId), eq(Reports.surface, input.surface),
      gte(Reports.createdAt, sessionTimestampFromEpochMs(now - DUPLICATE_WINDOW_MS)),
    )).for("update")
    if (recent.some((row) => row.tool === tool && row.symptom === input.symptom)) return { kind: "duplicate" }

    await tx.insert(Reports).values({
      id: createDenTypeId("harnessFeedbackReport"), organizationId: identity.organizationId, memberId,
      clientKind: identity.clientKind, surface: input.surface, tool, errorCode: input.errorCode,
      symptom: input.symptom, workaround: input.workaround,
    })
    return { kind: "stored" }
  })
}

const LEASE_MS = 120_000
export type ClaimedHarnessFeedback = typeof Reports.$inferSelect & { leaseOwner: string }

export async function claimDueHarnessFeedback(limit: number, now: Date): Promise<ClaimedHarnessFeedback[]> {
  const organizationIds = await harnessFeedbackOrganizationIds()
  if (!organizationIds.length || limit <= 0) return []
  return db.transaction(async (tx) => {
    const sessionNow = sessionTimestampFromEpochMs(now.getTime())
    const rows = await tx.select().from(Reports).where(and(
      inArray(Reports.organizationId, organizationIds), eq(Reports.state, "pending"), lte(Reports.nextAttemptAt, sessionNow),
      or(isNull(Reports.leaseExpiresAt), lte(Reports.leaseExpiresAt, sessionNow)),
    )).orderBy(asc(Reports.nextAttemptAt), asc(Reports.id)).limit(limit).for("update", { skipLocked: true })
    if (!rows.length) return []
    const leaseOwner = randomUUID()
    const leaseExpiresAt = new Date(now.getTime() + LEASE_MS)
    await tx.update(Reports).set({ leaseOwner, leaseExpiresAt: sessionTimestampFromEpochMs(leaseExpiresAt.getTime()) })
      .where(inArray(Reports.id, rows.map((row) => row.id)))
    return rows.map((row) => ({ ...row, leaseOwner, leaseExpiresAt }))
  })
}

const evidenceFields = { surface: Reports.surface, tool: Reports.tool, errorCode: Reports.errorCode, symptom: Reports.symptom, workaround: Reports.workaround }
type OrganizationId = DenTypeId<"organization">
type GroupId = DenTypeId<"harnessFeedbackGroup">

async function earliestReport(organizationId: OrganizationId, groupId: GroupId) {
  const [report] = await db.$primary.select(evidenceFields).from(Reports)
    .where(and(eq(Reports.organizationId, organizationId), eq(Reports.groupId, groupId)))
    .orderBy(asc(Reports.createdAt), asc(Reports.id)).limit(1)
  return report
}

export async function readHarnessFeedbackCandidates(organizationId: OrganizationId, tool: string | null) {
  const scope = eq(Groups.organizationId, organizationId)
  const [total] = await db.$primary.select({ value: count() }).from(Groups).where(scope)
  const normalized = sql`lower(trim(${Groups.tool}))`
  const groups = await db.$primary.select({ id: Groups.id, title: Groups.title, tool: Groups.tool, lastSeenAt: Groups.lastSeenAt })
    .from(Groups).where(scope).orderBy(desc(sql`nullif(case when ${normalized} like 'functions.%' then substring(${normalized}, 11)
      when ${normalized} like 'tools.%' then substring(${normalized}, 7) else ${normalized} end, '') <=> ${normalizeHarnessFeedbackTool(tool)}`),
    desc(Groups.lastSeenAt), desc(Groups.id)).limit(HARNESS_FEEDBACK_CANDIDATE_LIMIT)
  const candidates = await Promise.all(groups.map(async (group) => ({ ...group, symptom: (await earliestReport(organizationId, group.id))?.symptom ?? null })))
  return { candidates, groupCount: total?.value ?? 0 }
}

const LEGACY_BATCH_SIZE = 4

export async function readLegacyHarnessFeedbackGroups(after?: GroupId) {
  return db.$primary.select({ id: Groups.id, organizationId: Groups.organizationId }).from(Groups)
    .innerJoin(Enabled, eq(Enabled.organizationId, Groups.organizationId))
    .where(and(isNull(Groups.theme), after ? gt(Groups.id, after) : undefined)).orderBy(asc(Groups.id)).limit(LEGACY_BATCH_SIZE)
}

export const readEarliestHarnessFeedbackReport = earliestReport

export async function nameLegacyHarnessFeedbackGroup(organizationId: OrganizationId, id: GroupId, issue: HarnessFeedbackIssueName) {
  return db.update(Groups).set(issue).where(and(eq(Groups.id, id), eq(Groups.organizationId, organizationId), isNull(Groups.theme)))
}

type Judgment = Awaited<ReturnType<typeof classifyHarnessFeedback>>
export type HarnessFeedbackDecision = Exclude<Judgment, { state: "classified" }> | (
  Extract<Judgment, { state: "classified" }> & { groupCount: number } & ({ groupId: GroupId } | { issue: HarnessFeedbackIssueName })
)
type Settlement = HarnessFeedbackDecision | { state: "pending" | "needs_review"; attempts: number; nextAttemptAt: Date }

export async function settleHarnessFeedback(report: ClaimedHarnessFeedback, settlement: Settlement, now: Date) {
  return db.transaction(async (tx) => {
    const orgScope = eq(Enabled.organizationId, report.organizationId)
    const [enabled] = await tx.select({ id: Enabled.organizationId }).from(Enabled).where(orgScope).for("update")
    if (!enabled) return false
    const [row] = await tx.select({ id: Reports.id }).from(Reports).where(and(
      eq(Reports.id, report.id), eq(Reports.organizationId, report.organizationId), eq(Reports.state, "pending"),
      eq(Reports.leaseOwner, report.leaseOwner), gt(Reports.leaseExpiresAt, sessionTimestampFromEpochMs(now.getTime())),
    )).for("update")
    if (!row) return false

    let groupId: DenTypeId<"harnessFeedbackGroup"> | null = null
    let category: string | null = null
    if (settlement.state === "classified") {
      category = settlement.category
      const groupScope = eq(Groups.organizationId, report.organizationId)
      const [total] = await tx.select({ value: count() }).from(Groups).where(groupScope)
      const seenAt = sessionTimestampFromEpochMs(now.getTime())
      if (total?.value !== settlement.groupCount) {
        await tx.update(Reports).set({ leaseOwner: null, leaseExpiresAt: null, nextAttemptAt: seenAt }).where(eq(Reports.id, row.id))
        return true
      }
      if ("groupId" in settlement) {
        const target = and(groupScope, eq(Groups.id, settlement.groupId))
        const [group] = await tx.select({ id: Groups.id }).from(Groups).where(target).for("update")
        if (!group) throw new Error("Harness feedback issue unavailable")
        groupId = group.id
        const reportedAt = sql`(select ${Reports.createdAt} from ${Reports} where ${Reports.id} = ${report.id})`
        const cameBack = sql`${Groups.resolvedEffectiveAt} is not null and ${reportedAt} >= ${Groups.resolvedEffectiveAt}`
        await tx.update(Groups).set({
          reportCount: sql`${Groups.reportCount} + 1`, lastSeenAt: sql`greatest(${Groups.lastSeenAt}, ${seenAt})`,
          cameBackAt: sql`case when ${cameBack} then coalesce(${Groups.cameBackAt}, ${reportedAt}) else ${Groups.cameBackAt} end`,
          cameBackCount: sql`${Groups.cameBackCount} + case when ${cameBack} then 1 else 0 end`,
        }).where(target)
      } else {
        groupId = createDenTypeId("harnessFeedbackGroup")
        await tx.insert(Groups).values({
          ...settlement.issue, id: groupId, organizationId: report.organizationId, fingerprint: `v2:${groupId}`,
          category, surface: report.surface, tool: normalizeHarnessFeedbackTool(report.tool), reportCount: 1, firstSeenAt: seenAt, lastSeenAt: seenAt,
        })
      }
    }

    await tx.update(Reports).set({
      state: settlement.state, groupId, category, leaseOwner: null, leaseExpiresAt: null,
      ...("judgmentDetail" in settlement
        ? { judgmentDetail: settlement.judgmentDetail }
        : { attempts: settlement.attempts, nextAttemptAt: sessionTimestampFromEpochMs(settlement.nextAttemptAt.getTime()) }),
    }).where(eq(Reports.id, row.id))
    return true
  })
}

function sessionTimestampFromEpochMs(epochMs: number) {
  return sql`from_unixtime(${epochMs / 1000})`
}

function affectedRows(result: unknown): number {
  if (Array.isArray(result)) return affectedRows(result[0])
  if (!result || typeof result !== "object") return 0
  if ("rowsAffected" in result && typeof result.rowsAffected === "number") return result.rowsAffected
  return "affectedRows" in result && typeof result.affectedRows === "number" ? result.affectedRows : 0
}

export async function requeueHarnessFeedbackReports() {
  const enabled = db.$primary.select({ id: Enabled.organizationId }).from(Enabled)
    .innerJoin(OrganizationTable, eq(Enabled.organizationId, OrganizationTable.id))
  const result = await db.update(Reports).set({
    state: "pending", attempts: 0, nextAttemptAt: sessionTimestampFromEpochMs(Date.now()),
    leaseOwner: null, leaseExpiresAt: null, category: null, judgmentDetail: null, groupId: null,
  }).where(and(eq(Reports.state, "needs_review"), inArray(Reports.organizationId, enabled)))
  return affectedRows(result)
}

export const HARNESS_FEEDBACK_WATCH_DAYS = 7
export const HARNESS_FEEDBACK_ISSUE_STATES = ["open", "watching", "resolved", "came_back"] as const
export type HarnessFeedbackIssueState = typeof HARNESS_FEEDBACK_ISSUE_STATES[number]

type ResolutionFields = Pick<typeof Groups.$inferSelect, "resolvedAt" | "resolvedEffectiveAt" | "resolvedPullRequest" | "resolvedCommit" | "cameBackAt" | "cameBackCount">

export function harnessFeedbackResolution(group: ResolutionFields, now = Date.now()) {
  const effectiveAt = group.resolvedEffectiveAt
  const state: HarnessFeedbackIssueState = !group.resolvedAt || !effectiveAt ? "open"
    : group.cameBackAt ? "came_back"
    : now - effectiveAt.getTime() >= HARNESS_FEEDBACK_WATCH_DAYS * 86_400_000 ? "resolved" : "watching"
  return {
    state,
    resolution: group.resolvedAt && effectiveAt ? {
      resolvedAt: group.resolvedAt.toISOString(), effectiveAt: effectiveAt.toISOString(),
      pullRequest: group.resolvedPullRequest, commit: group.resolvedCommit,
      cameBackAt: group.cameBackAt?.toISOString() ?? null, reportsSinceFix: group.cameBackCount,
    } : null,
  }
}

const resolutionColumns = {
  resolvedAt: Groups.resolvedAt, resolvedEffectiveAt: Groups.resolvedEffectiveAt, resolvedPullRequest: Groups.resolvedPullRequest,
  resolvedCommit: Groups.resolvedCommit, cameBackAt: Groups.cameBackAt, cameBackCount: Groups.cameBackCount,
}

export async function resolveHarnessFeedbackGroup(organizationId: OrganizationId, groupId: GroupId,
  input: { pullRequest: number; commit?: string; effectiveAt?: Date }, now = new Date()) {
  const effectiveAt = input.effectiveAt ?? now
  return db.transaction(async (tx) => {
    const target = and(eq(Groups.organizationId, organizationId), eq(Groups.id, groupId))
    const [group] = await tx.select({ id: Groups.id }).from(Groups).where(target).for("update")
    if (!group) return null
    const sinceFix = and(eq(Reports.organizationId, organizationId), eq(Reports.groupId, groupId),
      gte(Reports.createdAt, sessionTimestampFromEpochMs(effectiveAt.getTime())))
    const [after] = await tx.select({
      value: count(), firstMs: sql`unix_timestamp(min(${Reports.createdAt})) * 1000`.mapWith((value) => value === null ? null : Number(value)),
    }).from(Reports).where(sinceFix)
    const fields = {
      resolvedAt: now, resolvedEffectiveAt: effectiveAt, resolvedPullRequest: input.pullRequest, resolvedCommit: input.commit ?? null,
      cameBackAt: after?.firstMs ? new Date(after.firstMs) : null, cameBackCount: after?.value ?? 0,
    }
    await tx.update(Groups).set({
      ...fields, resolvedAt: sessionTimestampFromEpochMs(now.getTime()), resolvedEffectiveAt: sessionTimestampFromEpochMs(effectiveAt.getTime()),
      cameBackAt: after?.firstMs ? sessionTimestampFromEpochMs(after.firstMs) : null,
    }).where(target)
    return harnessFeedbackResolution(fields, now.getTime())
  })
}

export async function reopenHarnessFeedbackGroup(organizationId: OrganizationId, groupId: GroupId) {
  const result = await db.update(Groups).set({
    resolvedAt: null, resolvedEffectiveAt: null, resolvedPullRequest: null, resolvedCommit: null, cameBackAt: null, cameBackCount: 0,
  }).where(and(eq(Groups.organizationId, organizationId), eq(Groups.id, groupId)))
  return affectedRows(result) > 0
}

const reportMetadata = {
  id: Reports.id, organizationId: Reports.organizationId, state: Reports.state,
  surface: Reports.surface, tool: Reports.tool, errorCode: Reports.errorCode, createdAt: Reports.createdAt,
}

export async function listHarnessFeedback(organizationIds: OrganizationId[], selectedGroupId?: GroupId, theme?: HarnessFeedbackTheme) {
  if (organizationIds.length === 0) {
    return { summary: { groups: 0, reports: 0, ungrouped: 0, pending: 0 }, groups: [], themes: [], ungroupedReports: [] }
  }
  const reportScope = inArray(Reports.organizationId, organizationIds)
  const groupScope = inArray(Groups.organizationId, organizationIds)
  const [groups, ungroupedReports, themeTotals, [reportTotals]] = await Promise.all([
    db.select({
      id: Groups.id, organizationId: Groups.organizationId, title: Groups.title, theme: Groups.theme, category: Groups.category,
      surface: Groups.surface, tool: Groups.tool, reportCount: Groups.reportCount, firstSeenAt: Groups.firstSeenAt,
      lastSeenAt: Groups.lastSeenAt, ...resolutionColumns,
    }).from(Groups).where(and(groupScope, theme ? eq(Groups.theme, theme) : undefined))
      .orderBy(...(selectedGroupId ? [desc(eq(Groups.id, selectedGroupId))] : []), desc(Groups.lastSeenAt), desc(Groups.id)).limit(PAGE_SIZE),
    db.select(reportMetadata).from(Reports).where(and(reportScope, isNull(Reports.groupId)))
      .orderBy(desc(sql`${Reports.state} = 'needs_review'`), desc(Reports.createdAt), desc(Reports.id)).limit(PAGE_SIZE),
    db.select({ theme: Groups.theme, count: count() }).from(Groups).where(groupScope).groupBy(Groups.theme),
    db.select({
      total: count(), ungrouped: count(sql`case when ${Reports.groupId} is null then 1 end`),
      pending: count(sql`case when ${Reports.state} = 'pending' then 1 end`),
    }).from(Reports).where(reportScope),
  ])
  return {
    summary: { groups: themeTotals.reduce((sum, row) => sum + row.count, 0), reports: reportTotals?.total ?? 0, ungrouped: reportTotals?.ungrouped ?? 0, pending: reportTotals?.pending ?? 0 },
    themes: themeTotals.flatMap(({ theme, count }) => theme ? [{ theme, count, label: HARNESS_FEEDBACK_THEME_LABELS[theme] }] : [])
      .sort((a, b) => a.label.localeCompare(b.label)),
    groups: groups.map(({ resolvedAt, resolvedEffectiveAt, resolvedPullRequest, resolvedCommit, cameBackAt, cameBackCount, ...group }) => ({
      ...group, themeLabel: group.theme ? HARNESS_FEEDBACK_THEME_LABELS[group.theme] : null,
      categoryLabel: harnessFeedbackCategoryLabel(group.category), firstSeenAt: group.firstSeenAt.toISOString(), lastSeenAt: group.lastSeenAt.toISOString(),
      ...harnessFeedbackResolution({ resolvedAt, resolvedEffectiveAt, resolvedPullRequest, resolvedCommit, cameBackAt, cameBackCount }),
    })),
    ungroupedReports: ungroupedReports.map((report) => ({ ...report, createdAt: report.createdAt.toISOString() })),
  }
}

const reportDetails = { ...reportMetadata, symptom: Reports.symptom, workaround: Reports.workaround }

export async function readUngroupedHarnessFeedbackReport(organizationId: DenTypeId<"organization">, reportId: DenTypeId<"harnessFeedbackReport">) {
  const [report] = await db.$primary.select(reportDetails).from(Reports).where(and(
    eq(Reports.organizationId, organizationId), eq(Reports.id, reportId), isNull(Reports.groupId),
  )).limit(1)
  return report ? { reports: [{ ...report, createdAt: report.createdAt.toISOString() }] } : null
}

export async function readHarnessFeedbackGroup(organizationId: DenTypeId<"organization">, groupId: DenTypeId<"harnessFeedbackGroup">) {
  const [group] = await db.select({ id: Groups.id }).from(Groups)
    .where(and(eq(Groups.organizationId, organizationId), eq(Groups.id, groupId))).limit(1)
  if (!group) return null
  const reports = await db.select(reportDetails)
    .from(Reports).where(and(eq(Reports.organizationId, organizationId), eq(Reports.groupId, groupId)))
    .orderBy(desc(Reports.createdAt), desc(Reports.id)).limit(PAGE_SIZE)
  return { reports: reports.map((report) => ({ ...report, createdAt: report.createdAt.toISOString() })) }
}
