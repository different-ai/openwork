import assert from "node:assert/strict"
import { after, test } from "node:test"
import { asc, eq } from "@openwork-ee/den-db/drizzle"
import { CapabilityToolOutcomeDailyTable as Daily, CapabilityUsageEventTable as Events } from "@openwork-ee/den-db/schema"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import { bootDen, field, list } from "./harness.js"

const den = await bootDen()
const outsider = await den.signUp("Usage Fixture")
const admin = await den.signUp("Platform Admin", process.env.DEN_BOOTSTRAP_ADMIN_EMAILS)
after(() => den.close())
const { db } = await import("../../src/db.js")
const { observeConnectorCall } = await import("../../src/capability-usage.js")

async function rows(organizationId: string) {
  for (let attempt = 0; attempt < 50; attempt++) {
    const found = await db.$primary.select({ tool: Events.tool_name, outcome: Events.outcome, reason: Events.failure_reason })
      .from(Events).where(eq(Events.organization_id, organizationId)).orderBy(asc(Events.created_at), asc(Events.id))
    if (found.length === 3) return found
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  assert.fail("connector usage rows were not written")
}

test("each connector call records its tool name, and failed calls record why they failed", async () => {
  const organizationId = createDenTypeId("organization")
  const use = { organizationId, orgMembershipId: createDenTypeId("member"), connectionId: "fixture-connection", source: "agent" as const }
  await observeConnectorCall({ ...use, toolName: "list_issues" }, "external", async () => ({ content: [] }))
  await observeConnectorCall({ ...use, toolName: "save_issue" }, "external", async () => ({ isError: true, content: [] }), () => "tool_error")
  await assert.rejects(observeConnectorCall({ ...use, toolName: "x".repeat(200) }, "native", async () => { throw new Error("fixture") }, undefined, () => "timeout"))
  assert.deepEqual(await rows(organizationId), [
    { tool: "list_issues", outcome: "ok", reason: null },
    { tool: "save_issue", outcome: "error", reason: "tool_error" },
    { tool: "x".repeat(128), outcome: "error", reason: "timeout" },
  ])
})

test("platform admins read per-tool failure rates from recent calls and daily rollups; other members can't", async () => {
  const organizationId = createDenTypeId("organization")
  const use = { organizationId, orgMembershipId: createDenTypeId("member"), connectionId: "fixture-connection", source: "agent" as const }
  for (const ok of [true, true, false]) {
    await observeConnectorCall({ ...use, toolName: "fixture_rate_tool" }, "external", async () => ({ isError: !ok, content: [] }), (result) => result.isError ? "provider_error" : null)
  }
  const day = new Date(Math.floor(Date.now() / 86_400_000) * 86_400_000 - 3 * 86_400_000)
  await db.insert(Daily).values({ id: createDenTypeId("capabilityUsageRollup"), bucket_start: day, dimension_key: "fixture-rate-day", kind: "connector_tool",
    tool_name: "fixture_rate_tool", failure_reason: "timeout", call_count: 7, error_count: 7 })
  for (let attempt = 0; attempt < 50; attempt++) {
    const [row] = await db.$primary.select({ id: Events.id }).from(Events).where(eq(Events.organization_id, organizationId)).limit(3).offset(2)
    if (row) break
    await new Promise((resolve) => setTimeout(resolve, 20))
  }

  const adminOrg = await den.createOrg(admin, "Tool Rate Readers")
  const adminToken = await den.mintMcpToken(admin, adminOrg.orgId)
  const outsiderOrg = await den.createOrg(outsider, "Tool Rate Outsiders")
  const outsiderToken = await den.mintMcpToken(outsider, outsiderOrg.orgId)
  const since = new Date(day.getTime() + 3_600_000).toISOString()
  const args = { since, tool: "fixture_rate_tool" }
  const denied = await den.callMcpTool(outsiderToken, "execute_capability", { name: "harness-feedback:tool-outcomes", arguments: args })
  assert.equal(field(denied.body, "error"), "unknown_capability")

  const read = await den.callMcpTool(adminToken, "execute_capability", { name: "harness-feedback:tool-outcomes", arguments: args })
  assert.equal(read.isError, false, read.raw)
  assert.deepEqual(list(field(read.body, "tools")), [
    { tool: "fixture_rate_tool", calls: 10, failures: 8, failureRatePercent: 80, reasons: { timeout: 7, provider_error: 1 } },
  ])
  const recentOnly = await den.callMcpTool(adminToken, "execute_capability", { name: "harness-feedback:tool-outcomes",
    arguments: { ...args, since: new Date(Date.now() - 3_600_000).toISOString() } })
  assert.equal(field(list(field(recentOnly.body, "tools"))[0], "calls"), 3)
  const tooLong = await den.callMcpTool(adminToken, "execute_capability", { name: "harness-feedback:tool-outcomes",
    arguments: { since: new Date(Date.now() - 100 * 86_400_000).toISOString() } })
  assert.equal(tooLong.isError, true)
})
