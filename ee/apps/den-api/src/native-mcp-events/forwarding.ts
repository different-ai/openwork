import { createHash, randomBytes } from "node:crypto"
import { and, asc, eq, inArray, isNotNull, lte } from "@openwork-ee/den-db/drizzle"
import { McpNativeSubscriptionTable as Subscription, McpNativeDeliveryTable as Delivery } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { z } from "zod"
import { db } from "../db.js"
import { organizationFeatureEnabled } from "../features.js"
import { requestExternalMcpEvents } from "../capability-sources/enterprise-mcp-client-adapter.js"
import { createExternalMcpLifecycleDeadline } from "../capability-sources/external-mcp-client.js"
import { listUsableExternalMcpConnections, readyExternalMcpConnectionsForMember, type ExternalMcpConnectionRow } from "../capability-sources/external-mcp-connections.js"
import { buildExternalCapabilityName, externalMcpConnectionHold, mcpMemberForToken, parseExternalCapabilityName, resolveMcpMemberIdentity } from "../mcp/external-capabilities.js"
import { validateExternalMcpToolArguments } from "../mcp/external-mcp-tool-arguments.js"
import { canonicalArguments, eventListSchema, eventSchema, subscribedSchema, type McpEvent, type McpEventControl } from "../mcp-events/protocol.js"
import { publicOrigin } from "../mcp-events/subscriptions.js"
import { checkRateLimit } from "../utils/rate-limit.js"
import type { pollSchema } from "./poll.js"
import { denied, NativeEventError } from "./protocol.js"
import { createNativeSubscription, stopNativeSubscription, subscriptionIdentity, terminateNativeSubscription, type NativeSubscription, type subscribeSchema, type unsubscribeSchema } from "./service.js"
import { nativeAccess, type NativeActor } from "./sources.js"

export type ForwardActor = NativeActor & { scopes: readonly string[] }
type Descriptor = z.infer<typeof eventListSchema>["events"][number]

const FORWARDED_DELIVERY = ["webhook", "poll"]
const CATALOG_PAGES = 10
const CATALOG_CONCURRENCY = 8
const UPSTREAM_TIMEOUT_MS = 8_000
const RENEW_BEFORE_MS = 120_000
const MAX_EVENTS = 100
const unknownEvent = () => new NativeEventError(-32023, "Unknown event", { kind: "event" })
const pollResultSchema = z.object({
  events: z.array(eventSchema).max(1000),
  cursor: z.string().max(8192).nullable(),
  truncated: z.boolean().default(false),
  hasMore: z.boolean().default(false),
  nextPollMs: z.number().int().nonnegative().optional(),
})

export const isForwardedEventName = (name: string) => parseExternalCapabilityName(name) !== null

function parseForwardedName(name: string) {
  const parsed = parseExternalCapabilityName(name)
  if (!parsed || !parsed.toolName) throw unknownEvent()
  return { connectionId: parsed.connectionId, upstreamName: parsed.toolName }
}

function origin() {
  try { return publicOrigin() } catch { throw new NativeEventError(-32603, "Event forwarding needs Den's public HTTPS API URL") }
}
const callbackUrl = (upstreamId: string) => `${origin()}/v1/mcp-events/forwarded/${upstreamId}`
const deliveryId = (subscriptionId: string, key: string) => createHash("sha256").update(JSON.stringify([subscriptionId, key])).digest("hex")

function upstreamError(error: unknown): NativeEventError | null {
  for (let cause = error, depth = 0; cause instanceof Error && depth < 8; cause = cause.cause, depth++) {
    if (cause instanceof NativeEventError) return cause
    const code = "code" in cause ? cause.code : undefined
    if (typeof code === "number" && Number.isInteger(code) && (code === -32602 || (code <= -32000 && code >= -32099))) return new NativeEventError(code, cause.message.slice(0, 300))
  }
  return null
}

