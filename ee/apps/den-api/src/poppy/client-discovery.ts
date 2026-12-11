import { createCimdClientDiscovery, type CimdOptions } from "@better-auth/cimd"
import type { ClientDiscovery } from "@better-auth/oauth-provider"
import { APIError } from "better-auth/api"
import { withLoopbackRedirectRelaxation } from "../mcp/cimd-loopback-redirects.js"
import { isPoppyClientMetadataValid } from "./client-metadata.js"
import { isPoppyClientId } from "./client-profile.js"

function invalidClientMetadata() {
  return new APIError("BAD_REQUEST", { error: "invalid_client", error_description: "The client's metadata does not meet the sign-in requirements." })
}

export function createProfiledCimdDiscovery(options: CimdOptions): ClientDiscovery {
  const legacy = withLoopbackRedirectRelaxation(createCimdClientDiscovery(options))
  const strict = createCimdClientDiscovery({ ...options, metadataProfile: "mcp-2026-07-28" })
  return {
    ...legacy,
    async resolve(ctx, clientId, existing) {
      const admitted = isPoppyClientId(clientId)
      if (existing && existing.clientId !== clientId && (admitted || isPoppyClientId(existing.clientId))) throw invalidClientMetadata()
      if (!admitted) return legacy.resolve(ctx, clientId, existing)
      try {
        const client = await strict.resolve(ctx, clientId, existing)
        if (!client || !isPoppyClientMetadataValid(clientId, client)) throw invalidClientMetadata()
        return client
      } catch (error) {
        if (error instanceof APIError && ["invalid_redirect_uri", "invalid_client_metadata"].includes(error.body?.error)) throw invalidClientMetadata()
        throw error
      }
    },
  }
}
