import assert from "node:assert/strict"
import { test } from "node:test"
import {
  CLOUD_CHAT_GATEWAY_TOKEN_MAX_TTL_SECONDS,
  CLOUD_CHAT_GATEWAY_TOKEN_PREFIX,
  isCloudChatGatewayToken,
  signCloudChatGatewayToken,
  verifyCloudChatGatewayToken,
} from "../src/cloud-chat-gateway-token.js"

const secret = "fixture-shared-secret-0123456789abcdef"
const organizationId = `org_${"a".repeat(26)}`
const memberId = `om_${"b".repeat(26)}`

test("signs and verifies a short-lived Cloud chat gateway token", () => {
  const now = 1_700_000_000_000
  const issued = signCloudChatGatewayToken(secret, { organizationId, memberId }, { now, ttlSeconds: 300 })
  assert.ok(issued.token.startsWith(CLOUD_CHAT_GATEWAY_TOKEN_PREFIX))
  assert.equal(isCloudChatGatewayToken(issued.token), true)
  assert.equal(issued.expiresAt, now + 300_000)

  assert.deepEqual(verifyCloudChatGatewayToken(secret, issued.token, now + 299_000), {
    organizationId,
    memberId,
    expiresAt: issued.expiresAt,
  })
  assert.equal(verifyCloudChatGatewayToken(secret, issued.token, now + 300_000), null)
  assert.equal(verifyCloudChatGatewayToken("different-shared-secret-0123456789", issued.token, now), null)
  assert.equal(verifyCloudChatGatewayToken(undefined, issued.token, now), null)
})

test("rejects tampered tokens, invalid scopes, and excessive TTLs", () => {
  const now = 1_700_000_000_000
  const { token } = signCloudChatGatewayToken(secret, { organizationId, memberId }, { now })
  const [head, sig] = token.split(".")
  assert.equal(verifyCloudChatGatewayToken(secret, `${head}.${sig.slice(0, -1)}${sig.endsWith("A") ? "B" : "A"}`, now), null)
  assert.equal(verifyCloudChatGatewayToken(secret, `${token}.extra`, now), null)
  assert.equal(verifyCloudChatGatewayToken(secret, "ow_gw_regular_key", now), null)
  assert.throws(() => signCloudChatGatewayToken(secret, { organizationId: "bad", memberId }))
  assert.throws(() => signCloudChatGatewayToken(secret, { organizationId, memberId: "mem_invalid" }))
  assert.throws(() => signCloudChatGatewayToken(secret, { organizationId, memberId }, { ttlSeconds: CLOUD_CHAT_GATEWAY_TOKEN_MAX_TTL_SECONDS + 1 }))
  assert.throws(() => signCloudChatGatewayToken("short", { organizationId, memberId }))
})
