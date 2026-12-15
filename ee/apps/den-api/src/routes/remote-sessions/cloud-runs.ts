import { cloudChatRunsSchema, cloudChatSessionIdSchema, cloudRunSchema } from "@openwork/types/den/remote-sessions"
import type { Hono } from "hono"
import { describeRoute, type DescribeRouteOptions } from "hono-openapi"
import { z } from "zod"
import { requireFeature } from "../../features.js"
import { orgMemberRoute, paramValidator, type OrganizationContextVariables } from "../../middleware/index.js"
import { invalidRequestSchema, jsonResponse, notFoundSchema, unauthorizedSchema } from "../../openapi.js"
import { openWorkWebAccessRequiredPayload } from "../../openwork-web-access-error.js"
import type { OpenWorkWebRuntimeAccessResolver } from "../../openwork-web-runtime-access.js"
import { chatCellRequest } from "../../remote-sessions/chat-cell.js"

const describeMemberRoute = (options: DescribeRouteOptions & { "x-mcp": false }) => describeRoute(options)
const paramsSchema = z.object({ sessionId: cloudChatSessionIdSchema })
const cellHistorySchema = cloudChatRunsSchema.extend({
  runs: z.array(cloudRunSchema.extend({
    createdAt: z.number().int().min(0).max(8_640_000_000_000_000).transform(ms => new Date(ms).toISOString()),
  })).max(100),
})
const errorSchema = z.object({ error: z.string(), message: z.string(), retryable: z.boolean().optional() })

export function registerCloudRunRoutes<T extends { Variables: Partial<OrganizationContextVariables> }>(
  app: Hono<T>,
  getOpenWorkWebAccess: OpenWorkWebRuntimeAccessResolver,
) {
  app.get(
    "/v1/cloud/chats/:sessionId/runs",
    describeMemberRoute({
      tags: ["Cloud"], summary: "Read a Cloud chat's run history", "x-mcp": false,
      description: "Returns the private conversation and its latest 100 runs, including the Computer selected at submission.",
      responses: {
        200: jsonResponse("The private conversation and its recent runs.", cloudChatRunsSchema),
        400: jsonResponse("The session ID is invalid.", invalidRequestSchema),
        401: jsonResponse("Sign in required.", unauthorizedSchema),
        403: jsonResponse("OpenWork Web access is required for this member.", errorSchema),
        404: jsonResponse("The Cloud chat was not found, or the feature is off.", notFoundSchema),
        503: jsonResponse("Cloud chat run history could not be reached.", errorSchema),
      },
    }),
    orgMemberRoute(), requireFeature("cloudChats"), paramValidator(paramsSchema),
    async (c) => {
      c.header("Cache-Control", "no-store")
      const context = c.get("organizationContext")
      if (!context) return c.json({ error: "organization_not_found" }, 404)
      const organizationId = context.organization.id
      const userId = context.currentMember.userId
      const { sessionId } = c.req.valid("param")
      const access = await getOpenWorkWebAccess(organizationId, { userId })
      if (!access.hasAccess) return c.json(openWorkWebAccessRequiredPayload(), 403)

      const response = await chatCellRequest({ organizationId, userId }, `/runs/${sessionId}`, { signal: c.req.raw.signal })
      if (response.status === 404) {
        await response.body?.cancel()
        return c.json({ error: "not_found" }, 404)
      }
      if (response.ok) {
        const parsed = cellHistorySchema.safeParse(await response.json().catch(() => null))
        if (parsed.success) {
          const { conversation, runs } = parsed.data
          if (conversation.organizationId === organizationId && conversation.createdBy === userId && conversation.nativeSessionId === sessionId &&
            runs.every((run) => run.conversationId === conversation.id && run.sessionId === sessionId && run.requestedBy === userId)) {
            return c.json(parsed.data, 200)
          }
        }
      } else {
        await response.body?.cancel()
      }
      c.req.raw.signal.throwIfAborted()
      return c.json({ error: "cloud_chat_unavailable", message: "Couldn’t reach this Cloud chat’s run history. Try again.", retryable: true }, 503)
    },
  )
}
