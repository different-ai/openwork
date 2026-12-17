import assert from "node:assert/strict"
import { after, test } from "node:test"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { bootDen, field, list, startFakeHttpServer, summary } from "./harness.js"

const path = "/v1/capabilities/microsoft-365/teams-messages/search"
const operationId = "searchMicrosoft365TeamsMessages"
const query = "launch & rollout"
const accessToken = "fixture-teams-search-access"
const chatReadScopes = ["Chat.Read"]
const channelReadScopes = ["Team.ReadBasic.All", "Channel.ReadBasic.All", "ChannelMessage.Read.All"]
const allScopes = ["User.Read", ...chatReadScopes, ...channelReadScopes]
const readFeatures = ["teamsChatRead", "teamsChannelRead"]
const chatId = "19:sample-chat@thread.v2"
const teamId = "sample-team"
const channelId = "19:sample-channel@thread.tacv2"
const channelWebUrl = "https://teams.microsoft.com/l/message/sample-channel/channel-message"

function searchRoute(from: number, size: number) {
  return `${path}?${new URLSearchParams({ query, from: String(from), size: String(size) })}`
}

const graphCalls: Array<{ method?: string; path: string; authorization?: string; body: unknown }> = []
const graph = await startFakeHttpServer((request, raw, response) => {
  const graphPath = request.url ?? "/"
  const body: unknown = raw ? JSON.parse(raw) : null
  graphCalls.push({ method: request.method, path: graphPath, authorization: request.headers.authorization, body })
  const reply = (status: number, payload: object) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(payload))
  if (request.method !== "POST" || graphPath !== "/v1.0/search/query") {
    return reply(404, { error: { code: "NotFound", message: "Unhandled fake Graph route" } })
  }

  const searchRequest = list(field(body, "requests"))[0]
  const firstPage = searchRequest?.from === 0
  const hits = firstPage
    ? [
        { hitId: "hit-1", resource: { "@odata.type": "#microsoft.graph.chatMessage", id: "chat-message", chatId, body: { contentType: "text", content: "Launch in chat" } } },
        { hitId: "hit-2", resource: { "@odata.type": "#microsoft.graph.chatMessage", id: "channel-message", channelIdentity: { teamId, channelId }, webUrl: channelWebUrl, body: { contentType: "text", content: "Launch in channel" } } },
      ]
    : [{ hitId: "hit-3", resource: { "@odata.type": "#microsoft.graph.chatMessage", id: "another-message", chatId } }]
  return reply(200, { value: [{ searchTerms: [query], hitsContainers: [{ hits, total: 26, moreResultsAvailable: firstPage }] }] })
})
after(() => graph.close())

const den = await bootDen({ env: { DEN_MICROSOFT_GRAPH_BASE_URL: `${graph.url}/v1.0` } })
after(() => den.close())
const { upsertConnectedAccount, upsertOrgOAuthClient } = await import("../../src/capability-sources/oauth-credentials.js")
const { orgId, owner } = await den.createOrg(await den.signUp("Teams Searcher"), "Teams search test")
const api = den.as(owner, orgId)
const connection = {
  organizationId: normalizeDenTypeId("organization", orgId),
  orgMembershipId: normalizeDenTypeId("member", owner.memberId),
  providerId: "microsoft-365",
}

async function configure(features: string[], scopes: string[]) {
  await upsertOrgOAuthClient({
    ...connection,
    clientId: "fixture-teams-search-client",
    createdByOrgMembershipId: connection.orgMembershipId,
    extra: { features, tenantId: "b0b0cafe-3141-4bee-8000-000000000099" },
  })
  await upsertConnectedAccount({
    ...connection,
    accessToken,
    tokenType: "Bearer",
    scopes,
    expiresAt: new Date(Date.now() + 3_600_000),
  })
}

async function setTeamsMessaging(enabled: boolean) {
  const result = await den.setFeature(orgId, "teamsMessaging", enabled)
  assert.equal(result.status, 200, summary(result))
}

