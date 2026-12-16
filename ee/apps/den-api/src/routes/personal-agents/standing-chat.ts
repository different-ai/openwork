import type { Hono, MiddlewareHandler } from "hono"
import { describeRoute, type DescribeRouteOptions } from "hono-openapi"
import { bodyLimit } from "hono/body-limit"
import { z } from "zod"
import {
  personalAgentImageSchema, personalAgentImageUploadSchema, PERSONAL_AGENT_IMAGE_MAX_BYTES,
  personalAgentCallAppResponseSchema,
  personalAgentCallAppSchema,
  personalAgentChatTurnResponseSchema,
  personalAgentDesktopActionRequestSchema,
  personalAgentDesktopActionResponseSchema,
  personalAgentDesktopViewerRequestSchema,
  personalAgentDesktopViewerResponseSchema,
  personalAgentFilePreviewManifestSchema,
  personalAgentOpenAppResponseSchema,
  personalAgentStandingChatSchema,
  sendPersonalAgentChatMessageSchema,
} from "@openwork/types/den/personal-agents"
import { mcpAppIdSchema } from "@openwork/types/mcp-app"
import { resolvePublicOrigin } from "../../capability-sources/generic-oauth.js"
import { env } from "../../env.js"
import { callMcpAppInProcess, openMcpAppInProcess } from "../../mcp/app-server.js"
import { jsonValidator, orgMemberRoute, paramValidator, type OrganizationContextVariables } from "../../middleware/index.js"
import { invalidRequestSchema, jsonResponse, notFoundSchema } from "../../openapi.js"
import { personalAgentAccess } from "../../personal-agents/access.js"
import { desktopViewerOrigin } from "../../personal-agents/desktop-viewer-origin.js"
import {
  uploadStandingChatImage,
  downloadStandingChatFile,
  downloadStandingChatFilePreviewPage,
  listStandingChat,
  openStandingChatDesktopViewer,
  readStandingChatFilePreview,
  runStandingChatDesktopAction,
  sendStandingChat,
  stopStandingChatTurn,
} from "../../personal-agents/standing-chat.js"
import { personalAgentCaller } from "./sharing.js"

type McpDescribeRouteOptions = DescribeRouteOptions & { "x-mcp": true }
const describeMcpRoute = (options: McpDescribeRouteOptions) => describeRoute(options)

const path = "/v1/personal-agents/:id/standing-chat"
const params = z.object({ id: z.string().min(1).max(160) })
const fileParams = z.object({ id: z.string().min(1).max(160), fileId: z.string().regex(/^fl_[a-f0-9]{32}$/) })
const previewPageParams = z.object({
  id: z.string().min(1).max(160),
  fileId: z.string().regex(/^fl_[a-f0-9]{32}$/),
  page: z.coerce.number().int().min(1).max(1_000),
})
const appParams = z.object({ id: z.string().min(1).max(160), appId: mcpAppIdSchema })
const INLINE_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"])
const notFound = { error: "personal_agent_not_found" }
type RouteContext = { Variables: Partial<OrganizationContextVariables> }

