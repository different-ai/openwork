import { and, eq, gt, inArray } from "@openwork-ee/den-db/drizzle"
import { SlackAssistantEventTable as Event } from "@openwork-ee/den-db/schema"
import { toTranscript } from "@openwork/headless-threads"
import { slackReviewRequestSchema, slackReviewResponseSchema } from "@openwork/types/den/remote-sessions"
import type { Hono } from "hono"
import { describeRoute, type DescribeRouteOptions } from "hono-openapi"
import { db } from "../../db.js"
import { env } from "../../env.js"
import { requireFeature } from "../../features.js"
import { jsonValidator, orgMemberRoute, type OrganizationContextVariables } from "../../middleware/index.js"
import { requireUserSessionMiddleware } from "../../middleware/current-user.js"
import type { RemoteSessionExecuteDeps } from "../../mcp/remote-session-capabilities.js"
import { invalidRequestSchema, jsonResponse, notFoundSchema, unauthorizedSchema, forbiddenSchema } from "../../openapi.js"
import { withPrimaryReads } from "../../read-routing.js"
import { isInvocation, scopeKey, SlackApiError, slackEventSchema } from "../../slack-assistant/protocol.js"
import { finishWebReply, getInstallation, installationSlackCall, reserveWebReply, resolveSlackActor } from "../../slack-assistant/repository.js"

const describeMemberRoute = (options: DescribeRouteOptions & { "x-mcp": false }) => describeRoute(options)

export function registerSlackReview<T extends { Variables: Partial<OrganizationContextVariables> }>(
  app: Hono<T>, deps: RemoteSessionExecuteDeps,
) {
  app.post(
    "/v1/cloud/chats/slack-review",
    describeMemberRoute({
      tags: ["Cloud"], summary: "Review a Slack direct message in a private chat", "x-mcp": false,
      description: "Only the linked member can read a waiting request or explicitly return a reviewed text reply to its original DM.",
      responses: {
        200: jsonResponse("Connection, review or delivery state.", slackReviewResponseSchema),
        400: jsonResponse("Invalid review request.", invalidRequestSchema),
        401: jsonResponse("Sign in required.", unauthorizedSchema),
        403: jsonResponse("An interactive member session is required.", forbiddenSchema),
        404: jsonResponse("Request expired or unavailable.", notFoundSchema),
        409: jsonResponse("The reply changed or is not ready.", invalidRequestSchema),
        503: jsonResponse("Could not load or post a reply.", invalidRequestSchema),
      },
    }),
    orgMemberRoute(), requireUserSessionMiddleware, requireFeature("cloudChats"), requireFeature("chatAndProjects"),
    jsonValidator(slackReviewRequestSchema),
    async c => withPrimaryReads(async () => {
      c.header("Cache-Control", "private, no-store")
      const context = c.get("organizationContext")
      const input = c.req.valid("json")
      const absent = () => c.json({ error: "not_found" }, 404)
      const changed = () => c.json({ error: "reply_changed", message: "Review the latest completed answer in this chat." }, 409)
      const unavailable = () => c.json({ error: "unavailable", message: "Couldn’t confirm the answer. Try again." }, 503)
      if (!context || !env.gatewayOrigin || !env.openworkWebEnabled) return absent()
      const organizationId = context.organization.id
      const { userId, id: memberId } = context.currentMember
      if (!(await deps.getOpenWorkWebAccess(organizationId, { userId })).hasAccess) return absent()
      const [event] = await db.$primary.select().from(Event).where(and(
        eq(Event.id, input.eventId), eq(Event.cancelled, false),
        inArray(Event.status, ["web_review", "web_sending", "web_sent"]),
        gt(Event.createdAt, new Date(Date.now() - 3_600_000)),
      )).limit(1)
      if (!event || !/^D[A-Z0-9]+$/.test(event.channelId)) return absent()
      const installation = await getInstallation(event.connectionId, db.$primary)
      if (!installation?.enabled || !installation.botToken || installation.shadowMode
        || installation.organizationId !== organizationId || installation.teamId !== event.teamId) return absent()
      const message = slackEventSchema.parse(JSON.parse(event.payload))
      if (!isInvocation(message) || message.type !== "message" || message.channel_type !== "im"
        || message.user !== event.slackUserId || message.channel !== event.channelId
        || (message.thread_ts ?? message.ts) !== event.threadTs) return absent()
      const actor = await resolveSlackActor(installation, event.slackUserId)
      if (!actor && input.intent === "review") return c.json({ state: "connect", connectionId: event.connectionId })
      if (!actor || actor.memberId !== memberId || actor.userId !== userId) return absent()
      const sessionId = `ses_${scopeKey("web-review", event.id, memberId).slice(0, 32)}`
      if (input.intent !== "review" && input.sessionId !== sessionId) return absent()
      if (event.status === "web_sent") return c.json({ state: "sent" })
      if (event.status === "web_sending") return c.json({ state: "uncertain" })
      if (input.intent === "review") return c.json({ state: "ready", sessionId, text: message.text ?? "", hasFiles: !!message.files?.length })
      const runtime = await deps.resolveRuntime({ organizationId, userId, provisionIfMissing: false })
      if (!runtime.ok) return unavailable()
      const snapshot = await deps.createClient(runtime.runtime).getThreadSnapshot(sessionId, {
        limit: 100, signal: c.req.raw.signal,
      }).catch(() => null)
      if (!snapshot || snapshot.threadId !== sessionId || snapshot.status.type !== "idle") return changed()
      const transcript = toTranscript(snapshot)
      const last = transcript.messages.at(-1)
      if (transcript.terminalError || last?.role !== "assistant" || !last.text.trim() || last.text.length > 39_000) return changed()
      const reply = scopeKey(event.id, sessionId, last.id, last.text)
      if (input.intent === "preview") return c.json({ state: "preview", reply, text: last.text })
      if (reply !== input.reply) return changed()
      const slack = await installationSlackCall(installation, installation.botToken)
      if (!slack) return unavailable()
      const current = await getInstallation(event.connectionId, db.$primary)
      if (!current?.enabled || current.shadowMode || current.teamId !== event.teamId || current.botToken !== installation.botToken
        || (await resolveSlackActor(current, event.slackUserId))?.memberId !== memberId) return absent()
      c.req.raw.signal.throwIfAborted()
      if (!await reserveWebReply(event)) return changed()
      try {
        const delivered = await slack("chat.postMessage", {
          channel: event.channelId, thread_ts: event.threadTs, text: last.text,
          mrkdwn: false, parse: "none", unfurl_links: false, unfurl_media: false,
        })
        if (delivered.channel !== event.channelId || typeof delivered.ts !== "string" || !delivered.ts) return c.json({ state: "uncertain" })
      } catch (error) {
        if (!(error instanceof SlackApiError) || !["ratelimited", "missing_scope", "channel_not_found", "invalid_auth", "token_revoked"].includes(error.code)) {
          return c.json({ state: "uncertain" })
        }
        await finishWebReply(event, false)
        return unavailable()
      }
      await finishWebReply(event, true)
      return c.json({ state: "sent" })
    }),
  )
}
