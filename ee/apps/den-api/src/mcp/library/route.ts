import { AsyncLocalStorage } from "node:async_hooks"
import { createMcpHandler } from "@modelcontextprotocol/server"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import type { Handler, Hono } from "hono"
import { bodyLimit } from "hono/body-limit"
import type { RequestIdVariables } from "hono/request-id"
import { describeRoute } from "hono-openapi"
import { z } from "zod"
import { mcpAuditPrincipal } from "../../audit/mcp-service-audit.js"
import { DEN_MCP_LIBRARY_RESOURCE } from "../../auth.js"
import { env } from "../../env.js"
import { deploymentFeatureEnabled } from "../../features.js"
import { publicRoute, tokenRoute } from "../../middleware/index.js"
import { jsonResponse, notFoundSchema } from "../../openapi.js"
import { getOrganizationContextForUser } from "../../orgs.js"
import { withPrimaryReads } from "../../read-routing.js"
import { getMcpResourceContext, mcpPrincipalCredentialId, verifyMcpRequest } from "../auth.js"
import { mcpMemberForToken, resolveMcpMember } from "../external-capabilities.js"
import { preflightMcpJsonRpcRequest } from "../json-rpc-preflight.js"
import { getDenAuthIssuer } from "../jwt-policy.js"
import { DEN_MCP_LIBRARY_SCOPE, DEN_MCP_OFFLINE_SCOPE } from "../scopes.js"
import { rejectStandaloneSseResponse } from "../standalone-sse.js"
import type { LibraryToolContext } from "./context.js"
import { createLibraryMcpServer } from "./server.js"

const path = "/mcp/library"
const maxRequestBodySize = 4 * 1024 * 1024
const limitBody = bodyLimit({ maxSize: maxRequestBodySize, onError: (c) => c.json({ error: "payload_too_large" }, 413) })

const metadataSchema = z.strictObject({
  resource: z.string(),
  authorization_servers: z.array(z.string()),
  scopes_supported: z.array(z.enum([DEN_MCP_LIBRARY_SCOPE, DEN_MCP_OFFLINE_SCOPE])).length(2),
  bearer_methods_supported: z.array(z.literal("header")).length(1),
}).meta({ ref: "LibraryOAuthProtectedResourceMetadata" })

const metadataRoute = describeRoute({
  "x-mcp": false,
  tags: ["OAuth"],
  security: [],
  summary: "Get OpenWork Library OAuth protected resource metadata",
  description: "Returns the authorization server and scopes for OpenWork Library.",
  responses: {
    200: jsonResponse("OpenWork Library protected resource metadata (RFC 9728).", metadataSchema),
    404: jsonResponse("OpenWork Library is not available.", notFoundSchema),
  },
})

export function registerLibraryMcpRoutes<T extends { Variables: RequestIdVariables & Record<string, unknown> }>(app: Hono<T>) {
  const metadata: Handler<T> = async (c) => {
    const enabled = await deploymentFeatureEnabled("mcpLibrary")
    c.header("Cache-Control", "no-store")
    if (!enabled) return c.notFound()
    const document: z.infer<typeof metadataSchema> = {
      resource: DEN_MCP_LIBRARY_RESOURCE,
      authorization_servers: [getDenAuthIssuer(env.betterAuthUrl)],
      scopes_supported: [DEN_MCP_LIBRARY_SCOPE, DEN_MCP_OFFLINE_SCOPE],
      bearer_methods_supported: ["header"],
    }
    return c.json(document)
  }
  app.get(`/.well-known/oauth-protected-resource${path}`, metadataRoute, publicRoute, metadata)
  app.get(`${path}/.well-known/oauth-protected-resource`, metadataRoute, publicRoute, metadata)

  const requestContext = new AsyncLocalStorage<LibraryToolContext>()
  const handler = createMcpHandler(() => {
    const context = requestContext.getStore()
    if (!context) throw new Error("OpenWork Library requires an authenticated request context.")
    return createLibraryMcpServer(context)
  }, { legacy: "stateless", maxRequestBodySize })

  app.all(path, tokenRoute, async (c) => {
    if (!await deploymentFeatureEnabled("mcpLibrary")) {
      c.header("Cache-Control", "no-store")
      return c.notFound()
    }

    const requestIdValue = c.get("requestId")
    const requestId = typeof requestIdValue === "string" ? requestIdValue : "unknown"
    const principal = await verifyMcpRequest(c.req.raw.headers, getMcpResourceContext(c.req.raw, "library", requestId))
    if (principal instanceof Response) return principal
    if (c.req.method === "GET") return rejectStandaloneSseResponse()

    return limitBody(c, async () => {
      const preflightResponse = await preflightMcpJsonRpcRequest(c.req.raw, requestId)
      if (preflightResponse) {
        c.res = preflightResponse
        return
      }

      const organizationId = normalizeDenTypeId("organization", principal.organizationId)
      const userId = normalizeDenTypeId("user", principal.userId)
      const resolved = await resolveMcpMember({ organizationId, userId })
      const audit = mcpAuditPrincipal({
        organizationId, userId,
        memberId: resolved?.identity.orgMembershipId,
        credentialId: mcpPrincipalCredentialId(principal),
      })
      if (!resolved || !audit) {
        c.res = c.json({ error: "mcp_membership_revoked", message: "The MCP bearer token's organization membership is no longer active.", referenceId: requestId }, 403)
        return
      }

      const member = mcpMemberForToken(resolved.identity, principal.scopes)
      let actor: ReturnType<LibraryToolContext["loadActor"]> | undefined
      const context: LibraryToolContext = {
        organizationId, userId, member, app, env: c.env, audit,
        loadActor: () => actor ??= withPrimaryReads(async () => {
          const organizationContext = await getOrganizationContextForUser({ organizationId, userId })
          if (!organizationContext || organizationContext.currentMember.id !== member.orgMembershipId) return null
          return { organizationContext, memberTeams: resolved.teams, session: null }
        }),
      }
      c.res = await requestContext.run(context, () => handler.fetch(c.req.raw))
    })
  })
}