function safeFileName(raw: string | null) {
  let decoded = "file"
  if (raw) {
    try { decoded = decodeURIComponent(raw) } catch { decoded = raw }
  }
  const clean = decoded.replace(/[\r\n"\\]/g, "_").trim()
  return clean || "file"
}

export function registerPersonalAgentStandingChatRoutes<T extends RouteContext>(app: Hono<T>, gate: MiddlewareHandler<RouteContext>) {
  app.get(path, describeMcpRoute({
    tags: ["Agents"], operationId: "getPersonalAgentStandingChat", "x-mcp": true,
    summary: "Read your private chat with an agent",
    description: "Returns up to 100 of the signed-in member's most recent turns for this agent in chronological order, including each turn's status (running, succeeded, or failed) and reply.",
    responses: { 200: jsonResponse("Latest turns, in chronological order.", personalAgentStandingChatSchema), 404: jsonResponse("Not found.", notFoundSchema) },
  }), orgMemberRoute(), gate, paramValidator(params), async (c) => {
    const actor = { ...personalAgentCaller(c), userId: c.get("organizationContext").currentMember.userId }
    const agent = await personalAgentAccess(actor, c.req.valid("param").id, true)
    if (!agent || agent.state !== "active") return c.json(notFound, 404)
    return c.json(await listStandingChat(actor, agent))
  })

  app.post(path, describeMcpRoute({
    tags: ["Agents"], operationId: "sendPersonalAgentStandingChatMessage", "x-mcp": true,
    summary: "Send a message in your private chat with an agent",
    description: "Starts a turn in the signed-in member's private chat with the agent, or returns the existing turn for the same clientMessageId. Pass a unique clientMessageId and message, then read the reply with getPersonalAgentStandingChat until the turn finishes.",
    responses: {
      202: jsonResponse("Turn accepted or returned from an earlier request.", personalAgentChatTurnResponseSchema),
      400: jsonResponse("Invalid message.", invalidRequestSchema),
      404: jsonResponse("Not found.", notFoundSchema),
      409: jsonResponse("Agent unavailable, chat busy, or message key already used.", notFoundSchema),
    },
  }), orgMemberRoute(), gate, paramValidator(params), jsonValidator(sendPersonalAgentChatMessageSchema), async (c) => {
    const actor = { ...personalAgentCaller(c), userId: c.get("organizationContext").currentMember.userId }
    const agent = await personalAgentAccess(actor, c.req.valid("param").id, true)
    if (!agent || agent.state !== "active") return c.json(notFound, 404)
    const result = await sendStandingChat(actor, agent, c.req.valid("json"))
    return result.turn ? c.json({ turn: result.turn }, 202) : c.json({ error: result.error }, 409)
  })

  app.post(`${path}/images`, describeRoute({
    "x-mcp": false, tags: ["Agents"], operationId: "uploadPersonalAgentStandingChatImage",
    summary: "Attach an image to your private agent chat",
    description: "Uploads a base64-encoded image to the signed-in member's private chat with the agent. Include the returned attachment in a subsequent sendPersonalAgentStandingChatMessage request to send it to the agent.",
    responses: { 201: jsonResponse("Image kept for this member's chat.", personalAgentImageSchema), 400: jsonResponse("Invalid image.", invalidRequestSchema) },
  }), orgMemberRoute(), gate, paramValidator(params), bodyLimit({ maxSize: 4 * Math.ceil(PERSONAL_AGENT_IMAGE_MAX_BYTES / 3) + 4096 }),
  jsonValidator(personalAgentImageUploadSchema), async (c) => {
    const actor = { ...personalAgentCaller(c), userId: c.get("organizationContext").currentMember.userId }
    const agent = await personalAgentAccess(actor, c.req.valid("param").id, true)
    if (!agent || agent.state !== "active") return c.json(notFound, 404)
    const input = c.req.valid("json")
    const bytes = Buffer.from(input.data, "base64")
    if (!bytes.length || bytes.length > PERSONAL_AGENT_IMAGE_MAX_BYTES) return c.json({ error: "invalid_image" }, 400)
    const image = await uploadStandingChatImage(actor, agent, { name: input.name, mediaType: input.mediaType, bytes: Uint8Array.from(bytes).buffer })
    return image ? c.json(image, 201) : c.json({ error: "image_upload_unavailable" }, 503)
  })

  app.get(`${path}/files/:fileId`, describeRoute({
    "x-mcp": false,
    tags: ["Agents"], operationId: "getPersonalAgentStandingChatFile",
    summary: "Download a file created in your private chat with an agent",
    description: "Streams one kept artifact file produced in the signed-in member's standing chat with the agent.",
    responses: {
      200: {
        description: "File bytes.",
        content: { "application/octet-stream": { schema: { type: "string", format: "binary" } } },
      },
      404: jsonResponse("Not found.", notFoundSchema),
    },
  }), orgMemberRoute(), gate, paramValidator(fileParams), async (c) => {
    const actor = { ...personalAgentCaller(c), userId: c.get("organizationContext").currentMember.userId }
    const { id, fileId } = c.req.valid("param")
    const agent = await personalAgentAccess(actor, id, true)
    if (!agent || agent.state !== "active") return c.json(notFound, 404)
    const upstream = await downloadStandingChatFile(actor, agent, fileId)
    if (!upstream?.body) return c.json({ error: "not_found" }, 404)
    const contentType = upstream.headers.get("content-type") ?? "application/octet-stream"
    const inline = c.req.query("inline") === "1" && INLINE_IMAGE_TYPES.has(contentType.split(";")[0]?.trim().toLowerCase() ?? "")
    const name = safeFileName(upstream.headers.get("x-file-name"))
    const length = upstream.headers.get("content-length")
    return new Response(upstream.body, {
      status: 200,
      headers: {
        "content-type": contentType,
        ...(length ? { "content-length": length } : {}),
        "content-disposition": inline ? "inline" : `attachment; filename="${name}"`,
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        "content-security-policy": "default-src 'none'; sandbox",
      },
    })
  })

  app.get(`${path}/files/:fileId/preview`, describeRoute({
    "x-mcp": false,
    tags: ["Agents"], operationId: "getPersonalAgentStandingChatFilePreview",
    summary: "Read the rendered page preview manifest for an agent chat file",
    description: "Returns the rendered page count and dimensions for a PDF, document, or slide deck created in the signed-in member's standing chat.",
    responses: {
      200: jsonResponse("Preview manifest.", personalAgentFilePreviewManifestSchema),
      404: jsonResponse("Not found.", notFoundSchema),
    },
  }), orgMemberRoute(), gate, paramValidator(fileParams), async (c) => {
    const actor = { ...personalAgentCaller(c), userId: c.get("organizationContext").currentMember.userId }
    const { id, fileId } = c.req.valid("param")
    const agent = await personalAgentAccess(actor, id, true)
    if (!agent || agent.state !== "active") return c.json(notFound, 404)
    const manifest = await readStandingChatFilePreview(actor, agent, fileId)
    return manifest ? c.json(manifest) : c.json({ error: "not_found" }, 404)
  })

  app.get(`${path}/files/:fileId/preview/:page`, describeRoute({
    "x-mcp": false,
    tags: ["Agents"], operationId: "getPersonalAgentStandingChatFilePreviewPage",
    summary: "Read one rendered preview page image for an agent chat file",
    description: "Streams a rendered PNG page image for a PDF, document, or slide deck created in the signed-in member's standing chat.",
    responses: {
      200: {
        description: "PNG preview image.",
        content: { "image/png": { schema: { type: "string", format: "binary" } } },
      },
      404: jsonResponse("Not found.", notFoundSchema),
    },
  }), orgMemberRoute(), gate, paramValidator(previewPageParams), async (c) => {
    const actor = { ...personalAgentCaller(c), userId: c.get("organizationContext").currentMember.userId }
    const { id, fileId, page } = c.req.valid("param")
    const agent = await personalAgentAccess(actor, id, true)
    if (!agent || agent.state !== "active") return c.json(notFound, 404)
    const upstream = await downloadStandingChatFilePreviewPage(actor, agent, fileId, page)
    if (!upstream?.body) return c.json({ error: "not_found" }, 404)
    const length = upstream.headers.get("content-length")
    return new Response(upstream.body, {
      status: 200,
      headers: {
        "content-type": "image/png",
        ...(length ? { "content-length": length } : {}),
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        "content-security-policy": "default-src 'none'; sandbox",
      },
    })
  })

  app.post(`${path}/apps/:appId/open`, describeRoute({
    "x-mcp": false,
    tags: ["Agents"], operationId: "openPersonalAgentStandingChatApp",
    summary: "Open an interactive OpenWork artifact from an agent chat",
    description: "Loads an interactive OpenWork artifact's HTML and initial launch result as the signed-in member.",
    responses: {
      200: jsonResponse("Opened artifact HTML and launch result.", personalAgentOpenAppResponseSchema),
      404: jsonResponse("Not found.", notFoundSchema),
      502: jsonResponse("Artifact unavailable.", notFoundSchema),
    },
  }), orgMemberRoute(), gate, paramValidator(appParams), async (c) => {
    c.header("Cache-Control", "no-store")
    const actor = { ...personalAgentCaller(c), userId: c.get("organizationContext").currentMember.userId }
    const { id, appId } = c.req.valid("param")
    const agent = await personalAgentAccess(actor, id, true)
    if (!agent || agent.state !== "active") return c.json(notFound, 404)
    const opened = await openMcpAppInProcess({
      app,
      env: c.env,
      request: c.req.raw,
      userId: actor.userId,
      organizationId: actor.organizationId,
      authTimeMs: c.get("session")?.createdAt?.getTime() ?? null,
      appId,
    })
    if (!opened.ok) {
      return c.json({ error: "app_unavailable" }, opened.reason === "not_found" ? 404 : 502)
    }
    return c.json({ html: opened.html, result: opened.result })
  })

  app.post(`${path}/apps/:appId/call`, describeRoute({
    "x-mcp": false,
    tags: ["Agents"], operationId: "callPersonalAgentStandingChatApp",
    summary: "Call a tool exposed by an interactive OpenWork artifact from an agent chat",
    description: "Executes one tool exposed by an OpenWork artifact as the signed-in member.",
    responses: {
      200: jsonResponse("Artifact tool result.", personalAgentCallAppResponseSchema),
      400: jsonResponse("Invalid request.", invalidRequestSchema),
      404: jsonResponse("Not found.", notFoundSchema),
      502: jsonResponse("Artifact unavailable.", notFoundSchema),
    },
  }), orgMemberRoute(), gate, paramValidator(appParams), jsonValidator(personalAgentCallAppSchema), async (c) => {
    c.header("Cache-Control", "no-store")
    const actor = { ...personalAgentCaller(c), userId: c.get("organizationContext").currentMember.userId }
    const { id, appId } = c.req.valid("param")
    const agent = await personalAgentAccess(actor, id, true)
    if (!agent || agent.state !== "active") return c.json(notFound, 404)
    const body = c.req.valid("json")
    const called = await callMcpAppInProcess({
      app,
      env: c.env,
      request: c.req.raw,
      userId: actor.userId,
      organizationId: actor.organizationId,
      authTimeMs: c.get("session")?.createdAt?.getTime() ?? null,
      appId,
      name: body.name,
      arguments: body.arguments,
    })
    if (!called.ok) {
      return c.json({ error: "app_unavailable" }, called.reason === "not_found" ? 404 : 502)
    }
    return c.json({ result: called.result })
  })

  app.post(`${path}/desktop/viewer`, describeRoute({
    "x-mcp": false,
    tags: ["Agents"], operationId: "openPersonalAgentStandingChatDesktopViewer",
    summary: "Open the live cloud browser or computer viewer for an agent chat",
    description: "Returns a signed live viewer URL (WebSocket screencast / noVNC) or paused state for the agent's cloud computer.",
    responses: {
      200: jsonResponse("Viewer connection details or paused state.", personalAgentDesktopViewerResponseSchema),
      400: jsonResponse("Invalid request.", invalidRequestSchema),
      403: jsonResponse("Computer access is off for this agent.", invalidRequestSchema),
      404: jsonResponse("Not found.", notFoundSchema),
      409: jsonResponse("Desktop unavailable.", notFoundSchema),
    },
  }), orgMemberRoute(), gate, paramValidator(params), jsonValidator(personalAgentDesktopViewerRequestSchema), async (c) => {
    c.header("Cache-Control", "no-store")
    const actor = { ...personalAgentCaller(c), userId: c.get("organizationContext").currentMember.userId }
    const agent = await personalAgentAccess(actor, c.req.valid("param").id, true)
    if (!agent || agent.state !== "active") return c.json(notFound, 404)
    const body = c.req.valid("json")
    const result = await openStandingChatDesktopViewer(actor, agent, { ...body, origin: desktopViewerOrigin({ header: c.req.header("origin") ?? null, declared: body.origin, fallback: resolvePublicOrigin(c.req.raw, env.apiPublicUrl) }) })
    return result.ok ? c.json(result.data) : c.json({ error: result.error }, result.status)
  })

  app.post(`${path}/desktop/action`, describeRoute({
    "x-mcp": false,
    tags: ["Agents"], operationId: "runPersonalAgentStandingChatDesktopAction",
    summary: "Control the cloud computer for an agent chat",
    description: "Resumes, pauses, hands back control, or rebuilds the agent's cloud computer.",
    responses: {
      200: jsonResponse("Desktop action completed.", personalAgentDesktopActionResponseSchema),
      400: jsonResponse("Invalid request.", invalidRequestSchema),
      403: jsonResponse("Computer access is off for this agent.", invalidRequestSchema),
      404: jsonResponse("Not found.", notFoundSchema),
      409: jsonResponse("Desktop unavailable.", notFoundSchema),
    },
  }), orgMemberRoute(), gate, paramValidator(params), jsonValidator(personalAgentDesktopActionRequestSchema), async (c) => {
    c.header("Cache-Control", "no-store")
    const actor = { ...personalAgentCaller(c), userId: c.get("organizationContext").currentMember.userId }
    const agent = await personalAgentAccess(actor, c.req.valid("param").id, true)
    if (!agent || agent.state !== "active") return c.json(notFound, 404)
    const result = await runStandingChatDesktopAction(actor, agent, c.req.valid("json").action)
    return result.ok ? c.json({ ok: true as const }) : c.json({ error: result.error }, result.status)
  })

  app.post(`${path}/stop`, describeRoute({
    "x-mcp": false,
    tags: ["Agents"], operationId: "stopPersonalAgentStandingChatTurn",
    summary: "Stop the active turn in your private chat with an agent",
    description: "Aborts any running turn in the signed-in member's standing chat with the agent.",
    responses: {
      200: jsonResponse("Turn stopped.", personalAgentDesktopActionResponseSchema),
      404: jsonResponse("Not found.", notFoundSchema),
    },
  }), orgMemberRoute(), gate, paramValidator(params), async (c) => {
    c.header("Cache-Control", "no-store")
    const actor = { ...personalAgentCaller(c), userId: c.get("organizationContext").currentMember.userId }
    const agent = await personalAgentAccess(actor, c.req.valid("param").id, true)
    if (!agent || agent.state !== "active") return c.json(notFound, 404)
    await stopStandingChatTurn(actor, agent)
    return c.json({ ok: true as const })
  })
}
