import assert from "node:assert/strict"
import { createHmac } from "node:crypto"
import { after, test } from "node:test"
import { eq } from "@openwork-ee/den-db/drizzle"
import { AutomationRunTable, ListenerDeliveryTable } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { AUTOMATION_CLOUD_DEFAULT_MODEL, automationDetailSchema } from "@openwork/types/automations"
import { bootDen, field, list, summary } from "./harness.js"

const den = await bootDen({ env: { DEN_DEPLOYMENT: "cloud", DEN_HEADLESS_RUNNER_URL: "http://127.0.0.1:9", DEN_HEADLESS_RUNNER_TOKEN: "r".repeat(32) } })
after(() => den.close())

const { db } = await import("../../src/db.js")
const { dispatchListenerDelivery } = await import("../../src/listeners/worker.js")

const { orgId, owner: dana } = await den.createOrg(await den.signUp("Dana Reyes", "dana-routines@acme.test"), "Listener fixture")
const sam = await den.newMember(dana, orgId, "Sam Okafor")
const { orgId: otherOrgId, owner: noor } = await den.createOrg(await den.signUp("Noor Haddad", "noor-routines@acme.test"), "Northstar fixture")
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

const clipAutomation = await cloudAutomation("Clip a pull request")

function post(listenerId: string, body: string, headers: Record<string, string>) {
  return den.request(null, "POST", `/v1/listeners/webhooks/${listenerId}`, { rawBody: body, headers: { "content-type": "application/json", ...headers } })
}

function githubHeaders(secret: string, body: string, event: string, delivery: string) {
  return { "x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`, "x-github-event": event, "x-github-delivery": delivery }
}

async function deliveries(listenerId: string) {
  return db.$primary.select().from(ListenerDeliveryTable).where(eq(ListenerDeliveryTable.listener_id, normalizeDenTypeId("listener", listenerId)))
}

async function drain() {
  for (let i = 0; i < 20 && await dispatchListenerDelivery(); i++) {}
}

test("an owner's event-only routine starts once from a matching signed delivery and never from the scheduler", async () => {
  const { automationRepository } = await import("../../src/automations/repository.js")
  assert.equal((await den.setFeature(orgId, "personalAgents", true)).status, 200)
  const agent = await asDana("POST", "/v1/personal-agents", { name: "Review desk", brief: "Summarize review requests." })
  assert.equal(agent.status, 201, summary(agent))
  const path = `/v1/personal-agents/${field(agent.body, "agent", "id")}`
  const routine = { name: "Review request", instructions: "Summarize the review request.", schedule: { kind: "event" } }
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
