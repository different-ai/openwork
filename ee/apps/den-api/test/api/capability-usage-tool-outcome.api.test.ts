import assert from "node:assert/strict"
import { after, test } from "node:test"
import { asc, eq } from "@openwork-ee/den-db/drizzle"
import { CapabilityUsageEventTable as Events } from "@openwork-ee/den-db/schema"
import { createDenTypeId } from "@openwork-ee/utils/typeid"
import { bootDen } from "./harness.js"

const den = await bootDen()
await den.signUp("Usage Fixture")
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
