import type { Env, Hono } from "hono"
import { describeRoute } from "hono-openapi"
import { env } from "../env.js"
import { deploymentFeatureEnabled } from "../features.js"
import { getMcpResourceContext } from "../mcp/auth.js"
import { getDenAuthIssuer } from "../mcp/jwt-policy.js"
import { publicRoute } from "../middleware/index.js"
import { emptyObjectSchema, jsonResponse, notFoundSchema } from "../openapi.js"
import { buildPoppyDocument, buildPoppyProtectedResourceMetadata, type PoppyConfig } from "./discovery.js"

export async function publishedPoppyConfig(): Promise<PoppyConfig | null> {
  const { domain, name, logoUri } = env.poppy
  if (!domain || !await deploymentFeatureEnabled("poppyDiscovery")) return null
  const publicApi = new Request(env.apiPublicUrl ?? env.betterAuthUrl)
  return {
    domain, name, logoUri,
    issuer: getDenAuthIssuer(env.betterAuthUrl),
    mcpResources: {
      mcp: getMcpResourceContext(publicApi, "mcp").resourceUrl,
      agent: getMcpResourceContext(publicApi, "agent").resourceUrl,
      admin: getMcpResourceContext(publicApi, "admin").resourceUrl,
    },
  }
}

function discoveryRoute(summary: string, description: string) {
  return describeRoute({
    "x-mcp": false,
    tags: ["OAuth"],
    security: [],
    summary,
    description,
    responses: {
      200: jsonResponse(description, emptyObjectSchema),
      404: jsonResponse("Discovery is not published.", notFoundSchema),
    },
  })
}

export function registerPoppyRoutes<T extends Env>(app: Hono<T>) {
  app.get("/.well-known/poppy.json", discoveryRoute("Get Personal Agent Protocol discovery", "Public organization details, MCP API and scope descriptions."), publicRoute, async (c) => {
    const config = await publishedPoppyConfig()
    return config ? c.json(buildPoppyDocument(config)) : c.notFound()
  })
  app.get("/.well-known/poppy/oauth-protected-resource", discoveryRoute("Get the company's OAuth protected resource metadata", "RFC 9728 metadata for the Personal Agent Protocol company domain."), publicRoute, async (c) => {
    const config = await publishedPoppyConfig()
    return config ? c.json(buildPoppyProtectedResourceMetadata(config)) : c.notFound()
  })
}
