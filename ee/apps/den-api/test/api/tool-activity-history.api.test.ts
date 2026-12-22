import assert from "node:assert/strict"
import { after, test } from "node:test"
import { WorkflowRunTable } from "@openwork-ee/den-db/schema"
import { createDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { bootDen, field, summary } from "./harness.js"

const den = await bootDen({ env: { DEN_DEPLOYMENT: "cloud" } })
after(() => den.close())
const { db } = await import("../../src/db.js")
const org = await den.createOrg(await den.signUp("Activity Owner"), "Activity workspace")
const member = await den.newMember(org.owner, org.orgId, "Activity Member")
const peer = await den.newMember(org.owner, org.orgId, "Activity Peer")
const otherOrg = await den.createOrg(member, "Other activity workspace")
const list = (query = "", token: string | null = member.token) => den.request(token, "GET", `/v1/tool-activity/me${query}`, { orgId: org.orgId })

async function seed(tool: string, membership: string | null, organization = org.orgId, daysAgo = 0, status: "succeeded" | "failed" = "succeeded") {
  const id = createDenTypeId("workflowRun")
  const at = new Date(Date.now() - daysAgo * 86_400_000)
  const calls = [{ name: tool, output: "hiddenNestedValue" }]
  await db.$primary.insert(WorkflowRunTable).values({
    id,
    organization_id: normalizeDenTypeId("organization", organization),
    org_membership_id: membership ? normalizeDenTypeId("member", membership) : null,
    source: "hiddenSource",
    code_digest: "hiddenCodeDigest",
    tool_calls: calls,
    tool_call_count: calls.length,
    status,
    duration_ms: 250,
    started_at: at,
    finished_at: at,
    created_at: at,
    error_message: "hiddenError",
    script_input: { sample: "hiddenInput" },
    validated_result: { sample: "hiddenResult" },
    result_markdown: "hiddenMarkdown",
  })
  return id
}

const recent = await seed("slack.list_channels", member.memberId)
const failed = await seed("gmail.searchMessages", member.memberId, org.orgId, 1, "failed")
const older = await seed("slack.list_archived_channels", member.memberId, org.orgId, 2)
await seed("peer.only", peer.memberId)
await seed("unattributed.only", null)
await seed("expired.only", member.memberId, org.orgId, 31)
// Even a receipt with a mismatched membership cannot cross the organization boundary.
await seed("other_workspace.only", member.memberId, otherOrg.orgId)

function runs(result: Awaited<ReturnType<typeof list>>) {
  assert.equal(result.status, 200, summary(result))
  return field(result.body, "runs") as { id: string }[]
}

test("tool activity is private, signed-in and gated independently of Workflow analytics", async () => {
  assert.equal((await list("", null)).status, 401)
  const off = await list()
  assert.equal(off.status, 404, summary(off))
  assert.equal(field(off.body, "error"), "feature_disabled")
  const enabled = await den.setFeature(org.orgId, "toolActivityHistory", true)
  assert.equal(enabled.status, 200, summary(enabled))
  const result = await list()
  assert.equal(result.headers.get("cache-control"), "private, no-store")
  assert.deepEqual(runs(result).map(({ id }) => id), [recent, failed, older])
  assert.deepEqual(Object.keys(runs(result)[0]).sort(), ["durationMs", "finishedAt", "id", "status", "toolNames"])
  assert.deepEqual(field(runs(result)[0], "toolNames"), ["slack.list_channels"])
  assert.doesNotMatch(JSON.stringify(result.body), /hidden|peer\.only|other_workspace|unattributed|expired/)
  assert.deepEqual(runs(await list("", org.owner.token)), [])
})

test("search uses receipt metadata only, with literal wildcards and stable pagination", async () => {
  const enabled = await den.setFeature(org.orgId, "toolActivityHistory", true)
  assert.equal(enabled.status, 200, summary(enabled))
  for (const [q, expected] of [
    ["SLACK channels", [recent, older]], ["search messages FAILED", [failed]], ["Completed", [recent, older]],
    [failed, [failed]], ["list_channels", [recent]], ["%", []], ["hidden", []], ["peer.only", []],
  ] as const) {
    assert.deepEqual(runs(await list(`?q=${encodeURIComponent(q)}`)).map(({ id }) => id), expected, q)
  }
  const first = await list("?q=slack&limit=1")
  assert.deepEqual(runs(first).map(({ id }) => id), [recent])
  const cursor = field(first.body, "nextCursor")
  assert.equal(typeof cursor, "string")
  const next = await list(`?q=slack&limit=1&cursor=${cursor}`)
  assert.deepEqual(runs(next).map(({ id }) => id), [older])
  assert.equal(field(next.body, "nextCursor"), null)
  assert.equal((await list(`?q=${"x".repeat(121)}`)).status, 400)
  assert.equal((await list("?cursor=bad")).status, 400)
})
