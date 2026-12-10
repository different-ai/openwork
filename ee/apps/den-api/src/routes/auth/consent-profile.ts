import type { Hono } from "hono"
import { describeRoute } from "hono-openapi"
import { z } from "zod"
import { publicRoute, queryValidator } from "../../middleware/index.js"
import { jsonResponse } from "../../openapi.js"
import { isPoppyClientId } from "../../poppy/client-profile.js"
import type { AuthContextVariables } from "../../session.js"

export function registerConsentProfileRoute<T extends { Variables: AuthContextVariables }>(app: Hono<T>) {
  app.get(
    "/v1/oauth/consent-profile",
    describeRoute({
      "x-mcp": false,
      tags: ["OAuth"],
      security: [],
      summary: "Get an OAuth client's consent options",
      description: "Reports whether the consent screen allows individual scopes to be selected for this client.",
      responses: { 200: jsonResponse("Consent options for this client.", z.object({ partialScopes: z.boolean() })) },
    }),
    publicRoute,
    queryValidator(z.object({ client_id: z.string().optional() })),
    (c) => c.json({ partialScopes: isPoppyClientId(c.req.valid("query").client_id) }),
  )
}
