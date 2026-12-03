import { createHash } from "node:crypto"
import { and, desc, eq, gt, isNull } from "@openwork-ee/den-db/drizzle"
import { AuthUserTable, AutomationRunnerTable, MemberNotificationTable, type MemberNotificationDelivery } from "@openwork-ee/den-db/schema"
import { createDenTypeId, isDenTypeId, normalizeDenTypeId, type DenTypeId } from "@openwork-ee/utils/typeid"
import type { Notification, NotificationDestination, NotificationLevel } from "@openwork/types/den/notifications"
import { NOTIFICATION_TITLE_MAX, sendNotificationSchema } from "@openwork/types/den/notifications"
import type { z } from "zod"
import { db } from "../db.js"
import { keysetAfter, keysetPage, type KeysetCursor } from "../list-pagination.js"
import { sendWorkbotDirectMessage, type WorkbotDirectMessageResult } from "../slack-assistant/direct-message.js"
import { checkFixedWindowRateLimit } from "../utils/rate-limit.js"
import { sendEmail } from "../utils/email/send-email.js"

export const NOTIFY_LIMITS = { perMinute: 10, perDay: 200, interruptsPerDay: 30 } as const
const MINUTE_MS = 60_000
const DAY_MS = 24 * 60 * MINUTE_MS
const DESKTOP_ONLINE_MS = 5 * MINUTE_MS

export type NotificationRecipient = {
  organizationId: DenTypeId<"organization">
  memberId: DenTypeId<"member">
  userId: string
}

export type NotificationSource = "tool" | "api"
type Row = typeof MemberNotificationTable.$inferSelect
type Input = z.output<typeof sendNotificationSchema>

export type NotificationDeps = {
  now: () => number
  desktopOnline: (recipient: NotificationRecipient, since: Date) => Promise<boolean>
  slack: (recipient: NotificationRecipient, text: string) => Promise<WorkbotDirectMessageResult>
  email: (recipient: NotificationRecipient, content: { title: string; message: string; link: string | null }) => Promise<boolean>
  limit: (key: string, max: number, windowMs: number, now: number) => Promise<number | null>
}

async function desktopOnline(recipient: NotificationRecipient, since: Date): Promise<boolean> {
  const [row] = await db.select({ id: AutomationRunnerTable.id }).from(AutomationRunnerTable).where(and(
    eq(AutomationRunnerTable.organization_id, recipient.organizationId),
    eq(AutomationRunnerTable.owner_member_id, recipient.memberId),
    gt(AutomationRunnerTable.last_seen_at, since),
  )).limit(1)
  return Boolean(row)
}

async function sendNotificationEmail(recipient: NotificationRecipient, content: { title: string; message: string; link: string | null }): Promise<boolean> {
  if (!isDenTypeId("user", recipient.userId)) return false
  const [user] = await db.select({ email: AuthUserTable.email }).from(AuthUserTable)
    .where(eq(AuthUserTable.id, normalizeDenTypeId("user", recipient.userId))).limit(1)
  if (!user?.email) return false
  try {
    await sendEmail({ to: user.email, template: "notification", props: content })
    return true
  } catch {
    return false
  }
}

export const defaultNotificationDeps: NotificationDeps = {
  now: Date.now,
  desktopOnline,
  slack: (recipient, text) => sendWorkbotDirectMessage({ organizationId: recipient.organizationId, userId: recipient.userId, text }),
  email: sendNotificationEmail,
  limit: checkFixedWindowRateLimit,
}

function escapeSlack(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
}

export function slackNotificationText(content: { title: string; message: string; link: string | null }): string {
  const lines = [`*${escapeSlack(content.title)}*`]
  if (content.message !== content.title) lines.push(escapeSlack(content.message))
  if (content.link) lines.push(`<${content.link.replaceAll("|", "%7C").replaceAll(">", "%3E")}|Open>`)
  return lines.join("\n")
}

export function notificationTitle(input: Pick<Input, "title" | "message">): string {
  if (input.title) return input.title
  const firstLine = input.message.split("\n").find((line) => line.trim())?.trim() ?? input.message
  return firstLine.length > NOTIFICATION_TITLE_MAX ? `${firstLine.slice(0, NOTIFICATION_TITLE_MAX - 1)}…` : firstLine
}

