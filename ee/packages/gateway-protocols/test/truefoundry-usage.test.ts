import assert from "node:assert/strict"
import test from "node:test"
import {
  createAnthropicMessagesSseUsageParser,
  createOpenAiChatSseUsageParser,
  createOpenAiResponsesSseUsageParser,
  parseAnthropicMessagesJsonUsage,
  parseOpenAiChatJsonUsage,
  parseOpenAiResponsesJsonUsage,
} from "@openwork-ee/gateway-protocols"

const options = { trueFoundry: true }
const protocols = [
  ["Chat", parseOpenAiChatJsonUsage, createOpenAiChatSseUsageParser, (usage: unknown) => ({ usage })],
  ["Responses", parseOpenAiResponsesJsonUsage, createOpenAiResponsesSseUsageParser, (usage: unknown) => ({ type: "response.completed", response: { usage } })],
  ["Messages (protocol layer)", parseAnthropicMessagesJsonUsage, createAnthropicMessagesSseUsageParser, (usage: unknown) => ({ type: "message_delta", usage })],
] as const

for (const [protocol, parseJson, createSse, event] of protocols) {
  test(`${protocol} reads TrueFoundry USD from JSON and streaming usage, preserving zero`, () => {
    for (const usage of [{ costInUSD: 0.002 }, { costInUSD: 0, cost: 1 }]) {
      const json = parseJson({ usage }, options)
      assert.equal(json.costUsd, usage.costInUSD)
      assert.equal(json.found, true)
      const sse = createSse(options)
      sse.push(`data: ${JSON.stringify(event(usage))}\n\n`)
      assert.equal(sse.result().costUsd, usage.costInUSD)
      assert.equal(sse.result().found, true)
    }
  })

  test(`${protocol} rejects invalid USD and only uses the TrueFoundry field when enabled`, () => {
    for (const costInUSD of [-1, Infinity, NaN, "0.002"]) {
      assert.equal(parseJson({ usage: { costInUSD, cost: 0 } }, options).costUsd, 0)
      assert.equal(parseJson({ usage: { costInUSD, cost: -1 } }, options).costUsd, null)
      const sse = createSse(options)
      sse.push(`data: ${JSON.stringify(event({ costInUSD }))}\n\n`)
      assert.equal(sse.result().costUsd, null)
    }
    assert.equal(parseJson({ usage: { costInUSD: 0.004, cost: 0.003 } }).costUsd, 0.003)
    const sse = createSse()
    sse.push(`data: ${JSON.stringify(event({ costInUSD: 0.004, cost: 0.003 }))}\n\n`)
    assert.equal(sse.result().costUsd, 0.003)
  })
}