async function usableConnections(actor: NativeActor, scopes: readonly string[]) {
  await nativeAccess(actor)
  const identity = await resolveMcpMemberIdentity({ userId: actor.userId, organizationId: actor.organizationId })
  if (!identity || identity.orgMembershipId !== normalizeDenTypeId("member", actor.memberId)) throw denied()
  const member = mcpMemberForToken(identity, new Set(scopes))
  const usable = await listUsableExternalMcpConnections({ organizationId: normalizeDenTypeId("organization", actor.organizationId), ...member })
  const ready = await readyExternalMcpConnectionsForMember(usable.filter(connection => connection.kind === "external_mcp"), identity.orgMembershipId)
  return { memberId: identity.orgMembershipId, connections: ready.filter(connection => !externalMcpConnectionHold(connection, member)) }
}

async function connectionFor(actor: NativeActor, scopes: readonly string[], connectionId: string) {
  const { memberId, connections } = await usableConnections(actor, scopes)
  const connection = connections.find(entry => entry.id === connectionId)
  if (!connection) throw denied()
  return { memberId, connection }
}

function upstream(connection: ExternalMcpConnectionRow, memberId: string, method: "events/list" | "events/subscribe" | "events/unsubscribe" | "events/poll", params: Record<string, unknown>) {
  return requestExternalMcpEvents({
    connection, member: { orgMembershipId: normalizeDenTypeId("member", memberId) }, method, params,
    redirectUri: `${origin()}/v1/mcp-connections/${connection.id}/connect/callback`,
    lifecycleDeadline: createExternalMcpLifecycleDeadline(UPSTREAM_TIMEOUT_MS),
  })
}

async function upstreamCatalog(connection: ExternalMcpConnectionRow, memberId: string) {
  const events: Descriptor[] = []
  let cursor: string | undefined
  for (let page = 0; page < CATALOG_PAGES; page++) {
    const result = eventListSchema.parse(await upstream(connection, memberId, "events/list", cursor ? { cursor } : {}))
    events.push(...result.events)
    if (!result.nextCursor || result.nextCursor === cursor) break
    cursor = result.nextCursor
  }
  return events
}

function forwardedDescriptor(connectionId: string, event: Descriptor) {
  const name = buildExternalCapabilityName(connectionId, event.name)
  const delivery = event.delivery.filter(mode => FORWARDED_DELIVERY.includes(mode))
  if (!delivery.length || name.length > 256) return null
  return { name, ...(event.description === undefined ? {} : { description: event.description }), delivery, inputSchema: event.inputSchema, ...(event.payloadSchema ? { payloadSchema: event.payloadSchema } : {}) }
}

export async function listForwardedEvents(actor: NativeActor, scopes: readonly string[]) {
  const { memberId, connections } = await usableConnections(actor, scopes)
  const listed: NonNullable<ReturnType<typeof forwardedDescriptor>>[] = []
  for (let start = 0; start < connections.length; start += CATALOG_CONCURRENCY) {
    const pages = await Promise.allSettled(connections.slice(start, start + CATALOG_CONCURRENCY).map(async connection => ({ connection, events: await upstreamCatalog(connection, memberId) })))
    for (const page of pages) {
      if (page.status !== "fulfilled") continue
      for (const event of page.value.events) {
        const descriptor = forwardedDescriptor(page.value.connection.id, event)
        if (descriptor) listed.push(descriptor)
      }
    }
  }
  return listed
}

export async function pollForwardedEvent(actor: ForwardActor, input: z.infer<typeof pollSchema>) {
  const { connectionId, upstreamName } = parseForwardedName(input.name)
  if (Buffer.byteLength(canonicalArguments(input.arguments)) > 16_384) throw new NativeEventError(-32602, "Event filters are too large")
  if (await checkRateLimit(`forwarded-mcp-event-poll:${actor.organizationId}:${actor.memberId}`, 120, 60_000, Date.now()) !== null) throw new NativeEventError(-32025, "Too many poll requests", { limit: "requests", max: 120 })
  const { memberId, connection } = await connectionFor(actor, actor.scopes, connectionId)
  let result: z.infer<typeof pollResultSchema>
  try {
    result = pollResultSchema.parse(await upstream(connection, memberId, "events/poll", {
      name: upstreamName, arguments: input.arguments, cursor: input.cursor ?? null,
      ...(input.maxAgeMs === undefined ? {} : { maxAgeMs: input.maxAgeMs }), ...(input.maxEvents === undefined ? {} : { maxEvents: input.maxEvents }),
    }))
  } catch (error) {
    throw upstreamError(error) ?? error
  }
  return {
    resultType: "complete" as const,
    events: result.events.filter(event => event.name === upstreamName).map(event => ({ ...event, name: input.name })),
    cursor: result.cursor, truncated: result.truncated, hasMore: result.hasMore,
    ...(result.nextPollMs === undefined ? {} : { nextPollMs: result.nextPollMs }),
  }
}

