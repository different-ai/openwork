import { typeId } from "@openwork-ee/utils/typeid"
import { z } from "zod"

const code = z.string().regex(/^[0-9a-f]{32}$/)
const cursor = z.int().nonnegative()

const MAX_CHAT_COMMAND_UNITS = 8_192
const MAX_CHAT_WORKDIR_UNITS = 1_024
const MAX_CHAT_TIMEOUT_MS = 600_000
const MAX_CHAT_OUTPUT_BYTES = 32_000

const terminalData = (max: number) =>
  z.string().refine((data) => data.length <= max, `Terminal data exceeds ${max} UTF-16 code units.`)

const deviceId = typeId.schema("remoteDevice")
const uuid = z.uuid().toLowerCase()
const leaseGrant = { sourceId: deviceId, grantId: uuid }
const runFields = {
  command: terminalData(MAX_CHAT_COMMAND_UNITS).refine((value) => value.trim().length > 0 && !value.includes("\0")),
  workdir: terminalData(MAX_CHAT_WORKDIR_UNITS).refine((value) => value.trim().length > 0 && !/\p{Cc}/u.test(value)).optional(),
  timeoutMs: z.int().positive().max(MAX_CHAT_TIMEOUT_MS),
  fileTask: z.enum(["search", "edit"]).optional(),
  session: z.strictObject({ key: z.string().regex(/^[a-f0-9]{64}$/), action: z.enum(["start", "resume", "close"]) }).optional(),
}

const chatResultSchema = z.strictObject({
  id: uuid,
  output: z.string().refine((value) => Buffer.byteLength(value, "utf8") <= MAX_CHAT_OUTPUT_BYTES),
  truncated: z.boolean(),
  exitCode: z.int(),
})
const hostChatSchema = z.strictObject({ ...leaseGrant, result: chatResultSchema.optional() })
const chatJobSchema = z.strictObject({ ...leaseGrant, ...runFields, id: uuid, expiresAt: cursor })

export const MAX_CHAT_JOBS = 256
export const MAX_CHAT_RETIRED_GRANTS = 64
export const storedChatSchema = z.strictObject({
  ...leaseGrant,
  extended: z.literal(true).optional(),
  job: chatJobSchema.extend({ delivered: z.literal(true).optional() }).optional(),
  result: chatResultSchema.optional(),
  revoked: z.literal(true).optional(),
  usedIds: z.array(uuid).max(MAX_CHAT_JOBS).optional(),
  cancelledIds: z.array(uuid).max(MAX_CHAT_JOBS).optional(),
  retiredGrants: z.array(uuid).max(MAX_CHAT_RETIRED_GRANTS).optional(),
}).refine(({ sourceId, grantId, job, result, revoked, usedIds, cancelledIds, retiredGrants }) => {
  const ids = [...(usedIds ?? []), ...(cancelledIds ?? [])]
  if (job) ids.push(job.id)
  if (result) ids.push(result.id)
  return (!revoked || ids.length === 0) &&
    (!job || (job.sourceId === sourceId && job.grantId === grantId)) &&
    ids.length <= MAX_CHAT_JOBS && new Set(ids).size === ids.length &&
    !retiredGrants?.includes(grantId)
})

const chatFields = { computerId: deviceId, grantId: uuid, id: uuid }
export const terminalChatSchema = z.union([
  z.strictObject({ ...chatFields, action: z.literal("run"), ...runFields }),
  z.strictObject({ ...chatFields, action: z.enum(["poll", "cancel"]) }),
])

export type ChatJob = z.infer<typeof chatJobSchema>
export type ChatResult = z.infer<typeof chatResultSchema>
export type HostChat = z.infer<typeof hostChatSchema> & { extended?: true }
export type StoredChat = z.infer<typeof storedChatSchema>
export type ChatRequest = z.infer<typeof terminalChatSchema>

export const terminalHostSchema = z.strictObject({
  code,
  ack: cursor,
  output: z.strictObject({
    seq: z.int().positive(),
    data: terminalData(16_384),
  }).optional(),
  stop: z.boolean().optional(),
  renew: z.literal(true).optional(),
  chat: hostChatSchema.optional(),
})

const clientFields = {
  computerId: deviceId,
  code,
  after: cursor,
}
const cols = z.int().min(20).max(500)
const rows = z.int().min(5).max(200)

export const terminalClientSchema = z.union([
  z.strictObject({ ...clientFields, action: z.never().optional() }),
  z.strictObject({ ...clientFields, action: z.literal("open"), cols: cols.optional(), rows: rows.optional() }),
  z.strictObject({ ...clientFields, action: z.literal("input"), data: terminalData(4_096) }),
  z.strictObject({ ...clientFields, action: z.literal("resize"), cols, rows }),
  z.strictObject({ ...clientFields, action: z.enum(["close", "detach"]) }),
])
