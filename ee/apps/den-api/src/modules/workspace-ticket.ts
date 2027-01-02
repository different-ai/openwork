import { createHmac, timingSafeEqual } from "node:crypto"
import { Buffer } from "node:buffer"
import { z } from "zod"

const digest = z.string().regex(/^[a-zA-Z0-9_-]{43}$/)
export const activity = z.strictObject({ idle: z.boolean(), editing: digest.optional(), typing: z.boolean().optional() })
export const roster = z.array(activity.extend({ viewer: digest, subject: digest.optional() })).max(512)
export const ticket = z.strictObject({
  op: z.literal("join"),
  room: digest,
  topic: z.union([digest, z.literal("index")]),
  subject: digest,
  viewer: digest,
  audience: z.enum(["member", "guest"]),
  presence: activity.optional(),
  challenge: z.uuidv4().optional(),
  until: z.int().positive().optional(),
}).refine(value => !value.presence || value.audience === "member" && value.topic !== "index")
export type Grant = z.infer<typeof ticket>

export const control = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("invalidate"), room: digest, topic: digest.optional(), index: z.boolean() }),
  z.strictObject({ op: z.literal("roster"), room: digest, topic: digest }),
])
export type Control = z.infer<typeof control>

export function opaque(key: string, parts: readonly (string | number)[]) {
  return createHmac("sha256", key).update(JSON.stringify(parts)).digest("base64url")
}

export function sign(key: string, body: object, issued = Date.now()) {
  const data = Buffer.from(JSON.stringify({ issued, body })).toString("base64url")
  return data + "." + opaque(key, ["openwork.workspace.v1", data])
}

export function validate<T>(key: string, proof: string, schema: z.ZodType<T>, now = Date.now()): T | null {
  if (key.length < 32 || proof.length > 1280 || !/^[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]{43}$/.test(proof)) return null
  const [data, mac] = proof.split(".")
  const expected = opaque(key, ["openwork.workspace.v1", data])
  if (!timingSafeEqual(Buffer.from(mac), Buffer.from(expected))) return null
  try {
    const { issued, body } = JSON.parse(Buffer.from(data, "base64url").toString("utf8"))
    if (!Number.isSafeInteger(issued) || issued > now + 5000 || issued < now - 20_000) return null
    const parsed = schema.safeParse(body)
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}
