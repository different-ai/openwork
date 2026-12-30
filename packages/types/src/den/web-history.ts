import { z } from "zod"
import { cloudChatSessionIdSchema } from "@openwork/types/den/remote-sessions"

export const WEB_HISTORY_REQUEST_BYTES = 30 * 1024 * 1024
const millis = z.number().int().nonnegative()
const historyMessage = z.looseObject({
  id: z.string().regex(/^msg_[a-zA-Z0-9_-]{1,236}$/),
  type: z.enum(["agent-switched", "model-switched", "location-switched", "user", "synthetic", "system",
    "skill", "shell", "assistant", "compaction", "idle"]),
  time: z.looseObject({ created: millis, completed: millis.optional() }),
})
export const webHistoryChatSchema = z.strictObject({
  id: cloudChatSessionIdSchema,
  parentID: cloudChatSessionIdSchema.optional(),
  title: z.string().optional(),
  time: z.strictObject({ created: millis, updated: millis, archived: millis.optional(), idle: millis.optional() }),
  cost: z.number(),
  tokens: z.strictObject({
    input: z.number(), output: z.number(), reasoning: z.number(),
    cache: z.strictObject({ read: z.number(), write: z.number() }),
  }),
  messages: z.array(historyMessage),
})
export type WebHistoryChat = z.infer<typeof webHistoryChatSchema>

const digest = z.string().regex(/^[a-f0-9]{64}$/)
const receipt = { sessionId: cloudChatSessionIdSchema, digest }
export const webHistoryRequestSchema = z.discriminatedUnion("mode", [
  z.strictObject({ mode: z.literal("copy"), ...receipt, chat: webHistoryChatSchema }),
  z.strictObject({ mode: z.literal("verify"), ...receipt }),
])
export type WebHistoryRequest = z.infer<typeof webHistoryRequestSchema>
export const webHistoryResultSchema = z.strictObject({ digest, imported: z.boolean() })

export async function webHistoryDigest(owner: string, chat: WebHistoryChat): Promise<string> {
  const json = JSON.stringify([owner, chat], (_, value: unknown) => {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return value
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
  })
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(json))
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("")
}
