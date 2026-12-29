import type { AutomationRunEvent } from "@openwork/types/automations"
import { t } from "@/i18n"

type RunOutcome = "done" | "failed" | "blocked" | "asked" | "waiting"

const outcomeRank: Record<RunOutcome, number> = { done: 0, failed: 1, blocked: 2, asked: 3, waiting: 4 }

export const runOutcomeWords = {
  done: "",
  get failed() { return t("automations.did_not_work"); },
  get blocked() { return t("common.blocked_by_your_organization"); },
  get asked() { return t("automations.asked_for_a_yes"); },
  get waiting() { return t("automations.waiting_for_your_yes"); },
} satisfies Record<RunOutcome, string>

type RunTool = {
  tool: string | null
  connectionName: string | null
  label: string
  outcome: RunOutcome
}

type PendingTool = { toolName: string; connectionName?: string }

type RunStep = {
  kind: AutomationRunEvent["type"]
  label: string
  detail?: string
  time: number
}

const LOOKUP_LABEL = () => t("automations.looked_for_tools")
const CONNECTED_APP_LABEL = () => t("automations.used_a_connected_app")
const lookupName = /(?:^|[_.:/-])(?:search|list|find|discover|lookup)_(?:capabilities|tools)$/i
const gatewayName = /(?:^|[_.:/-])(?:execute|invoke|call)_capability$/i

function nonEmptyText(value: unknown) {
  return typeof value === "string" ? value.trim() || null : null
}

function splitToolWords(name: string) {
  return name.replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2").replace(/([a-z0-9])([A-Z])/g, "$1_$2")
}

export function toolLabel(tool: string, connectionName: string | null): string {
  const prefix = connectionName?.trim().toLowerCase().replace(/[\s-]+/g, "_")
  const name = prefix && tool.toLowerCase().startsWith(`${prefix}_`) ? tool.slice(prefix.length + 1) : tool
  const words = splitToolWords(name).replace(/[_-]+/g, " ").trim().toLowerCase()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

function toolOutcome(payload: AutomationRunEvent["payload"], pending: readonly PendingTool[], tool: string | null, connectionName: string | null): RunOutcome {
  const { outcome, status } = payload
  const waiting = tool !== null && pending.some((item) => item.toolName === tool
    && (!connectionName || !item.connectionName || item.connectionName === connectionName))
  if (outcome === "asked") return waiting ? "waiting" : "asked"
  if (outcome === "blocked" || outcome === "failed" || outcome === "done") return outcome
  if (status === "error") return "failed"
  return "done"
}

function runTool(event: AutomationRunEvent, pending: readonly PendingTool[], includeLocal: boolean): RunTool | null {
  if (event.type === "capability_search") return { tool: null, connectionName: null, label: LOOKUP_LABEL(), outcome: "done" }
  if (event.type !== "capability_execution") return null
  const { payload } = event
  const tool = nonEmptyText(payload.tool)
  const name = nonEmptyText(payload.name)
  const connectionName = tool ? nonEmptyText(payload.connectionName) : null
  const normalizedName = name ? splitToolWords(name) : ""
  const lookup = !tool && lookupName.test(normalizedName)
  const gateway = !tool && gatewayName.test(normalizedName)
  if (!includeLocal && !tool && !lookup && !gateway) return null
  const label = tool ? toolLabel(tool, connectionName) || CONNECTED_APP_LABEL()
    : lookup ? LOOKUP_LABEL() : gateway ? CONNECTED_APP_LABEL() : name ? toolLabel(name, null) : t("automations.used_a_tool")
  return { tool, connectionName, label, outcome: toolOutcome(payload, pending, tool ?? (gateway ? name : null), connectionName) }
}

export function runToolSummary(events: readonly AutomationRunEvent[], pending: readonly PendingTool[] = []) {
  const lines = new Map<string, RunTool & { count: number }>()
  for (const event of events) {
    const entry = runTool(event, pending, false)
    if (!entry) continue
    const key = entry.tool ? `${entry.connectionName ?? ""}\0${entry.tool}` : entry.label
    const line = lines.get(key)
    if (!line) lines.set(key, { ...entry, count: 1 })
    else {
      line.count++
      if (outcomeRank[entry.outcome] > outcomeRank[line.outcome]) line.outcome = entry.outcome
    }
  }
  return [...lines.values()]
}

export function runToolPreview(lines: ReturnType<typeof runToolSummary>) {
  return { visible: lines.slice(0, 6), remaining: Math.max(0, lines.length - 6) }
}

export function runTextPreview(text: string, limit: number, expanded: boolean) {
  const long = text.length > limit
  return { long, text: long && !expanded ? `${text.slice(0, limit).trimEnd()}…` : text }
}

export { runMarkdownText, runResultData } from "@/react-app/kernel/automation-run-messages"

export function runUsageLabel({ inputTokens, outputTokens, costMicros }: Record<string, unknown>, compact = false): string | null {
  const parts: string[] = []
  if (typeof inputTokens === "number") parts.push(t("automations.in", { input_tokens: inputTokens.toLocaleString("en-US") }))
  if (typeof outputTokens === "number") parts.push(t("automations.out", { output_tokens: outputTokens.toLocaleString("en-US") }))
  if (!parts.length) return null
  if (compact) return parts.join(" · ")
  if (typeof costMicros === "number") parts.push(`$${(costMicros / 1_000_000).toFixed(4)}`)
  return t("automations.tokens_2", { parts: parts.join(" · ") })
}

export function runSteps(events: readonly AutomationRunEvent[], pending: readonly PendingTool[] = []): RunStep[] {
  return events.flatMap<RunStep>((event) => {
    const { type: kind, payload, createdAt: time } = event
    const base = { kind, time }
    switch (kind) {
      case "user":
      case "assistant": {
        const detail = payload.text
        return typeof detail === "string" && detail.trim() ? [{ ...base, label: kind === "user" ? t("extensions.add_instructions_label") : t("automations.reply"), detail }] : []
      }
      case "warning":
        return typeof payload.message === "string" ? [{ ...base, label: t("automations.note"), detail: payload.message }] : []
      case "capability_search":
        return [{ ...base, label: LOOKUP_LABEL() }]
      case "capability_execution": {
        const entry = runTool(event, pending, true)
        if (!entry) return []
        const label = entry.tool && entry.label !== CONNECTED_APP_LABEL()
          ? t("automations.used_in", { label: entry.label, connection_name: entry.connectionName ?? t("agents.permission_ask_connection") })
          : entry.label
        const detail = runOutcomeWords[entry.outcome]
        return [{ ...base, label, ...(detail ? { detail } : {}) }]
      }
      case "terminal":
        if (payload.status === "succeeded") return [{ ...base, label: t("automations.finished") }]
        if (payload.status === "failed") return [{ ...base, label: t("connect.diagnostics_status_failed") }]
        if (payload.status === "cancelled") return [{ ...base, label: t("automations.cancelled") }]
        return []
      case "usage": {
        const label = runUsageLabel(payload)
        return label ? [{ ...base, label }] : []
      }
    }
  })
}
