import assert from "node:assert/strict"
import { test } from "node:test"
import { verifyCloudChatGatewayToken } from "@openwork-ee/gateway-upstreams/cloud-chat-gateway-token"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import { createCloudChatGatewayTokenIssuer } from "../src/remote-sessions/cloud-gateway-token.js"

const secret = "fixture-shared-secret-0123456789abcdef"
const actor = {
  organizationId: createDenTypeId("organization"),
  userId: createDenTypeId("user"),
  memberId: createDenTypeId("member"),
}

test("issues a verifiable short-lived Cloud chat gateway token after ensuring the member gateway key", async () => {
  const ensured: Array<{ organizationId: string; memberId: string }> = []
  const now = 1_700_000_000_000
  const issue = createCloudChatGatewayTokenIssuer({
    gatewayEnabled: () => true,
    signingSecret: () => secret,
    ensureMemberKey: async (input) => {
      ensured.push(input)
      return "ow_gw_fixture"
    },
    now: () => now,
  })
  const issued = await issue(actor)
  assert.deepEqual(ensured, [{ organizationId: actor.organizationId, memberId: actor.memberId }])
  assert.deepEqual(verifyCloudChatGatewayToken(secret, issued.token, now + 1000), {
    organizationId: actor.organizationId,
    memberId: actor.memberId,
    expiresAt: issued.expiresAt,
  })
})

test("fails closed when the gateway or shared signing secret is not configured", async () => {
  for (const config of [
    { gatewayEnabled: () => false, signingSecret: () => secret },
    { gatewayEnabled: () => true, signingSecret: () => undefined },
  ]) {
    const issue = createCloudChatGatewayTokenIssuer({
      ...config,
      ensureMemberKey: async () => assert.fail("Should not touch keys when unconfigured"),
    })
    await assert.rejects(() => issue(actor), { code: "gateway_not_configured" })
  }
})