async function readSubscription(id: string) {
  const [row] = await db.$primary.select().from(Subscription).where(eq(Subscription.id, id)).limit(1)
  return row ?? null
}

async function cancelUpstream(row: NativeSubscription) {
  if (!row.upstreamId) return false
  let cancelled = false
  if (row.connectionId && row.upstreamName) {
    try {
      const { memberId, connection } = await connectionFor(row, row.scopes ?? [], row.connectionId)
      await upstream(connection, memberId, "events/unsubscribe", { name: row.upstreamName, arguments: JSON.parse(row.arguments), delivery: { mode: "webhook", url: callbackUrl(row.upstreamId) } })
      cancelled = true
    } catch {}
  }
  await db.update(Subscription).set({ upstreamId: null, upstreamSecret: null, upstreamRemoteId: null, upstreamExpiresAt: null }).where(and(eq(Subscription.id, row.id), eq(Subscription.upstreamId, row.upstreamId)))
  return cancelled
}

const nextCheck = (expiresAt: Date, upstreamExpiresAt: Date) => new Date(Math.max(Date.now() + 5_000, Math.min(expiresAt.getTime(), upstreamExpiresAt.getTime() - RENEW_BEFORE_MS)))

async function holdUpstream(row: NativeSubscription, connection: ExternalMcpConnectionRow, memberId: string) {
  if (!row.upstreamName) throw unknownEvent()
  const renewing = Boolean(row.upstreamId && row.upstreamSecret && row.upstreamRemoteId)
  const upstreamId = renewing && row.upstreamId ? row.upstreamId : randomBytes(24).toString("hex")
  const secret = renewing && row.upstreamSecret ? row.upstreamSecret : `whsec_${randomBytes(32).toString("base64")}`
  if (!renewing) {
    await db.update(Subscription).set({ upstreamId, upstreamSecret: secret, upstreamRemoteId: null, upstreamExpiresAt: null })
      .where(and(eq(Subscription.id, row.id), inArray(Subscription.status, ["active", "verifying"])))
    if ((await readSubscription(row.id))?.upstreamId !== upstreamId) throw new NativeEventError(-32000, "Subscription cancelled")
  }
  const result = subscribedSchema.parse(await upstream(connection, memberId, "events/subscribe", {
    name: row.upstreamName, arguments: JSON.parse(row.arguments), delivery: { mode: "webhook", url: callbackUrl(upstreamId), secret },
    ...(renewing ? {} : { cursor: null }), ttlMs: Math.max(60_000, row.expiresAt.getTime() - Date.now()),
  }))
  const upstreamExpiresAt = result.refreshBefore ? new Date(Date.parse(result.refreshBefore)) : row.expiresAt
  if (upstreamExpiresAt.getTime() <= Date.now()) throw new Error("Upstream subscription already expired")
  await db.update(Subscription).set({ upstreamRemoteId: result.id, upstreamExpiresAt, availableAt: nextCheck(row.expiresAt, upstreamExpiresAt) })
    .where(and(eq(Subscription.id, row.id), eq(Subscription.upstreamId, upstreamId)))
  const live = await readSubscription(row.id)
  if (!live || live.upstreamId !== upstreamId || !["active", "verifying"].includes(live.status)) {
    if (live) await cancelUpstream(live)
    throw new NativeEventError(-32000, "Subscription cancelled")
  }
}

async function findDescriptor(connection: ExternalMcpConnectionRow, memberId: string, upstreamName: string) {
  let cursor: string | undefined
  for (let page = 0; page < CATALOG_PAGES; page++) {
    const result = eventListSchema.parse(await upstream(connection, memberId, "events/list", cursor ? { cursor } : {}))
    const descriptor = result.events.find(event => event.name === upstreamName)
    if (descriptor || !result.nextCursor || result.nextCursor === cursor) return descriptor ?? null
    cursor = result.nextCursor
  }
  return null
}

