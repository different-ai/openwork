import {
  cloudChatBindingSchema,
  cloudChatComputersSchema,
  cloudChatSharedFileRequestSchema,
  cloudChatSharedFileSchema,
  cloudChatSelectionSchema,
  cloudChatSessionIdSchema,
} from "@openwork/types/den/remote-sessions"
import type { Hono } from "hono"
import { describeRoute, type DescribeRouteOptions } from "hono-openapi"
import { z } from "zod"
import { requireFeature } from "../../features.js"
import { jsonValidator, orgMemberRoute, paramValidator, type OrganizationContextVariables } from "../../middleware/index.js"
import { invalidRequestSchema, jsonResponse, unauthorizedSchema } from "../../openapi.js"
import { getOpenWorkWebRuntimeAccess, openWorkWebAccessRequiredPayload } from "../../openwork-web-runtime-access.js"
import type { OrganizationContext } from "../../orgs.js"
import { chatCellRequest } from "../../remote-sessions/chat-cell.js"

const paramsSchema = z.object({ sessionId: cloudChatSessionIdSchema })
const errorSchema = z.object({
  error: z.string().min(1).max(100),
  message: z.string().max(500).optional(),
  retryable: z.boolean().optional(),
}).meta({ ref: "CloudChatComputerError" })
const commonResponses = {
  400: jsonResponse("The request or selection was invalid.", z.union([invalidRequestSchema, errorSchema])),
  401: jsonResponse("Sign in required.", unauthorizedSchema),
  403: jsonResponse("Web access or the Computer grant is required.", errorSchema),
  404: jsonResponse("The chat or Computer was not found, or the feature is off.", errorSchema),
  409: jsonResponse("The selection changed, or the chat or Computer is not ready.", errorSchema),
  503: jsonResponse("The Computer service could not be reached.", errorSchema),
}

const describeMemberRoute = (options: DescribeRouteOptions & { "x-mcp": false }) => describeRoute(options)

function json(payload: unknown, status: number) {
  return Response.json(payload, { status, headers: { "Cache-Control": "no-store" } })
}

function unavailable() {
  return json({ error: "cloud_chat_unavailable", message: "Couldn’t reach Computers for Cloud chats. Try again.", retryable: true }, 503)
}

async function run(context: OrganizationContext | undefined, path: string, schema: z.ZodType, init: RequestInit) {
  if (!context) return json({ error: "organization_not_found" }, 404)
  const organizationId = context.organization.id
  const userId = context.currentMember.userId
  const access = await getOpenWorkWebRuntimeAccess(organizationId, { userId })
  if (!access.hasAccess) return json(openWorkWebAccessRequiredPayload(), 403)

  try {
    const response = await chatCellRequest({ organizationId, userId }, path, init)
    if (response.ok) {
      const parsed = schema.safeParse(await response.json())
      return parsed.success ? json(parsed.data, 200) : unavailable()
    }
    if (response.status === 400 || response.status === 403 || response.status === 404 || response.status === 409) {
      const parsed = errorSchema.safeParse(await response.json().catch(() => null))
      if (parsed.success) return json(parsed.data, response.status)
      if (response.status === 404) return json({ error: "not_found" }, 404)
    }
    return unavailable()
  } catch (error) {
    if (init.signal?.aborted) throw error
    return unavailable()
  }
}

export function registerCloudComputerRoutes<T extends { Variables: Partial<OrganizationContextVariables> }>(app: Hono<T>) {
  app.get(
    "/v1/cloud/chats/computers",
    describeMemberRoute({
      tags: ["Cloud"], summary: "List Computers available to the member's Cloud chats", "x-mcp": false,
      description: "Returns the member's authorized Computers, current availability and shared folder references.",
      responses: { 200: jsonResponse("Available Computers.", cloudChatComputersSchema), ...commonResponses },
    }),
    orgMemberRoute(), requireFeature("cloudChats"), requireFeature("computers"),
    (c) => run(c.get("organizationContext"), "/computers", cloudChatComputersSchema, { signal: c.req.raw.signal }),
  )

  app.get(
    "/v1/cloud/chats/:sessionId/computer",
    describeMemberRoute({
      tags: ["Cloud"], summary: "Get the Computer selected for a Cloud chat", "x-mcp": false,
      description: "Returns the Computer and revision for the next turn, or an empty selection if no Computer is bound.",
      responses: { 200: jsonResponse("The current selection.", cloudChatBindingSchema), ...commonResponses },
    }),
    orgMemberRoute(), requireFeature("cloudChats"), requireFeature("computers"), paramValidator(paramsSchema),
    (c) => run(c.get("organizationContext"), `/binding/${encodeURIComponent(c.req.valid("param").sessionId)}`, cloudChatBindingSchema, { signal: c.req.raw.signal }),
  )

  app.put(
    "/v1/cloud/chats/:sessionId/computer",
    describeMemberRoute({
      tags: ["Cloud"], summary: "Select or clear the Computer for a Cloud chat", "x-mcp": false,
      description: "Pass the current selection’s revision, or null if it has never been set.",
      responses: { 200: jsonResponse("The updated selection.", cloudChatBindingSchema), ...commonResponses },
    }),
    orgMemberRoute(), requireFeature("cloudChats"), requireFeature("computers"), paramValidator(paramsSchema), jsonValidator(cloudChatSelectionSchema),
    (c) => run(c.get("organizationContext"), `/binding/${encodeURIComponent(c.req.valid("param").sessionId)}`, cloudChatBindingSchema, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(c.req.valid("json")),
      signal: c.req.raw.signal,
    }),
  )

  app.post(
    "/v1/cloud/chats/:sessionId/computer/file",
    describeMemberRoute({
      tags: ["Cloud"], summary: "Read a text file from the Cloud chat's selected Computer", "x-mcp": false,
      description: "Returns a UTF-8 text file from the folder shared with this chat so the member can preview it. Pass the current selection’s revision.",
      responses: { 200: jsonResponse("The file path and contents.", cloudChatSharedFileSchema), ...commonResponses },
    }),
    orgMemberRoute(), requireFeature("cloudChats"), requireFeature("computers"), paramValidator(paramsSchema), jsonValidator(cloudChatSharedFileRequestSchema),
    (c) => run(c.get("organizationContext"), `/binding/${encodeURIComponent(c.req.valid("param").sessionId)}/file`, cloudChatSharedFileSchema, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(c.req.valid("json")),
      signal: c.req.raw.signal,
    }),
  )
}
