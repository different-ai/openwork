import { createHmac, randomBytes, timingSafeEqual } from "node:crypto"
import { z } from "zod"

export const SKILL_ZIP_TICKET_PREFIX = "ow_skill_zip_"
export const SKILL_ZIP_TICKET_TTL_SECONDS = 120
export const SKILL_ZIP_UPLOAD_PATH = "/v1/plugins/skill-zip"

export function skillZipDownloadPath(configObjectId: string): string {
  return `/v1/config-objects/${encodeURIComponent(configObjectId)}/skill-zip`
}

const ticketPayloadSchema = z.object({
  sessionId: z.string().min(1).max(64),
  userId: z.string().min(1).max(64),
  organizationId: z.string().min(1).max(64),
  method: z.enum(["GET", "POST"]),
  path: z.string().regex(/^\/v1\/[A-Za-z0-9_\-/]{1,200}$/),
  nonce: z.string().regex(/^[A-Za-z0-9_-]{24}$/),
  expiresAt: z.number().int().positive(),
}).strict()

export type SkillZipTicket = z.infer<typeof ticketPayloadSchema>

function signTicketPayload(secret: string, encodedPayload: string): string {
  return createHmac("sha256", secret).update(`openwork-skill-zip-ticket:v2:${encodedPayload}`).digest("base64url")
}

export function createSkillZipTicket(
  input: { sessionId: string; userId: string; organizationId: string; method: SkillZipTicket["method"]; path: string },
  options: { secret: string; now?: number },
): { ticket: string; expiresAt: Date } {
  const payload = ticketPayloadSchema.parse({
    sessionId: input.sessionId,
    userId: input.userId,
    organizationId: input.organizationId,
    method: input.method,
    path: input.path,
    nonce: randomBytes(18).toString("base64url"),
    expiresAt: (options.now ?? Date.now()) + SKILL_ZIP_TICKET_TTL_SECONDS * 1000,
  })
  const encodedPayload = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url")
  return {
    ticket: `${SKILL_ZIP_TICKET_PREFIX}${encodedPayload}.${signTicketPayload(options.secret, encodedPayload)}`,
    expiresAt: new Date(payload.expiresAt),
  }
}

export function isSkillZipTicket(token: string): boolean {
  return token.startsWith(SKILL_ZIP_TICKET_PREFIX)
}

export function verifySkillZipTicket(token: string, options: { secret: string; now?: number }): SkillZipTicket | null {
  if (!isSkillZipTicket(token)) return null
  const parts = token.slice(SKILL_ZIP_TICKET_PREFIX.length).split(".")
  const [encodedPayload, signature] = parts
  if (parts.length !== 2 || !encodedPayload || !signature) return null
  const expected = new Uint8Array(Buffer.from(signTicketPayload(options.secret, encodedPayload)))
  const presented = new Uint8Array(Buffer.from(signature))
  if (expected.length !== presented.length || !timingSafeEqual(expected, presented)) return null
  let decoded: unknown
  try {
    decoded = JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8"))
  } catch {
    return null
  }
  const parsed = ticketPayloadSchema.safeParse(decoded)
  if (!parsed.success || parsed.data.expiresAt <= (options.now ?? Date.now())) return null
  return parsed.data
}
