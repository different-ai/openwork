import { COMPUTER_TOOL_CALL_MAX_BYTES } from "@openwork/types/den/computers"
import { Hono, type Env, type MiddlewareHandler } from "hono"
import { bodyLimit } from "hono/body-limit"
import { attributeAuditRequest, auditServiceAttribution } from "../../audit/request-capture.js"
import { describeRoute } from "hono-openapi"
import { z } from "zod"
import { ChatComputerFailure, cloudChatComputerCallSchema, dispatchChatComputer, listChatComputers } from "../../computers/cloud-chat-dispatch.js"
import { ManagedSandboxFailure } from "../../computers/managed-sandbox.js"
import { authorizeCloudActor, type CloudActor } from "../../remote-sessions/cloud-actor.js"
import { cloudChatCatalog } from "../../remote-sessions/cloud-catalog.js"
import { cloudChatContext } from "../../remote-sessions/cloud-context.js"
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

function unknownOutcome() {
  return json({ error: "outcome_unknown", message: "This call may have run. Check the selected Computer before trying again." }, 409)
}

function requireCloudActor(method: "GET" | "POST", path: string, needsComputer = false): MiddlewareHandler<CloudServiceEnv> {
  return async (c, next) => {
    const request = c.req.raw
    const url = new URL(request.url)
    if (request.method !== method || url.href !== `${url.origin}${prefix}${path}`) return c.notFound()
    const result = await authorizeCloudActor(request.headers, needsComputer).catch(() => null)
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

async function forward(actor: CloudActor, request: Request, handler: (actor: CloudActor, request: Request) => Promise<Response>) {
  try {
    const headers = new Headers()
    for (const name of ["accept", "content-type"]) {
      const value = request.headers.get(name)
      if (value) headers.set(name, value)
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
  internal.get("/computers", describeRoute({ hide: true }), requireCloudActor("GET", "/computers", true), async (c) => {
    try {
      return json(await listChatComputers(c.get("cloudActor"), c.req.header("x-openwork-chat-sandboxes") === "1"))
    } catch {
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
    try {
      return json(await cloudChatCatalog(c.get("cloudActor")))
    } catch {
      return unavailable()
    }
  })
  internal.get("/context", describeRoute({ hide: true }), requireCloudActor("GET", "/context"), async (c) => {
    try {
      return json(await cloudChatContext(c.get("cloudActor")))
    } catch {
      return unavailable()
    }
  })
  internal.post("/skills", describeRoute({ hide: true }), requireCloudActor("POST", "/skills"), skillBodyLimit,
    (c) => forward(c.get("cloudActor"), c.req.raw, cloudChatSkills))
  internal.post("/chat/completions", describeRoute({ hide: true }), requireCloudActor("POST", "/chat/completions"), modelBodyLimit,
    (c) => forward(c.get("cloudActor"), c.req.raw, proxyChatModel))
  internal.post("/responses", describeRoute({ hide: true }), requireCloudActor("POST", "/responses"), modelBodyLimit,
    (c) => forward(c.get("cloudActor"), c.req.raw, proxyChatModel))
  internal.post("/messages", describeRoute({ hide: true }), requireCloudActor("POST", "/messages"), modelBodyLimit,
    (c) => forward(c.get("cloudActor"), c.req.raw, proxyChatModel))
  internal.post("/generate", describeRoute({ hide: true }), requireCloudActor("POST", "/generate"), modelBodyLimit,
    (c) => forward(c.get("cloudActor"), c.req.raw, proxyChatModel))
  internal.post("/mcp", describeRoute({ hide: true }), requireCloudActor("POST", "/mcp"),
    (c) => forward(c.get("cloudActor"), c.req.raw, cloudChatMcp))
  app.route(prefix, internal)
}