export function notificationDedupeKey(input: Pick<Input, "key" | "message" | "link"> & { title: string }, now: number): string {
  const day = Math.floor(now / DAY_MS)
  const subject = input.key ? ["key", input.key] : ["content", input.title, input.message, input.link ?? null]
  return createHash("sha256").update(JSON.stringify([day, ...subject])).digest("hex")
}

export function chooseDestinations(input: { level: NotificationLevel; via: Input["via"]; desktopOnline: boolean }): NotificationDestination[] {
  if (input.via !== "auto") return [...new Set(input.via)]
  if (input.level === "inbox") return []
  return input.desktopOnline ? ["desktop"] : ["slack", "email"]
}

function duplicateEntry(error: unknown): boolean {
  for (let current = error; current instanceof Error; current = current.cause) {
    if (("code" in current && current.code === "ER_DUP_ENTRY") || ("errno" in current && current.errno === 1062) || /Duplicate entry|errno 1062/.test(current.message)) return true
  }
  return false
}

export function notificationView(row: Row): Notification {
  return {
    id: row.id,
    title: row.title,
    message: row.message,
    link: row.link ?? null,
    level: row.level === "interrupt" ? "interrupt" : "inbox",
    source: row.source === "tool" ? "tool" : "api",
    deliveries: row.deliveries,
    createdAt: row.created_at.toISOString(),
  }
}

async function deliver(
  recipient: NotificationRecipient,
  content: { title: string; message: string; link: string | null },
  destinations: readonly NotificationDestination[],
  online: boolean,
  deps: NotificationDeps,
  auto: boolean,
): Promise<MemberNotificationDelivery[]> {
  const deliveries: MemberNotificationDelivery[] = []
  for (const destination of destinations) {
    if (destination === "desktop") {
      deliveries.push({ destination, status: "queued", reason: online ? null : "desktop_offline" })
      continue
    }
    if (destination === "slack") {
      const sent = await deps.slack(recipient, slackNotificationText(content))
      deliveries.push(sent.ok ? { destination, status: "sent", reason: null } : { destination, status: "skipped", reason: sent.reason })
      if (sent.ok && auto) break
      continue
    }
    const sent = await deps.email(recipient, content)
    deliveries.push(sent ? { destination, status: "sent", reason: null } : { destination, status: "skipped", reason: "email_unavailable" })
  }
  return deliveries
}

export type SendNotificationResult =
  | { ok: true; result: "delivered" | "duplicate"; notification: Notification }
  | { ok: false; status: 429; error: "rate_limited"; message: string; retryAfterSeconds: number }

export async function sendMemberNotification(
  recipient: NotificationRecipient,
  source: NotificationSource,
  input: Input,
  deps: NotificationDeps = defaultNotificationDeps,
): Promise<SendNotificationResult> {
  const now = deps.now()
  const title = notificationTitle(input)
  const link = input.link ?? null
  const dedupeKey = notificationDedupeKey({ ...input, title }, now)
  const existing = await findByDedupeKey(recipient, dedupeKey)
  if (existing) return { ok: true, result: "duplicate", notification: notificationView(existing) }

  for (const [key, max, windowMs] of [["minute", NOTIFY_LIMITS.perMinute, MINUTE_MS], ["day", NOTIFY_LIMITS.perDay, DAY_MS]] as const) {
    const wait = await deps.limit(`notify:${key}:${recipient.organizationId}:${recipient.memberId}`, max, windowMs, now)
    if (wait !== null) {
      return { ok: false, status: 429, error: "rate_limited", retryAfterSeconds: wait,
        message: `Not sent: too many notifications (${max} per ${key}). Try again in ${wait} seconds, or send fewer.` }
    }
  }

  const id = createDenTypeId("memberNotification")
  try {
    await db.insert(MemberNotificationTable).values({
      id, organization_id: recipient.organizationId, member_id: recipient.memberId,
      title, message: input.message, link, level: input.level, source, dedupe_key: dedupeKey, deliveries: [],
      created_at: new Date(now),
    })
  } catch (error) {
    if (!duplicateEntry(error)) throw error
    const raced = await findByDedupeKey(recipient, dedupeKey)
    if (raced) return { ok: true, result: "duplicate", notification: notificationView(raced) }
    throw error
  }

  const online = await deps.desktopOnline(recipient, new Date(now - DESKTOP_ONLINE_MS))
  let destinations = chooseDestinations({ level: input.level, via: input.via, desktopOnline: online })
  let deliveries: MemberNotificationDelivery[] = []
  if (destinations.length > 0) {
    const wait = await deps.limit(`notify:interrupt:${recipient.organizationId}:${recipient.memberId}`, NOTIFY_LIMITS.interruptsPerDay, DAY_MS, now)
    if (wait !== null) {
      deliveries = destinations.map((destination) => ({ destination, status: "skipped", reason: "interrupt_budget" }))
      destinations = []
    }
  }
  if (destinations.length > 0) {
    deliveries = await deliver(recipient, { title, message: input.message, link }, destinations, online, deps, input.via === "auto")
  }
  await db.update(MemberNotificationTable).set({ deliveries }).where(eq(MemberNotificationTable.id, id))
  return {
    ok: true,
    result: "delivered",
    notification: notificationView({
      id, organization_id: recipient.organizationId, member_id: recipient.memberId, title, message: input.message, link,
      level: input.level, source, dedupe_key: dedupeKey, deliveries, desktop_claimed_at: null, created_at: new Date(now),
    }),
  }
}

