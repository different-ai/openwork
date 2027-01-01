import assert from "node:assert/strict"
import { after, test } from "node:test"
import { eq } from "@openwork-ee/den-db/drizzle"
import { SlackAssistantEventTable as Event, SlackAssistantInstallationTable as Installation } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { bootDen, field, startFakeHttpServer, summary, text } from "./harness.js"

const path = "/v1/cloud/chats/slack-review"
const origin = "https://chat.example.test"
const input = "Draft a project update"
const team = "TEXAMPLE"
const user = "UEXAMPLE"
const channel = "DEXAMPLE"
const thread = "1900000000.000001"
let session = ""
let ownerKey = ""
let answer = "First answer"
let running = false
const cell = await startFakeHttpServer((req, _raw, res) => {
  const url = new URL(req.url ?? "/", "http://127.0.0.1")
  assert.equal(req.headers["x-openwork-chat-owner"], ownerKey)
  assert.equal(req.method, "GET")
  res.setHeader("content-type", "application/json")
  const prefix = `/api/session/${session}`
  if (url.pathname === "/api/session/active") res.end(JSON.stringify({ data: running ? { [session]: { type: "running" } } : {} }))
  else if (url.pathname === prefix) res.end(JSON.stringify({ data: { id: session, title: "From Slack", model: { id: "local-test", providerID: "openwork" } } }))
  else if (url.pathname === `${prefix}/message`) res.end(JSON.stringify({ data: [
    { id: "msg_reply", type: "assistant", text: answer, time: { created: 2 } },
    { id: "msg_request", type: "user", text: input, time: { created: 1 } },
  ] }))
  else res.writeHead(404).end()
})
const den = await bootDen({ env: {
  DEN_DEPLOYMENT: "cloud", DEN_GATEWAY_ORIGIN: origin, DEN_OPENWORK_WEB_ENABLED: "true",
  DEN_AUDIT_CAPTURE_ENABLED: "true", DEN_AUDIT_SELF_HOSTED_ENABLED: "true",
  DEN_HEADLESS_RUNNER_URL: cell.url, DEN_HEADLESS_RUNNER_TOKEN: "test-runner-token-with-thirty-two-characters",
  OPENWORK_CHAT_CELL_URL: cell.url, OPENWORK_CHAT_CELL_TOKEN: "test-chat-cell", OPENWORK_CHAT_MODEL_ID: "local-test",
} })
after(async () => { await den.close(); await cell.close() })
const { db } = await import("../../src/db.js")
const { createExternalMcpConnection } = await import("../../src/capability-sources/external-mcp-connections.js")
const { upsertConnectedAccount } = await import("../../src/capability-sources/oauth-credentials.js")
const { bindSlackOAuthMember, claimSlackEvent, enqueueSlackEvent, revokeSlackInstallation } = await import("../../src/slack-assistant/repository.js")
const { processSlackEvent } = await import("../../src/slack-assistant/worker.js")
const { fakeLive, fakeSlack } = await import("../slack-fakes.js")

