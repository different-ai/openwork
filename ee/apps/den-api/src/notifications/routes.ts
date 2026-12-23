import type { Hono } from "hono"
import { describeRoute, type DescribeRouteOptions } from "hono-openapi"
import { z } from "zod"
import { claimNotificationResponseSchema, notificationListSchema, NOTIFY_MEMBERS_MAX_RECIPIENTS, notifyMembersResponseSchema, notifyMembersSchema, sendNotificationResponseSchema, sendNotificationSchema } from "@openwork/types/den/notifications"
import { addAuditRequestResource } from "../audit/request-capture.js"
import { requireFeature } from "../features.js"
import { keysetCursorQuerySchema } from "../list-pagination.js"
import { jsonValidator, orgMemberRoute, paramValidator, queryValidator, requireOrgPermission } from "../middleware/index.js"
import { forbiddenSchema, jsonResponse, notFoundSchema, unauthorizedSchema } from "../openapi.js"
import type { OrgRouteVariables } from "../routes/org/shared.js"
import { cameThroughConnect } from "../session.js"
import { NOTIFY_MEMBERS_LIMITS, notifyMembers } from "./broadcast.js"
import { claimDesktopNotification, listMemberNotifications, NOTIFY_LIMITS, sendMemberNotification } from "./service.js"

const base = "/v1/notifications"
const OFF = "Notifications are not turned on for this organization."
const errorSchema = z.object({ error: z.string(), message: z.string() })
const rateLimitedSchema = errorSchema.extend({ retryAfterSeconds: z.number() })
const idParamsSchema = z.object({ id: z.string().min(1).max(160) })
const listQuerySchema = z.object({
  cursor: keysetCursorQuerySchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
})
const errors = {
  401: jsonResponse("Sign in required.", unauthorizedSchema),
  404: jsonResponse("Notifications are off for this organization.", notFoundSchema),
}

function describe(options: DescribeRouteOptions & { "x-mcp"?: true }) {
  return describeRoute({ "x-mcp": false, tags: ["Notifications"], ...options })
}

function scopeOf(context: NonNullable<OrgRouteVariables["organizationContext"]>) {
  return { organizationId: context.organization.id, memberId: context.currentMember.id, userId: context.currentMember.userId }
}

