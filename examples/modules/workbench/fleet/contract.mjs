import { z, id, caption } from "../contracts.mjs"

export const version = "sandbox-provider@1"
export const profile = z.strictObject({
  kind: z.enum(["mac", "phone"]), tool: caption, version: caption,
})
export const capabilities = z.strictObject({
  contract: z.literal(version), provider: id, profiles: z.array(profile).min(1).max(64),
  previews: z.array(z.strictObject({ project: id, revision: id })).max(100).optional(),
  maxSeconds: z.int().min(30).max(86_400), centsPerMinute: z.int().positive(),
  resetBeforeReuse: z.literal(true), lookupByOperation: z.literal(true), resumable: z.boolean(),
})
export const dispatch = z.strictObject({
  operation: id, org: id, actor: id, project: id, revision: id,
  profile, seconds: z.int().min(30).max(86_400), ceiling: z.int().positive(),
})
export const reference = dispatch.pick({ operation: true, org: true, actor: true })
export const status = z.strictObject({
  ...reference.shape, state: z.enum(["active", "paused", "capacity", "expired", "released", "missing"]),
  sequence: z.int().nonnegative().optional(), device: id.optional(), expires: z.int().optional(), boot: z.int().nonnegative().optional(),
  reset: z.enum(["clean", "quarantined"]).optional(), cents: z.int().nonnegative().optional(),
})
export const request = z.discriminatedUnion("method", [
  z.strictObject({ method: z.literal("describe") }),
  z.strictObject({ method: z.literal("allocate"), body: dispatch }),
  z.strictObject({ method: z.enum(["status", "pause", "resume", "restart", "connect", "release", "cancel"]), body: reference }),
])
export const ticket = z.strictObject({ operation: id, credential: z.string().length(43), expires: z.int() })
