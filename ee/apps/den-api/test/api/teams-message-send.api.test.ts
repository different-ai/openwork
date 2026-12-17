import assert from "node:assert/strict"
import { after, test } from "node:test"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { bootDen, field, list, startFakeHttpServer, summary } from "./harness.js"

const base = "/v1/capabilities/microsoft-365"
const chatId = "19:sample-chat@thread.v2"
const teamId = "11111111-1111-4111-8111-111111111111"
const channelId = "19:sample-channel@thread.tacv2"
const parentId = "1700000000000"
const userId = "22222222-2222-4222-8222-222222222222"
const displayName = "Alex Example"
const channelRoute = `/teams/${teamId}/channels/${encodeURIComponent(channelId)}`
const channelIdentity = { teamId, channelId }
const cases = [
  {
    name: "chat message",
    route: `/teams-chats/${encodeURIComponent(chatId)}/rich-messages`,
    graphPath: `/v1.0/chats/${encodeURIComponent(chatId)}/messages`,
    scope: "ChatMessage.Send",
    otherScope: "ChannelMessage.Send",
    receipt: { id: "chat-message-1", chatId },
  },
  {
    name: "channel message",
    route: `${channelRoute}/rich-messages`,
    graphPath: `/v1.0${channelRoute}/messages`,
    scope: "ChannelMessage.Send",
    otherScope: "ChatMessage.Send",
    receipt: { id: "channel-message-1", channelIdentity },
  },
  {
    name: "channel thread reply",
    route: `${channelRoute}/messages/${parentId}/rich-replies`,
    graphPath: `/v1.0${channelRoute}/messages/${parentId}/replies`,
    scope: "ChannelMessage.Send",
    otherScope: "ChatMessage.Send",
    receipt: { id: "channel-reply-1", channelIdentity, replyToId: parentId },
  },
]

const message = { content: "Status <ready> & reviewed", heading: "Weekly update", mentions: [{ userId, displayName }] }
const confirmed = { confirmSend: true, message }
const accessToken = "synthetic-teams-message-access"
const graphCalls: Array<{ method: string | undefined; path: string | undefined; authorization: string | undefined; body: unknown }> = []
const graph = await startFakeHttpServer((request, raw, response) => {
  const body = JSON.parse(raw || "null")
  graphCalls.push({ method: request.method, path: request.url, authorization: request.headers.authorization, body })
  const destination = cases.find((item) => item.graphPath === request.url)
  const reply = (status: number, payload: object) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(payload))
  if (request.method !== "POST" || !destination) {
    return reply(404, { error: { code: "NotFound", message: "Unexpected fake Graph destination" } })
  }
  return reply(201, { ...destination.receipt, body: field(body, "body"), mentions: field(body, "mentions") })
})
after(() => graph.close())

const den = await bootDen({ env: { DEN_MICROSOFT_GRAPH_BASE_URL: `${graph.url}/v1.0` } })
after(() => den.close())

const { upsertConnectedAccount, upsertOrgOAuthClient } = await import("../../src/capability-sources/oauth-credentials.js")
const { orgId, owner } = await den.createOrg(await den.signUp(displayName, "alex.example@example.com"), "Synthetic Teams Org")
const api = den.as(owner, orgId)
const connection = {
  organizationId: normalizeDenTypeId("organization", orgId),
  orgMembershipId: normalizeDenTypeId("member", owner.memberId),
  providerId: "microsoft-365",
}

await upsertOrgOAuthClient({
  ...connection,
  clientId: "synthetic-teams-client",
  createdByOrgMembershipId: connection.orgMembershipId,
  extra: { features: ["teamsChatSend", "teamsChannelSend"], tenantId: "33333333-3333-4333-8333-333333333333" },
})

async function configureScopes(...sendScopes: string[]) {
  await upsertConnectedAccount({
    ...connection,
    accessToken,
    tokenType: "Bearer",
    scopes: ["User.Read", "Chat.Read", "Team.ReadBasic.All", "Channel.ReadBasic.All", "ChannelMessage.Read.All", ...sendScopes],
    expiresAt: new Date(Date.now() + 3_600_000),
  })
}

test("the Teams messaging flag blocks all rich sends before Graph", async () => {
  await configureScopes("ChatMessage.Send", "ChannelMessage.Send")
  const disabled = await den.setFeature(orgId, "teamsMessaging", false)
  assert.equal(disabled.status, 200, summary(disabled))
  const before = graphCalls.length
  for (const item of cases) {
    const blocked = await api("POST", `${base}${item.route}`, confirmed)
    assert.equal(blocked.status, 404, `${item.name}: ${summary(blocked)}`)
    assert.equal(field(blocked.body, "error"), "feature_disabled")
  }
  assert.equal(graphCalls.length, before)
})

for (const item of cases) {
  test(`Teams rich ${item.name} requires confirmation and its own send scope, then posts only to its destination`, async () => {
    const enabled = await den.setFeature(orgId, "teamsMessaging", true)
    assert.equal(enabled.status, 200, summary(enabled))
    const path = `${base}${item.route}`
    const before = graphCalls.length

    // Read scopes and permission to send to the other destination are not enough.
    await configureScopes(item.otherScope)
    const denied = await api("POST", path, confirmed)
    assert.equal(denied.status, 409, summary(denied))
    assert.equal(field(denied.body, "error"), "needs_connection")

    await configureScopes(item.scope)
    for (const body of [{ message }, { confirmSend: false, message }, { confirmSend: "true", message }]) {
      const unconfirmed = await api("POST", path, body)
      assert.equal(unconfirmed.status, 400, summary(unconfirmed))
      assert.equal(field(unconfirmed.body, "error"), "invalid_request")
    }
    assert.equal(graphCalls.length, before)

    const sent = await api("POST", path, confirmed)
    assert.equal(sent.status, 200, summary(sent))
    assert.equal(field(sent.body, "message", "id"), item.receipt.id)
    assert.equal(field(sent.body, "message", "chatId"), item.receipt.chatId ?? null)
    assert.equal(field(sent.body, "message", "teamId"), item.receipt.channelIdentity?.teamId ?? null)
    assert.equal(field(sent.body, "message", "channelId"), item.receipt.channelIdentity?.channelId ?? null)
    assert.equal(field(sent.body, "message", "replyToId"), item.receipt.replyToId ?? null)
    assert.equal(field(sent.body, "message", "contentType"), "html")

    const calls = graphCalls.slice(before)
    assert.equal(calls.length, 1)
    const [call] = calls
    assert.equal(call?.method, "POST")
    assert.equal(call?.path, item.graphPath)
    assert.equal(call?.authorization, `Bearer ${accessToken}`)
    assert.equal(field(call?.body, "body", "contentType"), "html")
    const html = String(field(call?.body, "body", "content"))
    assert.match(html, /<h3>Weekly update<\/h3>/)
    assert.match(html, /Status &lt;ready&gt; &amp; reviewed/)
    assert.match(html, /<at id="0">Alex Example<\/at>/)
    assert.deepEqual(field(call?.body, "mentions"), [
      { id: 0, mentionText: displayName, mentioned: { user: { id: userId, displayName, userIdentityType: "aadUser" } } },
    ])
    assert.equal(field(sent.body, "message", "content"), html)
    assert.equal(list(field(sent.body, "message", "mentions"))[0]?.userId, userId)
  })
}
