import { cloudChatLiveCursorSchema, cloudChatLiveReplySchema, cloudChatSessionIdSchema } from "@openwork/types/den/remote-sessions"
import type { Hono, MiddlewareHandler } from "hono"
import { describeRoute, type DescribeRouteOptions } from "hono-openapi"
import { z } from "zod"
import { organizationFeatureEnabled, requireFeature } from "../../features.js"
import { orgMemberRoute, paramValidator, queryValidator, type OrganizationContextVariables } from "../../middleware/index.js"
import { invalidRequestSchema, jsonResponse, notFoundSchema, unauthorizedSchema } from "../../openapi.js"
import { openWorkWebAccessRequiredPayload } from "../../openwork-web-access-error.js"
import type { OpenWorkWebRuntimeAccessResolver } from "../../openwork-web-runtime-access.js"
import { withPrimaryReads } from "../../read-routing.js"
import { chatCellRequest } from "../../remote-sessions/chat-cell.js"

const describeMemberRoute = (options: DescribeRouteOptions & { "x-mcp": false }) => describeRoute(options)
const paramsSchema = z.object({ sessionId: cloudChatSessionIdSchema })
const querySchema = z.strictObject({ cursor: cloudChatLiveCursorSchema.optional() })
const errorSchema = z.object({ error: z.string(), message: z.string(), retryable: z.boolean().optional() })
const noStore: MiddlewareHandler = async (c, next) => {
  c.header("Cache-Control", "no-store")
  await next()
}
const exactQuery: MiddlewareHandler = async (c, next) => {
  const keys = [...new URL(c.req.url).searchParams.keys()]
  if (keys.length > 1 || (keys.length === 1 && keys[0] !== "cursor")) {
    return c.json({ error: "invalid_request", message: "Only one cursor may be supplied.", details: [] }, 400)
  }
  await next()
}

const clientClosed = () => new Response(null, { status: 499, statusText: "Client Closed Request", headers: { "Cache-Control": "no-store" } })

export function registerCloudLiveRoutes<T extends { Variables: Partial<OrganizationContextVariables> }>(
  app: Hono<T>,
  getOpenWorkWebAccess: OpenWorkWebRuntimeAccessResolver,
) {
  app.get(
    "/v1/cloud/chats/:sessionId/live",
    describeMemberRoute({
      tags: ["Cloud"], summary: "Read a Cloud chat's in-progress reply", "x-mcp": false,
      description: "Waits up to five seconds for a change in the member’s private Cloud chat reply. Start with cursor 0, then pass the last cursor returned. Does not return a transcript or raw events.",
      responses: {
        200: jsonResponse("The latest in-progress reply, or null.", cloudChatLiveReplySchema),
        400: jsonResponse("The session ID or cursor is invalid.", invalidRequestSchema),
        401: jsonResponse("Sign in required.", unauthorizedSchema),
        403: jsonResponse("OpenWork Web access is required for this member.", errorSchema),
        404: jsonResponse("The Cloud chat was not found, or the feature is off.", notFoundSchema),
        503: jsonResponse("The live reply could not be reached.", errorSchema),
      },
    }),
    noStore, orgMemberRoute(), requireFeature("cloudChats"), paramValidator(paramsSchema), exactQuery, queryValidator(querySchema),
    async (c) => {
      const context = c.get("organizationContext")
      if (!context) return c.json({ error: "organization_not_found" }, 404)
      const organizationId = context.organization.id
      const userId = context.currentMember.userId
      const signal = c.req.raw.signal
      const { sessionId } = c.req.valid("param")
      const { cursor = "0" } = c.req.valid("query")
      if (signal.aborted) return clientClosed()
      if (!(await getOpenWorkWebAccess(organizationId, { userId })).hasAccess) return c.json(openWorkWebAccessRequiredPayload(), 403)
      if (signal.aborted) return clientClosed()

      const response = await chatCellRequest({ organizationId, userId }, `/live/${sessionId}?cursor=${cursor}`, { signal })
        .catch((error: unknown) => {
          if (signal.aborted) return null
          throw error
        })
      if (!response) return clientClosed()
      if (response.status === 200) {
        const parsed = cloudChatLiveReplySchema.safeParse(await response.json().catch(() => null))
        if (signal.aborted) return clientClosed()
        if (parsed.success) {
          if (parsed.data.reply !== null) {
            const [enabled, access] = await withPrimaryReads(() => Promise.all([
              organizationFeatureEnabled(organizationId, "cloudChats", { userId }),
              getOpenWorkWebAccess(organizationId, { userId }),
            ]))
            if (signal.aborted) return clientClosed()
            if (!enabled) return c.json({ error: "feature_disabled", feature: "cloudChats" }, 404)
            if (!access.hasAccess) return c.json(openWorkWebAccessRequiredPayload(), 403)
          }
          return c.json(parsed.data, 200)
        }
      } else {
        await response.body?.cancel().catch(() => {})
        if (signal.aborted) return clientClosed()
        if (response.status === 404) return c.json({ error: "not_found" }, 404)
      }
      return c.json({ error: "cloud_chat_unavailable", message: "Couldn’t reach this Cloud chat’s live reply. Try again.", retryable: true }, 503)
    },
  )
}
