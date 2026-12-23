import { signCloudChatGatewayToken } from "@openwork-ee/gateway-upstreams/cloud-chat-gateway-token"
import type { ensureMemberGatewayKey } from "../gateway-keys.js"
import type { CloudActor } from "./cloud-actor.js"

export class CloudChatGatewayTokenError extends Error {
  constructor(readonly code: "gateway_not_configured" | "cloud_gateway_token_unavailable", options?: ErrorOptions) {
    super(code, options)
  }
}

export function createCloudChatGatewayTokenIssuer(deps: {
  gatewayEnabled: () => Promise<boolean> | boolean
  signingSecret: () => Promise<string | undefined> | string | undefined
  ensureMemberKey: typeof ensureMemberGatewayKey
  now?: () => number
}) {
  return async (actor: CloudActor): Promise<{ token: string; expiresAt: number }> => {
    const [enabled, secret] = await Promise.all([deps.gatewayEnabled(), deps.signingSecret()])
    if (!enabled || !secret) {
      throw new CloudChatGatewayTokenError("gateway_not_configured")
    }
    try {
      await deps.ensureMemberKey({ organizationId: actor.organizationId, memberId: actor.memberId })
      return signCloudChatGatewayToken(secret, { organizationId: actor.organizationId, memberId: actor.memberId }, {
        now: deps.now?.(),
      })
    } catch (cause) {
      throw new CloudChatGatewayTokenError("cloud_gateway_token_unavailable", { cause })
    }
  }
}

export const issueCloudChatGatewayToken = createCloudChatGatewayTokenIssuer({
  gatewayEnabled: async () => (await import("../env.js")).env.gatewayEnabled,
  signingSecret: async () => (await import("../env.js")).env.dbEncryptionKey,
  ensureMemberKey: async (input) => (await import("../gateway-keys.js")).ensureMemberGatewayKey(input),
})
