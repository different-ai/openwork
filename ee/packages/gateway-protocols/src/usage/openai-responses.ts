import { captureResponseIdentity, createSseUsageParser, emptyUsage, hasUsage, isRecord, readNumber, readReportedCost } from "@openwork-ee/gateway-protocols/usage/shared"
import type { ParsedUsage, UsageParser, UsageCostOptions } from "@openwork-ee/gateway-protocols/usage/shared"

const terminalEventTypes = new Set(["response.completed", "response.incomplete"])

function applyResponse(target: ParsedUsage, response: unknown, options: UsageCostOptions & { usage: boolean }) {
  if (!isRecord(response)) return
  captureResponseIdentity(target, response)
  if (typeof response.model === "string") target.model = response.model
  if (!options.usage || !isRecord(response.usage)) return
  const usage = response.usage
  target.costUsd = readReportedCost(usage, options) ?? target.costUsd
  const inputDetails = isRecord(usage.input_tokens_details) ? usage.input_tokens_details : null
  const outputDetails = isRecord(usage.output_tokens_details) ? usage.output_tokens_details : null
  target.inputTokens = readNumber(usage.input_tokens)
  target.outputTokens = readNumber(usage.output_tokens)
  target.totalTokens = readNumber(usage.total_tokens)
  target.cacheReadTokens = inputDetails ? readNumber(inputDetails.cached_tokens) : null
  target.reasoningTokens = outputDetails ? readNumber(outputDetails.reasoning_tokens) : null
  target.found = hasUsage(target)
}

function applyEvent(target: ParsedUsage, event: unknown, options: UsageCostOptions) {
  if (!isRecord(event) || typeof event.type !== "string") return
  applyResponse(target, event.response, { ...options, usage: terminalEventTypes.has(event.type) })
}

export function parseOpenAiResponsesJsonUsage(body: unknown, options: UsageCostOptions = {}): ParsedUsage {
  const usage = emptyUsage()
  applyResponse(usage, body, { ...options, usage: true })
  return usage
}

export function createOpenAiResponsesSseUsageParser(options: UsageCostOptions & { maxBufferLength?: number } = {}): UsageParser {
  return createSseUsageParser((target, event) => applyEvent(target, event, options), options)
}
