import { isDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import type { Hono } from "hono"
import { bodyLimit } from "hono/body-limit"
import { describeRoute } from "hono-openapi"
import { z } from "zod"
import { addAuditRequestResource, attributeAuditRequest, auditServiceAttribution } from "../audit/request-capture.js"
import { organizationFeatureEnabled, requireFeature } from "../features.js"
import { jsonValidator, orgMemberRoute, paramValidator, signedWebhookRoute } from "../middleware/index.js"
import { denTypeIdSchema, jsonResponse, notFoundSchema, unauthorizedSchema } from "../openapi.js"
import type { OrgRouteVariables } from "../routes/org/shared.js"
import { checkRateLimit } from "../utils/rate-limit.js"
import {
  LISTENER_MAX_BODY_BYTES,
  LISTENER_MAX_EVENT_CHARS,
  LISTENER_MAX_EVENTS_PER_MINUTE,
  listenerEventMatches,
  listenerEventNameSchema,
  listenerFilterMatches,
  listenerNameSchema,
  listenerProviderSchema,
  readListenerEvent,
  sourceEventNameSchema,
  verifyListenerSignature,
  webhookProviderSchema,
} from "./protocol.js"
import { receiveMcpEvent } from "../mcp-events/receiver.js"
import { acceptDelivery, findListener } from "./repository.js"
import { createListener, listenerDeliveries, listenerSourceEvents, listenerSources, listListenerViews, removeListener, setSecret, testListener } from "./service.js"
import { findReceiver, receiveControl, receiveEvent, receiverOpen } from "./watches.js"

const base = "/v1/listeners"
const OFF = "Listeners are not turned on for this organization."

const errorSchema = z.object({ error: z.string(), message: z.string() })
const idParamsSchema = z.object({ id: z.string().min(1).max(160) })
const listenerSchema = z.object({
  id: z.string(),
  name: z.string(),
  provider: listenerProviderSchema,
  event: z.string(),
  filter: z.string().nullable(),
  target: z.object({ automationId: z.string(), name: z.string().nullable(), agentId: z.string().nullable(), available: z.boolean() }),
  url: z.string().nullable(),
  source: z.object({
    connectionId: z.string(), connectionName: z.string(), arguments: z.record(z.string(), z.unknown()),
    status: z.enum(["watching", "attention"]), attention: z.string().nullable(), missedEvents: z.boolean(),
  }).nullable(),
  hasSecret: z.boolean(),
  lastEventAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
}).meta({ ref: "Listener" })
const deliverySchema = z.object({
  id: z.string(),
  event: z.string(),
  status: z.string(),
  attempts: z.number(),
  runId: z.string().nullable(),
  error: z.string().nullable(),
  receivedAt: z.iso.datetime(),
}).meta({ ref: "ListenerDelivery" })
const newListenerFields = {
  name: listenerNameSchema,
  filter: z.string().min(1).max(1024).optional(),
  target: z.union([
    z.strictObject({ automationId: denTypeIdSchema("automation") }),
    z.strictObject({ agentId: denTypeIdSchema("personalAgent") }),
  ]),
}
const createBodySchema = z.discriminatedUnion("provider", [
  z.strictObject({ ...newListenerFields, provider: webhookProviderSchema, event: listenerEventNameSchema }),
  z.strictObject({
    ...newListenerFields, provider: z.literal("mcp"), event: sourceEventNameSchema,
    connectionId: denTypeIdSchema("externalMcpConnection"), arguments: z.record(z.string(), z.unknown()).optional(),
  }),
]).meta({ ref: "ListenerCreateRequest" })
const secretBodySchema = z.strictObject({ secret: z.string().min(1).max(512).optional() }).meta({ ref: "ListenerSecretRequest" })
const testBodySchema = z.strictObject({ event: sourceEventNameSchema.optional(), data: z.unknown().optional() }).meta({ ref: "ListenerTestRequest" })

const errors = {
  401: jsonResponse("Sign in required.", unauthorizedSchema),
  404: jsonResponse("Listeners are off, or there is no such listener among the caller's own.", notFoundSchema),
}

function scopeOf(context: NonNullable<OrgRouteVariables["organizationContext"]>) {
  return { organizationId: context.organization.id, ownerMemberId: context.currentMember.id, userId: context.currentMember.userId }
}

async function readCapped(request: Request): Promise<Uint8Array | "too_large" | null> {
  const reader = request.body?.getReader()
  if (!reader) return null
  const chunks: Uint8Array[] = []
  let length = 0
  for (;;) {
    const chunk = await reader.read()
    if (chunk.done) break
    length += chunk.value.byteLength
    if (length > LISTENER_MAX_BODY_BYTES) { await reader.cancel(); return "too_large" }
    chunks.push(chunk.value)
  }
  return new Uint8Array(Buffer.concat(chunks, length))
}

export function registerListenerRoutes<T extends { Variables: OrgRouteVariables }>(app: Hono<T>) {
  app.post(`${base}/webhooks/:listenerId`, describeRoute({
    "x-mcp": false,
    tags: ["Webhooks"], summary: "Receive a signed event for a listener", security: [],
    description: "The address a listener gives to Stripe, GitHub or another service. The signature over the raw body is checked with the listener's own secret before anything is read. A matching event is stored once and runs the listener's Automation as its owner; a repeat of the same event, or an event the listener does not ask for, is acknowledged and ignored.",
    responses: {
      202: { description: "Accepted, including a repeated event and an event the listener does not ask for." },
      400: { description: "The body is not a JSON event this kind of listener understands." },
      401: { description: "Missing or wrong signature, or a timestamp outside five minutes." },
      404: { description: "Unknown listener, or listeners are off for its organization." },
      409: { description: "The listener has no signing secret yet." },
      413: { description: "Body over 256 KiB, or event over 80,000 characters." },
      429: { description: "Too many events for this listener. Retry later." },
      503: { description: "Not stored. Retry later." },
    },
  }), signedWebhookRoute, async (c) => {
    const reply = (status: number, headers?: Record<string, string>) => new Response(null, { status, headers })
    try {
      const id = c.req.param("listenerId")
      const listener = isDenTypeId("listener", id) ? await findListener(normalizeDenTypeId("listener", id)) : null
      if (!listener?.userId || !await organizationFeatureEnabled(listener.organization_id, "eventListeners", { userId: listener.userId })) return reply(404)
      if (!listener.secret) return reply(409)
      const bytes = await readCapped(c.req.raw)
      if (bytes === null) return reply(400)
      if (bytes === "too_large") return reply(413)
      const provider = webhookProviderSchema.safeParse(listener.provider)
      if (!provider.success || !verifyListenerSignature(provider.data, listener.secret, c.req.raw.headers, bytes)) return reply(401)
      const limited = await checkRateLimit(`listener:${listener.id}`, LISTENER_MAX_EVENTS_PER_MINUTE, 60_000, Date.now())
      if (limited !== null) return reply(429, { "Retry-After": String(limited) })
      let text: string
      let body: unknown
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
        body = JSON.parse(text)
      } catch { return reply(400) }
      const event = readListenerEvent(provider.data, c.req.raw.headers, body)
      if (!event) return reply(400)
      const audited = await attributeAuditRequest(c, {
        organizationId: listener.organization_id,
        ...auditServiceAttribution("listener", listener.id, { memberId: listener.owner_member_id }),
      })
      if (!audited.ok) return reply(503)
      if (!listenerEventMatches(listener.event_name, event.name) || !listenerFilterMatches(listener.filter, body)) return reply(202)
      if (text.length > LISTENER_MAX_EVENT_CHARS) return reply(413)
      const accepted = await acceptDelivery(listener, event, text)
      if (accepted === "busy") return reply(429, { "Retry-After": "60" })
      if (accepted === "gone") return reply(404)
      return reply(202)
    } catch {
      return reply(503)
    }
  })

  app.get(base, describeRoute({
    "x-mcp": false,
    tags: ["Listeners"], operationId: "listListeners",
    summary: "List your listeners",
    description: "The caller's own listeners in this organization: what each waits for, which Automation it runs and the address to give the sending service. Signing secrets are never returned here.",
    responses: { 200: jsonResponse("Listeners returned.", z.object({ listeners: z.array(listenerSchema) }).meta({ ref: "ListenerListResponse" })), ...errors },
  }), orgMemberRoute(), requireFeature("eventListeners", OFF), async (c) => {
    c.header("Cache-Control", "no-store")
    const context = c.get("organizationContext")
    if (!context) return c.json({ error: "organization_not_found" }, 404)
    return c.json({ listeners: await listListenerViews(scopeOf(context)) })
  })

  app.post(`${base}/mcp/:receiverId`, describeRoute({
    "x-mcp": false,
    tags: ["Webhooks"], summary: "Receive a signed event from a connected app for a listener", security: [],
    description: "The address OpenWork gives a connected MCP server when a listener waits for one of its events. Standard Webhooks signatures over the raw body are checked with the listener's own secret. A matching event is stored once and runs the listener's Automation as its owner. This endpoint is not an MCP tool.",
    responses: {
      200: jsonResponse("Signed verification challenge.", z.object({ challenge: z.string() })),
      202: { description: "Accepted, including a repeated event and an event the listener's filter drops." },
      400: { description: "Invalid event or subscription identity." }, 401: { description: "Invalid signature or timestamp." },
      404: { description: "Unknown listener." }, 410: { description: "Listeners are off, or the owner can no longer use the connected app." },
      413: { description: "Body exceeds 256 KiB." }, 503: { description: "Not stored. Retry later." },
    },
  }), signedWebhookRoute, (c) => {
    const audited = async (listener: { id: string; organization_id: string; owner_member_id: string }) => {
      const result = await attributeAuditRequest(c, { organizationId: listener.organization_id, ...auditServiceAttribution("listener", listener.id, { memberId: listener.owner_member_id }) })
      if (!result.ok) throw new Error("Audit unavailable")
    }
    return receiveMcpEvent(c.req.raw, c.req.param("receiverId"), {
      find: findReceiver,
      enabled: receiverOpen,
      fits: () => true,
      accept: async (receiver, event) => { await audited(receiver.listener); await receiveEvent(receiver, event) },
      acceptControl: async (receiver, control) => { await audited(receiver.listener); await receiveControl(receiver, control) },
    })
  })

  app.get(`${base}/sources`, describeRoute({
    "x-mcp": false,
    tags: ["Listeners"], operationId: "listListenerSources",
    summary: "List the connected apps a listener can use",
    description: "The connected MCP servers the caller can use right now. Ask for one connection's events to see whether it offers any.",
    responses: { 200: jsonResponse("Connections returned.", z.object({ connections: z.array(z.object({ id: z.string(), name: z.string() })) }).meta({ ref: "ListenerSourceListResponse" })), ...errors, 409: jsonResponse("The caller's connections could not be read.", errorSchema) },
  }), orgMemberRoute(), requireFeature("eventListeners", OFF), async (c) => {
    c.header("Cache-Control", "no-store")
    const context = c.get("organizationContext")
    if (!context) return c.json({ error: "organization_not_found" }, 404)
    const sources = await listenerSources(scopeOf(context))
    if (!sources.ok) return c.json({ error: sources.error, message: sources.message }, 409)
    return c.json({ connections: sources.connections })
  })

  app.get(`${base}/sources/:id/events`, describeRoute({
    "x-mcp": false,
    tags: ["Listeners"], operationId: "listListenerSourceEvents",
    summary: "List the events a connected app offers",
    description: "Asks one connected MCP server the caller can use which events it offers, with the arguments each takes.",
    responses: {
      200: jsonResponse("Events returned.", z.object({ events: z.array(z.object({ name: z.string(), description: z.string().nullable(), inputSchema: z.record(z.string(), z.unknown()) })) }).meta({ ref: "ListenerSourceEventListResponse" })),
      ...errors,
      409: jsonResponse("The connected app is not available to the caller, or it did not list events.", errorSchema),
    },
  }), orgMemberRoute(), requireFeature("eventListeners", OFF), paramValidator(idParamsSchema), async (c) => {
    c.header("Cache-Control", "no-store")
    const context = c.get("organizationContext")
    if (!context) return c.json({ error: "organization_not_found" }, 404)
    const events = await listenerSourceEvents(scopeOf(context), c.req.valid("param").id)
    if (!events.ok) return c.json({ error: events.error, message: events.message }, 409)
    return c.json({ events: events.events })
  })

  app.post(base, describeRoute({
    "x-mcp": false,
    tags: ["Listeners"], operationId: "createListener",
    summary: "Create a listener",
    description: "Creates a named listener that runs one of the caller's own Cloud Automations, or an agent's only routine, once for each matching event. An event comes signed to the listener's own address, or with provider `mcp` from an app the caller has connected: name the connection and one of the events it offers. The Automation must run in OpenWork Cloud and give an agent instructions. For GitHub and custom senders the signing secret is generated and returned once in this response; for Stripe, set the secret Stripe shows with the secret endpoint before events are accepted.",
    responses: {
      201: jsonResponse("Listener created.", z.object({ listener: listenerSchema, secret: z.string().nullable() }).meta({ ref: "ListenerCreateResponse" })),
      400: jsonResponse("The filter or event arguments could not be read, or the connected app does not offer the event.", errorSchema),
      ...errors,
      409: jsonResponse("The name is taken, the caller has too many listeners, the Automation cannot be run by a listener, or the connected app is not available or refused.", errorSchema),
      429: jsonResponse("Too many new listeners at once.", errorSchema),
      503: jsonResponse("This server has no public HTTPS address.", errorSchema),
    },
  }), orgMemberRoute(), requireFeature("eventListeners", OFF), jsonValidator(createBodySchema), async (c) => {
    c.header("Cache-Control", "no-store")
    const context = c.get("organizationContext")
    if (!context) return c.json({ error: "organization_not_found" }, 404)
    const created = await createListener(scopeOf(context), c.req.valid("json"))
    if (!created.ok) return c.json({ error: created.error, message: created.message }, created.status)
    addAuditRequestResource(c, { type: "listener", id: created.listener.id })
    addAuditRequestResource(c, { type: "automation", id: created.listener.target.automationId })
    return c.json({ listener: created.listener, secret: created.secret }, 201)
  })

  app.delete(`${base}/:id`, describeRoute({
    "x-mcp": false,
    tags: ["Listeners"], operationId: "deleteListener",
    summary: "Remove a listener",
    description: "Removes one of the caller's own listeners and its stored events. Its address stops accepting events at once. Runs that already started are not cancelled.",
    responses: { 200: jsonResponse("Listener removed.", z.object({ result: z.literal("removed") }).meta({ ref: "ListenerRemoveResponse" })), ...errors },
  }), orgMemberRoute(), requireFeature("eventListeners", OFF), paramValidator(idParamsSchema), async (c) => {
    c.header("Cache-Control", "no-store")
    const context = c.get("organizationContext")
    if (!context) return c.json({ error: "organization_not_found" }, 404)
    const id = c.req.valid("param").id
    const removed = await removeListener(scopeOf(context), id)
    if (!removed.ok) return c.json({ error: removed.error, message: removed.message }, removed.status)
    addAuditRequestResource(c, { type: "listener", id })
    return c.json({ result: "removed" as const })
  })

  app.post(`${base}/:id/secret`, describeRoute({
    "x-mcp": false,
    tags: ["Listeners"], operationId: "setListenerSecret",
    summary: "Set or replace a listener's signing secret",
    description: "For a Stripe listener, stores the signing secret Stripe shows for the endpoint. For GitHub and custom listeners, send no secret: a new one is generated, returned once, and the old one stops working at once.",
    responses: {
      200: jsonResponse("Secret stored. A generated secret is returned once.", z.object({ secret: z.string().nullable() }).meta({ ref: "ListenerSecretResponse" })),
      400: jsonResponse("The secret is missing, malformed, or not accepted for this kind of listener.", errorSchema),
      ...errors,
    },
  }), orgMemberRoute(), requireFeature("eventListeners", OFF), paramValidator(idParamsSchema), jsonValidator(secretBodySchema), async (c) => {
    c.header("Cache-Control", "no-store")
    const context = c.get("organizationContext")
    if (!context) return c.json({ error: "organization_not_found" }, 404)
    const id = c.req.valid("param").id
    const stored = await setSecret(scopeOf(context), id, c.req.valid("json").secret)
    if (!stored.ok) return c.json({ error: stored.error, message: stored.message }, stored.status)
    addAuditRequestResource(c, { type: "listener", id })
    return c.json({ secret: stored.secret })
  })

  app.post(`${base}/:id/test`, describeRoute({
    "x-mcp": false,
    tags: ["Listeners"], operationId: "testListener",
    summary: "Send a test event to a listener",
    description: "Queues one test event for one of the caller's own listeners, as if the service had sent it, so the Automation runs once. The listener's event name and filter apply: a test that does not match is reported and nothing runs.",
    responses: {
      200: jsonResponse("Queued, or not matching the listener.", z.object({ result: z.enum(["queued", "filtered", "event_mismatch"]), event: z.string() }).meta({ ref: "ListenerTestResponse" })),
      400: jsonResponse("The test data is too large.", errorSchema),
      ...errors,
      429: jsonResponse("The listener already has many events waiting.", errorSchema),
    },
  }), orgMemberRoute(), requireFeature("eventListeners", OFF), paramValidator(idParamsSchema),
  bodyLimit({ maxSize: LISTENER_MAX_BODY_BYTES, onError: (c) => c.json({ error: "event_too_large", message: "Test data is too large." }, 400) }),
  jsonValidator(testBodySchema), async (c) => {
    c.header("Cache-Control", "no-store")
    const context = c.get("organizationContext")
    if (!context) return c.json({ error: "organization_not_found" }, 404)
    const id = c.req.valid("param").id
    const tested = await testListener(scopeOf(context), id, c.req.valid("json"))
    if (!tested.ok) return c.json({ error: tested.error, message: tested.message }, tested.status)
    addAuditRequestResource(c, { type: "listener", id })
    return c.json({ result: tested.result, event: tested.event })
  })

  app.get(`${base}/:id/deliveries`, describeRoute({
    "x-mcp": false,
    tags: ["Listeners"], operationId: "listListenerDeliveries",
    summary: "See a listener's recent events",
    description: "The last twenty events one of the caller's own listeners accepted: whether each started a run, which run, and why not when it did not. Event contents are not returned.",
    responses: { 200: jsonResponse("Recent events returned.", z.object({ deliveries: z.array(deliverySchema) }).meta({ ref: "ListenerDeliveryListResponse" })), ...errors },
  }), orgMemberRoute(), requireFeature("eventListeners", OFF), paramValidator(idParamsSchema), async (c) => {
    c.header("Cache-Control", "no-store")
    const context = c.get("organizationContext")
    if (!context) return c.json({ error: "organization_not_found" }, 404)
    const deliveries = await listenerDeliveries(scopeOf(context), c.req.valid("param").id)
    if (!deliveries) return c.json({ error: "listener_not_found", message: "There is no listener with this id among your listeners." }, 404)
    return c.json({ deliveries })
  })
}
