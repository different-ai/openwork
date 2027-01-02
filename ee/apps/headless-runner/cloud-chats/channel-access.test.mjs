import assert from "node:assert/strict"
import { once } from "node:events"
import test from "node:test"
import { channelAccess } from "./channel-access.mjs"
import { relayOrigin } from "./den-callback.mjs"
import { callbackRelay } from "./fleet/relay.mjs"

const org = `org_${"o".repeat(26)}`
const owner = `${org}:usr_${"u".repeat(26)}`
const token = "a".repeat(64)
const grant = { memberId: "member", pin: { id: "extension", revision: 1, digest: "b".repeat(64) } }
const path = "/v1/internal/cloud-chats/channel-access"
const direct = { OPENWORK_CHAT_DEN_URL: "http://127.0.0.1:10000", OPENWORK_CHAT_DEN_TOKEN: token }
const hosted = { OPENWORK_CHAT_DEN_URL: relayOrigin, OPENWORK_CHAT_CELL_DIGEST: "digest" }

test("channel access sends only the grant to the authenticated callback", async () => {
  for (const [env, auth] of [[direct, { authorization: `Bearer ${token}` }], [hosted, { "x-openwork-chat-relay": "1" }]]) {
    const requests = []
    const allowed = await channelAccess(env, owner, grant, async (url, init) => {
      requests.push([url, init])
      return Response.json({ allowed: true })
    })
    assert.equal(allowed, true)
    const [[url, init]] = requests
    assert.equal(requests.length, 1)
    assert.equal(url, `${env.OPENWORK_CHAT_DEN_URL}${path}`)
    assert.equal(init.method, "POST")
    assert.equal(init.redirect, "manual")
    assert.ok(init.signal instanceof AbortSignal)
    assert.deepEqual(init.headers, { ...auth, "x-openwork-chat-owner": owner, "content-type": "application/json", accept: "application/json" })
    assert.deepEqual(JSON.parse(init.body), grant)
  }
})

test("channel access fails closed on missing auth, unexpected responses, and transport errors", async () => {
  let calls = 0
  const fetcher = async () => { calls++; return Response.json({ allowed: true }) }
  for (const [env, requestOwner] of [[{}, owner], [{ ...direct, OPENWORK_CHAT_DEN_URL: "https://example.test" }, owner], [direct, "invalid"], [{ OPENWORK_CHAT_DEN_URL: relayOrigin }, owner]]) {
    assert.equal(await channelAccess(env, requestOwner, grant, fetcher), false)
  }
  assert.equal(calls, 0)
  for (const response of [
    Response.json({ allowed: true }, { status: 403 }),
    Response.json({ allowed: true }, { status: 201 }),
    Response.redirect("https://example.test"),
    Response.json({ allowed: false }),
    Response.json({ allowed: "true" }),
    Response.json({ allowed: true, unexpected: true }),
    new Response('{"allowed":true}'),
    new Response("not JSON", { headers: { "content-type": "application/json" } }),
  ]) {
    assert.equal(await channelAccess(direct, owner, grant, async () => response), false)
  }
  assert.equal(await channelAccess(direct, owner, grant, async () => { throw new Error("offline") }), false)
})

test("channel access rejects an approval after its deadline", async t => {
  const controller = new AbortController()
  const timeout = t.mock.method(AbortSignal, "timeout", () => controller.signal)
  const allowed = await channelAccess(direct, owner, grant, async (_url, { signal }) => {
    assert.equal(signal, controller.signal)
    controller.abort()
    return Response.json({ allowed: true })
  })
  assert.equal(timeout.mock.callCount(), 1)
  assert.equal(allowed, false)
})

test("fleet relay forwards only the exact POST using relay-owned credentials", async t => {
  const origin = "http://api-private:10000"
  const requests = []
  const relay = callbackRelay({ origin, org, token, request: async (url, init) => {
    requests.push([url, init.method, init.headers, await new Response(init.body).json()])
    return Response.json({ allowed: true })
  } })
  relay.listen(0, "127.0.0.1")
  t.after(() => relay.close())
  await once(relay, "listening")
  const address = `http://127.0.0.1:${relay.address().port}`
  const headers = { "x-openwork-chat-owner": owner, "x-openwork-chat-relay": "1" }
  for (const [method, target, override] of [
    ["GET", path], ["POST", `${path}/`], ["POST", `${path}?extra=1`], ["POST", `${path}-other`],
    ["POST", path, { authorization: "Bearer caller" }], ["POST", path, { "x-openwork-chat-relay": "0" }],
    ["POST", path, { "x-openwork-chat-owner": `org_${"x".repeat(26)}:${owner.split(":")[1]}` }],
  ]) {
    const response = await fetch(`${address}${target}`, { method, headers: { ...headers, ...override } })
    assert.equal(response.status, 403, `${method} ${target}`)
    await response.text()
  }
  const response = await fetch(`${address}${path}`, { method: "POST", headers, body: JSON.stringify(grant) })
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { allowed: true })
  assert.deepEqual(requests, [[`${origin}${path}`, "POST", {
    authorization: `Bearer ${token}`, "x-openwork-chat-owner": owner,
    "content-type": "application/json", accept: "application/json, text/event-stream",
  }, grant]])
})
