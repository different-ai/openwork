import assert from "node:assert/strict"
import { after, test } from "node:test"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { bootDen, field, startFakeHttpServer, summary } from "./harness.js"

const base = "/v1/capabilities/microsoft-365"
const chatId = encodeURIComponent("19:sample-chat@thread.v2")
const channelId = encodeURIComponent("19:sample-channel@thread.tacv2")
const chatMessageId = "1700000000000"
const channelMessageId = "1700000001000"
const replyId = "1700000002000"
const channelMessagePath = `/teams/sample-team/channels/${channelId}/messages/${channelMessageId}`
const cases = [
  {
    route: `/teams-chats/${chatId}/messages/${chatMessageId}`,
    graphPath: `/v1.0/chats/${chatId}/messages/${chatMessageId}`,
    id: chatMessageId,
  },
  {
    route: channelMessagePath,
    graphPath: `/v1.0${channelMessagePath}`,
    id: channelMessageId,
  },
  {
    route: `${channelMessagePath}/replies/${replyId}`,
    graphPath: `/v1.0${channelMessagePath}/replies/${replyId}`,
    id: replyId,
  },
]

const graphCalls: Array<{ method: string | undefined; path: string }> = []
const graph = await startFakeHttpServer((request, _bodyText, response) => {
  const path = new URL(request.url ?? "/", "http://localhost").pathname
  graphCalls.push({ method: request.method, path })
  const item = request.method === "GET" ? cases.find((entry) => entry.graphPath === path) : undefined
  response.writeHead(item ? 200 : 404, { "content-type": "application/json" }).end(JSON.stringify(item
    ? { id: item.id, body: { contentType: "text", content: "Sample message" } }
    : { error: { code: "NotFound", message: `Unhandled fake Graph route: ${request.method} ${path}` } }))
})
after(() => graph.close())

const den = await bootDen({ http: true, env: { DEN_MICROSOFT_GRAPH_BASE_URL: `${graph.url}/v1.0` } })
after(() => den.close())

const { upsertConnectedAccount, upsertOrgOAuthClient } = await import("../../src/capability-sources/oauth-credentials.js")
const { orgId, owner } = await den.createOrg(await den.signUp("Teams Read Owner"), "Teams read workspace")
const api = den.as(owner, orgId)
const connection = {
  organizationId: normalizeDenTypeId("organization", orgId),
  orgMembershipId: normalizeDenTypeId("member", owner.memberId),
  providerId: "microsoft-365",
}

await upsertOrgOAuthClient({
  ...connection,
  clientId: "sample-teams-client",
  createdByOrgMembershipId: connection.orgMembershipId,
  extra: { features: ["teamsChatRead", "teamsChannelRead"], tenantId: "b0b0cafe-3141-4bee-8000-000000000099" },
})
await upsertConnectedAccount({
  ...connection,
  accessToken: "sample-teams-access",
  tokenType: "Bearer",
  scopes: ["User.Read", "Chat.Read", "Team.ReadBasic.All", "Channel.ReadBasic.All", "ChannelMessage.Read.All"],
  expiresAt: new Date(Date.now() + 3_600_000),
})

async function setTeamsMessaging(enabled: boolean) {
  const result = await den.setFeature(orgId, "teamsMessaging", enabled)
  assert.equal(result.status, 200, summary(result))
}

test("Teams single-message reads are blocked before Graph when Teams messaging is off", async () => {
  await setTeamsMessaging(false)
  const callsBefore = graphCalls.length
  for (const { route } of cases) {
    const result = await api("GET", `${base}${route}`)
    assert.equal(result.status, 404, `${route}: ${summary(result)}`)
    assert.equal(field(result.body, "error"), "feature_disabled", route)
    assert.equal(field(result.body, "feature"), "teamsMessaging", route)
  }
  assert.equal(graphCalls.length, callsBefore)
})

test("Teams single-message reads return the chat message, channel message, and channel reply when Teams messaging is on", async () => {
  await setTeamsMessaging(true)
  const callsBefore = graphCalls.length
  for (const { route, id } of cases) {
    const result = await api("GET", `${base}${route}`)
    assert.equal(result.status, 200, `${route}: ${summary(result)}`)
    assert.equal(field(result.body, "message", "id"), id, route)
  }
  assert.deepEqual(graphCalls.slice(callsBefore), cases.map(({ graphPath }) => ({ method: "GET", path: graphPath })))
})