export async function subscribeForwardedEvent(actor: ForwardActor, input: z.infer<typeof subscribeSchema>) {
  const { connectionId, upstreamName } = parseForwardedName(input.name)
  const { memberId, connection } = await connectionFor(actor, actor.scopes, connectionId)
  let descriptor: Descriptor | null
  try { descriptor = await findDescriptor(connection, memberId, upstreamName) } catch (error) { throw upstreamError(error) ?? new NativeEventError(-32603, "The connected MCP server did not list its events") }
  if (!descriptor?.delivery.includes("webhook")) throw unknownEvent()
  if (!validateExternalMcpToolArguments(descriptor.inputSchema, input.arguments).ok) throw new NativeEventError(-32602, "Invalid event arguments")
  const previous = await readSubscription(subscriptionIdentity(actor, input.name, input.arguments, input.delivery.url))
  if (previous && !["active", "verifying"].includes(previous.status)) await cancelUpstream(previous)
  const summary = await createNativeSubscription(actor, input, { connectionId: connection.id, upstreamName, scopes: [...actor.scopes] })
  const row = await readSubscription(summary.id)
  if (!row) throw new NativeEventError(-32000, "Subscription cancelled")
  const held = Boolean(row.upstreamRemoteId && row.upstreamExpiresAt && row.upstreamExpiresAt.getTime() > Date.now())
  try {
    await holdUpstream(row, connection, memberId)
  } catch (error) {
    if (held) return summary
    await stopNativeSubscription(row.id)
    const live = await readSubscription(row.id)
    if (live) await cancelUpstream(live)
    throw upstreamError(error) ?? new NativeEventError(-32603, "The connected MCP server did not accept the subscription")
  }
  return summary
}

export async function unsubscribeForwardedEvent(actor: NativeActor, input: z.infer<typeof unsubscribeSchema>) {
  parseForwardedName(input.name)
  await nativeAccess(actor)
  const id = subscriptionIdentity(actor, input.name, input.arguments, input.delivery.url)
  await stopNativeSubscription(id)
  const row = await readSubscription(id)
  if (row) await cancelUpstream(row)
  return { resultType: "complete" as const }
}

async function forwardingAvailable(row: NativeSubscription) {
  if (!row.connectionId || !await organizationFeatureEnabled(row.organizationId, "mcpEventsForwarding", { userId: row.userId })) throw denied()
  await connectionFor(row, row.scopes ?? [], row.connectionId)
}

export async function forwardedDeliveryAccess(row: NativeSubscription) {
  await forwardingAvailable(row)
}

function receiverStatus(row: NativeSubscription) {
  if (row.status === "terminated") return "terminated"
  if (!["active", "verifying"].includes(row.status)) return "stopped"
  return row.upstreamRemoteId ? "active" : "pending"
}

export async function forwardedReceiverSubscription(upstreamId: string) {
  if (!/^[a-f0-9]{48}$/.test(upstreamId)) return null
  const [row] = await db.$primary.select().from(Subscription).where(eq(Subscription.upstreamId, upstreamId)).limit(1)
  if (!row?.upstreamSecret || !row.upstreamName || !row.connectionId) return null
  return { id: row.id, name: row.upstreamName, connectionId: row.connectionId, instruction: "", remoteId: row.upstreamRemoteId, secret: row.upstreamSecret, status: receiverStatus(row), expiresAt: row.expiresAt, row }
}

export async function forwardedReceiverEnabled(row: NativeSubscription) {
  try {
    await forwardingAvailable(row)
    return true
  } catch (error) {
    if (!(error instanceof NativeEventError)) throw error
    await terminateNativeSubscription(row)
    return false
  }
}

