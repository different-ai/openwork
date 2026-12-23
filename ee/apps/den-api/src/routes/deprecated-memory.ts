import type { Hono } from "hono"
import { describeRoute } from "hono-openapi"
import { z } from "zod"
import { authenticatedRoute, publicRoute } from "../middleware/index.js"
import { jsonResponse, unauthorizedSchema } from "../openapi.js"
import type { AuthContextVariables } from "../session.js"

const MEMORY_REMOVED_MESSAGE = "The Memory Bank feature has been removed. Saved memories no longer exist and new memories cannot be created."

const removedMemoryListSchema = z.object({
  memories: z.array(z.never()),
}).meta({ ref: "RemovedMemoryList" })

const removedMemorySearchSchema = z.object({
  results: z.array(z.never()),
}).meta({ ref: "RemovedMemorySearch" })

const removedMemoryNotFoundSchema = z.object({
  error: z.literal("memory_not_found"),
}).meta({ ref: "RemovedMemoryNotFound" })

const removedMemoryGoneSchema = z.object({
  error: z.literal("deprecated"),
  message: z.literal(MEMORY_REMOVED_MESSAGE),
}).meta({ ref: "RemovedMemoryGone" })

export function registerDeprecatedMemoryRoutes<T extends { Variables: AuthContextVariables }>(app: Hono<T>) {
  app.get(
    "/v1/memory",
    describeRoute({
      "x-mcp": false,
      tags: ["Deprecated"],
      deprecated: true,
      summary: "List saved memories (removed feature)",
      description: "The Memory Bank feature has been removed. Always returns an empty list so published desktop builds render their normal empty state.",
      responses: {
        200: jsonResponse("No memories exist; the feature has been removed.", removedMemoryListSchema),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
      },
    }),
    authenticatedRoute(),
    (c) => c.json({ memories: [] }),
  )

  app.get(
    "/v1/memory/search",
    describeRoute({
      "x-mcp": false,
      tags: ["Deprecated"],
      deprecated: true,
      summary: "Search saved memories (removed feature)",
      description: "The Memory Bank feature has been removed. Always returns an empty result set, matching the old route's behavior when nothing matched.",
      responses: {
        200: jsonResponse("No memories exist; the feature has been removed.", removedMemorySearchSchema),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
      },
    }),
    authenticatedRoute(),
    (c) => c.json({ results: [] }),
  )

  app.delete(
    "/v1/memory/:id",
    describeRoute({
      "x-mcp": false,
      tags: ["Deprecated"],
      deprecated: true,
      summary: "Delete a saved memory (removed feature)",
      description: "The Memory Bank feature has been removed, so every memory id is already gone. Desktop callers treat this 404 as a successful, idempotent delete.",
      responses: {
        404: jsonResponse("The memory does not exist; the feature has been removed.", removedMemoryNotFoundSchema),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
      },
    }),
    authenticatedRoute(),
    (c) => c.json({ error: "memory_not_found" }, 404),
  )

  app.post(
    "/v1/memory",
    describeRoute({
      "x-mcp": false,
      tags: ["Deprecated"],
      security: [],
      deprecated: true,
      summary: "Save a memory (removed feature)",
      description: "The Memory Bank feature has been removed. Saving is refused outright so no caller can believe a memory was persisted.",
      responses: {
        410: jsonResponse(MEMORY_REMOVED_MESSAGE, removedMemoryGoneSchema),
      },
    }),
    publicRoute,
    (c) => c.json({ error: "deprecated", message: MEMORY_REMOVED_MESSAGE }, 410),
  )
}
