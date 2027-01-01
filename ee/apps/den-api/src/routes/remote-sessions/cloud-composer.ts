import { CLOUD_CHAT_MAX_FILES, cloudChatComposerSchema, cloudChatSessionIdSchema, cloudRunSchema } from "@openwork/types/den/remote-sessions"
import type { Hono, MiddlewareHandler } from "hono"
import { describeRoute, type DescribeRouteOptions } from "hono-openapi"
import { z } from "zod"
import { requireFeature } from "../../features.js"
import { orgMemberRoute, paramValidator, type OrganizationContextVariables } from "../../middleware/index.js"
import { appLogger } from "../../observability/logger.js"
import { invalidRequestSchema, jsonResponse, notFoundSchema, unauthorizedSchema } from "../../openapi.js"
import { openWorkWebAccessRequiredPayload } from "../../openwork-web-access-error.js"
import type { OpenWorkWebRuntimeAccessResolver } from "../../openwork-web-runtime-access.js"
import { chatCellRequest } from "../../remote-sessions/chat-cell.js"
import { cloudChatCatalog, publicCatalogModel } from "../../remote-sessions/cloud-catalog.js"
import { CLOUD_FREE_MODEL_ID } from "../../remote-sessions/cloud-free-id.js"

const describeMemberRoute = (options: DescribeRouteOptions & { "x-mcp": false }) => describeRoute(options)
const fileParamsSchema = z.object({
  sessionId: cloudChatSessionIdSchema,
  messageId: cloudRunSchema.shape.messageId,
  index: z.string().regex(/^(?:0|[1-9][0-9]*)$/).refine(index => Number(index) < CLOUD_CHAT_MAX_FILES, "Attachment index is out of range."),
})
const errorSchema = z.object({ error: z.string(), message: z.string(), retryable: z.boolean().optional() })
const composerErrorSchema = errorSchema.required({ retryable: true })
const composerRoute = "/v1/cloud/chats/composer"
const noStore: MiddlewareHandler = async (c, next) => {
  c.header("Cache-Control", "no-store")
  await next()
}

