import assert from "node:assert/strict"
import { after, test } from "node:test"
import { bootDen, field, summary } from "./harness.js"

const den = await bootDen()
after(() => den.close())

test("team responses count the current members after changes and reads", async () => {
  const { orgId, owner } = await den.createOrg(await den.signUp("Team Owner", "team-count-owner@example.test"), "Team count")
  const first = await den.newMember(owner, orgId, "First Member")
  const second = await den.newMember(owner, orgId, "Second Member")
  const call = den.as(owner, orgId)
  const key = "team-count-test"

  function check(response: Awaited<ReturnType<typeof call>>, status: number, ids: string[]) {
    assert.equal(response.status, status, summary(response))
    const actual = field(response.body, "team", "memberIds")
    assert.ok(Array.isArray(actual))
    assert.deepEqual([...actual].sort(), [...ids].sort())
    assert.equal(field(response.body, "team", "memberCount"), ids.length)
  }

  const created = await call("PUT", `/v1/teams/by-key/${key}`, { name: "Team count", memberIds: [] })
  check(created, 201, [])
  const teamId = field(created.body, "team", "id")
  assert.equal(typeof teamId, "string")

  const added = await call("PATCH", `/v1/teams/${teamId}`, { memberIds: [first.memberId, second.memberId, first.memberId] })
  check(added, 200, [first.memberId, second.memberId])
  const renamed = await call("PATCH", `/v1/teams/${teamId}`, { name: "Team count renamed" })
  check(renamed, 200, [first.memberId, second.memberId])
  check(await call("GET", `/v1/teams/${teamId}`), 200, [first.memberId, second.memberId])
  check(await call("GET", `/v1/teams/by-key/${key}`), 200, [first.memberId, second.memberId])
  check(await call("PUT", `/v1/teams/by-key/${key}`, { name: "Team count renamed", memberIds: [second.memberId] }), 200, [second.memberId])
  check(await call("PATCH", `/v1/teams/${teamId}`, { memberIds: [] }), 200, [])
  check(await call("GET", `/v1/teams/${teamId}`), 200, [])
})