export function registerNotificationRoutes<T extends { Variables: OrgRouteVariables }>(app: Hono<T>) {
  app.post(base, describe({
    operationId: "notifyMe", "x-mcp": true,
    summary: "Notify you",
    description: [
      "Send the person this run is for a short message. It always lands in their OpenWork notification list.",
      "Use it when they asked to be told, or when something needs them: a result they are waiting for, a decision, a failure. Staying quiet is the normal outcome; don't notify for routine progress.",
      "level interrupt also shows a desktop banner, or a Slack DM or email when no desktop is online. level inbox (the default) only adds it to the list.",
      "via names destinations (desktop, slack, email) when the person asked for them, such as \"notify me on Slack\"; they are used right away. Each delivery says sent, queued (the desktop shows it when it next checks) or skipped with a reason, such as slack_app_not_installed or member_not_linked; tell the person instead of retrying.",
      `This only notifies the caller. Use notifyMembers to notify other people. Limits: ${NOTIFY_LIMITS.perMinute} a minute, ${NOTIFY_LIMITS.perDay} a day, ${NOTIFY_LIMITS.interruptsPerDay} interrupts a day; the same message or key is sent once a day.`,
    ].join(" "),
    responses: {
      200: jsonResponse("Stored, and delivered where it could be.", sendNotificationResponseSchema),
      429: jsonResponse("Too many notifications. Nothing was stored.", rateLimitedSchema),
      ...errors,
    },
  }), orgMemberRoute(), requireFeature("notify", OFF), jsonValidator(sendNotificationSchema), async (c) => {
    c.header("Cache-Control", "no-store")
    const context = c.get("organizationContext")
    if (!context) return c.json({ error: "organization_not_found" }, 404)
    const sent = await sendMemberNotification(scopeOf(context), cameThroughConnect(c.req.raw.headers) ? "tool" : "api", c.req.valid("json"))
    if (!sent.ok) {
      c.header("Retry-After", String(sent.retryAfterSeconds))
      return c.json({ error: sent.error, message: sent.message, retryAfterSeconds: sent.retryAfterSeconds }, 429)
    }
    addAuditRequestResource(c, { type: "member_notification", id: sent.notification.id })
    return c.json({ result: sent.result, notification: sent.notification })
  })

  app.post(`${base}/members`, describe({
    operationId: "notifyMembers", "x-mcp": true,
    summary: "Notify members",
    description: [
      "Send a short message to named members or to everyone in the organization, including the caller.",
      "Only people with the Notify members permission can use this. Use it only when the person explicitly asked to notify someone else or everyone. Never use it to relay routine progress.",
      `Limits per sender: ${NOTIFY_MEMBERS_LIMITS.perMinute} a minute and ${NOTIFY_MEMBERS_LIMITS.perDay} a day. The usual notification limits also apply to each recipient. One notification reaches at most ${NOTIFY_MEMBERS_MAX_RECIPIENTS} people.`,
    ].join(" "),
    responses: {
      ...errors,
      200: jsonResponse("Notification results for each recipient.", notifyMembersResponseSchema),
      400: jsonResponse("The request is invalid, or everyone is more people than one notification can reach.", errorSchema),
      403: jsonResponse("The caller cannot notify members or needs to sign in again.", forbiddenSchema),
      404: jsonResponse("A named member was not found, or notifications are off for this organization.", z.union([
        errorSchema.extend({ error: z.literal("member_not_found"), unknown: z.array(z.string()) }),
        notFoundSchema,
      ])),
      429: {
        ...jsonResponse("Too many notifications. Nothing was stored.", rateLimitedSchema.extend({ error: z.literal("rate_limited") })),
        headers: { "Retry-After": { description: "Seconds to wait before trying again.", schema: { type: "integer" } } },
      },
    },
  }), orgMemberRoute(), requireFeature("notify", OFF), requireOrgPermission("notifications.send_to_members"), jsonValidator(notifyMembersSchema), async (c) => {
    c.header("Cache-Control", "no-store")
    const context = c.get("organizationContext")
    if (!context) return c.json({ error: "organization_not_found" }, 404)
    const sender = { ...scopeOf(context), name: c.get("user")?.name?.trim() || null }
    const sent = await notifyMembers(sender, cameThroughConnect(c.req.raw.headers) ? "tool" : "api", c.req.valid("json"))
    if (sent.ok) return c.json(sent.response)
    if (sent.status === 404) return c.json({ error: sent.error, message: sent.message, unknown: sent.unknown }, 404)
    if (sent.status === 400) return c.json({ error: sent.error, message: sent.message }, 400)
    c.header("Retry-After", String(sent.retryAfterSeconds))
    return c.json({ error: sent.error, message: sent.message, retryAfterSeconds: sent.retryAfterSeconds }, 429)
  })

  app.get(base, describe({
    operationId: "listMyNotifications",
    summary: "List your notifications",
    description: "The caller's own notifications in this organization, newest first, with where each was delivered. Pass nextCursor as cursor for older ones.",
    responses: { 200: jsonResponse("Notifications returned.", notificationListSchema), ...errors },
  }), orgMemberRoute(), requireFeature("notify", OFF), queryValidator(listQuerySchema), async (c) => {
    c.header("Cache-Control", "no-store")
    const context = c.get("organizationContext")
    if (!context) return c.json({ error: "organization_not_found" }, 404)
    const query = c.req.valid("query")
    return c.json(await listMemberNotifications(scopeOf(context), query.limit, query.cursor))
  })

  app.post(`${base}/:id/desktop-claim`, describe({
    operationId: "claimDesktopNotification",
    summary: "Claim a notification for this desktop",
    description: "The desktop app calls this before showing a banner. The first desktop to claim a queued desktop delivery gets claimed true and shows it; others get false, so one notification buzzes one computer.",
    responses: { 200: jsonResponse("Claim result.", claimNotificationResponseSchema), ...errors },
  }), orgMemberRoute(), requireFeature("notify", OFF), paramValidator(idParamsSchema), async (c) => {
    c.header("Cache-Control", "no-store")
    const context = c.get("organizationContext")
    if (!context) return c.json({ error: "organization_not_found" }, 404)
    const id = c.req.valid("param").id
    const claimed = await claimDesktopNotification(scopeOf(context), id)
    if (claimed === null) return c.json({ error: "notification_not_found", message: "No such notification among yours." }, 404)
    addAuditRequestResource(c, { type: "member_notification", id })
    return c.json({ claimed })
  })
}
