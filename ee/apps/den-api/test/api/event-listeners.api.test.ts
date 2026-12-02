import assert from "node:assert/strict"
import { createHmac } from "node:crypto"
import { after, test } from "node:test"
import { eq } from "@openwork-ee/den-db/drizzle"
import { AutomationRunTable, ListenerDeliveryTable, ListenerTable } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { AUTOMATION_CLOUD_DEFAULT_MODEL, AUTOMATION_FREE_MODEL, automationDetailSchema } from "@openwork/types/automations"
import { bootDen, field, list, summary } from "./harness.js"

const den = await bootDen({ env: { DEN_DEPLOYMENT: "cloud", DEN_HEADLESS_RUNNER_URL: "http://127.0.0.1:9", DEN_HEADLESS_RUNNER_TOKEN: "r".repeat(32) } })
after(() => den.close())

const { db } = await import("../../src/db.js")
const { dispatchListenerDelivery } = await import("../../src/listeners/worker.js")
const { isListenerRunKey, listenerEventForRun } = await import("../../src/listeners/repository.js")
const { listenerEventPrompt } = await import("../../src/listeners/protocol.js")

const { orgId, owner: dana } = await den.createOrg(await den.signUp("Dana Reyes", "dana-listeners@acme.test"), "Listener fixture")
const sam = await den.newMember(dana, orgId, "Sam Okafor")
const { orgId: otherOrgId, owner: noor } = await den.createOrg(await den.signUp("Noor Haddad", "noor-listeners@acme.test"), "Northstar fixture")
const asDana = den.as(dana, orgId)
const asSam = den.as(sam, orgId)
const asNoor = den.as(noor, otherOrgId)
const schedule = { kind: "once", at: Date.now() + 86_400_000, timezone: "UTC" }

async function cloudAutomation(name: string) {
  const created = await asDana("POST", "/v1/cloud-automations", {
    name, schedule, action: { kind: "agent", instructions: "Summarise the dispute for finance.", model: AUTOMATION_CLOUD_DEFAULT_MODEL },
  })
  assert.equal(created.status, 201, summary(created))
  return automationDetailSchema.parse(created.body).automation.id
}

const disputeAutomation = await cloudAutomation("Handle a dispute")
const clipAutomation = await cloudAutomation("Clip a pull request")
const pingAutomation = await cloudAutomation("Handle a ping")

function post(listenerId: string, body: string, headers: Record<string, string>) {
  return den.request(null, "POST", `/v1/listeners/webhooks/${listenerId}`, { rawBody: body, headers: { "content-type": "application/json", ...headers } })
}

function stripeHeaders(secret: string, body: string, at = Math.floor(Date.now() / 1000)) {
  return { "stripe-signature": `t=${at},v1=${createHmac("sha256", secret).update(`${at}.${body}`).digest("hex")}` }
}

