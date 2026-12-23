import type { Hono, MiddlewareHandler } from "hono"
import { describeRoute } from "hono-openapi"
import { z } from "zod"
import { teamsSearchResultsSchema } from "../../capability-sources/teams-search.js"
import { requireFeature } from "../../features.js"
import { queryValidator } from "../../middleware/index.js"
import { invalidRequestSchema, jsonResponse, notFoundSchema, unauthorizedSchema } from "../../openapi.js"
import {
  graphError,
  graphErrorStatus,
  needsConnectionSchema,
  upstreamErrorSchema,
  type Microsoft365Access,
} from "./microsoft-365-shared.js"
import type { OrgRouteVariables } from "./shared.js"

const PREFIX = "/v1/capabilities/microsoft-365"

const searchQuerySchema = z.object({
  query: z.string().trim().min(1).max(1024).describe("Search text for Teams chats and channel messages."),
  from: z.coerce.number().int().nonnegative().default(0).describe("Zero-based offset. Use nextFrom from the previous page of the same query."),
  size: z.coerce.number().int().min(1).max(50).default(25).describe("Number of messages per page (default 25, maximum 50)."),
})

const policyBlockedSchema = z.object({ error: z.literal("policy_blocked"), message: z.string() })
const featureDisabledSchema = z.object({ error: z.literal("feature_disabled"), feature: z.literal("teamsMessaging") })

export function registerTeamsMessageSearchRoutes<T extends { Variables: OrgRouteVariables }>(
  app: Hono<T>,
  { access, memberRoute }: { access: Microsoft365Access; memberRoute: MiddlewareHandler<{ Variables: OrgRouteVariables }> },
) {
  app.get(
    `${PREFIX}/teams-messages/search`,
    describeRoute({
      "x-mcp": true,
      operationId: "searchMicrosoft365TeamsMessages",
      tags: ["Capability Sources"],
      summary: "Search Microsoft Teams messages",
      description: "Searches Teams chats and channels visible to the calling member. Requires both Teams chat and channel message read access on the same Microsoft 365 connection. Pass nextFrom as from to fetch the next page.",
      responses: {
        200: jsonResponse("Matching Teams messages returned.", teamsSearchResultsSchema),
        400: jsonResponse("A search parameter is invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
        403: jsonResponse("The connection is blocked by organization policy.", policyBlockedSchema),
        404: jsonResponse("The organization was not found, or Teams messaging is off.", z.union([notFoundSchema, featureDisabledSchema])),
        409: jsonResponse("The calling member has not connected Microsoft 365 or is missing permission.", needsConnectionSchema),
        502: jsonResponse("Microsoft Graph rejected the request.", upstreamErrorSchema),
      },
    }),
    memberRoute,
    requireFeature("teamsMessaging"),
    queryValidator(searchQuerySchema),
    async (c) => {
      const { organization, currentMember } = c.get("organizationContext")
      const granted = await access({
        organizationId: organization.id,
        orgMembershipId: currentMember.id,
        features: ["teamsChatRead", "teamsChatSend"],
        requiredFeatures: ["teamsChannelRead"],
        label: "Teams chat and channel message reading",
      })
      if (!granted.ok) return c.json(granted.body, granted.status)
      try {
        const { query, from, size } = c.req.valid("query")
        return c.json(await granted.graph({ signal: c.req.raw.signal }).searchTeamsMessages(query, from, size))
      } catch (error) {
        return c.json(graphError(error), graphErrorStatus(error))
      }
    },
  )
}
