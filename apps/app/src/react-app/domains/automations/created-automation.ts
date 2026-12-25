import type { DynamicToolUIPart } from "ai"
import { automationDetailSchema, type AutomationDetail } from "@openwork/types/automations"

import { connectDenOperation, parseRecord } from "@/lib/capability-call"

export type CreatedAutomation = Pick<AutomationDetail, "automation" | "revision">

const CREATE_OPERATION = "createCloudAutomation"
const EXECUTE_CAPABILITY_TOOLS = new Set(["openwork-cloud_execute_capability", "openwork_execute_capability", "execute_capability"])

function calledCreateOperation(part: DynamicToolUIPart): boolean {
  if (connectDenOperation(part.toolName) === CREATE_OPERATION) return true
  if (!EXECUTE_CAPABILITY_TOOLS.has(part.toolName)) return false
  const name = parseRecord(part.input)?.name
  return typeof name === "string" && name.replace(/^(?:tools\.den\.|den[.:_])/, "") === CREATE_OPERATION
}

function contentRecord(content: unknown): Record<string, unknown> | null {
  if (!Array.isArray(content)) return null
  return parseRecord(content.flatMap((item: unknown) => {
    if (typeof item !== "object" || item === null || !("text" in item) || typeof item.text !== "string") return []
    return [item.text]
  }).join(""))
}

function decodeOutput(output: unknown): unknown {
  if (typeof output !== "string") return output
  try {
    return JSON.parse(output)
  } catch {
    return null
  }
}

function resultRecords(output: unknown) {
  const decoded = decodeOutput(output)
  const envelope = Array.isArray(decoded) ? contentRecord(decoded) : parseRecord(decoded)
  return {
    envelope,
    structured: parseRecord(envelope?.structuredContent),
    content: contentRecord(envelope?.content),
  }
}

function isBlocked(result: Record<string, unknown> | null): boolean {
  return result !== null && (result.isError === true || result.error != null || result.ok === false
    || result.state === "pending" || result.status === "pending" || result.outcome === "approval_required"
    || result.requiresApproval === true)
}

export function createdAutomationFromToolPart(part: DynamicToolUIPart): CreatedAutomation | null {
  if (part.state !== "output-available" || !calledCreateOperation(part)) return null
  const output = resultRecords(part.output)
  const preserved = resultRecords(part.callProviderMetadata?.openwork?.mcpResult)
  if ([...Object.values(output), ...Object.values(preserved)].some(isBlocked)) return null

  const result = output.structured ?? preserved.structured ?? output.content ?? preserved.content ?? output.envelope
  const parsed = automationDetailSchema.safeParse(result)
  if (!parsed.success) return null
  const { automation, revision } = parsed.data
  if (automation.state !== "active" || automation.agentId || revision.executionTarget === "desktop") return null
  if (automation.id !== revision.automationId || automation.currentRevisionId !== revision.id) return null
  return { automation, revision }
}
