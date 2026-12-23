import assert from "node:assert/strict"
import { after, test } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { readOrganizationFeatureUsage } from "@openwork-ee/den-db/organization-features"
import { bootDen, field, summary } from "./harness.js"

const den = await bootDen({ env: { DEN_WORKBOT_URL: "http://localhost:4200" } })
after(() => den.close())

test("Workbot visual preview reports use only for the authenticated member while enabled", async () => {
  const { db } = await import("../../src/db.js")
  const { owner, orgId } = await den.createOrg(await den.signUp("Workspace Owner"), "Review workspace")
  const token = await den.mintMcpToken(owner, orgId)
  const report = () => den.request(token, "POST", "/v1/workbot/office-visual-review/usage")
  const usage = async () => (await readOrganizationFeatureUsage(db, orgId)).filter((row) => row.featureKey === "officeVisualReview")
  assert.equal((await den.setFeature(orgId, "officeVisualReview", false)).status, 200)
  assert.equal((await report()).status, 404)
  assert.equal((await den.setFeature(orgId, "officeVisualReview", true)).status, 200)
  const session = await den.request(token, "GET", "/v1/workbot/session")
  assert.equal(session.status, 200, summary(session))
  assert.equal(field(session.body, "officeVisualReview"), true)
  assert.deepEqual(await usage(), [])
  const accepted = await report()
  assert.equal(accepted.status, 204, summary(accepted))
  for (let attempt = 0; attempt < 20 && !(await usage()).length; attempt++) await delay(25)
  assert.deepEqual((await usage()).map((row) => row.memberId), [field(session.body, "memberId")])
  assert.equal((await den.setFeature(orgId, "officeVisualReview", false)).status, 200)
  assert.equal((await report()).status, 404)
})
