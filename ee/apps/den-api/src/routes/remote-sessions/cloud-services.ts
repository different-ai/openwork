import { COMPUTER_TOOL_CALL_MAX_BYTES } from "@openwork/types/den/computers"
import { extensionSessionChannelGrant } from "@openwork/types/extensions"
import { Hono, type Env, type MiddlewareHandler } from "hono"
import { bodyLimit } from "hono/body-limit"
import { attributeAuditRequest, auditServiceAttribution } from "../../audit/request-capture.js"
import { describeRoute } from "hono-openapi"
import { z } from "zod"
import { ChatComputerFailure, cloudChatComputerCallSchema, dispatchChatComputer, listChatComputers } from "../../computers/cloud-chat-dispatch.js"
import { ManagedSandboxFailure } from "../../computers/managed-sandbox.js"
import { extensionChannelAccess } from "../../modules/extension-channel-access.js"
import { appLogger } from "../../observability/logger.js"
import { authorizeCloudActor, type CloudActor } from "../../remote-sessions/cloud-actor.js"
import { cloudAgentToolCallSchema, cloudAgentToolsUnavailable, denCloudAgentTools } from "../../remote-sessions/cloud-agent-tools.js"
import { cloudChatCatalog } from "../../remote-sessions/cloud-catalog.js"
import { cloudChatContext } from "../../remote-sessions/cloud-context.js"
import { issueCloudChatGatewayToken } from "../../remote-sessions/cloud-gateway-token.js"
import { cloudChatMcp } from "../../remote-sessions/cloud-mcp.js"
import { proxyChatModel } from "../../remote-sessions/cloud-model.js"
import { cloudChatSkills } from "../../remote-sessions/cloud-skills.js"
import { cloudChatSessionIdSchema } from "@openwork/types/den/remote-sessions"
import { signalCloudChatChanged } from "../../remote-sessions/work-signal.js"

type CloudServiceEnv = { Variables: { cloudActor: CloudActor } }

const prefix = "/v1/internal/cloud-chats"
const modelBodyLimit = bodyLimit({
  maxSize: 32 * 1024 * 1024,
  onError: () => json({ error: "invalid_request", message: "The model request is too large." }, 413),
})
const skillBodyLimit = bodyLimit({
  maxSize: 32 * 1024,
  onError: () => json({ error: "invalid_request", message: "The skill request is too large." }, 413),
})

const agentBodyMaxBytes = 256 * 1024
const invalidAgentToolRequest = () => json({ error: "invalid_agent_tool_request" }, 400)
const agentBodyLimit = bodyLimit({ maxSize: agentBodyMaxBytes, onError: invalidAgentToolRequest })

const channelAccessMaxBytes = 1024
const channelAccessBodyLimit = bodyLimit({ maxSize: channelAccessMaxBytes, onError: () => json({ error: "invalid_request" }, 413) })

const computerFailureSchema = z.object({
  status: z.union([z.literal(400), z.literal(403), z.literal(404), z.literal(409), z.literal(503)]),
  code: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
})

function json(payload: unknown, status = 200) {
  return Response.json(payload, { status, headers: { "Cache-Control": "no-store" } })
}

function unavailable() {
  return json({ error: "cloud_chat_unavailable", message: "The Cloud chat service could not be reached." }, 503)
}

function reportFailure(route: "/catalog" | "/computers" | "/context" | "/gateway-token" | "/agent/manifest" | "/agent/call", actor: CloudActor, error: unknown, fallback: string) {
  const code = error instanceof Error && "code" in error ? error.code : undefined
  const errorCode = typeof code === "string" && /^[a-z][a-z0-9_]{0,63}$/i.test(code) ? code : fallback
  appLogger.warn("cloud_chat_service_failed", { route: `${prefix}${route}`, error_code: errorCode, organization_id: actor.organizationId })
  return errorCode
}

function unknownOutcome() {
  return json({ error: "outcome_unknown", message: "This call may have run. Check the selected Computer before trying again." }, 409)
}

function requireCloudActor(method: "GET" | "POST", path: string, needsComputer = false): MiddlewareHandler<CloudServiceEnv> {
  return async (c, next) => {
    const request = c.req.raw
    const url = new URL(request.url)
    if (request.method !== method || url.href !== `${url.origin}${prefix}${path}`) return c.notFound()
    const result = await authorizeCloudActor(request.headers, needsComputer).catch(() => null)
    if ((!result || ("status" in result && result.status === 503)) && path.startsWith("/agent/")) {
      return json(cloudAgentToolsUnavailable.body, cloudAgentToolsUnavailable.status)
    }
    if (!result) return unavailable()
    if (!("actor" in result)) return json(result.payload, result.status)
    const audited = await attributeAuditRequest(c, {
      organizationId: result.actor.organizationId,
      ...auditServiceAttribution("cloud-chats", null, { memberId: result.actor.memberId }),
    })
    if (!audited.ok) return audited.response
    c.set("cloudActor", result.actor)
    await next()
  }
}

