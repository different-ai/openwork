import { createHash } from "node:crypto"
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js"
import { mcpAppCspSchema, mcpAppIdSchema, mcpAppRevisionIdSchema } from "@openwork/types/mcp-app"
import type { Hono, MiddlewareHandler } from "hono"
import { describeRoute } from "hono-openapi"
import { z } from "zod"
import { requireFeature } from "../../features.js"
import { withInProcessAppClient } from "../../mcp/app-server.js"
import { toolVisibleToApp } from "../../mcp/external-connection-proxy.js"
import { jsonValidator, orgMemberRoute, paramValidator } from "../../middleware/index.js"
import { jsonResponse } from "../../openapi.js"
import { getOpenWorkWebRuntimeAccess, openWorkWebAccessRequiredPayload } from "../../openwork-web-runtime-access.js"
import { connectMcpAppHostServerName } from "./mcp-connections.js"
import type { OrgRouteVariables } from "./shared.js"

const path = "/v1/cloud/artifacts/:appId/:revisionId"
const params = z.object({ appId: mcpAppIdSchema, revisionId: mcpAppRevisionIdSchema })
const call = z.strictObject({
  name: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
  arguments: z.record(z.string(), z.unknown()).optional(),
  approved: z.boolean().optional(),
  checkOnly: z.boolean().optional(),
})
const document = z.object({ html: z.string(), csp: mcpAppCspSchema, serverName: z.string() })
const error = z.object({ error: z.string(), message: z.string().optional() })
const failures = {
  400: jsonResponse("Invalid request.", error),
  401: jsonResponse("Sign in required.", error),
  403: jsonResponse("Web access required.", error),
  404: jsonResponse("Artifact unavailable.", error),
  422: jsonResponse("Artifact changed or action not allowed.", error),
}
const unavailable = { error: "app_unavailable", message: "This artifact is no longer available." }
const changed = { error: "stale_launch_context", message: "This artifact changed. Reopen it to load the latest version." }

export function registerCloudArtifactRoutes<T extends { Variables: OrgRouteVariables }>(app: Hono<T>) {
  const access: MiddlewareHandler<T> = async (c, next) => {
    c.header("Cache-Control", "no-store")
    const context = c.get("organizationContext")
    if (!context || !c.get("signInSessionId")) return c.json({ error: "unauthorized" }, 401)
    if (!(await getOpenWorkWebRuntimeAccess(context.organization.id, { userId: context.currentMember.userId })).hasAccess) {
      return c.json(openWorkWebAccessRequiredPayload(), 403)
    }
    await next()
  }
  app.get(path, describeRoute({
    "x-mcp": false, tags: ["Artifacts"], operationId: "resolveCloudArtifact",
    summary: "Load a saved artifact in OpenWork Web",
    description: "Reads the current revision through the member's artifact server without running a tool.",
    responses: { 200: jsonResponse("Sandbox document.", document), ...failures },
  }), orgMemberRoute(), requireFeature("cloudChats"), access, paramValidator(params), async c => {
    const { organization, currentMember } = c.get("organizationContext")
    const { appId, revisionId } = c.req.valid("param")
    const opened = await withInProcessAppClient({
      app, env: c.env, request: c.req.raw, userId: currentMember.userId, organizationId: organization.id, appId,
    }, async (client, definition) => {
      if (definition.app.revisionId !== revisionId) return null
      const { contents } = await client.readResource({ uri: definition.app.resourceUri })
      const page = contents[0]
      if (!page || !("text" in page) || page.uri !== definition.app.resourceUri) return null
      const ui = z.object({ csp: mcpAppCspSchema }).parse(page._meta?.ui)
      return document.parse({ html: page.text, csp: ui.csp, serverName: connectMcpAppHostServerName(appId) })
    })
    if (!opened.ok) return c.json(unavailable, 404)
    return opened.value ? c.json(opened.value) : c.json(changed, 422)
  })
  app.post(`${path}/call`, describeRoute({
    "x-mcp": false, tags: ["Artifacts"], operationId: "callCloudArtifact",
    summary: "Call a saved artifact's tool in OpenWork Web",
    description: "Checks membership, revision and tool access on each call. A check-only request never invokes a tool.",
    responses: { 200: jsonResponse("Tool result.", z.record(z.string(), z.unknown())), ...failures },
  }), orgMemberRoute(), requireFeature("cloudChats"), access, paramValidator(params), jsonValidator(call), async c => {
    const { organization, currentMember } = c.get("organizationContext")
    const { appId, revisionId } = c.req.valid("param")
    const body = c.req.valid("json")
    const called = await withInProcessAppClient({
      app, env: c.env, request: c.req.raw, userId: currentMember.userId, organizationId: organization.id, appId,
    }, async (client, definition) => {
      if (definition.app.revisionId !== revisionId) return c.json(changed, 422)
      const tool = (await client.listTools()).tools.find(tool => tool.name === body.name)
      if (!tool || !toolVisibleToApp(tool)) return c.json({ error: "tool_not_found", message: "This tool is not available in this artifact." }, 422)
      const readOnly = tool.annotations?.readOnlyHint === true && tool.annotations.destructiveHint !== true
      if ((!readOnly && !body.approved) || (body.checkOnly && (!readOnly || body.approved))) {
        return c.json({ error: "tool_requires_approval", message: "Use the button in the artifact to run this action." }, 422)
      }
      const identity = createHash("sha256").update(JSON.stringify([organization.id, currentMember.id, appId, revisionId])).digest("hex")
      const meta = { "openwork/readOnly": readOnly, "openwork/providerIdentity": identity }
      if (body.checkOnly) return c.json({ content: [], _meta: meta })
      c.req.raw.signal.throwIfAborted()
      const result = CallToolResultSchema.parse(await client.callTool({ name: body.name, arguments: body.arguments ?? {} }))
      const response = { content: result.content, structuredContent: result.structuredContent, isError: result.isError, _meta: { ...result._meta, ...meta } }
      if (Buffer.byteLength(JSON.stringify(response)) > 1024 * 1024) {
        return c.json({ error: "result_too_large", message: "This result is too large to display." }, 422)
      }
      return c.json(response)
    })
    return called.ok ? called.value : c.json(unavailable, 404)
  })
}
