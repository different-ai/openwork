/**
 * notify: a chat, Automation, agent or the CLI sends the person it runs for one message. Den stores it, picks or follows
 * the destinations, delivers, and hands a desktop delivery to exactly one desktop.
 *
 *   caller ─ POST /v1/notifications (or MCP notifyMe) ─▶ Den ─▶ inbox row ─▶ desktop claim | Slack DM | email
 */
import assert from "node:assert/strict"
import { after, test } from "node:test"
import { notificationListSchema, sendNotificationResponseSchema } from "@openwork/types/den/notifications"
import { bootDen, field, summary } from "./harness.js"

const den = await bootDen({ env: { DEN_DEPLOYMENT: "self_hosted" } })
after(() => den.close())
const { db } = await import("../../src/db.js")
const { AutomationRunnerTable } = await import("@openwork-ee/den-db/schema")
const { normalizeDenTypeId } = await import("@openwork-ee/utils/typeid")
const { listDevEmails } = await import("../../src/utils/email/send-email.js")

const { orgId, owner: dana } = await den.createOrg(await den.signUp("Dana Reyes", "dana@acme.test"), "Acme Corp")
const sam = await den.newMember(dana, orgId, "Sam Okafor")
const asDana = den.as(dana, orgId)
const asSam = den.as(sam, orgId)

function send(body: Record<string, unknown>, as = asDana) {
  return as("POST", "/v1/notifications", body)
}

function sent(response: Awaited<ReturnType<typeof send>>) {
  assert.equal(response.status, 200, summary(response))
  return sendNotificationResponseSchema.parse(response.body)
}

async function desktopOnline(memberId: string, at = new Date()) {
  await db.insert(AutomationRunnerTable).values({
    id: `runner-${memberId}-${at.getTime()}`,
    organization_id: normalizeDenTypeId("organization", orgId),
    owner_member_id: normalizeDenTypeId("member", memberId),
    protocol_version: 1,
    supported_execution_targets: ["desktop"],
    app_version: "0.0.0-fixture",
    platform: "darwin",
    concurrency: 1,
    last_seen_at: at,
  })
}

test("with notify off, sending and reading answer 404 feature_disabled", async () => {
  const off = await send({ message: "Release notes are ready." })
  assert.equal(off.status, 404, summary(off))
  assert.equal(field(off.body, "error"), "feature_disabled")
  assert.equal((await asDana("GET", "/v1/notifications")).status, 404)
  assert.equal((await den.setFeature(orgId, "notify", true)).status, 200)
})

test("an inbox message is stored for the caller only and goes nowhere else", async () => {
  const { result, notification } = sent(await send({ message: "Nightly export finished\nAll 12 files are in Drive." }))
  assert.equal(result, "delivered")
  assert.equal(notification.title, "Nightly export finished")
  assert.equal(notification.level, "inbox")
  assert.equal(notification.source, "api")
  assert.deepEqual(notification.deliveries, [])
  const mine = notificationListSchema.parse((await asDana("GET", "/v1/notifications")).body).notifications
  assert.ok(mine.some((entry) => entry.id === notification.id))
  const theirs = notificationListSchema.parse((await asSam("GET", "/v1/notifications")).body).notifications
  assert.equal(theirs.some((entry) => entry.id === notification.id), false)
})

test("the same message, or the same key, is not delivered twice in a day", async () => {
  const first = sent(await send({ message: "Build main is red", key: "build:main", level: "interrupt", via: ["email"] }))
  const emails = listDevEmails("notification").length
  const again = sent(await send({ message: "Build main is still red", key: "build:main", level: "interrupt", via: ["email"] }))
  assert.equal(again.result, "duplicate")
  assert.equal(again.notification.id, first.notification.id)
  assert.equal(listDevEmails("notification").length, emails)
})

test("named destinations are followed exactly and report why one could not be used", async () => {
  const { notification } = sent(await send({ message: "Deploy finished", level: "inbox", via: ["slack", "email", "desktop"] }))
  assert.deepEqual(notification.deliveries, [
    { destination: "slack", status: "skipped", reason: "slack_app_not_installed" },
    { destination: "email", status: "sent", reason: null },
    { destination: "desktop", status: "queued", reason: "desktop_offline" },
  ])
  assert.equal(listDevEmails("notification").at(0)?.to, "dana@acme.test")
  assert.equal(listDevEmails("notification").at(0)?.subject, "Deploy finished")
})

