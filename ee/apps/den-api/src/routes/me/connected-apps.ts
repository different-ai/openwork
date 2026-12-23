import type { Hono } from "hono"
import { describeRoute } from "hono-openapi"
import { z } from "zod"
import { listConnectedApps, disconnectApp } from "../../connected-apps.js"
import { keysetCursorQuerySchema, nextCursorSchema } from "../../list-pagination.js"
import { queryValidator, userSessionRoute } from "../../middleware/index.js"
import { denTypeIdSchema, forbiddenSchema, invalidRequestSchema, jsonResponse, notFoundSchema, unauthorizedSchema } from "../../openapi.js"
import type { AuthContextVariables } from "../../session.js"

const idSchema = denTypeIdSchema("oauthConsent")
const listQuery = z.object({
  cursor: keysetCursorQuerySchema.pipe(z.object({ at: z.date(), id: idSchema })).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50)
    .meta({ description: "Apps per page; defaults to 50, maximum 100." }),
})
const connectedApp = z.object({ id: idSchema, clientId: z.string(), name: z.string().nullable(),
  organizationId: z.string().nullable(), organizationName: z.string().nullable(), scopes: z.array(z.string()), connectedAt: z.iso.datetime(),
}).meta({ ref: "ConnectedApp" })
const authResponses = {
  401: jsonResponse("Sign in to manage connected apps.", unauthorizedSchema),
  403: jsonResponse("A user session is required.", forbiddenSchema),
}

export function registerMeConnectedAppsRoutes<T extends { Variables: AuthContextVariables }>(app: Hono<T>) {
  app.get("/v1/me/connected-apps", describeRoute({
    tags: ["Users"], operationId: "listMyConnectedApps", "x-mcp": false, "x-mcp-reason": "browser_session_only",
    summary: "List my connected apps", description: "Lists this user's external OAuth consents newest first, then by consent ID. Pass nextCursor as cursor for the next page; null means the last page.",
    responses: {
      200: jsonResponse("The user's connected apps.", z.object({ items: z.array(connectedApp), nextCursor: nextCursorSchema })),
      400: jsonResponse("The cursor or limit was invalid.", invalidRequestSchema), ...authResponses,
    },
  }), userSessionRoute(), queryValidator(listQuery), async c => {
    c.header("Cache-Control", "no-store")
    return c.json(await listConnectedApps(c.get("user").id, c.req.valid("query")))
  })
  app.delete("/v1/me/connected-apps/:id", describeRoute({
    tags: ["Users"], operationId: "disconnectMyApp", "x-mcp": false, "x-mcp-reason": "browser_session_only",
    summary: "Disconnect an app", description: "Withdraws this user's consent and invalidates the app's credentials for that organization.",
    parameters: [{ in: "path", name: "id", required: true, schema: { type: "string" }, description: "Consent ID from the user's connected apps." }],
    responses: { 204: { description: "The app was disconnected." }, 404: jsonResponse("No such connected app for this user.", notFoundSchema),
      503: jsonResponse("A refresh is still rotating. Retry the disconnect.", z.object({ error: z.literal("rotation_pending") })), ...authResponses },
  }), userSessionRoute(), async c => {
    c.header("Cache-Control", "no-store")
    const id = idSchema.safeParse(c.req.param("id"))
    const result = id.success ? await disconnectApp(c.get("user").id, id.data) : "missing"
    if (result === "missing") return c.json({ error: "not_found" }, 404)
    if (result === "rotation_pending") {
      c.header("Retry-After", "1")
      return c.json({ error: "rotation_pending" }, 503)
    }
    return c.body(null, 204)
  })
}
