import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import type { Hono, MiddlewareHandler } from "hono"
import { describeRoute } from "hono-openapi"
import { z } from "zod"
import { env } from "../../env.js"
import { DEN_MCP_FIRST_PARTY_CLIENT_ID } from "../../auth.js"
import { DEN_MCP_HEADLESS_RUN_CLIENT_ID } from "../../mcp/headless-run-token.js"
import { publicRoute, queryValidator } from "../../middleware/index.js"
import { denTypeIdSchema, jsonResponse } from "../../openapi.js"
import { getOrganizationContextForUser } from "../../orgs.js"
import { isPoppyClientId } from "../../poppy/client-profile.js"
import type { AuthContextVariables } from "../../session.js"
import { WORKBOT_OAUTH_CLIENT_ID } from "../../workbot/config.js"

const OPENWORK_CLIENT_IDS: ReadonlySet<string> = new Set([DEN_MCP_FIRST_PARTY_CLIENT_ID, DEN_MCP_HEADLESS_RUN_CLIENT_ID, WORKBOT_OAUTH_CLIENT_ID])

const organizationIdSchema = denTypeIdSchema("organization")
const publicWithSession: MiddlewareHandler<{ Variables: AuthContextVariables }> = publicRoute

async function memberChoosesAppPermissions(input: { userId: string | undefined; clientId: string | undefined; organizationId: string | undefined }) {
  if (env.features.deployment !== "cloud" || !input.clientId || OPENWORK_CLIENT_IDS.has(input.clientId) || isPoppyClientId(input.clientId)) return false
  const organizationId = organizationIdSchema.safeParse(input.organizationId)
  if (!input.userId || !organizationId.success) return false
  const context = await getOrganizationContextForUser({ userId: normalizeDenTypeId("user", input.userId), organizationId: organizationId.data })
  return Boolean(context)
}

export function registerConsentProfileRoute<T extends { Variables: AuthContextVariables }>(app: Hono<T>) {
  app.get(
    "/v1/oauth/consent-profile",
    describeRoute({
      "x-mcp": false,
      tags: ["OAuth"],
      security: [],
      summary: "Get an OAuth client's consent options",
      description: "Reports whether the consent screen allows individual scopes to be selected for this client. With organization_id and a signed-in member of that organization, also reports whether client access controls apply to this approval.",
      responses: {
        200: jsonResponse("Consent options for this client.", z.object({
          partialScopes: z.boolean(),
          accessControls: z.literal(true).optional().meta({ description: "Present when the signed-in member chooses each app's permissions in this organization." }),
        })),
      },
    }),
    publicWithSession,
    queryValidator(z.object({ client_id: z.string().optional(), organization_id: z.string().optional() })),
    async (c) => {
      const { client_id: clientId, organization_id: organizationId } = c.req.valid("query")
      const accessControls = await memberChoosesAppPermissions({ userId: c.get("session") ? c.get("user")?.id : undefined, clientId, organizationId })
      return c.json({ partialScopes: accessControls || isPoppyClientId(clientId), ...(accessControls ? { accessControls } : {}) })
    },
  )
}
