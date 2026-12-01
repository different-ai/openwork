import assert from "node:assert/strict"
import { test } from "node:test"
import { DenAuthError } from "../den.ts"
import { graphEnabled, loadOrgGraph } from "./data.ts"
import { fakeOrg, orgBody, SESSION } from "./test-org.ts"

test("the map is off unless the organization has it turned on", async () => {
  assert.equal(graphEnabled(orgBody()), true)
  assert.equal(graphEnabled(orgBody({ enabled: false })), false)
  assert.equal(graphEnabled({ features: { orgGraph: "true" } }), false)
  assert.equal(graphEnabled(null), false)

  const den = fakeOrg(orgBody({ enabled: false }))
  const loaded = await loadOrgGraph(den.fetch, SESSION)
  assert.deepEqual(loaded, { enabled: false, snapshot: null, partial: [] })
  assert.deepEqual(den.calls, ["GET /v1/org"])
})

test("an admin sees the whole organization, read with their own session", async () => {
  const den = fakeOrg()
  const loaded = await loadOrgGraph(den.fetch, SESSION)
  assert.equal(loaded.enabled, true)
  assert.deepEqual(loaded.partial, [])
  const snapshot = loaded.snapshot
  assert.ok(snapshot)

  assert.deepEqual(snapshot.org, { id: "org_acme", name: "Acme Corp" })
  assert.equal(snapshot.viewerMemberId, "m_dana")
  assert.deepEqual(snapshot.teams, [{ id: "t_eng", name: "Engineering" }, { id: "t_sales", name: "Sales" }])
  assert.deepEqual(snapshot.members.map((member) => [member.id, member.role, member.teamIds]), [
    ["m_dana", "admin", ["t_eng"]],
    ["m_sam", "member", ["t_eng"]],
    ["m_priya", "owner", ["t_sales"]],
  ])
  assert.deepEqual(snapshot.invitations, [{ id: "i_kim", email: "kim@acme.test", teamIds: [] }])

  assert.deepEqual(snapshot.computers, [
    { id: "d_mac", name: "Dana's MacBook", ownerMemberId: "m_dana", kind: "Desktop", state: "Online", idle: false },
    { id: "d_box", name: "build-box", ownerMemberId: null, kind: "Shared", state: "Paused", idle: true },
    { id: "w_sam", name: "sam-cloud-1", ownerMemberId: "m_sam", kind: "Cloud", state: "Stopped", idle: true },
  ])
  assert.deepEqual(snapshot.models, [
    { id: "ip_anthropic", name: "Anthropic", audience: { everyone: true, teamIds: [], memberIds: [] }, facts: [["Models", "2"]] },
    { id: "ip_bedrock", name: "Amazon Bedrock", audience: { everyone: false, teamIds: ["t_eng"], memberIds: [] }, facts: [["Models", "All supported"], ["State", "Turned off"]] },
  ])
  assert.deepEqual(snapshot.limits, [
    { id: "p_all", name: "Everyone", audience: { everyone: true, teamIds: [], memberIds: [] }, facts: [["Each person may spend", "$50.00 a week"]] },
  ])
  assert.deepEqual(snapshot.connectors, [
    { id: "c_linear", name: "Linear", audience: { everyone: false, teamIds: ["t_eng"], memberIds: [] } },
    { id: "c_slack", name: "Slack", audience: { everyone: true, teamIds: [], memberIds: [] } },
  ])
  assert.deepEqual(snapshot.agents.map((agent) => [agent.id, agent.ownerMemberId, agent.paused, agent.connectorIds]), [
    ["a_bugs", "m_dana", false, ["c_linear"]],
    ["a_notes", "m_sam", true, []],
    ["a_sales", "m_priya", false, []],
  ])
  assert.deepEqual(snapshot.agents[0]?.audience, { everyone: false, teamIds: ["t_eng"], memberIds: ["m_sam"] })
  assert.deepEqual(snapshot.agents[0]?.facts, [["Routines", "2"]])

  assert.ok(den.calls.every((call) => call.startsWith("GET ")))
  assert.ok(den.headers.every((headers) => headers.authorization === "Bearer den_session_token_1" && headers["x-openwork-org-id"] === "org_acme"))
})

test("what an agent was told to do never leaves the server", async () => {
  const den = fakeOrg()
  const loaded = await loadOrgGraph(den.fetch, SESSION)
  assert.equal(JSON.stringify(loaded).includes("PRIVATE BRIEF TEXT"), false)
})

test("a member without admin permissions is never asked for what they cannot see", async () => {
  const den = fakeOrg(orgBody({ permissions: [], role: "member" }))
  const loaded = await loadOrgGraph(den.fetch, SESSION)
  assert.deepEqual([...den.calls].sort(), ["GET /v1/mcp-connections", "GET /v1/org", "GET /v1/personal-agents?limit=100", "GET /v1/personal-agents?limit=100&cursor=page2"])
  assert.deepEqual(loaded.partial, [])
  assert.deepEqual(loaded.snapshot?.computers, [])
  assert.deepEqual(loaded.snapshot?.models, [])
  assert.deepEqual(loaded.snapshot?.limits, [])
  assert.deepEqual(loaded.snapshot?.connectors, [{ id: "c_linear", name: "Linear", audience: { everyone: false, teamIds: [], memberIds: ["m_dana"] } }])
  assert.deepEqual(loaded.snapshot?.agents.map((agent) => agent.id), ["a_bugs", "a_notes"])
})

test("a refusal from the server leaves that part empty without calling it a failure", async () => {
  const den = fakeOrg()
  den.overrides = {
    "/v1/org/computers?page=1&instancePage=1": 403,
    "/v1/gateway/usage-limit-policies": 404,
    "/v1/mcp-connections?scope=manageable": 403,
    "/v1/org/personal-agents": 403,
  }
  const loaded = await loadOrgGraph(den.fetch, SESSION)
  assert.deepEqual(loaded.partial, [])
  assert.deepEqual(loaded.snapshot?.computers, [])
  assert.deepEqual(loaded.snapshot?.limits, [])
  assert.deepEqual(loaded.snapshot?.connectors.map((connector) => [connector.id, connector.audience.memberIds]), [["c_linear", ["m_dana"]]])
  assert.deepEqual(loaded.snapshot?.agents.map((agent) => agent.id), ["a_bugs", "a_notes"])
})

test("a part that fails to load is named, and the rest still shows", async () => {
  const den = fakeOrg()
  den.overrides = { "/v1/org/computers?page=1&instancePage=1": 500, "/v1/inference-providers?scope=manageable": 502 }
  const loaded = await loadOrgGraph(den.fetch, SESSION)
  assert.deepEqual([...loaded.partial].sort(), ["computers", "models"])
  assert.deepEqual(loaded.snapshot?.computers, [])
  assert.equal(loaded.snapshot?.members.length, 3)
  assert.equal(loaded.snapshot?.connectors.length, 2)
})

test("an expired sign-in stops the load instead of showing a partial map", async () => {
  const signedOut = fakeOrg()
  signedOut.overrides = { "/v1/org": 401 }
  await assert.rejects(loadOrgGraph(signedOut.fetch, SESSION), DenAuthError)

  const later = fakeOrg()
  later.overrides = { "/v1/personal-agents?limit=100": 401 }
  await assert.rejects(loadOrgGraph(later.fetch, SESSION), DenAuthError)
})
