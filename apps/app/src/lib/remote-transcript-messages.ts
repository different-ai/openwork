import type { DynamicToolUIPart, UIMessage } from "ai"

import { cloudChatSessionIdSchema, cloudRunSchema } from "@openwork/types/den/remote-sessions"

import { presentOpencodeSessionError } from "@/react-app/domains/session/sync/session-error"
import { createSessionErrorUIMessage } from "@/react-app/domains/session/sync/usechat-adapter"
import type { RemoteTranscriptMessage, RemoteTranscriptPart } from "./remote-session-thread"

type ToolPart = Extract<RemoteTranscriptPart, { type: "tool" }>

function parseInput(input: string | null): unknown {
  if (!input) return {}
  try {
    const parsed: unknown = JSON.parse(input)
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

function toolUIPart(part: ToolPart, live: boolean): DynamicToolUIPart {
  const input = parseInput(part.input)
  const base = {
    type: "dynamic-tool" as const,
    toolName: part.name,
    toolCallId: part.id,
    callProviderMetadata: {
      opencode: { partId: part.id },
      ...(part.startedAt === null ? {} : { openwork: { toolStartedAt: part.startedAt } }),
    },
  }
  const status = part.status?.toLowerCase() ?? null
  if (status === "error" || (status === null && part.error)) {
    return { ...base, state: "output-error", input, errorText: part.error ?? part.output ?? "" }
  }
  if (status === "completed" || (status === null && part.output !== null)) {
    return { ...base, state: "output-available", input, output: part.output ?? "" }
  }
  if (!live) return { ...base, state: "output-available", input, output: part.output ?? "" }
  return status === "pending" || status === "streaming"
    ? { ...base, state: "input-streaming", input }
    : { ...base, state: "input-available", input }
}

function assistantParts(message: RemoteTranscriptMessage, live: boolean): UIMessage["parts"] {
  return message.parts.map((part, index): UIMessage["parts"][number] => {
    if (part.type === "text") {
      return { type: "text", text: part.text, state: "done", providerMetadata: { opencode: { partId: `${message.id}:${index}` } } }
    }
    if (part.type === "reasoning") {
      return {
        type: "reasoning",
        text: part.text,
        state: "done",
        providerMetadata: {
          opencode: { partId: `${message.id}:${index}` },
          ...(part.durationMs === null ? {} : { openwork: { durationMs: part.durationMs } }),
        },
      }
    }
    return toolUIPart(part, live)
  })
}

function metadata(message: RemoteTranscriptMessage) {
  const opencode = {
    ...(message.createdAt === null ? {} : { created: message.createdAt }),
    ...(message.completedAt === null ? {} : { completed: message.completedAt }),
  }
  return Object.keys(opencode).length > 0 ? { metadata: { opencode } } : {}
}

function userParts(message: RemoteTranscriptMessage, cloudSessionId: string | undefined): UIMessage["parts"] {
  const files: UIMessage["parts"] = cloudSessionId && message.files && cloudRunSchema.shape.messageId.safeParse(message.id).success
    ? message.files.flatMap((file, index): UIMessage["parts"] => file ? [{
      type: "file",
      filename: file.path ?? file.name,
      mediaType: file.mime,
      url: `openwork-cloud-file:${cloudSessionId}/${message.id}/${index}`,
    }] : [])
    : []
  return !message.text.trim() && files.length > 0 ? files : [{ type: "text", text: message.text }, ...files]
}

export function remoteTranscriptToUIMessages(
  messages: readonly RemoteTranscriptMessage[],
  options: { running: boolean; cloudSessionId?: string },
): UIMessage[] {
  const cloudSessionId = cloudChatSessionIdSchema.safeParse(options.cloudSessionId).data
  const lastAssistant = messages.findLastIndex((message) => message.role === "assistant")
  return messages.flatMap((message, index): UIMessage[] => {
    if (message.role === "user") {
      return [{ id: message.id, role: "user", ...metadata(message), parts: userParts(message, cloudSessionId) }]
    }
    const live = options.running && index === lastAssistant
    const reply: UIMessage = { id: message.id, role: "assistant", ...metadata(message), parts: assistantParts(message, live) }
    if (!message.error) return [reply]
    const failedAt = message.completedAt ?? message.createdAt
    const failure = createSessionErrorUIMessage(
      message.id,
      presentOpencodeSessionError({ name: "RemoteTaskError", message: message.error }),
      failedAt === null ? undefined : { created: failedAt },
    )
    return reply.parts.length > 0 ? [reply, failure] : [failure]
  })
}
