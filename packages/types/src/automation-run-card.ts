import type { AutomationRun, AutomationRunEvent } from "@openwork/types/automations"
import { automationOutcomeLine } from "@openwork/types/automation-run-text"

export type AutomationRunCardStatus =
  | "working"
  | "done"
  | "partly_done"
  | "failed"
  | "needs_you"
  | "missed"
  | "cancelled"

export type AutomationRunIssue = {
  key: string
  kind: "connection" | "approval" | "blocked" | "failed"
  tool: string | null
  connectionId: string | null
  connectionName: string | null
  needsConnection: boolean
}

export type AutomationRunCardModel = {
  runId: string
  automationId: string
  name: string
  status: AutomationRunCardStatus
  at: number
  outcome: string | null
  issues: AutomationRunIssue[]
}

export type AutomationRunCardRun = Pick<
  AutomationRun,
  "id" | "automationId" | "status" | "error" | "resultSummary" | "attemptCount" | "startedAt" | "finishedAt" | "scheduledFor" | "createdAt"
>

export type AutomationRunCardEvent = Pick<AutomationRunEvent, "type" | "payload" | "attempt" | "sequence">

const issuePriority: Record<AutomationRunIssue["kind"], number> = { connection: 0, approval: 1, blocked: 2, failed: 3 }
const catalogLookup = /(?:^|[_.:/-])(?:search|list|find|discover|lookup)[_-](?:capabilities|tools)$/i

function text(value: unknown): string | null {
  return typeof value === "string" ? value.trim() || null : null
}

function stepOutcome(payload: AutomationRunCardEvent["payload"]): "done" | "approval" | "blocked" | "failed" | null {
  const outcome = text(payload.outcome)
  const status = text(payload.status)
  if (outcome === "asked") return "approval"
  if (outcome === "blocked") return "blocked"
  if (outcome === "failed" || status === "error") return "failed"
  if (outcome === "done" || status === "completed") return "done"
  return null
}

function runIssues(events: readonly AutomationRunCardEvent[], attemptCount: number): AutomationRunIssue[] {
  const ordered = [...events].sort((a, b) => a.attempt - b.attempt || a.sequence - b.sequence)
  const latestAttempt = Math.max(attemptCount, ordered.at(-1)?.attempt ?? 0)
  const issues = new Map<string, AutomationRunIssue>()
  for (const { attempt, sequence, type, payload } of ordered) {
    if (attempt !== latestAttempt) continue
    if (type !== "warning" && type !== "capability_execution") continue
    const connectionId = text(payload.connectionId)
    const connectionName = text(payload.connectionName)
    const connection = connectionId ? ["id", connectionId] : ["name", connectionName]
    if (type === "warning") {
      if (payload.code !== "connection_action_required") continue
      const key = JSON.stringify(["connection", connection])
      issues.delete(key)
      issues.set(key, {
        key, kind: "connection", tool: null, connectionId, connectionName,
        needsConnection: payload.state === "needs_connection",
      })
      continue
    }
    const tool = text(payload.tool) ?? text(payload.name)
    if (tool && catalogLookup.test(tool.replace(/([a-z0-9])([A-Z])/g, "$1_$2"))) continue
    const outcome = stepOutcome(payload)
    if (!outcome) continue
    const key = JSON.stringify(["step", connection, tool ?? [attempt, sequence]])
    issues.delete(key)
    if (outcome !== "done") {
      issues.set(key, { key, kind: outcome, tool, connectionId, connectionName, needsConnection: false })
    }
  }
  return [...issues.values()].sort((a, b) => issuePriority[a.kind] - issuePriority[b.kind])
}

function cardStatus(run: AutomationRunCardRun, issues: readonly AutomationRunIssue[]): AutomationRunCardStatus {
  const needsYou = run.error?.code === "connection_action_required"
  switch (run.status) {
    case "queued":
    case "claimed":
    case "running":
      return needsYou || issues.some(({ kind }) => kind === "approval") ? "needs_you" : "working"
    case "cancelled":
      return "cancelled"
    case "skipped":
      return run.error?.code === "runner_unavailable" && run.attemptCount === 0 && run.startedAt === null ? "missed" : "failed"
    case "failed":
      return needsYou ? "needs_you" : "failed"
    case "succeeded":
      if (needsYou) return "needs_you"
      return issues.length > 0 ? "partly_done" : "done"
  }
}

export function automationRunCardModel(input: {
  name: string
  run: AutomationRunCardRun
  events?: readonly AutomationRunCardEvent[]
}): AutomationRunCardModel {
  const { run, name, events = [] } = input
  const issues = runIssues(events, run.attemptCount)
  const status = cardStatus(run, issues)
  const summary = run.resultSummary?.trim()
  return {
    runId: run.id,
    automationId: run.automationId,
    name,
    status,
    at: run.finishedAt ?? run.startedAt ?? run.scheduledFor ?? run.createdAt,
    outcome: status === "working" ? null : automationOutcomeLine(summary || run.error?.message),
    issues,
  }
}
