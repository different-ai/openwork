import assert from "node:assert/strict"
import { after, test } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { eq } from "@openwork-ee/den-db/drizzle"
import { OrganizationTable } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { bootDen, field, list, summary, text } from "./harness.js"

const den = await bootDen({ env: { DEN_DEPLOYMENT: "self_hosted", DEN_AUDIT_SELF_HOSTED_ENABLED: "false" } })
after(() => den.close())
const { db } = await import("../../src/db.js")

test("a grandfathered self-hosted Enterprise workspace retains history and exports new changes without granting access to peers", async () => {
  const { owner, orgId } = await den.createOrg(await den.signUp("Owner"), "Audit continuity")
  const member = await den.newMember(owner, orgId, "Member")
  const api = den.as(owner, orgId)
  const restricted = den.as(member, orgId)
  async function plan(source: "manual" | "grandfathered") {
    await db.update(OrganizationTable).set({ metadata: { plan: { tier: "enterprise", source } } })
      .where(eq(OrganizationTable.id, normalizeDenTypeId("organization", orgId)))
  }
  const seen = new Set<string>()
  async function teamEvent(name: string) {
    await den.createTeam(owner, orgId, name, [])
    const deadline = Date.now() + 15_000
    while (true) {
      const result = await api("GET", "/v1/audit/operations?action=team.create.succeeded")
      assert.equal(result.status, 200, summary(result))
      const operation = list(field(result.body, "operations")).map(entry => text(entry.id, "operation id")).find(id => !seen.has(id))
      if (operation) {
        seen.add(operation)
        const events = await api("GET", `/v1/audit/operations/${operation}/events`)
        assert.equal(events.status, 200)
        const created = list(field(events.body, "events")).find(event => event.action === "team.create.succeeded")
        assert.ok(created)
        return text(created.id, "event id")
      }
      assert.ok(Date.now() < deadline, "the change was not captured")
      await delay(200)
    }
  }
  await plan("manual")
  const before = await teamEvent("Retained")
  const original = await api("GET", "/v1/audit/usage")
  const { AUDIT_EXPORT_SETTLE_MS } = await import("../../src/audit/queries.js")
  await delay(AUDIT_EXPORT_SETTLE_MS + 100)
  const firstPage = await api("GET", "/v1/audit/export?limit=1")
  assert.equal(firstPage.status, 200)
  const existingCursor = firstPage.headers.get("x-audit-next-cursor")
  assert.ok(existingCursor)
  await plan("grandfathered")
  const usage = await api("GET", "/v1/audit/usage")
  assert.equal(usage.status, 200, summary(usage))
  assert.equal(field((await api("GET", "/v1/org")).body, "entitlements", "auditLogs"), true)
  const afterChange = await teamEvent("New")
  assert.notEqual(afterChange, before)
  const path = "/v1/audit/export?format=ndjson&action=team.create.succeeded&limit=1"
  assert.deepEqual(field(usage.body, "policy"), field(original.body, "policy"))
  assert.equal(field(usage.body, "captureEnabled"), true)
  const resumed = await api("GET", `/v1/audit/export?limit=100&cursor=${encodeURIComponent(existingCursor)}`)
  assert.equal(resumed.status, 200, summary(resumed))
  assert.equal(resumed.headers.get("x-audit-snapshot-at"), firstPage.headers.get("x-audit-snapshot-at"))
  assert.ok((firstPage.text + resumed.text).includes(before))
  assert.ok(!resumed.text.includes(afterChange))
  await delay(AUDIT_EXPORT_SETTLE_MS + 100)
  const ids: string[] = []
  let cursor: string | null = null
  let pages = 0
  do {
    assert.ok(++pages <= 20, "unexpected export pagination loop")
    const page = await api("GET", cursor ? `${path}&cursor=${encodeURIComponent(cursor)}` : path)
    assert.equal(page.status, 200, summary(page))
    const event = JSON.parse(page.text)
    if (event.action === "team.create.succeeded") ids.push(event.id)
    cursor = page.headers.get("x-audit-next-cursor")
  } while (cursor)
  assert.deepEqual(ids.sort(), [before, afterChange].sort())
  assert.equal((await restricted("GET", path)).status, 403)
  await plan("manual")
  const disabled = await api("PATCH", "/v1/audit/settings", { captureOn: false, expectedRevision: field(usage.body, "policy", "revision") })
  assert.equal(disabled.status, 200, summary(disabled))
  await plan("grandfathered")
  const stillOff = await api("GET", "/v1/audit/usage")
  assert.equal(stillOff.status, 200)
  assert.equal(field(stillOff.body, "captureEnabled"), false)
  assert.equal(field(stillOff.body, "captureOn"), false)
  const csv = await api("GET", "/v1/audit/export?format=csv&action=team.create.succeeded")
  assert.equal(csv.status, 200)
  assert.ok(csv.text.includes(before) && csv.text.includes(afterChange))
  const peer = await den.createOrg(await den.signUp("Peer"), "Unentitled")
  assert.equal((await den.as(peer.owner, peer.orgId)("GET", path)).status, 402)
})
