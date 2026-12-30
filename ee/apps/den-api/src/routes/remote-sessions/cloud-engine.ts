import type { Hono, MiddlewareHandler } from "hono"
import { describeRoute, type DescribeRouteOptions } from "hono-openapi"
import { requireFeature } from "../../features.js"
import { orgMemberRoute, type OrganizationContextVariables } from "../../middleware/index.js"
import { openWorkWebAccessRequiredPayload } from "../../openwork-web-access-error.js"
import type { OpenWorkWebRuntimeAccessResolver } from "../../openwork-web-runtime-access.js"
import { chatCellEngineRequest } from "../../remote-sessions/chat-cell.js"

const enginePrefix = "/v1/cloud/chats/engine/opencode2"
const describeMemberRoute = (options: DescribeRouteOptions & { "x-mcp": false }) => describeRoute(options)
const noStore: MiddlewareHandler = async (c, next) => {
  c.header("Cache-Control", "no-store")
  await next()
}
const clientClosed = () => new Response(null, { status: 499, statusText: "Client Closed Request" })

export function registerCloudEngineRoutes<T extends { Variables: Partial<OrganizationContextVariables> }>(
  app: Hono<T>,
  getOpenWorkWebAccess: OpenWorkWebRuntimeAccessResolver,
) {
  app.all(
    `${enginePrefix}/api/*`,
    describeMemberRoute({ hide: true, "x-mcp": false }),
    noStore, orgMemberRoute(), requireFeature("cloudChats"),
    async (c) => {
      const context = c.get("organizationContext")
      if (!context) return c.json({ error: "organization_not_found" }, 404)
      const organizationId = context.organization.id
      const userId = context.currentMember.userId
      const { method, signal, url } = c.req.raw
      if (!/^Bearer \S/i.test(c.req.header("Authorization") ?? "")) return c.json({ error: "unauthorized" }, 401)
      if (signal.aborted) return clientClosed()
      if (!(await getOpenWorkWebAccess(organizationId, { userId })).hasAccess) return c.json(openWorkWebAccessRequiredPayload(), 403)
      if (signal.aborted) return clientClosed()

      const target = url.slice(url.indexOf("/", url.indexOf("://") + 3))
      if (!target.startsWith(`${enginePrefix}/api/`)) return c.json({ error: "invalid_cloud_chat_request" }, 400)
      const queryStart = target.indexOf("?")
      const path = target.slice(enginePrefix.length, queryStart === -1 ? undefined : queryStart)
      const search = queryStart === -1 ? "" : target.slice(queryStart)
      try {
        return await chatCellEngineRequest({ organizationId, userId, chatAndProjects: context.features.chatAndProjects }, {
          method, path, search, body: c.req.raw.body, contentType: c.req.header("Content-Type"), signal,
        })
      } catch (error) {
        if (signal.aborted) return clientClosed()
        throw error
      }
    },
  )
}
