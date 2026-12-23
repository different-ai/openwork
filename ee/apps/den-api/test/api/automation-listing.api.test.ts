import assert from "node:assert/strict"
import { after, test } from "node:test"
import { AUTOMATION_FREE_MODEL, automationDetailSchema, automationListSchema } from "@openwork/types/automations"
import { bootDen, summary } from "./harness.js"

const den = await bootDen()
after(() => den.close())
const { orgId, owner } = await den.createOrg(await den.signUp("Listing Owner"), "Automation listing tests")
const request = den.as(owner, orgId)
const path = "/v1/automations"

test("rejects a one-character automation cursor with 400", async () => {
  const call = await request("GET", `${path}?limit=1&cursor=x`)
  assert.equal(call.status, 400, summary(call))
})

test("an automation listing cursor retrieves the next page without repeats", async () => {
  const ids: string[] = []
  for (const name of ["Draft reminder", "Review reminder"]) {
    const created = await request("POST", path, {
      name,
      instructions: "Review the draft.",
      schedule: { kind: "daily", timezone: "UTC", hour: 9, minute: 0 },
      model: AUTOMATION_FREE_MODEL,
    })
    assert.equal(created.status, 201, summary(created))
    ids.push(automationDetailSchema.parse(created.body).automation.id)
  }
  const [firstId, secondId] = ids.sort().reverse()

  const first = await request("GET", `${path}?limit=1`)
  assert.equal(first.status, 200, summary(first))
  const firstPage = automationListSchema.parse(first.body)
  assert.deepEqual(firstPage.items.map((item) => item.automation.id), [firstId])
  assert.ok(firstPage.nextCursor)

  const second = await request("GET", `${path}?limit=1&cursor=${encodeURIComponent(firstPage.nextCursor)}`)
  assert.equal(second.status, 200, summary(second))
  const secondPage = automationListSchema.parse(second.body)
  assert.deepEqual(secondPage.items.map((item) => item.automation.id), [secondId])
  assert.equal(secondPage.nextCursor, null)
})
