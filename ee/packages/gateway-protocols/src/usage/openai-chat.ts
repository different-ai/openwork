import { captureResponseIdentity, createSseUsageParser, emptyUsage, hasUsage, isRecord, readNumber, readReportedCost } from "@openwork-ee/gateway-protocols/usage/shared"
import type { ParsedUsage, UsageParser, UsageCostOptions } from "@openwork-ee/gateway-protocols/usage/shared"

export type OpenAiChatUsage = ParsedUsage
export type OpenAiChatSseUsageParser = UsageParser

function applyEvent(target: ParsedUsage, event: unknown, options: UsageCostOptions) {
  if (!isRecord(event)) return
  captureResponseIdentity(target, event)
  if (typeof event.model === "string") target.model = event.model
  if (!isRecord(event.usage)) return
  const usage = event.usage
  const promptDetails = isRecord(usage.prompt_tokens_details) ? usage.prompt_tokens_details : null
  const completionDetails = isRecord(usage.completion_tokens_details) ? usage.completion_tokens_details : null
  target.inputTokens = readNumber(usage.prompt_tokens)
  target.outputTokens = readNumber(usage.completion_tokens)
  target.totalTokens = readNumber(usage.total_tokens)
  target.cacheReadTokens = promptDetails ? readNumber(promptDetails.cached_tokens) : null
  target.cacheWriteTokens = (promptDetails ? readNumber(promptDetails.cache_write_tokens) : null) ?? readNumber(usage.cache_creation_input_tokens)
  target.reasoningTokens = completionDetails ? readNumber(completionDetails.reasoning_tokens) : null
  target.costUsd = readReportedCost(usage, options) ?? target.costUsd
  target.found = hasUsage(target)
}

export function parseOpenAiChatJsonUsage(body: unknown, options: UsageCostOptions = {}): OpenAiChatUsage {
  const usage = emptyUsage()
  applyEvent(usage, body, options)
  return usage
}

export function createOpenAiChatSseUsageParser(options: UsageCostOptions & { maxBufferLength?: number } = {}): OpenAiChatSseUsageParser {
  return createSseUsageParser((target, event) => applyEvent(target, event, options), options)
}