async function findByDedupeKey(recipient: NotificationRecipient, dedupeKey: string): Promise<Row | null> {
  const [row] = await db.$primary.select().from(MemberNotificationTable).where(and(
    eq(MemberNotificationTable.organization_id, recipient.organizationId),
    eq(MemberNotificationTable.member_id, recipient.memberId),
    eq(MemberNotificationTable.dedupe_key, dedupeKey),
  )).limit(1)
  return row ?? null
}

export async function listMemberNotifications(
  recipient: Pick<NotificationRecipient, "organizationId" | "memberId">,
  limit: number,
  cursor?: KeysetCursor,
): Promise<{ notifications: Notification[]; nextCursor: string | null }> {
  const rows = await db.select().from(MemberNotificationTable).where(and(
    eq(MemberNotificationTable.organization_id, recipient.organizationId),
    eq(MemberNotificationTable.member_id, recipient.memberId),
    cursor ? keysetAfter({ at: MemberNotificationTable.created_at, id: MemberNotificationTable.id }, cursor) : undefined,
  )).orderBy(desc(MemberNotificationTable.created_at), desc(MemberNotificationTable.id)).limit(limit + 1)
  const page = keysetPage(rows, limit, (row) => ({ at: row.created_at, id: row.id }))
  return { notifications: page.items.map(notificationView), nextCursor: page.nextCursor }
}

export async function claimDesktopNotification(recipient: Pick<NotificationRecipient, "organizationId" | "memberId">, id: string): Promise<boolean | null> {
  if (!isDenTypeId("memberNotification", id)) return null
  const notificationId = normalizeDenTypeId("memberNotification", id)
  const scope = and(
    eq(MemberNotificationTable.id, notificationId),
    eq(MemberNotificationTable.organization_id, recipient.organizationId),
    eq(MemberNotificationTable.member_id, recipient.memberId),
  )
  const [row] = await db.$primary.select().from(MemberNotificationTable).where(scope).limit(1)
  if (!row) return null
  if (!row.deliveries.some((entry) => entry.destination === "desktop" && entry.status === "queued")) return false
  const claimed = await db.update(MemberNotificationTable).set({
    desktop_claimed_at: new Date(),
    deliveries: row.deliveries.map((entry) => entry.destination === "desktop" ? { ...entry, status: "sent" as const, reason: null } : entry),
  }).where(and(scope, isNull(MemberNotificationTable.desktop_claimed_at)))
  return affectedRows(claimed) === 1
}

function affectedRows(result: unknown): number {
  const header = Array.isArray(result) ? result[0] : result
  if (typeof header === "object" && header !== null && "affectedRows" in header && typeof header.affectedRows === "number") return header.affectedRows
  return 0
}
