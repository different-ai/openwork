import { and, eq, isNull } from "@openwork-ee/den-db/drizzle"
import { AuthUserTable, MemberTable } from "@openwork-ee/den-db/schema"
import { isDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { NOTIFY_MEMBERS_MAX_RECIPIENTS, type NotifyMembersResponse, type notifyMembersSchema } from "@openwork/types/den/notifications"
import type { z } from "zod"
import { db } from "../db.js"
import { appLogger } from "../observability/logger.js"
import { defaultNotificationDeps, notificationTitle, sendMemberNotification, type NotificationDeps, type NotificationRecipient, type NotificationSource } from "./service.js"

export const NOTIFY_MEMBERS_LIMITS = { perMinute: 5, perDay: 50 } as const
const MINUTE_MS = 60_000
const DAY_MS = 24 * 60 * MINUTE_MS
const CONCURRENCY = 8

export type NotifyMembersResult =
  | { ok: true; response: NotifyMembersResponse }
  | { ok: false; status: 404; error: "member_not_found"; message: string; unknown: string[] }
  | { ok: false; status: 400; error: "too_many_recipients"; message: string }
  | { ok: false; status: 429; error: "rate_limited"; message: string; retryAfterSeconds: number }

export async function notifyMembers(
  sender: NotificationRecipient & { name: string | null },
  source: NotificationSource,
  input: z.output<typeof notifyMembersSchema>,
  deps: NotificationDeps = defaultNotificationDeps,
): Promise<NotifyMembersResult> {
  const { to, ...content } = input
  const { organizationId } = sender
  const members = await db.$primary.select({
    memberId: MemberTable.id, userId: AuthUserTable.id, email: AuthUserTable.email, name: AuthUserTable.name,
  }).from(MemberTable).innerJoin(AuthUserTable, eq(MemberTable.userId, AuthUserTable.id))
    .where(and(eq(MemberTable.organizationId, organizationId), isNull(MemberTable.removedAt)))
    .orderBy(AuthUserTable.name, AuthUserTable.email, MemberTable.id)

  let recipients = members
  if (to !== "everyone") {
    const byId = new Map(members.map((member) => [member.memberId, member]))
    const byEmail = new Map(members.map((member) => [member.email.toLowerCase(), member]))
    const selected = new Set<(typeof members)[number]>()
    const unknown: string[] = []
    for (const entry of to) {
      const member = isDenTypeId("member", entry)
        ? byId.get(normalizeDenTypeId("member", entry))
        : byEmail.get(entry.toLowerCase())
      if (member) selected.add(member)
      else unknown.push(entry)
    }
    if (unknown.length > 0) {
      return { ok: false, status: 404, error: "member_not_found", message: "Some organization members could not be found.", unknown }
    }
    recipients = members.filter((member) => selected.has(member))
  }

  if (recipients.length > NOTIFY_MEMBERS_MAX_RECIPIENTS) {
    return { ok: false, status: 400, error: "too_many_recipients",
      message: `Not sent: this would reach ${recipients.length} people, and one notification can reach at most ${NOTIFY_MEMBERS_MAX_RECIPIENTS}. Name the people to notify instead.` }
  }

  const now = deps.now()
  for (const [key, max, windowMs] of [["minute", NOTIFY_MEMBERS_LIMITS.perMinute, MINUTE_MS], ["day", NOTIFY_MEMBERS_LIMITS.perDay, DAY_MS]] as const) {
    const wait = await deps.limit(`notify:members:${key}:${organizationId}:${sender.memberId}`, max, windowMs, now)
    if (wait !== null) {
      return { ok: false, status: 429, error: "rate_limited", retryAfterSeconds: wait,
        message: `Not sent: too many notifications to members (${max} per ${key}). Try again in ${wait} seconds.` }
    }
  }

  const title = input.title ?? notificationTitle(input)
  const attributedMessage = `${content.message}\n\nFrom ${sender.name ?? "an organization admin"}`
  const response: NotifyMembersResponse = { recipients: recipients.length, delivered: 0, duplicate: 0, rateLimited: 0, failed: 0, results: [] }
  for (let index = 0; index < recipients.length; index += CONCURRENCY) {
    const batch = await Promise.all(recipients.slice(index, index + CONCURRENCY).map(async ({ memberId, userId, email, name }) => {
      const message = memberId === sender.memberId ? content.message : attributedMessage
      const result = await sendMemberNotification({ organizationId, memberId, userId }, source, { ...content, title, message }, deps).catch((error: unknown) => {
        appLogger.error("Notification to one member failed", { error, organizationId, memberId })
        return null
      })
      if (!result) return { memberId, email, name, result: "failed" as const, deliveries: [] }
      return result.ok
        ? { memberId, email, name, result: result.result, deliveries: result.notification.deliveries }
        : { memberId, email, name, result: "rate_limited" as const, deliveries: [] }
    }))
    for (const result of batch) {
      response.results.push(result)
      response[result.result === "rate_limited" ? "rateLimited" : result.result]++
    }
  }
  return { ok: true, response }
}
