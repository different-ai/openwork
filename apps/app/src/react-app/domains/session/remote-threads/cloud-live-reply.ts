import type { TextUIPart, UIMessage } from "ai"

import { SYNTHETIC_SESSION_ERROR_MESSAGE_PREFIX } from "@/app/types"
import { getMessageCompleted } from "@/components/chat/utils"

function streamingText(messageId: string, index: number, text: string): TextUIPart {
  return { type: "text", text, state: "streaming", providerMetadata: { opencode: { partId: `${messageId}:${index}` } } }
}

export function mergeCloudLiveReply(
  messages: UIMessage[],
  reply: { messageId: string; text: string } | null,
): UIMessage[] {
  if (!reply?.text.trim()) return messages
  const lastUser = messages.findLastIndex((message) => message.role === "user")
  if (lastUser < 0) return messages

  const current = messages.findLastIndex((message) => message.role === "assistant")
  const { messageId, text } = reply
  if (current < lastUser) {
    const failureId = `${SYNTHETIC_SESSION_ERROR_MESSAGE_PREFIX}${messageId}`
    if (messages.some((message) => message.id === messageId || message.id === failureId)) return messages
    return [...messages, { id: messageId, role: "assistant", parts: [streamingText(messageId, 0, text)] }]
  }

  const message = messages[current]
  if (message.id !== messageId || getMessageCompleted(message) !== null) return messages
  const persisted = message.parts.flatMap((part) => part.type === "text" ? [part.text] : []).join("")
  if (text.length <= persisted.length || !text.startsWith(persisted)) return messages

  const suffix = text.slice(persisted.length)
  const parts = [...message.parts]
  const tail = parts.at(-1)
  if (tail?.type === "text") {
    parts[parts.length - 1] = { ...tail, text: tail.text + suffix, state: "streaming" }
  } else {
    parts.push(streamingText(messageId, parts.length, suffix))
  }
  return messages.map((item, index) => index === current ? { ...message, parts } : item)
}
