import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { notificationListSchema, notifyMembersResponseSchema, type NotifyMembersInput } from "@openwork/types/den/notifications"
import { bootDen, field, summary } from "./harness.js"

const den = await bootDen({ env: { DEN_DEPLOYMENT: "self_hosted" } })
after(() => den.close())

const { orgId, owner: dana } = await den.createOrg(await den.signUp("Dana Reyes", "dana@acme.test"), "Acme workspace")
const sam = await den.join(dana, orgId, await den.signUp("Sam Okafor", "sam@acme.test"))
const mila = await den.newMember(dana, orgId, "Mila Chen", "admin")
const other = await den.createOrg(await den.signUp("Rory Ellis", "rory@acme.test"), "Other workspace")
const asDana = den.as(dana, orgId)
const asMila = den.as(mila, orgId)
const asSam = den.as(sam, orgId)
const asRory = den.as(other.owner, other.orgId)

async function setNotify(id: string, enabled: boolean) {
  const response = await den.setFeature(id, "notify", enabled)
  assert.equal(response.status, 200, summary(response))
}

before(async () => {
  await setNotify(orgId, true)
  await setNotify(other.orgId, true)
})

function send(body: NotifyMembersInput, as = asDana) {
  return as("POST", "/v1/notifications/members", body)
}

function sent(response: Awaited<ReturnType<typeof send>>) {
  assert.equal(response.status, 200, summary(response))
  return notifyMembersResponseSchema.parse(response.body)
}

async function inbox(as: typeof asDana) {
  const response = await as("GET", "/v1/notifications")
  assert.equal(response.status, 200, summary(response))
  return notificationListSchema.parse(response.body).notifications
}

test("an owner can notify everyone in their organization, including themselves", async () => {
  const title = "Release notes are ready."
  const message = `${title}\nThe draft is ready to review.`
  assert.deepEqual(sent(await send({ to: "everyone", message })), {
    recipients: 3,
    delivered: 3,
    duplicate: 0,
    rateLimited: 0,
    failed: 0,
    results: [dana, mila, sam].map(({ memberId, name, email }) => ({ memberId, name, email, result: "delivered", deliveries: [] })),
  })

  for (const as of [asDana, asMila, asSam]) {
    const [notification] = await inbox(as)
    assert.ok(notification)
    assert.equal(notification.title, title)
    assert.equal(notification.message, as === asDana ? message : `${message}\n\nFrom Dana Reyes`)
    assert.equal(notification.source, "api")
  }
  assert.deepEqual(await inbox(asRory), [])
})

test("an owner can notify one member by case-insensitive email or by member ID", async () => {
  const others = await Promise.all([inbox(asDana), inbox(asMila)])
  const byEmail = sent(await send({ to: [sam.email.toUpperCase()], message: "Your checklist is ready." }))
  const byId = sent(await send({ to: [sam.memberId], message: "Your schedule is ready." }))
  for (const response of [byEmail, byId]) {
    assert.equal(response.recipients, 1)
    assert.equal(response.delivered, 1)
    assert.deepEqual(response.results.map((result) => result.memberId), [sam.memberId])
  }
  const messages = (await inbox(asSam)).map((entry) => entry.message)
  assert.ok(messages.includes("Your checklist is ready.\n\nFrom Dana Reyes"))
  assert.ok(messages.includes("Your schedule is ready.\n\nFrom Dana Reyes"))
  assert.deepEqual(await Promise.all([inbox(asDana), inbox(asMila)]), others)
})

test("unknown and other-organization recipients reject the entire request without storing anything", async () => {
  const readers = [asDana, asMila, asSam, asRory]
  const previous = await Promise.all(readers.map(inbox))
  const unknown = ["missing@acme.test", other.owner.email, other.owner.memberId]
  const response = await send({ to: [sam.memberId, ...unknown], message: "No one should get this." })
  assert.equal(response.status, 404, summary(response))
  assert.equal(field(response.body, "error"), "member_not_found")
  const reported = field(response.body, "unknown")
  assert.ok(Array.isArray(reported))
  assert.deepEqual(reported.sort(), unknown.sort())
  assert.deepEqual(await Promise.all(readers.map(inbox)), previous)
})

test("a plain member and a plain admin cannot notify other members", async () => {
  const previous = await inbox(asDana)
  for (const as of [asSam, asMila]) {
    const response = await send({ to: [dana.memberId], message: "This is not allowed." }, as)
    assert.equal(response.status, 403, summary(response))
  }
  assert.deepEqual(await inbox(asDana), previous)
})

test("a super admin can notify another member", async () => {
  const promoted = await asDana("POST", `/v1/members/${mila.memberId}/role`, { role: "super-admin" })
  assert.equal(promoted.status, 200, summary(promoted))

  const message = "The workspace calendar was updated."
  const result = sent(await send({ to: [dana.memberId], message }, asMila))
  assert.equal(result.delivered, 1)
  assert.deepEqual(result.results.map((entry) => entry.memberId), [dana.memberId])
  assert.ok((await inbox(asDana)).some((entry) => entry.message === `${message}\n\nFrom Mila Chen`))
})

test("a duplicate for one recipient does not stop delivery to another", async () => {
  const key = "review:checklist"
  const seed = await asSam("POST", "/v1/notifications", { message: "Your checklist is ready.", key })
  assert.equal(seed.status, 200, summary(seed))
  assert.equal(field(seed.body, "result"), "delivered")
  const samBefore = await inbox(asSam)
  const message = "The checklist has been revised."
  const result = sent(await send({ to: [sam.memberId, mila.memberId, mila.email], message, key }))
  assert.deepEqual(result, {
    recipients: 2,
    delivered: 1,
    duplicate: 1,
    rateLimited: 0,
    failed: 0,
    results: [
      { memberId: mila.memberId, email: mila.email, name: mila.name, result: "delivered", deliveries: [] },
      { memberId: sam.memberId, email: sam.email, name: sam.name, result: "duplicate", deliveries: [] },
    ],
  })
  assert.deepEqual(await inbox(asSam), samBefore)
  assert.ok((await inbox(asMila)).some((entry) => entry.message === `${message}\n\nFrom Dana Reyes`))
})

test("an owner can reach notifyMembers through MCP and the notification records that source", async () => {
  const token = await den.mintMcpToken(dana, orgId)
  const found = await den.callMcpTool(token, "search_capabilities", { query: "notify members", limit: 10 })
  assert.match(found.raw, /notifyMembers/)
  const message = "Your report is ready."
  const called = await den.callMcpTool(token, "execute_capability", { name: "notifyMembers", body: { to: [sam.memberId], message } })
  assert.equal(called.isError, false, called.raw)
  assert.equal(notifyMembersResponseSchema.parse(called.body).delivered, 1)
  const notification = (await inbox(asSam)).find((entry) => entry.message === `${message}\n\nFrom Dana Reyes`)
  assert.equal(notification?.source, "tool")
})

test("with notify off, even an owner gets 404 feature_disabled", async () => {
  await setNotify(orgId, false)
  const response = await send({ to: "everyone", message: "Notifications are off." })
  assert.equal(response.status, 404, summary(response))
  assert.equal(field(response.body, "error"), "feature_disabled")
})