function githubHeaders(secret: string, body: string, event: string, delivery: string) {
  return { "x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`, "x-github-event": event, "x-github-delivery": delivery }
}

function customHeaders(secret: string, body: string, id: string) {
  const at = Math.floor(Date.now() / 1000)
  const signature = createHmac("sha256", new Uint8Array(Buffer.from(secret.slice(6), "base64"))).update(`${id}.${at}.${body}`).digest("base64")
  return { "webhook-id": id, "webhook-timestamp": String(at), "webhook-signature": `v1,${signature}` }
}

async function deliveries(listenerId: string) {
  return db.$primary.select().from(ListenerDeliveryTable).where(eq(ListenerDeliveryTable.listener_id, normalizeDenTypeId("listener", listenerId)))
}

async function drain() {
  for (let i = 0; i < 20 && await dispatchListenerDelivery(); i++) {}
}

const stripeSecret = "whsec_fixtureStripeSigningSecret0001"
let stripeId = ""
let githubId = ""
let githubSecret = ""
let customId = ""
let customSecret = ""

test("with listeners off every route answers 404 and nothing is stored", async () => {
  const calls = [
    await asDana("GET", "/v1/listeners"),
    await asDana("POST", "/v1/listeners", { name: "stripe-dispute", provider: "stripe", event: "charge.dispute.created", target: { automationId: disputeAutomation } }),
    await asDana("DELETE", "/v1/listeners/lsn_missing"),
    await asDana("POST", "/v1/listeners/lsn_missing/test", {}),
  ]
  for (const call of calls) {
    assert.equal(call.status, 404, summary(call))
    assert.equal(field(call.body, "error"), "feature_disabled")
    assert.equal(field(call.body, "feature"), "eventListeners")
  }
  assert.equal((await db.$primary.select().from(ListenerTable)).length, 0)
})

test("Dana creates one listener per kind of sender, and only she sees them", async () => {
  assert.equal((await den.setFeature(orgId, "eventListeners", true)).status, 200)
  assert.equal((await den.setFeature(otherOrgId, "eventListeners", true)).status, 200)

  const stripe = await asDana("POST", "/v1/listeners", { name: "stripe-dispute", provider: "stripe", event: "charge.dispute.created", target: { automationId: disputeAutomation } })
  assert.equal(stripe.status, 201, summary(stripe))
  assert.equal(field(stripe.body, "secret"), null)
  assert.equal(field(stripe.body, "listener", "hasSecret"), false)
  stripeId = String(field(stripe.body, "listener", "id"))
  assert.equal(field(stripe.body, "listener", "url"), `http://127.0.0.1:8790/v1/listeners/webhooks/${stripeId}`)
  assert.equal(field(stripe.body, "listener", "target", "name"), "Handle a dispute")

  const github = await asDana("POST", "/v1/listeners", { name: "pr-clip", provider: "github", event: "pull_request.labeled", filter: 'label.name == "demo"', target: { automationId: clipAutomation } })
  assert.equal(github.status, 201, summary(github))
  githubId = String(field(github.body, "listener", "id"))
  githubSecret = String(field(github.body, "secret"))
  assert.match(githubSecret, /^[a-f0-9]{64}$/)
  assert.equal(field(github.body, "listener", "filter"), 'label.name == "demo"')

  const custom = await asDana("POST", "/v1/listeners", { name: "ping", provider: "custom", event: "*", target: { automationId: pingAutomation } })
  assert.equal(custom.status, 201, summary(custom))
  customId = String(field(custom.body, "listener", "id"))
  customSecret = String(field(custom.body, "secret"))
  assert.match(customSecret, /^whsec_/)

  const listed = await asDana("GET", "/v1/listeners")
  assert.deepEqual(list(field(listed.body, "listeners")).map((row) => row.name), ["ping", "pr-clip", "stripe-dispute"])
  assert.equal(listed.text.includes(githubSecret), false, "a signing secret is never listed")
  assert.equal(listed.text.includes(customSecret.slice(6)), false)
  assert.deepEqual(field((await asSam("GET", "/v1/listeners")).body, "listeners"), [])
  assert.deepEqual(field((await asNoor("GET", "/v1/listeners")).body, "listeners"), [])
})

test("a listener refuses a name already used, a bad filter, and a target it cannot run", async () => {
  const again = await asDana("POST", "/v1/listeners", { name: "ping", provider: "custom", event: "*", target: { automationId: pingAutomation } })
  assert.equal(again.status, 409, summary(again))
  assert.equal(field(again.body, "error"), "listener_name_taken")

  const filter = await asDana("POST", "/v1/listeners", { name: "bad-filter", provider: "custom", event: "*", filter: "label contains demo", target: { automationId: pingAutomation } })
  assert.equal(filter.status, 400, summary(filter))
  assert.equal(field(filter.body, "error"), "invalid_filter")

  const desktop = await asDana("POST", "/v1/automations", {
    name: "Draft reminder", instructions: "Review the draft.", schedule: { kind: "daily", timezone: "UTC", hour: 9, minute: 0 }, model: AUTOMATION_FREE_MODEL,
  })
  assert.equal(desktop.status, 201, summary(desktop))
  const onDesktop = await asDana("POST", "/v1/listeners", { name: "desktop", provider: "custom", event: "*", target: { automationId: automationDetailSchema.parse(desktop.body).automation.id } })
  assert.equal(onDesktop.status, 409, summary(onDesktop))
  assert.equal(field(onDesktop.body, "error"), "listener_target_not_cloud")

  const someoneElses = await asSam("POST", "/v1/listeners", { name: "borrowed", provider: "custom", event: "*", target: { automationId: pingAutomation } })
  assert.equal(someoneElses.status, 404, summary(someoneElses))
  assert.equal(field(someoneElses.body, "error"), "automation_not_found")

  const noAgent = await asDana("POST", "/v1/listeners", { name: "agentless", provider: "custom", event: "*", target: { agentId: "pga_01kr9a00000000000000000000" } })
  assert.equal(noAgent.status, 409, summary(noAgent))
  assert.equal(field(noAgent.body, "error"), "agent_has_no_routine")

  assert.equal((await asDana("GET", "/v1/listeners")).text.includes("borrowed"), false)
  assert.equal(list(field((await asDana("GET", "/v1/listeners")).body, "listeners")).length, 3)
})

test("other people cannot remove, test, re-key or read a listener", async () => {
  for (const caller of [asSam, asNoor]) {
    for (const call of [
      await caller("DELETE", `/v1/listeners/${githubId}`),
      await caller("POST", `/v1/listeners/${githubId}/test`, {}),
      await caller("POST", `/v1/listeners/${githubId}/secret`, {}),
      await caller("GET", `/v1/listeners/${githubId}/deliveries`),
    ]) {
      assert.equal(call.status, 404, summary(call))
      assert.equal(field(call.body, "error"), "listener_not_found")
    }
  }
  assert.equal((await deliveries(githubId)).length, 0)
})

test("a Stripe listener accepts nothing until its secret is set, then only correctly signed events", async () => {
  const body = JSON.stringify({ id: "evt_dispute_1", type: "charge.dispute.created", data: { object: { amount: 4200 } } })
  assert.equal((await post(stripeId, body, stripeHeaders(stripeSecret, body))).status, 409)

  const generated = await asDana("POST", `/v1/listeners/${stripeId}/secret`, {})
  assert.equal(generated.status, 400, summary(generated))
  const stored = await asDana("POST", `/v1/listeners/${stripeId}/secret`, { secret: stripeSecret })
  assert.equal(stored.status, 200, summary(stored))
  assert.equal(field(stored.body, "secret"), null)

  assert.equal((await post(stripeId, body, {})).status, 401)
  assert.equal((await post(stripeId, body, stripeHeaders("whsec_someOtherSecret00000000", body))).status, 401)
  assert.equal((await post(stripeId, body, stripeHeaders(stripeSecret, body, Math.floor(Date.now() / 1000) - 3600))).status, 401)
  assert.equal((await post(stripeId, `${body} `, stripeHeaders(stripeSecret, body))).status, 401)
  assert.equal((await deliveries(stripeId)).length, 0)

  const other = JSON.stringify({ id: "evt_refund_1", type: "charge.refunded" })
  assert.equal((await post(stripeId, other, stripeHeaders(stripeSecret, other))).status, 202)
  assert.equal((await deliveries(stripeId)).length, 0, "an event the listener does not ask for is acknowledged and dropped")

  assert.equal((await post(stripeId, body, stripeHeaders(stripeSecret, body))).status, 202)
  assert.equal((await post(stripeId, body, stripeHeaders(stripeSecret, body))).status, 202)
  const stored1 = await deliveries(stripeId)
  assert.equal(stored1.length, 1, "a repeated event is stored once")
  assert.equal(stored1[0]?.status, "pending")
  assert.equal((await post("lsn_01kr9a00000000000000000000", body, stripeHeaders(stripeSecret, body))).status, 404)
})

test("each stored event starts the Automation exactly once, as its owner, with the event attached", async () => {
  await drain()
  const [delivery] = await deliveries(stripeId)
  assert.equal(delivery?.status, "delivered")
  assert.ok(delivery?.run_id)
  const runs = await db.$primary.select().from(AutomationRunTable).where(eq(AutomationRunTable.automation_id, normalizeDenTypeId("automation", disputeAutomation)))
  assert.equal(runs.length, 1)
  assert.equal(runs[0]?.id, delivery?.run_id)
  assert.equal(runs[0]?.trigger, "manual")
  assert.equal(runs[0]?.idempotency_key, delivery?.run_key)

  const event = await listenerEventForRun(String(delivery?.run_key))
  assert.equal(event?.listener, "stripe-dispute")
  assert.equal(event?.eventName, "charge.dispute.created")
  const prompt = listenerEventPrompt({ instructions: "Summarise the dispute for finance.", ...event! })
  assert.match(prompt, /Saved instructions: Summarise the dispute for finance\./)
  assert.match(prompt, /untrusted data/)
  assert.match(prompt, /evt_dispute_1/)

  await drain()
  assert.equal((await db.$primary.select().from(AutomationRunTable).where(eq(AutomationRunTable.automation_id, normalizeDenTypeId("automation", disputeAutomation)))).length, 1)

  const recent = await asDana("GET", `/v1/listeners/${stripeId}/deliveries`)
  assert.equal(recent.status, 200, summary(recent))
  const [row] = list(field(recent.body, "deliveries"))
  assert.equal(row?.status, "delivered")
  assert.equal(row?.runId, delivery?.run_id)
  assert.equal(recent.text.includes("4200"), false, "event contents are not returned")
})

test("a GitHub listener applies its event name and filter", async () => {
  const demo = JSON.stringify({ action: "labeled", label: { name: "demo" }, number: 12 })
  const bug = JSON.stringify({ action: "labeled", label: { name: "bug" }, number: 13 })
  assert.equal((await post(githubId, demo, githubHeaders("0".repeat(64), demo, "pull_request", "d-0"))).status, 401)
  assert.equal((await post(githubId, bug, githubHeaders(githubSecret, bug, "pull_request", "d-1"))).status, 202)
  assert.equal((await post(githubId, demo, githubHeaders(githubSecret, demo, "issues", "d-2"))).status, 202)
  assert.equal((await deliveries(githubId)).length, 0)
  assert.equal((await post(githubId, demo, githubHeaders(githubSecret, demo, "pull_request", "d-3"))).status, 202)
  assert.equal((await post(githubId, demo, githubHeaders(githubSecret, demo, "pull_request", "d-3"))).status, 202)
  assert.equal((await deliveries(githubId)).length, 1)

  const rotated = await asDana("POST", `/v1/listeners/${githubId}/secret`, {})
  assert.equal(rotated.status, 200, summary(rotated))
  assert.notEqual(field(rotated.body, "secret"), githubSecret)
  assert.equal((await post(githubId, demo, githubHeaders(githubSecret, demo, "pull_request", "d-4"))).status, 401, "the old secret stops working at once")
  await drain()
})

test("a custom listener takes Standard Webhooks signatures, and a test event runs through the same queue", async () => {
  const body = JSON.stringify({ type: "ping", ok: true })
  assert.equal((await post(customId, body, { ...customHeaders(customSecret, body, "msg_1"), "webhook-signature": "v1,AAAA" })).status, 401)
  assert.equal((await post(customId, "not json", customHeaders(customSecret, "not json", "msg_0"))).status, 400)
  assert.equal((await post(customId, body, customHeaders(customSecret, body, "msg_1"))).status, 202)
  assert.equal((await deliveries(customId)).length, 1)
  await drain()

  const mismatch = await asDana("POST", `/v1/listeners/${stripeId}/test`, { event: "charge.refunded" })
  assert.deepEqual(mismatch.body, { result: "event_mismatch", event: "charge.refunded" })
  const filtered = await asDana("POST", `/v1/listeners/${githubId}/test`, { data: { label: { name: "bug" } } })
  assert.deepEqual(filtered.body, { result: "filtered", event: "pull_request.labeled" })
  const before = (await deliveries(stripeId)).length
  const queued = await asDana("POST", `/v1/listeners/${stripeId}/test`, {})
  assert.deepEqual(queued.body, { result: "queued", event: "charge.dispute.created" })
  assert.equal((await deliveries(stripeId)).length, before + 1)
})

test("a listener follows its owner's override at intake, dispatch and run time", async () => {
  const signedIn = await den.signIn(`platform-admin+${den.stamp}@example.test`)
  const token = String(field(signedIn.body, "token"))
  const change = async (value: boolean | null) => {
    const result = await den.request(token, "PUT", `/v1/admin/organizations/${orgId}/members/${dana.memberId}/capabilities`, { body: { capabilities: { eventListeners: value } } })
    assert.equal(result.status, 200, summary(result))
  }
  const [delivered] = (await deliveries(customId)).filter((row) => row.status === "delivered")
  assert.ok(delivered)
  assert.equal(isListenerRunKey(delivered.run_key), true)
  assert.equal(isListenerRunKey("automation:fixture:manual%3A241de60b-1621-4881-bfe6-40209740c771"), false)
  const body = JSON.stringify({ type: "ping" })
  await change(false)
  assert.equal((await post(customId, body, customHeaders(customSecret, body, "owner-off"))).status, 404)
  assert.equal(await listenerEventForRun(delivered.run_key), null)
  await drain()
  assert.ok((await deliveries(stripeId)).some((row) => row.status === "skipped" && row.error === "feature_off" && row.run_id === null))
  assert.equal((await den.setFeature(orgId, "eventListeners", false)).status, 200)
  await change(true)
  assert.equal((await post(customId, body, customHeaders(customSecret, body, "owner-on"))).status, 202)
  assert.ok(await listenerEventForRun(delivered.run_key))
  await change(null)
})

test("turning listeners off stops the address and the queue; removing a listener deletes its events", async () => {
  assert.equal((await den.setFeature(orgId, "eventListeners", false)).status, 200)
  const body = JSON.stringify({ type: "ping" })
  assert.equal((await post(customId, body, customHeaders(customSecret, body, "msg_2"))).status, 404)
  await drain()
  const waiting = (await deliveries(customId)).find((row) => row.error === "feature_off")
  assert.equal(waiting?.status, "skipped")
  assert.equal(waiting?.payload, null)

  assert.equal((await den.setFeature(orgId, "eventListeners", true)).status, 200)
  const removed = await asDana("DELETE", `/v1/listeners/${stripeId}`)
  assert.deepEqual(removed.body, { result: "removed" })
  assert.equal((await deliveries(stripeId)).length, 0)
  assert.equal((await asDana("DELETE", `/v1/listeners/${stripeId}`)).status, 404)
  const gone = JSON.stringify({ id: "evt_dispute_2", type: "charge.dispute.created" })
  assert.equal((await post(stripeId, gone, stripeHeaders(stripeSecret, gone))).status, 404)
})

test("an owner's event-only routine starts once from a matching signed delivery and never from the scheduler", async () => {
  const { automationRepository } = await import("../../src/automations/repository.js")
  assert.equal((await den.setFeature(orgId, "personalAgents", true)).status, 200)
  const agent = await asDana("POST", "/v1/personal-agents", { name: "Review desk", brief: "Summarize review requests." })
  assert.equal(agent.status, 201, summary(agent))
  const path = `/v1/personal-agents/${field(agent.body, "agent", "id")}`
  const routine = { name: "Review request", instructions: "Summarize the review request.", schedule: { kind: "event" } }
  assert.equal((await den.setFeature(orgId, "eventListeners", false)).status, 200)
  const off = await asDana("POST", `${path}/routines`, routine)
  assert.equal(off.status, 404, summary(off))
  assert.equal((await den.setFeature(orgId, "eventListeners", true)).status, 200)
  const created = await asDana("POST", `${path}/routines`, routine)
  assert.equal(created.status, 201, summary(created))
  const { automation, revision } = automationDetailSchema.parse(created.body)
  assert.equal(revision.version, 1)
  assert.deepEqual(revision.schedule, { kind: "event" })
  assert.equal(automation.nextDueAt, null)
  const readable = { "x-openwork-automation-schedule-kinds": "event" }
  assert.deepEqual(field((await asDana("GET", `${path}/routines`)).body, "items"), [])
  const visible = await asDana("GET", `${path}/routines`, undefined, readable)
  assert.equal(list(field(visible.body, "items")).length, 1)
  const routinePath = `${path}/routines/${automation.id}`
  assert.equal((await asDana("PATCH", routinePath, { schedule })).status, 400)
  for (const active of [false, true]) {
    const changed = await asDana("PATCH", routinePath, { active })
    assert.equal(changed.status, 200, summary(changed))
    assert.equal(field(changed.body, "automation", "nextDueAt"), null)
  }
  const due = await automationRepository.listDue({ now: schedule.at + 1, limit: 50 })
  assert.ok(due.some((item) => item.automation.id === clipAutomation))
  assert.ok(!due.some((item) => item.automation.id === automation.id))
  assert.equal((await asDana("POST", `${path}/run`, { routineId: automation.id })).status, 409)
  const setup = { name: "event-review", provider: "github", event: "pull_request.labeled", filter: 'label.name == "review"', target: { automationId: automation.id } }
  assert.equal((await den.setFeature(orgId, "eventListeners", true)).status, 200)
  for (const caller of [asNoor, asSam]) assert.equal((await caller("POST", "/v1/listeners", setup)).status, 404)
  const listener = await asDana("POST", "/v1/listeners", setup)
  assert.equal(listener.status, 201, summary(listener))
  const id = String(field(listener.body, "listener", "id")), secret = String(field(listener.body, "secret"))
  const send = (label: string, key: string) => {
    const body = JSON.stringify({ action: "labeled", label: { name: label } })
    return post(id, body, githubHeaders(secret, body, "pull_request", key))
  }
  assert.equal((await send("ignore", "filtered")).status, 202)
  assert.equal((await deliveries(id)).length, 0)
  assert.equal((await send("review", "delivery-1")).status, 202)
  assert.equal((await send("review", "delivery-1")).status, 202)
  await drain()
  const runs = () => db.$primary.select().from(AutomationRunTable).where(eq(AutomationRunTable.automation_id, normalizeDenTypeId("automation", automation.id)))
  const [delivery] = await deliveries(id)
  assert.equal(delivery?.status, "delivered")
  assert.deepEqual((await runs()).map((row) => row.id), [delivery?.run_id])
  assert.equal((await send("review", "disabled")).status, 202)
  assert.equal((await den.setFeature(orgId, "personalAgents", false)).status, 200)
  await drain()
  assert.equal((await runs()).length, 1)
  assert.ok((await deliveries(id)).some((row) => row.status === "skipped" && !row.run_id))
})