const anthropicBetaPattern = /^[a-z0-9][a-z0-9-]*(?:,\s?[a-z0-9][a-z0-9-]*)*$/

async function forward(actor: CloudActor, request: Request, handler: (actor: CloudActor, request: Request) => Promise<Response>,
  { anthropicBeta = false } = {}) {
  try {
    const headers = new Headers()
    for (const name of ["accept", "content-type"]) {
      const value = request.headers.get(name)
      if (value) headers.set(name, value)
    }
    const betasForRequestedFields = anthropicBeta ? request.headers.get("anthropic-beta") : null
    if (betasForRequestedFields && betasForRequestedFields.length <= 1024 && anthropicBetaPattern.test(betasForRequestedFields)) {
      headers.set("anthropic-beta", betasForRequestedFields)
    }
    const response = await handler(actor, new Request(request, { headers }))
    const outgoing = new Headers(response.headers)
    outgoing.set("Cache-Control", "no-store")
    outgoing.delete("Set-Cookie")
    return new Response(response.body, { status: response.status, headers: outgoing })
  } catch {
    return unavailable()
  }
}

export function registerCloudServices<T extends Env>(app: Hono<T>) {
  const internal = new Hono<CloudServiceEnv>()
  const changed = z.strictObject({ sessionId: cloudChatSessionIdSchema })
  internal.post("/changed", describeRoute({ hide: true }), requireCloudActor("POST", "/changed"), bodyLimit({ maxSize: 512 }), async c => {
    const input = changed.safeParse(await c.req.json().catch(() => null))
    if (!input.success) return json({ error: "invalid_request" }, 400)
    signalCloudChatChanged(c.get("cloudActor"), input.data.sessionId)
    return json({ ok: true })
  })
  internal.post("/channel-access", describeRoute({ hide: true }), requireCloudActor("POST", "/channel-access"), channelAccessBodyLimit, async c => {
    let payload: unknown
    try {
      const bytes = await c.req.arrayBuffer()
      if (bytes.byteLength > channelAccessMaxBytes) return json({ error: "invalid_request" }, 413)
      payload = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes))
    } catch {
      return json({ error: "invalid_request" }, 400)
    }
    const grant = extensionSessionChannelGrant.safeParse(payload)
    if (!grant.success) return json({ error: "invalid_request" }, 400)
    try {
      return await extensionChannelAccess(c.get("cloudActor"), grant.data, c.req.raw.signal)
        ? json({ allowed: true })
        : json({ error: "forbidden" }, 403)
    } catch {
      return unavailable()
    }
  })
  internal.get("/computers", describeRoute({ hide: true }), requireCloudActor("GET", "/computers", true), async (c) => {
    const actor = c.get("cloudActor")
    try {
      const directory = await listChatComputers(actor, c.req.header("x-openwork-chat-sandboxes") === "1")
      if (c.req.header("x-openwork-chat-machines") !== "1") {
        directory.computers = directory.computers.filter(item => !item.id.endsWith("_ext"))
      }
      return json(directory)
    } catch (error) {
      reportFailure("/computers", actor, error, "cloud_chat_unavailable")
      return unavailable()
    }
  })
  internal.post("/execute", describeRoute({ hide: true }), requireCloudActor("POST", "/execute", true), bodyLimit({
    maxSize: COMPUTER_TOOL_CALL_MAX_BYTES + 4096,
    onError: () => json({ error: "invalid_request", message: "The Computer call is too large." }, 413),
  }), async (c) => {
    const input = cloudChatComputerCallSchema.safeParse(await c.req.json().catch(() => null))
    if (!input.success) return json({ error: "invalid_request", message: "A valid Computer call is required." }, 400)
    try {
      return json(await dispatchChatComputer(c.get("cloudActor"), input.data, c.req.raw.signal))
    } catch (error) {
      const failure = computerFailureSchema.safeParse(error)
      if (!failure.success || failure.data.code === "computer_outcome_unknown" || failure.data.code === "outcome_unknown") return unknownOutcome()
      const message = error instanceof ChatComputerFailure || error instanceof ManagedSandboxFailure
        ? error.message
        : "The selected Computer could not complete this call."
      return json({ error: failure.data.code, message }, failure.data.status)
    }
  })
  internal.get("/catalog", describeRoute({ hide: true }), requireCloudActor("GET", "/catalog"), async (c) => {
    const actor = c.get("cloudActor")
    try {
      return json(await cloudChatCatalog(actor))
    } catch (error) {
      const code = reportFailure("/catalog", actor, error, "cloud_catalog_unavailable")
      if (code === "no_models_available") {
        return json({ error: code, message: "No models are available to this member for Cloud chats.", retryable: false }, 409)
      }
      if (code === "cloud_model_not_configured") {
        return json({ error: code, message: "Cloud chats have no model configured on this deployment.", retryable: false }, 503)
      }
      return json({ error: "cloud_catalog_unavailable", message: "Couldn’t load the Cloud chat models. Try again.", retryable: true }, 503)
    }
  })
  internal.get("/context", describeRoute({ hide: true }), requireCloudActor("GET", "/context"), async (c) => {
    const actor = c.get("cloudActor")
    try {
      return json(await cloudChatContext(actor, { agentTools: c.req.header("x-openwork-chat-agent-tools") === "1" }))
    } catch (error) {
      reportFailure("/context", actor, error, "cloud_chat_unavailable")
      return unavailable()
    }
  })
  const agentUnavailable = (route: "/agent/manifest" | "/agent/call", actor: CloudActor) => {
    reportFailure(route, actor, undefined, cloudAgentToolsUnavailable.body.error)
    return json(cloudAgentToolsUnavailable.body, cloudAgentToolsUnavailable.status)
  }
  internal.get("/agent/manifest", describeRoute({ hide: true }), requireCloudActor("GET", "/agent/manifest"), async c => {
    const actor = c.get("cloudActor")
    try {
      const tools = await denCloudAgentTools(request => app.fetch(request), c.req.header("x-openwork-chat-drive") === "1")
      return json(await tools.manifest(actor, c.req.raw.signal))
    } catch {
      return agentUnavailable("/agent/manifest", actor)
    }
  })
  internal.post("/agent/call", describeRoute({ hide: true }), requireCloudActor("POST", "/agent/call"), agentBodyLimit, async c => {
    let payload: unknown
    try {
      const bytes = await c.req.arrayBuffer()
      if (bytes.byteLength > agentBodyMaxBytes) return invalidAgentToolRequest()
      payload = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes))
    } catch {
      return invalidAgentToolRequest()
    }
    const input = cloudAgentToolCallSchema.safeParse(payload)
    if (!input.success) return invalidAgentToolRequest()
    const actor = c.get("cloudActor")
    try {
      const tools = await denCloudAgentTools(request => app.fetch(request), c.req.header("x-openwork-chat-drive") === "1")
      const result = await tools.call(actor, input.data, c.req.raw.signal)
      return json(result.body, result.status)
    } catch {
      return agentUnavailable("/agent/call", actor)
    }
  })
  internal.post("/gateway-token", describeRoute({ hide: true }), requireCloudActor("POST", "/gateway-token"), async (c) => {
    const actor = c.get("cloudActor")
    try {
      return json(await issueCloudChatGatewayToken(actor))
    } catch (error) {
      const code = reportFailure("/gateway-token", actor, error, "cloud_gateway_token_unavailable")
      return json({ error: code, message: "The Cloud chat model gateway token could not be issued." }, 503)
    }
  })
  internal.post("/skills", describeRoute({ hide: true }), requireCloudActor("POST", "/skills"), skillBodyLimit,
    (c) => forward(c.get("cloudActor"), c.req.raw, cloudChatSkills))
  internal.post("/chat/completions", describeRoute({ hide: true }), requireCloudActor("POST", "/chat/completions"), modelBodyLimit,
    (c) => forward(c.get("cloudActor"), c.req.raw, proxyChatModel))
  internal.post("/responses", describeRoute({ hide: true }), requireCloudActor("POST", "/responses"), modelBodyLimit,
    (c) => forward(c.get("cloudActor"), c.req.raw, proxyChatModel))
  internal.post("/messages", describeRoute({ hide: true }), requireCloudActor("POST", "/messages"), modelBodyLimit,
    (c) => forward(c.get("cloudActor"), c.req.raw, proxyChatModel, { anthropicBeta: true }))
  internal.post("/generate", describeRoute({ hide: true }), requireCloudActor("POST", "/generate"), modelBodyLimit,
    (c) => forward(c.get("cloudActor"), c.req.raw, proxyChatModel))
  internal.post("/mcp", describeRoute({ hide: true }), requireCloudActor("POST", "/mcp"),
    (c) => forward(c.get("cloudActor"), c.req.raw, cloudChatMcp))
  app.route(prefix, internal)
}