test("Teams message search gates the route and requires both read features and both scope sets", async () => {
  const route = searchRoute(0, 25)
  const callsBefore = graphCalls.length
  await configure(readFeatures, allScopes)
  await setTeamsMessaging(false)
  try {
    const off = await api("GET", route)
    assert.equal(off.status, 404, summary(off))
    assert.equal(field(off.body, "error"), "feature_disabled")
    assert.equal(field(off.body, "feature"), "teamsMessaging")
  } finally {
    await setTeamsMessaging(true)
  }

  const anonymous = await den.request(null, "GET", route, { orgId })
  assert.equal(anonymous.status, 401, summary(anonymous))

  for (const [missing, features, scopes] of [
    ["teamsChatRead", ["teamsChannelRead"], allScopes],
    ["teamsChannelRead", ["teamsChatRead"], allScopes],
    ["chat scopes", readFeatures, ["User.Read", ...channelReadScopes]],
    ["channel scopes", readFeatures, ["User.Read", ...chatReadScopes]],
  ] as const) {
    await configure([...features], [...scopes])
    const denied = await api("GET", route)
    assert.equal(denied.status, 409, `${missing}: ${summary(denied)}`)
    assert.equal(field(denied.body, "error"), "needs_connection")
  }
  assert.equal(graphCalls.length, callsBefore)
})

test("Teams message search validates its query and paging before calling Graph", async () => {
  await setTeamsMessaging(true)
  await configure(readFeatures, allScopes)
  const callsBefore = graphCalls.length
  for (const route of [`${path}?from=0&size=25`, searchRoute(-1, 25), searchRoute(0, 0), searchRoute(0, 51)]) {
    const invalid = await api("GET", route)
    assert.equal(invalid.status, 400, `${route}: ${summary(invalid)}`)
  }
  assert.equal(graphCalls.length, callsBefore)
})

test("Teams message search is discoverable and maps Graph chat and channel hits with an optional next offset", async () => {
  await setTeamsMessaging(true)
  await configure(readFeatures, allScopes)
  const token = await den.mintMcpToken(owner, orgId)
  const found = await den.callMcpTool(token, "search_capabilities", { query: operationId, type: "api", limit: 20 })
  assert.equal(found.status, 200, summary(found))
  assert.equal(found.isError, false, found.text)
  assert.ok(list(field(found.structured ?? found.body, "matches")).some((match) => match.name === `native:microsoft-365:${operationId}`))

  const callsBefore = graphCalls.length
  const first = await api("GET", `${path}?${new URLSearchParams({ query })}`)
  assert.equal(first.status, 200, summary(first))
  assert.deepEqual(list(field(first.body, "messages")).map(({ id, chatId, teamId, channelId, webUrl, content }) => ({ id, chatId, teamId, channelId, webUrl, content })), [
    { id: "chat-message", chatId, teamId: null, channelId: null, webUrl: null, content: "Launch in chat" },
    { id: "channel-message", chatId: null, teamId, channelId, webUrl: channelWebUrl, content: "Launch in channel" },
  ])
  const nextFrom = field(first.body, "nextFrom")
  assert.equal(nextFrom, 25)

  const last = await api("GET", searchRoute(nextFrom, 50))
  assert.equal(last.status, 200, summary(last))
  assert.deepEqual(list(field(last.body, "messages")).map(({ id }) => id), ["another-message"])
  assert.equal(field(last.body, "nextFrom"), undefined)

  assert.deepEqual(graphCalls.slice(callsBefore), [{ from: 0, size: 25 }, { from: 25, size: 50 }].map(({ from, size }) => ({
    method: "POST",
    path: "/v1.0/search/query",
    authorization: `Bearer ${accessToken}`,
    body: { requests: [{ entityTypes: ["chatMessage"], query: { queryString: query }, from, size }] },
  })))
})
