import type { AssistantMessage, ImageContent, Model, ProviderStreams, TextContent, ToolCall, TranscriptContext } from "@earendil-works/pi-ai"
import { createModels, createProvider } from "@earendil-works/pi-ai/models"
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream"
import { isContextOverflow } from "@earendil-works/pi-ai/utils/overflow"
import { contentText } from "@earendil-works/pi-ai/utils/text"
import { getCurrentSystemPrompt, getCurrentTools } from "@earendil-works/pi-ai/utils/transcript"
import type { ConversationRetryPolicy } from "@earendil-works/pi-durable"
import { z } from "zod"
import { ModelError, type ModelRequest } from "../model.js"
import type { Message } from "../types.js"
import { PI_PROVIDER, type PiModelFailure, type PiModels, type PiModelsInput } from "./contract.js"

export const PI_MODEL_RETRY: Readonly<Pick<ConversationRetryPolicy, "enabled" | "maxRetries">> = { enabled: true, maxRetries: 1 }

const MODEL_ID = "runner"
const argumentsSchema = z.record(z.string(), z.json())

function parts(content: string | (TextContent | ImageContent)[]) {
  if (typeof content === "string") return { text: content }
  const images = content.flatMap(part => part.type === "image" ? [{ mediaType: part.mimeType, data: part.data }] : [])
  return { text: contentText(content), ...(images.length ? { images } : {}) }
}

function toModelRequest({ messages }: TranscriptContext): Pick<ModelRequest, "system" | "tools" | "messages" | "cacheAfter"> {
  const converted: Message[] = []
  const earlierTurnEnds: Message[] = []
  for (const message of messages) {
    switch (message.role) {
      case "system": break
      case "user": {
        const previous = converted.at(-1)
        if (previous) earlierTurnEnds.push(previous)
        converted.push({ role: "user", ...parts(message.content) })
        break
      }
      case "toolResult": {
        const { text, images } = parts(message.content)
        converted.push({ role: "tool", callId: message.toolCallId, name: message.toolName, output: text, images, isError: message.isError })
        break
      }
      case "assistant":
        if (message.stopReason === "error" || message.stopReason === "aborted") break
        converted.push({ role: "assistant", text: contentText(message.content), toolCalls: message.content.flatMap(block => block.type === "toolCall"
          ? [{ id: block.id, name: block.name, input: block.arguments, inputError: block.argumentsError }]
          : []) })
    }
  }
  return {
    system: getCurrentSystemPrompt(messages),
    tools: getCurrentTools(messages).map(tool => ({ name: tool.name, description: tool.description, inputSchema: { ...tool.parameters } })),
    messages: converted,
    // The provider transcript has user boundaries, not the runner's turn IDs.
    cacheAfter: new Set([...earlierTurnEnds.slice(-2), ...converted.slice(-1)]),
  }
}

function publicFailure(error: ModelError, response: AssistantMessage): string {
  const overflow = error.code === "model_http_413" || error.code === "model_stream_request_too_large"
    || (!error.retryable && isContextOverflow({ ...response, stopReason: "error", errorMessage: [error.detail, error.message].filter(Boolean).join("\n") }))
  if (overflow) return "The input exceeds the context window."
  return error.retryable ? "The model service is temporarily unavailable." : "Model request failed."
}

function notify<Args extends unknown[]>(tap: ((...args: Args) => void) | undefined, ...args: Args) {
  try {
    tap?.(...args)
  } catch {
  }
}

export function createPiModels(input: PiModelsInput): PiModels {
  const stream: ProviderStreams["stream"] = (model, context, options = {}) => {
    const events = createAssistantMessageEventStream()
    const signal = options.signal ?? new AbortController().signal
    const usage: AssistantMessage["usage"] = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }
    const response: AssistantMessage = { role: "assistant", api: model.api, provider: model.provider, model: model.id, content: [], usage, stopReason: "pending", timestamp: Date.now() }
    let text: TextContent | undefined
    const appendText = (delta: string) => {
      if (!delta || signal.aborted) return
      if (!text) {
        text = { type: "text", text: "" }
        response.content[0] = text
        events.push({ type: "text_start", contentIndex: 0, partial: response })
      }
      text.text += delta
      events.push({ type: "text_delta", contentIndex: 0, delta, partial: response })
    }
    const endText = (content: string) => {
      if (!text) return
      text.text = content
      events.push({ type: "text_end", contentIndex: 0, content, partial: response })
      text = undefined
    }
    const fail = (reason: "error" | "aborted", message: string, failure?: PiModelFailure) => {
      response.stopReason = reason
      response.errorMessage = message
      if (failure) notify(input.onFailure, failure)
      events.push({ type: "error", reason, error: response })
    }
    void (async () => {
      try {
        signal.throwIfAborted()
        const call = input.resolve()
        signal.throwIfAborted()
        if (!call) {
          fail("error", "Model request failed.", { code: "model_credentials_missing", retryable: false })
          return
        }
        events.push({ type: "start", partial: response })
        const result = await call.client.complete({
          ...toModelRequest(context), model: call.model, apiKey: call.apiKey, signal,
          onText: delta => {
            appendText(delta)
            notify(input.onText, delta)
          },
          onReset: () => {
            endText("")
            notify(input.onReset)
          },
        })
        signal.throwIfAborted()
        if (!text && result.text) appendText(result.text)
        if (text) endText(result.text)
        else response.content.length = 0
        for (const call of result.toolCalls) {
          const contentIndex = response.content.length
          const args = argumentsSchema.safeParse(call.input)
          const argumentsError = call.inputError ?? (!args.success ? "Tool arguments were not a JSON object." : undefined)
          const block: ToolCall = {
            type: "toolCall", id: call.id, name: call.name, arguments: {}, ...(argumentsError ? { argumentsError } : {}),
          }
          response.content.push(block)
          events.push({ type: "toolcall_start", contentIndex, partial: response })
          if (args.success) block.arguments = args.data
          events.push({ type: "toolcall_end", contentIndex, toolCall: block, partial: response })
        }
        usage.cacheRead = result.usage.cachedInputTokens
        usage.input = Math.max(0, result.usage.inputTokens - usage.cacheRead)
        usage.output = result.usage.outputTokens
        usage.totalTokens = result.usage.inputTokens + usage.output
        if (result.model) notify(input.onAnswered, result.model)
        response.stopReason = result.cutOff ? "length" : result.toolCalls.length ? "toolUse" : "stop"
        events.push({ type: "done", reason: response.stopReason, message: response })
      } catch (error) {
        if (signal.aborted) fail("aborted", "Model request cancelled.")
        else if (error instanceof ModelError) fail("error", publicFailure(error, response), { code: error.code, detail: error.detail, retryable: error.retryable })
        else fail("error", "Model request failed.", { code: "runner_error", retryable: false })
      } finally {
        events.end()
      }
    })()
    return events
  }

  const model: Model<"openwork-runner"> = {
    provider: PI_PROVIDER,
    id: MODEL_ID,
    name: "OpenWork runner",
    api: "openwork-runner",
    baseUrl: "",
    reasoning: false,
    input: ["text", "image"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: input.contextWindow,
    maxTokens: input.maxOutputTokens,
  }
  const models = createModels()
  models.setProvider(createProvider({
    id: PI_PROVIDER,
    models: [model],
    auth: { apiKey: { name: "OpenWork runner", resolve: async () => ({ auth: {} }) } },
    api: { stream, streamSimple: stream },
  }))
  return { models, model: { provider: PI_PROVIDER, modelId: MODEL_ID } }
}
