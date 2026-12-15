import { captureResponseIdentity, createSseUsageParser, emptyUsage, hasUsage, isRecord, readNumber, readReportedCost } from "@openwork-ee/gateway-protocols/usage/shared"
import type { ParsedUsage, UsageParser, UsageCostOptions } from "@openwork-ee/gateway-protocols/usage/shared"

function applyUsage(target: ParsedUsage, usage: unknown, options: { partial: boolean }) {
  if (!isRecord(usage)) return
  const input = readNumber(usage.input_tokens)
  const output = readNumber(usage.output_tokens)
  const cacheWrite = readNumber(usage.cache_creation_input_tokens)
  const cacheRead = readNumber(usage.cache_read_input_tokens)
  if (input !== null || !options.partial) target.inputTokens = input ?? target.inputTokens
  if (output !== null || !options.partial) target.outputTokens = output ?? target.outputTokens
  if (cacheWrite !== null) target.cacheWriteTokens = cacheWrite
  if (cacheRead !== null) target.cacheReadTokens = cacheRead
  if (target.inputTokens !== null && target.outputTokens !== null) {
    target.totalTokens = target.inputTokens + target.outputTokens + (target.cacheReadTokens ?? 0) + (target.cacheWriteTokens ?? 0)
  }
  target.found = hasUsage(target)
}

function applyEvent(target: ParsedUsage, event: unknown, options: UsageCostOptions) {
  if (!isRecord(event)) return
  if (event.type === "message_start" && isRecord(event.message)) {
    captureResponseIdentity(target, event.message)
    if (typeof event.message.model === "string") target.model = event.message.model
    applyUsage(target, event.message.usage, { partial: true })
    return
  }
  if (event.type === "message_delta") {
    if (isRecord(event.usage)) target.costUsd = readReportedCost(event.usage, options) ?? target.costUsd
    applyUsage(target, event.usage, { partial: true })
  }
}

export function parseAnthropicMessagesJsonUsage(body: unknown, options: UsageCostOptions = {}): ParsedUsage {
  const usage = emptyUsage()
  if (!isRecord(body)) return usage
  captureResponseIdentity(usage, body)
  if (typeof body.model === "string") usage.model = body.model
  if (isRecord(body.usage)) usage.costUsd = readReportedCost(body.usage, options)
  applyUsage(usage, body.usage, { partial: false })
  return usage
}

export function createAnthropicMessagesSseUsageParser(options: UsageCostOptions & { maxBufferLength?: number } = {}): UsageParser {
  return createSseUsageParser((target, event) => applyEvent(target, event, options), options)
}
