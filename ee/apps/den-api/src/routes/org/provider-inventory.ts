import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import type { Hono } from "hono"
import { describeRoute } from "hono-openapi"
import { z } from "zod"
import { cache } from "../../cache.js"
import { readProviderInventoryMarker, readProviderInventoryRevision } from "../../llm/provider-inventory.js"
import { ProviderInventoryError } from "../../llm/provider-inventory-error.js"
import { providerInventoryEvents } from "../../llm/provider-inventory-watch.js"
import { gatewayHealthWatch, type CredentialSnapshot } from "../../llm/credential-health-watch.js"
import { orgMemberRoute, userSessionRoute } from "../../middleware/index.js"
import { appLogger } from "../../observability/logger.js"
import { jsonResponse, notFoundSchema, unauthorizedSchema } from "../../openapi.js"
import type { OrgRouteVariables } from "./shared.js"

function inventoryPrincipal(c: { get: <K extends "organizationContext" | "session">(key: K) => OrgRouteVariables[K] }) {
  const actor = c.get("organizationContext")
  const session = c.get("session")
  if (!actor || !session) throw new Error("Provider inventory requires a user session.")
  return {
    organizationId: actor.organization.id, memberId: actor.currentMember.id, userId: actor.currentMember.userId,
    sessionId: normalizeDenTypeId("session", session.id), sessionToken: session.token,
  }
}

export function registerOrgProviderInventoryRoutes<T extends { Variables: OrgRouteVariables }>(app: Hono<T>) {
  const streams = new Map<string, number>()
  const responses = {
    401: jsonResponse("Sign-in required.", unauthorizedSchema),
    404: jsonResponse("Organization not found.", notFoundSchema),
    503: jsonResponse("Inventory unavailable; reconnect with backoff.", z.object({ error: z.string() })),
  }
  app.get("/v1/inference-providers/inventory/revision", describeRoute({
    tags: ["Inference Providers"], summary: "Read the caller's inference inventory revision",
    description: "Opaque revision covering the usable-provider list and connect payloads, including model configuration, access, team membership, credential readiness and the caller's gateway key. Read-only. Requires a signed-in user session.",
    ...{ "x-mcp": false },
    responses: { 200: jsonResponse("Current inventory revision.", z.object({ revision: z.string() })), ...responses },
  }), orgMemberRoute(), userSessionRoute(), async (c) => {
    c.header("Cache-Control", "no-store")
    try { return c.json({ revision: await readProviderInventoryRevision(inventoryPrincipal(c)) }) }
    catch { return c.json({ error: "inventory_unavailable" }, 503) }
  })
  app.get("/v1/inference-providers/inventory/events", describeRoute({
    tags: ["Inference Providers"], summary: "Watch the caller's inference inventory",
    description: "SSE inventory.changed events with JSON {revision}, immediately on connect and whenever persisted inventory changes. Checks the shared cache every two seconds when available, backs off between fifteen seconds and one minute without it while notifying same-process updates immediately. When credential warnings are enabled, a shared check watches visible credentials every five seconds. Rereads the shared database on changes and at least once a minute, and sends heartbeat comments. Session expiry, membership removal or failed revision checks close the stream. Requires a signed-in user session; never sends credentials or inventory data.",
    ...{ "x-mcp": false },
    responses: {
      200: { description: "Inventory revision event stream.", content: { "text/event-stream": { schema: { type: "string" } } } },
      429: jsonResponse("At most four inventory streams per member per replica.", z.object({ error: z.string() })),
      ...responses,
    },
  }), orgMemberRoute(), userSessionRoute(), async (c) => {
    const principal = inventoryPrincipal(c)
    const scope = `${principal.organizationId}:${principal.memberId}`
    const count = streams.get(scope) ?? 0
    if (count >= 4) return c.json({ error: "inventory_stream_limit" }, 429)
    streams.set(scope, count + 1)
    const release = () => {
      const remaining = (streams.get(scope) ?? 1) - 1
      if (remaining > 0) streams.set(scope, remaining)
      else streams.delete(scope)
    }
    try {
      let credentials: CredentialSnapshot = new Map()
      return await providerInventoryEvents({ request: c.req.raw,
        expiresAt: c.get("session")?.expiresAt.getTime() ?? 0,
        read: () => readProviderInventoryRevision(principal, snapshot => { credentials = snapshot }),
        marker: () => readProviderInventoryMarker(principal),
        subscribe: (notify) => {
          const unwatch = gatewayHealthWatch.subscribe({ snapshot: () => credentials, changed: notify })
          const unsubscribe = cache.inventory.subscribeProvider(principal.organizationId, notify)
          return () => { unwatch(); unsubscribe() }
        },
        onClose: release })
    } catch (error) {
      const reason = error instanceof ProviderInventoryError ? error.reason : "stream"
      if (reason === "cancelled") {
        return new Response(null, { status: 499, statusText: "Client Closed Request", headers: { "Cache-Control": "no-store" } })
      }
      c.header("Cache-Control", "no-store")
      if (reason === "session_expired" || reason === "session_revoked") return c.json({ error: "unauthorized" }, 401)
      if (reason === "membership_removed") return c.json({ error: "organization_not_found" }, 404)
      appLogger.warn("provider_inventory_stream_open_failed", { reason })
      return c.json({ error: "inventory_unavailable" }, 503)
    }
  })
}