export async function acceptForwardedEvent(row: NativeSubscription, event: McpEvent) {
  const limited = await db.transaction(async tx => {
    const [live] = await tx.select().from(Subscription).where(eq(Subscription.id, row.id)).for("update").limit(1)
    if (!live || !["active", "verifying"].includes(live.status) || live.expiresAt.getTime() <= Date.now() || live.upstreamId !== row.upstreamId) throw new Error("Subscription stopped")
    const id = deliveryId(row.id, `event:${event.eventId}`)
    const [existing] = await tx.select({ id: Delivery.id }).from(Delivery).where(eq(Delivery.id, id)).limit(1)
    if (existing) return false
    if (live.sequence >= MAX_EVENTS) return true
    await tx.insert(Delivery).values({ id, subscriptionId: row.id, organizationId: row.organizationId, payload: JSON.stringify({ eventId: event.eventId, name: row.name, timestamp: event.timestamp, data: event.data, cursor: event.cursor ?? null }) })
    await tx.update(Subscription).set({ sequence: live.sequence + 1 }).where(eq(Subscription.id, row.id))
    return false
  })
  if (limited) await terminateNativeSubscription(row, new NativeEventError(-32025, "Subscription event limit reached", { limit: "events", max: MAX_EVENTS }))
}

export async function acceptForwardedControl(row: NativeSubscription, control: McpEventControl, webhookId: string) {
  if (control.type === "terminated") {
    const data = z.record(z.string(), z.unknown()).safeParse(control.error.data)
    await terminateNativeSubscription(row, new NativeEventError(control.error.code, control.error.message, data.success ? data.data : undefined))
    await db.update(Subscription).set({ upstreamRemoteId: null, upstreamId: null, upstreamSecret: null, upstreamExpiresAt: null }).where(and(eq(Subscription.id, row.id), eq(Subscription.upstreamId, row.upstreamId ?? "")))
    return
  }
  await db.transaction(async tx => {
    const [live] = await tx.select().from(Subscription).where(eq(Subscription.id, row.id)).for("update").limit(1)
    if (!live || !["active", "verifying"].includes(live.status) || live.upstreamId !== row.upstreamId) throw new Error("Subscription stopped")
    const id = deliveryId(row.id, `control:${webhookId}`)
    const [existing] = await tx.select({ id: Delivery.id }).from(Delivery).where(eq(Delivery.id, id)).limit(1)
    if (existing) return
    await tx.insert(Delivery).values({ id, subscriptionId: row.id, organizationId: row.organizationId, payload: JSON.stringify({ type: "gap", cursor: control.cursor }) })
  })
}

export async function maintainForwardedEvent() {
  const row = await db.transaction(async tx => {
    const [due] = await tx.select().from(Subscription).where(and(isNotNull(Subscription.connectionId), isNotNull(Subscription.upstreamId), lte(Subscription.availableAt, new Date())))
      .orderBy(asc(Subscription.availableAt)).limit(1).for("update", { skipLocked: true })
    if (due) await tx.update(Subscription).set({ availableAt: new Date(Date.now() + 120_000) }).where(eq(Subscription.id, due.id))
    return due
  })
  if (!row) return false
  const now = Date.now()
  if (!["active", "verifying"].includes(row.status) || row.expiresAt.getTime() <= now) {
    await cancelUpstream(row)
    if (row.status === "active" || row.status === "verifying") await stopNativeSubscription(row.id)
    return true
  }
  if (!row.upstreamRemoteId || !row.upstreamExpiresAt) {
    await db.update(Subscription).set({ availableAt: row.expiresAt }).where(eq(Subscription.id, row.id))
    return true
  }
  if (row.upstreamExpiresAt.getTime() - now > RENEW_BEFORE_MS || row.expiresAt.getTime() <= row.upstreamExpiresAt.getTime()) {
    await db.update(Subscription).set({ availableAt: nextCheck(row.expiresAt, row.upstreamExpiresAt) }).where(eq(Subscription.id, row.id))
    return true
  }
  try {
    await forwardingAvailable(row)
    if (!row.connectionId) throw denied()
    const { memberId, connection } = await connectionFor(row, row.scopes ?? [], row.connectionId)
    await holdUpstream(row, connection, memberId)
  } catch (error) {
    if (error instanceof NativeEventError || row.upstreamExpiresAt.getTime() <= Date.now()) {
      await terminateNativeSubscription(row, error instanceof NativeEventError ? error : new NativeEventError(-32000, "The connected MCP server subscription could not be renewed"))
    } else {
      await db.update(Subscription).set({ availableAt: new Date(Date.now() + 15_000) }).where(eq(Subscription.id, row.id))
    }
  }
  return true
}