export function registerCloudComposerRoutes<T extends { Variables: Partial<OrganizationContextVariables> }>(
  app: Hono<T>,
  getOpenWorkWebAccess: OpenWorkWebRuntimeAccessResolver,
) {
  const accessResponses = {
    401: jsonResponse("Sign in required.", unauthorizedSchema),
    403: jsonResponse("OpenWork Web access is required for this member.", errorSchema),
  }

  app.get(
    composerRoute,
    describeMemberRoute({
      tags: ["Cloud"], summary: "Read the Cloud chat composer options", "x-mcp": false,
      description: "Returns the default model, available Cloud chat models, and supported Build and Plan modes for a signed-in member with Cloud chat access.",
      responses: {
        200: jsonResponse("The Cloud chat composer options.", cloudChatComposerSchema),
        ...accessResponses,
        404: jsonResponse("The organization was not found, or Cloud chats are disabled.", notFoundSchema),
        409: jsonResponse("No Cloud chat models are available to this member (no_models_available).", composerErrorSchema),
        503: jsonResponse("No Cloud chat model is configured (cloud_model_not_configured), or the model catalog could not be loaded (cloud_catalog_unavailable).", composerErrorSchema),
      },
    }),
    noStore, orgMemberRoute(), requireFeature("cloudChats"),
    async (c) => {
      const context = c.get("organizationContext")
      if (!context) return c.json({ error: "organization_not_found" }, 404)
      const organizationId = context.organization.id
      const userId = context.currentMember.userId
      const access = await getOpenWorkWebAccess(organizationId, { userId })
      if (!access.hasAccess) return c.json(openWorkWebAccessRequiredPayload(), 403)

      try {
        const catalog = await cloudChatCatalog({ organizationId, userId })
        let models = catalog.models
        if (models.some(model => model.persistent || model.behaviors?.length)) {
          const { supportedPersistentModels } = await import("../../remote-sessions/chat-cell.js")
          const supported = await supportedPersistentModels({ organizationId, userId }, models, c.req.raw.signal)
          models = models.map(({ persistent, behaviors, ...model }) => {
            const available = behaviors?.filter(choice => supported.has(model.id + ":" + choice.variant))
            return { ...model, ...(persistent && supported.has(model.id) ? { persistent } : {}),
              ...(available?.length ? { behaviors: available } : {}) }
          })
        }
        const options = cloudChatComposerSchema.parse({
          modelId: catalog.modelId,
          start: catalog.start,
          agents: ["build", "plan"],
          ...(catalog.modelId.startsWith("gwm_") || catalog.modelId === CLOUD_FREE_MODEL_ID ? { models: models.map(publicCatalogModel) } : {}),
        })
        return c.json(options, 200)
      } catch (error) {
        const code = error instanceof Error && "code" in error ? error.code : undefined
        const errorCode = code === "no_models_available" || code === "cloud_model_not_configured" ? code : "cloud_catalog_unavailable"
        appLogger.warn("cloud_chat_composer_failed", { route: composerRoute, error_code: errorCode, organization_id: organizationId })
        if (errorCode === "no_models_available") {
          return c.json({ error: errorCode, message: "No models are available to you for Cloud chats. Ask an admin for model access.", retryable: false }, 409)
        }
        if (errorCode === "cloud_model_not_configured") {
          return c.json({ error: errorCode, message: "Cloud chats have no model configured on this deployment.", retryable: false }, 503)
        }
        return c.json({ error: errorCode, message: "Couldn’t load the Cloud chat models. Try again.", retryable: true }, 503)
      }
    },
  )

  app.get(
    "/v1/cloud/chats/:sessionId/messages/:messageId/files/:index",
    describeMemberRoute({
      tags: ["Cloud"], summary: "Download a Cloud chat attachment", "x-mcp": false,
      description: "Downloads the attachment at the zero-based index on a user message in the member’s own Cloud chat. The response contains the file bytes, not a public URL.",
      responses: {
        200: {
          description: "The attachment bytes. This response is not cached.",
          headers: { "Content-Disposition": { required: true, schema: { type: "string" } } },
          content: { "application/octet-stream": { schema: { type: "string", format: "binary" } } },
        },
        400: jsonResponse("The session ID, message ID, or attachment index is invalid.", invalidRequestSchema),
        ...accessResponses,
        404: jsonResponse("The attachment was not found, or Cloud chats are disabled.", notFoundSchema),
        503: jsonResponse("The attachment could not be reached.", errorSchema),
      },
    }),
    noStore, orgMemberRoute(), requireFeature("cloudChats"), paramValidator(fileParamsSchema),
    async (c) => {
      const context = c.get("organizationContext")
      if (!context) return c.json({ error: "organization_not_found" }, 404)
      const organizationId = context.organization.id
      const userId = context.currentMember.userId
      const access = await getOpenWorkWebAccess(organizationId, { userId })
      if (!access.hasAccess) return c.json(openWorkWebAccessRequiredPayload(), 403)

      const { sessionId, messageId, index } = c.req.valid("param")
      const response = await chatCellRequest({ organizationId, userId }, `/files/${sessionId}/${messageId}/${index}`, { signal: c.req.raw.signal })
      if (response.status === 200 && response.body) {
        const disposition = response.headers.get("Content-Disposition") ?? ""
        return c.body(response.body, 200, {
          "Cache-Control": "no-store",
          "Content-Type": "application/octet-stream",
          "Content-Disposition": /^attachment(?:\s*;|$)/i.test(disposition) ? disposition : "attachment",
          "X-Content-Type-Options": "nosniff",
          "Content-Security-Policy": "sandbox",
        })
      }
      await response.body?.cancel()
      if (response.status === 404) return c.json({ error: "not_found" }, 404)
      c.req.raw.signal.throwIfAborted()
      return c.json({ error: "cloud_chat_unavailable", message: "Couldn’t reach this attachment. Try again.", retryable: true }, 503)
    },
  )
}
