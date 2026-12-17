import assert from "node:assert/strict"
import { test } from "node:test"
import { createTeamsTransport } from "../src/teams-assistant/transport.js"

const config = {
  appId: "00000000-0000-4000-8000-000000000001",
  appSecret: "test-only-app-secret",
  tenantId: "00000000-0000-4000-8000-000000000002",
  organizationId: "test-organization",
  redisUrl: "redis://localhost:6379",
  bindings: {},
}
const tokenUrl = `https://login.microsoftonline.com/${config.tenantId}/oauth2/v2.0/token`
const serviceUrl = "https://smba.trafficmanager.net/amer/"
const turn = {
  id: "incoming/activity",
  tenantId: config.tenantId,
  aadId: "00000000-0000-4000-8000-000000000003",
  conversationId: "19:channel@thread.tacv2;messageid=root",
  serviceUrl,
  rootId: "thread/root",
  text: "Hello",
  personal: false,
}
const postedId = "bot/activity"
const activity = { type: "message", text: "Working on it…" }

function fakeConnector(expectedUrl: string, expectedMethod: string) {
  const calls: string[] = []
  const bodies: unknown[] = []
  const fetcher: typeof fetch = async (input, init) => {
    const request = new Request(input, init)
    calls.push(request.url)
    if (request.url === tokenUrl) {
      assert.equal(request.method, "POST")
      const form = new URLSearchParams(await request.text())
      assert.equal(form.get("grant_type"), "client_credentials")
      assert.equal(form.get("client_id"), config.appId)
      assert.equal(form.get("client_secret"), config.appSecret)
      assert.equal(form.get("scope"), "https://api.botframework.com/.default")
      return Response.json({ access_token: "fake-connector-token", expires_in: 3600, token_type: "Bearer" })
    }
    assert.equal(request.url, expectedUrl)
    assert.equal(request.method, expectedMethod)
    assert.equal(request.headers.get("authorization"), "Bearer fake-connector-token")
    bodies.push(await request.json())
    return expectedMethod === "PUT" ? new Response(null, { status: 204 }) : Response.json({ id: postedId })
  }
  return { transport: createTeamsTransport(config, fetcher), calls, bodies }
}

for (const scenario of [
  { name: "DM", personal: true, conversationId: "a:personal+chat/opaque", replyToId: "incoming/activity", replySegment: "incoming%2Factivity" },
  { name: "channel", personal: false, conversationId: turn.conversationId, replyToId: "thread/root", replySegment: "thread%2Froot" },
]) {
  test(`replies to the ${scenario.name} ${scenario.personal ? "incoming activity" : "thread root"}`, async () => {
    const expectedUrl = `${serviceUrl}v3/conversations/${encodeURIComponent(scenario.conversationId)}/activities/${scenario.replySegment}`
    const fake = fakeConnector(expectedUrl, "POST")

    const id = await fake.transport.reply({
      ...turn,
      personal: scenario.personal,
      conversationId: scenario.conversationId,
      rootId: scenario.personal ? "personal" : turn.rootId,
    }, activity)

    assert.equal(id, postedId)
    assert.deepEqual(fake.calls, [tokenUrl, expectedUrl])
    assert.partialDeepStrictEqual(fake.bodies, [{
      ...activity,
      channelId: "msteams",
      conversation: { id: scenario.conversationId },
      replyToId: scenario.replyToId,
    }])
  })
}

test("updates the posted bot activity in the same conversation, not the thread root", async () => {
  const expectedUrl = `${serviceUrl}v3/conversations/${encodeURIComponent(turn.conversationId)}/activities/bot%2Factivity`
  const fake = fakeConnector(expectedUrl, "PUT")
  const replacement = { type: "message", text: "Done." }

  await fake.transport.update(turn, postedId, replacement)

  assert.deepEqual(fake.calls, [tokenUrl, expectedUrl])
  assert.partialDeepStrictEqual(fake.bodies, [{
    ...replacement,
    channelId: "msteams",
    conversation: { id: turn.conversationId },
    id: postedId,
  }])
})

test("reply and update reject untrusted service URLs without making connector requests", async () => {
  for (const untrustedUrl of [
    "https://untrusted.example/amer/",
    "https://smba.trafficmanager.net.untrusted.example/amer/",
    "http://smba.trafficmanager.net/amer/",
  ]) {
    const destinations: string[] = []
    const fetcher: typeof fetch = async (input, init) => {
      const { url } = new Request(input, init)
      destinations.push(url)
      if (url === tokenUrl) {
        return Response.json({ access_token: "fake-connector-token", expires_in: 3600 })
      }
      throw new Error("Unexpected connector request")
    }
    const transport = createTeamsTransport(config, fetcher)
    const untrustedTurn = { ...turn, serviceUrl: untrustedUrl }

    await assert.rejects(async () => transport.reply(untrustedTurn, activity), undefined, untrustedUrl)
    await assert.rejects(async () => transport.update(untrustedTurn, postedId, activity), undefined, untrustedUrl)
    assert.ok(destinations.every((url) => url === tokenUrl), `Connector request made for ${untrustedUrl}`)
  }
})
