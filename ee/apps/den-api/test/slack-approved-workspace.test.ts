import assert from "node:assert/strict"
import { test } from "node:test"
process.env.DATABASE_URL ??= "mysql://test:test@127.0.0.1:3306/slack_rich_surfaces_unit_test"
process.env.BETTER_AUTH_URL ??= "http://unit.test"
process.env.BETTER_AUTH_SECRET ??= "synthetic-slack-rich-surfaces-unit-test-secret"
process.env.DEN_DB_ENCRYPTION_KEY ??= "synthetic-slack-rich-surfaces-unit-test-encryption-key"
process.env.OPENWORK_DEV_MODE ??= "1"

const { resolveWorkbotDirectMessageTarget } = await import("../src/slack-assistant/direct-message.js")

const member = { organizationId: "org_01k8z5wq0s0000000000000000", userId: "usr_01k8z5wq0s0000000000000000" }
const first = { connectionId: "emc_01k8z5wq0s0000000000000001", teamId: "T11111111" } as const
const approved = { connectionId: "emc_01k8z5wq0s0000000000000002", teamId: "T22222222" } as const

test("an approved channel selects its workspace regardless of installation order", async () => {
  for (const order of [[first, approved], [approved, first]]) {
    const seen: string[] = []
    const result = await resolveWorkbotDirectMessageTarget({ ...member, teamId: approved.teamId }, {
      installations: async () => order,
      linkedSlackUser: async ({ installation }) => { seen.push(installation.teamId); return "U1" },
    })
    assert.deepEqual(seen, [approved.teamId])
    assert.deepEqual(result, { ok: true, ...approved, slackUserId: "U1" })
  }
})

test("a missing or disconnected approved workspace never falls back to another installation", async () => {
  const deps = { installations: async () => [first, approved], linkedSlackUser: async ({ installation }: { installation: { teamId: string } }) => installation.teamId === first.teamId ? "U1" : null }
  assert.deepEqual(await resolveWorkbotDirectMessageTarget({ ...member, teamId: "T33333333" }, deps), { ok: false, reason: "slack_app_not_installed" })
  assert.deepEqual(await resolveWorkbotDirectMessageTarget({ ...member, teamId: approved.teamId }, deps), { ok: false, reason: "member_not_linked" })
  assert.deepEqual(await resolveWorkbotDirectMessageTarget(member, deps), { ok: true, ...first, slackUserId: "U1" })
})
