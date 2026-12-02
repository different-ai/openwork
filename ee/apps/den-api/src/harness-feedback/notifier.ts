import { env } from "../env.js"
import { createLinearRoutingClient, deterministicLinearId, LinearDeliveryError, type LinearRoutingClient } from "../linear-client.js"
import { linearRoutingConfigured, readLinearRoutingTeamId } from "../linear-issue-routing.js"
import { appLogger } from "../observability/logger.js"
import { harnessFeedbackOrganizationIds, isHarnessFeedbackOrganization } from "./access.js"
import { harnessFeedbackCategoryLabel } from "./classifier.js"
import { claimDueHarnessFeedbackGroups, settleHarnessFeedbackGroup, type ClaimedHarnessFeedbackGroup } from "./repository.js"
import { readHarnessFeedbackWebhook } from "./settings.js"
import { createHarnessFeedbackSlackSender, type SlackDelivery } from "./slack.js"
import { HARNESS_FEEDBACK_THEME_LABELS } from "./themes.js"

const TICK_MS = 15_000
const BATCH_SIZE = 4
const MAX_ATTEMPTS = 3
const RETRY_BASE_MS = 60_000
const linear = createLinearRoutingClient(env.linear)

async function sendToLinear(client: LinearRoutingClient, teamId: string, group: ClaimedHarnessFeedbackGroup) {
  const reportCount = group.linearPendingReportCount ?? group.reportCount
  const link = new URL("/admin/harness-feedback", env.webUrl)
  link.searchParams.set("group", group.id)
  if (group.linearIssueId) {
    const newReports = reportCount - group.linearReportCount
    if (newReports > 0) await client.ensureComment({
      id: deterministicLinearId(`openwork:harness-feedback-comment:${group.id}:${reportCount}`),
      issueId: group.linearIssueId,
      body: `${newReports} new ${newReports === 1 ? "report" : "reports"}, ${reportCount} total. ${link.href}`,
    })
    return { id: group.linearIssueId, identifier: group.linearIssueIdentifier, url: group.linearIssueUrl, reportCount }
  }
  const category = harnessFeedbackCategoryLabel(group.category) ?? "Uncategorized"
  const theme = group.theme ? HARNESS_FEEDBACK_THEME_LABELS[group.theme] : "Unassigned"
  const issue = await client.ensureIssue(deterministicLinearId(`openwork:harness-feedback-group:${group.id}`), async () => ({
    teamId, title: group.title,
    description: [
      `**Theme:** ${theme}`, `**Category:** ${category}`, ...(group.tool ? [`**Tool:** ${group.tool}`] : []),
      `**Reports:** ${reportCount}`, `[Open in Den admin](${link.href})`,
    ].join("\n\n"),
    labelIds: await client.ensureLinearLabels(teamId, [`harness: ${category}`, `theme: ${theme}`]),
  }))
  return { ...issue, reportCount }
}

export async function notifyHarnessFeedbackTick(now = Date.now, makeSender = createHarnessFeedbackSlackSender, linearFetch?: typeof fetch) {
  const organizationIds = await harnessFeedbackOrganizationIds()
  if (!organizationIds.length) return
  const teamId = linearRoutingConfigured() ? await readLinearRoutingTeamId("harness_feedback") : null
  const webhookUrl = teamId ? null : await readHarnessFeedbackWebhook()
  const send = webhookUrl ? makeSender({ webhookUrl, webUrl: env.webUrl }) : undefined
  if (!teamId && !send) return
  const client = linearFetch ? createLinearRoutingClient(env.linear, linearFetch) : linear
  const groups = await claimDueHarnessFeedbackGroups(BATCH_SIZE, new Date(now()), organizationIds, Boolean(teamId))
  await Promise.all(groups.map(async (group) => {
    try {
      if (!(await isHarnessFeedbackOrganization(group.organizationId, { fresh: true })) || group.expiresAt <= now()) return
      let outcome: SlackDelivery
      let linearDelivery: Awaited<ReturnType<typeof sendToLinear>> | undefined
      if (teamId) {
        try {
          linearDelivery = await sendToLinear(client, teamId, group)
          outcome = "delivered"
        } catch (error) {
          outcome = error instanceof LinearDeliveryError ? error.outcome : "transient"
        }
      } else {
        outcome = group.expiredInFlight || !send ? "uncertain" : await send(group).catch(() => "uncertain")
      }
      const attempts = group.notifyAttempts + 1
      const finishedAt = now()
      const state = outcome === "delivered" ? "delivered" : outcome === "transient" && attempts < MAX_ATTEMPTS ? "pending" : "failed"
      const settled = await settleHarnessFeedbackGroup(group, state === "pending"
        ? { state, retryAt: finishedAt + RETRY_BASE_MS * 2 ** (attempts - 1) }
        : state === "delivered" ? { state, linear: linearDelivery } : { state }, new Date(finishedAt))
      if (!settled || outcome !== "delivered") {
        appLogger.warn("harness_feedback_notification_not_delivered", { group_id: group.id, outcome, attempts, settled })
      }
    } catch {
      appLogger.warn("harness_feedback_notification_settlement_failed", { group_id: group.id })
    }
  }))
}

export function startHarnessFeedbackNotifier(makeSender = createHarnessFeedbackSlackSender) {
  let inFlight: Promise<void> | undefined
  const timer = setInterval(() => inFlight ??= notifyHarnessFeedbackTick(Date.now, makeSender)
      .catch(() => { appLogger.warn("harness_feedback_notification_queue_unavailable", {}) })
      .finally(() => { inFlight = undefined }), TICK_MS)
  timer.unref()
  return async () => {
    clearInterval(timer)
    await inFlight
  }
}
