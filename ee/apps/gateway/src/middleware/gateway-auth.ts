import { isCloudChatGatewayToken, verifyCloudChatGatewayToken } from "@openwork-ee/gateway-upstreams/cloud-chat-gateway-token"
import { gatewayBearerKey } from "@openwork-ee/utils/gateway-bearer-key"
import { createMiddleware } from "hono/factory"
import type { ActiveGatewayKey, findActiveGatewayKey, findActiveMemberGatewayKey } from "../keys.js"
import { requestOutcome } from "../request-outcome.js"
import { readOpenWorkKey, type InferenceAuthEnv } from "./inference-auth.js"

type MemberKey = Extract<ActiveGatewayKey, { source: "member" }>
type ApiKey = Extract<ActiveGatewayKey, { source: "api_key" }>

export type GatewayContext = {
  kind: "gateway"
  organizationId: ActiveGatewayKey["organization_id"]
  orgMembershipId: ActiveGatewayKey["org_membership_id"]
} & (
  | { keySource: "member"; gatewayKeyId: MemberKey["id"] }
  | { keySource: "api_key"; gatewayKeyId: ApiKey["id"] }
)

export function gatewayContextFor(key: ActiveGatewayKey): GatewayContext {
  const base = { kind: "gateway" as const, organizationId: key.organization_id, orgMembershipId: key.org_membership_id }
  return key.source === "api_key"
    ? { ...base, keySource: "api_key", gatewayKeyId: key.id }
    : { ...base, keySource: "member", gatewayKeyId: key.id }
}

export type CloudChatGatewayAuthDependencies = {
  signingSecret: string | undefined
  findActiveMemberGatewayKey: typeof findActiveMemberGatewayKey
  now?: () => number
}

export function gatewayAuth(dependencies: {
  findActiveGatewayKey: typeof findActiveGatewayKey
  cloudChatToken?: CloudChatGatewayAuthDependencies
}) {
  return createMiddleware<InferenceAuthEnv>(async (c, next) => {
    const requestId = requestOutcome(c.req.raw).id
    c.set("openworkRequestId", requestId)
    c.header("x-openwork-request-id", requestId)
    let rawKey: string | null
    try {
      rawKey = readOpenWorkKey(c.req.raw)
    } catch {
      return c.json({ error: { code: "invalid_api_key", type: "authentication_error", message: "A valid OpenWork Gateway key is required." } }, 401)
    }
    if (!rawKey) return c.json({ error: { code: "missing_api_key", type: "authentication_error", message: "Missing OpenWork Gateway key." } }, 401)

    let key: ActiveGatewayKey | null
    if (isCloudChatGatewayToken(rawKey)) {
      if (!c.req.path.startsWith("/api/v1/providers/") || !dependencies.cloudChatToken) {
        return c.json({ error: { code: "invalid_api_key", type: "authentication_error", message: "Invalid OpenWork Gateway key." } }, 401)
      }
      const verified = verifyCloudChatGatewayToken(
        dependencies.cloudChatToken.signingSecret,
        rawKey,
        dependencies.cloudChatToken.now?.() ?? Date.now(),
      )
      if (!verified) {
        return c.json({ error: { code: "invalid_api_key", type: "authentication_error", message: "Invalid OpenWork Gateway key." } }, 401)
      }
      key = await dependencies.cloudChatToken.findActiveMemberGatewayKey({
        organizationId: verified.organizationId,
        memberId: verified.memberId,
      })
    } else {
      let bearer
      try {
        bearer = gatewayBearerKey(rawKey)
      } catch {
        return c.json({ error: { code: "invalid_api_key", type: "authentication_error", message: "A valid OpenWork Gateway key is required." } }, 401)
      }
      key = await dependencies.findActiveGatewayKey(bearer)
    }
    if (!key) return c.json({ error: { code: "invalid_api_key", type: "authentication_error", message: "Invalid OpenWork Gateway key." } }, 401)
    c.set("inference", gatewayContextFor(key))
    await next()
    c.res.headers.set("x-openwork-request-id", requestId)
  })
}
