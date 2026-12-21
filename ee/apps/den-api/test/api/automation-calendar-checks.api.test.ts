import assert from "node:assert/strict"
import { after, test } from "node:test"
import { AUTOMATION_CLOUD_DEFAULT_MODEL, automationDetailSchema } from "@openwork/types/automations"
import { gatewayFixtureEnv, grantGatewayModels, stubPublicModelCatalog } from "./gateway-fixture.js"
import { bootDen, startFakeHttpServer, summary } from "./harness.js"

const MINUTE = 60_000
const TITLE = "Fixture planning title"
const restoreCatalog = stubPublicModelCatalog()
const runner = await startFakeHttpServer((_request, _raw, response) => {
  response.setHeader("content-type", "application/json")
  response.writeHead(201).end(JSON.stringify({ id: "fixture-session", state: "queued", status: "idle", turns: [], messages: [] }))
})
const den = await bootDen({ env: {
  ...gatewayFixtureEnv,
  DEN_DEPLOYMENT: "cloud",
  DEN_HEADLESS_RUNNER_URL: runner.url,
  DEN_HEADLESS_RUNNER_TOKEN: "synthetic-headless-runner-token-for-tests",
} })
after(async () => { await runner.close(); await den.close(); restoreCatalog() })

test("replicas and restarts share one encrypted saved calendar", async () => {
  const { orgId, owner } = await den.createOrg(await den.signUp("Fixture owner"), "Calendar checks fixture")
  await grantGatewayModels(den, owner, orgId, [owner])
  assert.equal((await den.setFeature(orgId, "calendarTriggerSmartChecks", true)).status, 200)
  const created = await den.as(owner, orgId)("POST", "/v1/cloud-automations", {
    name: "Meeting notes",
    schedule: { kind: "calendar", timezone: "UTC", edge: "start", offsetMinutes: -10, rule: { withExternalAttendees: true } },
    action: { kind: "agent", instructions: "Prepare", model: AUTOMATION_CLOUD_DEFAULT_MODEL },
  })
  assert.equal(created.status, 201, summary(created))
  const automationId = automationDetailSchema.parse(created.body).automation.id

  const { AutomationService } = await import("../../src/automations/service.js")
  const { db } = await import("../../src/db.js")
  const { sql } = await import("@openwork-ee/den-db/drizzle")
  const { AutomationOwnerCalendarTable } = await import("@openwork-ee/den-db/schema")
  const start = Date.now() + 1_000
  const meetingStart = start + 30 * MINUTE
  let reads = 0
  const readCalendar = async () => {
    reads += 1
    return { kind: "ok" as const, json: { items: [{
      id: "fixture-meeting", status: "confirmed", summary: TITLE,
      start: { dateTime: new Date(meetingStart).toISOString() }, end: { dateTime: new Date(meetingStart + 30 * MINUTE).toISOString() },
      attendees: [{ email: "owner@example.test", self: true, responseStatus: "accepted" }, { email: "guest@example.com", responseStatus: "accepted" }],
    }] } }
  }
  const replica = () => new AutomationService({ readCalendar })

  const [first, second] = [replica(), replica()]
  await Promise.all([first.tick({ now: start }), second.tick({ now: start })])
  assert.equal(reads, 1, "one replica reads for both")
  const [row] = await db.select().from(AutomationOwnerCalendarTable)
  assert.equal(row?.owner_member_id, owner.memberId)
  assert.equal(row?.checked_at?.getTime(), start)
  assert.match(row?.events ?? "", new RegExp(TITLE))
  const raw = JSON.stringify(await db.execute(sql`select events from automation_owner_calendar`))
  assert.ok(!raw.includes(TITLE), "the saved list is encrypted at rest")

  await replica().tick({ now: start + 4 * MINUTE })
  assert.equal(reads, 1, "a restart uses the saved list")

  const dueAt = meetingStart - 10 * MINUTE
  const started = (await Promise.all([first.tick({ now: dueAt }), second.tick({ now: dueAt })])).flat()
  started.push(...(await Promise.all([first.tick({ now: dueAt + 15_000 }), second.tick({ now: dueAt + 15_000 })])).flat())
  assert.equal(reads, 2, "the run is confirmed once")
  const runs = await den.as(owner, orgId)("GET", `/v1/automations/${automationId}/runs`)
  assert.equal(runs.status, 200, summary(runs))
  assert.equal(new Set(started).size, 1)

  assert.equal((await den.setFeature(orgId, "calendarTriggerSmartChecks", false)).status, 200)
  await replica().tick({ now: dueAt + MINUTE })
  assert.equal((await db.select().from(AutomationOwnerCalendarTable)).length, 0, "turning it off forgets the saved list")
})
