import { and, eq, gte, inArray, notExists, sql } from "@openwork-ee/den-db/drizzle"
import { AuthUserTable, LifecycleEmailTable, WorkspaceBootstrapTable } from "@openwork-ee/den-db/schema"
import { automationAffectedRows } from "../automations/update-result.js"
import { db } from "../db.js"
import { env } from "../env.js"
import {
  LIFECYCLE_EMAIL_KINDS,
  LIFECYCLE_FREQUENCY_CAP_MS,
  normalizeEmailAddress,
  signUnsubscribeToken,
  unsubscribeKindFor,
  type LifecycleEmailTopic,
} from "./policy.js"

/**
 * The lifecycle_email ledger: who was sent what, and who opted out. Every
 * lifecycle email reserves its (kind, subject_key) row before sending, so a
 * send happens at most once across every Den API replica.
 */

export function emailDeliveryConfigured() {
  return Boolean(env.email.from && (env.resend.apiKey || env.smtp.host)) || env.devMode
}

/** A signed opt-out link. With a topic it opts out of that topic only; without, of every lifecycle email. */
export function lifecycleUnsubscribeUrl(email: string, topic?: LifecycleEmailTopic) {
  const base = env.apiPublicUrl ?? env.betterAuthUrl
  const address = normalizeEmailAddress(email)
  const token = signUnsubscribeToken(address, env.betterAuthSecret)
  const scope = topic ? `&topic=${encodeURIComponent(topic)}` : ""
  return `${base}/v1/email/unsubscribe?email=${encodeURIComponent(address)}&token=${encodeURIComponent(token)}${scope}`
}

export async function recordLifecycleUnsubscribe(email: string, topic?: LifecycleEmailTopic) {
  const address = normalizeEmailAddress(email)
  await db.insert(LifecycleEmailTable).ignore().values({
    kind: unsubscribeKindFor(topic),
    subjectKey: address,
    recipient: address,
    status: "recorded",
  })
}

/** Removes a topic opt-out (or the opt-out of everything when no topic is given). */
export async function removeLifecycleUnsubscribe(email: string, topic?: LifecycleEmailTopic) {
  const address = normalizeEmailAddress(email)
  await db.delete(LifecycleEmailTable).where(and(
    eq(LifecycleEmailTable.kind, unsubscribeKindFor(topic)),
    eq(LifecycleEmailTable.subjectKey, address),
  ))
}

/** True when the address opted out of every lifecycle email, or of this topic. */
export async function isLifecycleUnsubscribed(email: string, topic?: LifecycleEmailTopic) {
  const address = normalizeEmailAddress(email)
  const kinds = topic ? [LIFECYCLE_EMAIL_KINDS.unsubscribe, unsubscribeKindFor(topic)] : [LIFECYCLE_EMAIL_KINDS.unsubscribe]
  const rows = await db
    .select({ kind: LifecycleEmailTable.kind })
    .from(LifecycleEmailTable)
    .where(and(inArray(LifecycleEmailTable.kind, kinds), eq(LifecycleEmailTable.subjectKey, address)))
    .limit(1)
  return rows.length > 0
}

export async function reserveLifecycleEmail(kind: string, subjectKey: string, recipient: string) {
  const result = await db.insert(LifecycleEmailTable).ignore().values({ kind, subjectKey, recipient, status: "sending" })
  return automationAffectedRows(result) > 0
}

export async function settleLifecycleEmail(kind: string, subjectKey: string, outcome: { ok: true } | { ok: false; error: unknown }) {
  await db
    .update(LifecycleEmailTable)
    .set(outcome.ok
      ? { status: "sent", sentAt: new Date(), error: null }
      : { status: "failed", error: (outcome.error instanceof Error ? outcome.error.message : String(outcome.error)).slice(0, 255) })
    .where(and(eq(LifecycleEmailTable.kind, kind), eq(LifecycleEmailTable.subjectKey, subjectKey)))
}

/** True when a (kind, subject_key) row exists, whatever its status. */
export async function lifecycleEmailRecorded(kind: string, subjectKey: string) {
  const rows = await db
    .select({ one: sql`1` })
    .from(LifecycleEmailTable)
    .where(and(eq(LifecycleEmailTable.kind, kind), eq(LifecycleEmailTable.subjectKey, subjectKey)))
    .limit(1)
  return rows.length > 0
}

/** SQL filter: the address has not opted out of every lifecycle email. */
export function notUnsubscribed(emailColumn: typeof AuthUserTable.email | typeof WorkspaceBootstrapTable.ownerEmail) {
  return notExists(
    db.select({ one: sql`1` }).from(LifecycleEmailTable).where(and(
      eq(LifecycleEmailTable.kind, LIFECYCLE_EMAIL_KINDS.unsubscribe),
      eq(LifecycleEmailTable.subjectKey, sql`lower(${emailColumn})`),
    )),
  )
}

/**
 * True when this address was sent (or is being sent) any lifecycle email
 * inside the frequency cap window. Opt-out rows are not emails and never count.
 */
export async function recentlyEmailed(email: string, now: Date, windowMs = LIFECYCLE_FREQUENCY_CAP_MS) {
  const address = normalizeEmailAddress(email)
  const rows = await db
    .select({ one: sql`1` })
    .from(LifecycleEmailTable)
    .where(and(
      eq(LifecycleEmailTable.recipient, address),
      inArray(LifecycleEmailTable.status, ["sending", "sent"]),
      sql`${LifecycleEmailTable.kind} not like ${`${LIFECYCLE_EMAIL_KINDS.unsubscribe}%`}`,
      gte(LifecycleEmailTable.createdAt, new Date(now.getTime() - windowMs)),
    ))
    .limit(1)
  return rows.length > 0
}