test("linking a DM only permits its sender to review, then explicitly share the approved answer once", async () => {
  const { owner, orgId } = await den.createOrg(await den.signUp("Owner"), "Review")
  const other = await den.newMember(owner, orgId, "Member")
  const separate = await den.createOrg(owner, "Other workspace")
  for (const org of [orgId, separate.orgId]) {
    await den.setFeature(org, "cloudChats", true)
    await den.setFeature(org, "chatAndProjects", true)
  }
  ownerKey = `${orgId}:${owner.userId}`
  const organizationId = normalizeDenTypeId("organization", orgId)
  const memberId = normalizeDenTypeId("member", owner.memberId)
  const connection = await createExternalMcpConnection({
    organizationId, name: "Slack", url: "https://mcp.slack.com/mcp", authType: "oauth", credentialMode: "per_member",
    createdByOrgMembershipId: memberId, access: { orgWide: true, memberIds: [], teamIds: [] },
  })
  const installation = { connectionId: connection.id, organizationId, teamId: team, enabled: true, signingSecret: "test-signing", botToken: "test-token" }
  await db.insert(Installation).values(installation)
  await enqueueSlackEvent(installation, "message", { user, type: "message", channel_type: "im", channel, ts: thread, text: input })
  const event = await claimSlackEvent()
  assert.ok(event)
  const eventId = event.id
  const slack = fakeSlack()
  await processSlackEvent(event, { slack: () => slack.slack, live: fakeLive().source, runner: () => assert.fail("unexpected automatic run") })
  assert.deepEqual(slack.methods(), ["chat.postEphemeral"])
  assert.ok(JSON.stringify(slack.calls[0].body).includes(`${origin}/#slack_review=${eventId}`))
  assert.ok(!JSON.stringify(slack.calls[0].body).includes(input))
  const send = den.as(owner, orgId)
  const read = { eventId, intent: "review" }
  assert.equal((await den.request(null, "POST", path, { body: read, orgId })).status, 401)
  assert.equal((await den.as(separate.owner, separate.orgId)("POST", path, read)).status, 404)
  const unlinked = await send("POST", path, read)
  assert.equal(unlinked.status, 200, summary(unlinked))
  assert.deepEqual(unlinked.body, { state: "connect", connectionId: connection.id })
  await upsertConnectedAccount({ organizationId, orgMembershipId: memberId, providerId: connection.id, accessToken: "test-member" })
  await bindSlackOAuthMember(connection, memberId, () => async () => ({ ok: true, team_id: team, user_id: user }))
  assert.equal(await claimSlackEvent(), null)
  assert.equal((await den.as(other, orgId)("POST", path, read)).status, 404)
  const request = await send("POST", path, read)
  assert.equal(field(request.body, "text"), input, summary(request))
  session = text(field(request.body, "sessionId"), "chat ID")
  const preview = { eventId, intent: "preview", sessionId: session }
  assert.equal((await send("POST", path, { ...preview, sessionId: `ses_${"a".repeat(32)}` })).status, 404)
  assert.equal((await send("POST", path, { ...preview, channel: "COTHER" })).status, 400)
  running = true
  assert.equal((await send("POST", path, preview)).status, 409)
  running = false
  const before = await send("POST", path, preview)
  assert.equal(field(before.body, "text"), answer, summary(before))
  answer = "The reviewed answer"
  const share = { ...preview, intent: "share", reply: field(before.body, "reply") }
  assert.equal((await send("POST", path, share)).status, 409)
  share.reply = field((await send("POST", path, preview)).body, "reply")
  const fetch = globalThis.fetch
  let calls = 0
  globalThis.fetch = (url, init) => {
    if (String(url) !== "https://slack.com/api/chat.postMessage") return fetch(url, init)
    calls++
    assert.deepEqual(JSON.parse(String(init?.body)), { channel, thread_ts: thread, text: answer, mrkdwn: false, parse: "none", unfurl_links: false, unfurl_media: false })
    return Promise.resolve(Response.json({ ok: true, channel, ts: "1900000001.000001" }))
  }
  try {
    const responses = await Promise.all([send("POST", path, share), send("POST", path, share)])
    assert.ok(responses.some(response => field(response.body, "state") === "sent"), responses.map(summary).join(", "))
    assert.deepEqual((await send("POST", path, share)).body, { state: "sent" })
    assert.equal(calls, 1)
    await db.update(Event).set({ status: "web_sending" }).where(eq(Event.id, eventId))
    assert.deepEqual((await send("POST", path, share)).body, { state: "uncertain" })
    assert.equal(calls, 1)
    await revokeSlackInstallation(connection.id)
    assert.equal((await send("POST", path, read)).status, 404)
    const audit = await den.auditStorageText()
    assert.ok(audit.includes("cloud_chat.slack.review.requested"))
    for (const privateValue of [input, answer, "First answer", eventId, thread, session, share.reply]) {
      assert.equal(audit.includes(String(privateValue)), false, "Slack review content reached audit storage")
    }
  } finally { globalThis.fetch = fetch }
})
