import type { Env, Hono } from "hono"
import { describeRoute } from "hono-openapi"
import { publicRoute } from "../../middleware/index.js"
import { jsonResponse, notFoundSchema, textResponse } from "../../openapi.js"

export const MUSE_CHALLENGES_AWAITING_VERIFICATION: ReadonlySet<string> = new Set([
  "a99555eb649b4bce33842f0f4c73cca35b2ec7a144a1c6d055939ad4dd181c67",
])

export function registerHostVerificationRoutes<T extends Env>(app: Hono<T>) {
  app.get(
    "/.well-known/muse-challenge/:token",
    describeRoute({
      "x-mcp": false,
      tags: ["System"],
      security: [],
      summary: "Get a Muse host verification file",
      description: "Returns the plain-text file the Muse Connector Platform asks a connector's host to publish, for a challenge issued to this host. Any other token is not found.",
      responses: {
        200: textResponse("The challenge file."),
        404: jsonResponse("No challenge with this token was issued to this host.", notFoundSchema),
      },
    }),
    publicRoute,
    (c) => {
      const token = c.req.param("token")
      if (!MUSE_CHALLENGES_AWAITING_VERIFICATION.has(token)) return c.notFound()
      return c.text(`muse-challenge=${token}\n`)
    },
  )
}