test("the list pages newest first with cursor and nextCursor", async () => {
  const all = notificationListSchema.parse((await asDana("GET", "/v1/notifications")).body)
  assert.ok(all.notifications.length >= 3, "earlier tests stored at least three")
  assert.equal(all.nextCursor, null)
  const first = notificationListSchema.parse((await asDana("GET", "/v1/notifications?limit=2")).body)
  assert.deepEqual(first.notifications.map((entry) => entry.id), all.notifications.slice(0, 2).map((entry) => entry.id))
  assert.ok(first.nextCursor)
  const next = notificationListSchema.parse((await asDana("GET", `/v1/notifications?limit=2&cursor=${first.nextCursor}`)).body)
  assert.deepEqual(next.notifications.map((entry) => entry.id), all.notifications.slice(2, 4).map((entry) => entry.id))
  assert.equal((await asDana("GET", "/v1/notifications?cursor=not*a*cursor")).status, 400)
})

test("an interrupt with no desktop online falls back to Slack, then email", async () => {
  const { notification } = sent(await send({ message: "Your push approval expires in an hour", level: "interrupt", link: "https://app.acme.test/approvals/1" }, asSam))
  assert.deepEqual(notification.deliveries, [
    { destination: "slack", status: "skipped", reason: "slack_app_not_installed" },
    { destination: "email", status: "sent", reason: null },
  ])
})

test("an interrupt with a desktop online goes to one desktop: the first claim shows it, later claims don't", async () => {
  await desktopOnline(dana.memberId)
  const { notification } = sent(await send({ message: "Your agent needs a decision", level: "interrupt" }))
  assert.deepEqual(notification.deliveries, [{ destination: "desktop", status: "queued", reason: null }])
  const claim = (as = asDana) => as("POST", `/v1/notifications/${notification.id}/desktop-claim`)
  assert.equal((await asSam("POST", `/v1/notifications/${notification.id}/desktop-claim`)).status, 404)
  const [a, b] = await Promise.all([claim(), claim()])
  assert.deepEqual([field(a.body, "claimed"), field(b.body, "claimed")].sort(), [false, true])
  const after = notificationListSchema.parse((await asDana("GET", "/v1/notifications")).body).notifications.find((entry) => entry.id === notification.id)
  assert.deepEqual(after?.deliveries, [{ destination: "desktop", status: "sent", reason: null }])
})

test("a chat reaches it as the notifyMe tool, recorded as coming from a tool", async () => {
  const token = await den.mintMcpToken(sam, orgId)
  const found = await den.callMcpTool(token, "search_capabilities", { query: "notify me", limit: 10 })
  assert.match(found.raw, /notifyMe/)
  const called = await den.callMcpTool(token, "execute_capability", { name: "notifyMe", body: { message: "Your report is ready", via: ["desktop"] } })
  assert.equal(called.isError, false, called.raw)
  const notification = sendNotificationResponseSchema.parse(called.body).notification
  assert.equal(notification.source, "tool")
  assert.deepEqual(notification.deliveries, [{ destination: "desktop", status: "queued", reason: "desktop_offline" }])
})

test("bad input is refused before anything is stored", async () => {
  for (const body of [{ message: "" }, { message: "x", link: "http://acme.test" }, { message: "x", via: ["pager"] }, { message: "x", via: [] }]) {
    assert.equal((await send(body)).status, 400, JSON.stringify(body))
  }
})

test("a loop is stopped at ten a minute", async () => {
  const results = []
  for (let index = 0; index < 12; index += 1) results.push(await send({ message: `Loop message ${index}` }, asSam))
  const limited = results.filter((response) => response.status === 429)
  assert.ok(limited.length >= 1, results.map((response) => response.status).join(","))
  assert.equal(field(limited[0]?.body, "error"), "rate_limited")
})
