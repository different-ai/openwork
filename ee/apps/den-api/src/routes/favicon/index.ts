import type { Env, Hono } from "hono"
import { describeRoute } from "hono-openapi"
import { publicRoute } from "../../middleware/index.js"
import { binaryResponse } from "../../openapi.js"
import { FAVICON_ICO_BASE64 } from "./favicon-data.js"

const favicon = Uint8Array.from(Buffer.from(FAVICON_ICO_BASE64, "base64"))

export function registerFaviconRoutes<T extends Env>(app: Hono<T>) {
  app.get(
    "/favicon.ico",
    describeRoute({
      "x-mcp": false,
      tags: ["System"],
      security: [],
      summary: "Get the OpenWork favicon",
      responses: {
        200: binaryResponse("The OpenWork favicon.", ["image/x-icon"]),
      },
    }),
    publicRoute,
    (c) => c.body(favicon, 200, {
      "Content-Type": "image/x-icon",
      "Cache-Control": "public, max-age=86400",
      "X-Content-Type-Options": "nosniff",
    }),
  )
}
