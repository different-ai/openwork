import { z } from "zod"
import { cloudChatSessionIdSchema } from "@openwork/types/den/remote-sessions"

export const WEB_HISTORY_REQUEST_BYTES = 30 * 1024 * 1024
const millis = z.number().int().nonnegative()
const messageId = z.string().regex(/^msg_[a-zA-Z0-9_-]{1,236}$/)
const time = z.looseObject({ created: millis, completed: millis.optional() })
const base = { id: messageId, time }
const model = z.looseObject({ id: z.string(), providerID: z.string() })
const textBlock = z.looseObject({ type: z.enum(["text", "reasoning"]), text: z.string() })
const toolBlock = z.looseObject({
  type: z.literal("tool"), id: z.string(), name: z.string(), time,
  state: z.looseObject({ status: z.enum(["completed", "error"]), input: z.record(z.string(), z.unknown()) }),
})
const outcome = z.enum(["succeeded", "failed", "interrupted"])
const historyMessage = z.discriminatedUnion("type", [
  z.looseObject({ ...base, type: z.literal("agent-switched"), agent: z.string() }),
  z.looseObject({ ...base, type: z.literal("model-switched"), model }),
  z.looseObject({ ...base, type: z.literal("location-switched"), location: z.looseObject({ directory: z.string() }) }),
  z.looseObject({ ...base, type: z.enum(["user", "synthetic", "system", "skill"]), text: z.string() }),
  z.looseObject({ ...base, type: z.literal("shell"), command: z.string(), status: z.enum(["exited", "timeout", "killed"]) }),
  z.looseObject({
    id: messageId, type: z.literal("assistant"), agent: z.string(), model, time: time.extend({ completed: millis }),
    content: z.array(z.discriminatedUnion("type", [textBlock, toolBlock])),
  }),
  z.looseObject({ ...base, type: z.literal("compaction"), status: z.enum(["completed", "failed"]), reason: z.enum(["auto", "manual"]) }),
  z.looseObject({ ...base, type: z.literal("idle"), outcome }),
])
export const webHistoryChatSchema = z.strictObject({
  id: cloudChatSessionIdSchema,
  parentID: cloudChatSessionIdSchema.optional(),
  metadata: z.strictObject({
    openworkSessionLink: z.strictObject({
      kind: z.literal("side"), parentID: cloudChatSessionIdSchema, owned: z.literal(true).optional(),
    }),
  }).optional(),
  title: z.string().optional(),
  revert: z.strictObject({ messageID: messageId }).optional(),
  outcome: outcome.optional(),
  time: z.strictObject({
    created: millis, updated: millis, archived: millis.optional(),
    busy: millis.optional(), idle: millis.optional(), viewed: millis.optional(),
  }),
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
  z.strictObject({ mode: z.literal("lookup"), sessionId: cloudChatSessionIdSchema }),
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
