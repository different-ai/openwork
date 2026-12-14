import assert from "node:assert/strict"
import { test } from "node:test"
import { DenAuthError } from "../den.ts"
import { describeSchedule, graphEnabled, loadOrgGraph } from "./data.ts"
import { buildOrgGraph, nodeId } from "./model.ts"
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
    { id: "p_all", name: "Everyone", audience: { everyone: true, teamIds: [], memberIds: [] }, amountMicroUsd: 50_000_000, timeframe: "week", facts: [["Each person may spend", "$50.00 a week"]] },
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

test("the map leaves shared rules alone on self-hosted Den and when an older Den lacks the endpoint", async () => {
  const selfHosted = fakeOrg({ ...orgBody(), deploymentCapabilities: { deployment: "self_hosted" } })
  const oldServer = fakeOrg({ ...orgBody(), deploymentCapabilities: { version: 1 } })
  const cloudWithOldRoute = fakeOrg()
  for (const den of [selfHosted, oldServer, cloudWithOldRoute]) {
    const result = await loadOrgGraph(den.fetch, SESSION)
    assert.equal(result.enabled, true)
    assert.deepEqual(result.partial, [])
    assert.equal(result.snapshot?.connectors[0]?.memberToolOverrides, undefined)
  }
  assert.equal(selfHosted.calls.includes("GET /v1/org/tool-permissions"), false)
  assert.equal(oldServer.calls.includes("GET /v1/org/tool-permissions"), false)
  assert.equal(cloudWithOldRoute.calls.includes("GET /v1/org/tool-permissions"), true)
})

test("what an agent was told to do never leaves the server", async () => {
  const den = fakeOrg()
  const loaded = await loadOrgGraph(den.fetch, SESSION)
  assert.equal(JSON.stringify(loaded).includes("PRIVATE BRIEF TEXT"), false)
})

test("loads connector sign-in state, tool policy summary, agent budgets, max agents, and member spend", async () => {
  const den = fakeOrg()
  den.responses = {
    "/v1/org/tool-permissions": {
      rules: [
        { id: "r1", subject: { kind: "member", id: "m_dana", name: "Dana" }, connectionId: "c_linear", toolName: "delete_issue", rule: "block", updatedAt: "2026-12-01T00:00:00.000Z" },
      ],
      writtenRules: "",
    },
    "/v1/mcp-connections?scope=manageable": {
      connections: [
        {
          id: "c_linear",
          name: "Linear",
          credentialMode: "per_member",
          connected: true,
          connectedMemberIds: ["m_dana"],
          toolPolicySummary: { allDisabled: false, disabledToolCount: 4 },
          access: { orgWide: false, teamIds: ["t_eng"], memberIds: [] },
        },
      ],
    },
    "/v1/org/personal-agents": {
      policy: { maxAgentsPerMember: 5 },
      items: [
        {
          agent: { id: "a_bugs", name: "Bug triage", ownerMemberId: "m_dana", state: "active" },
          toolPolicy: { connections: { c_linear: "allow" }, tools: { c_linear: { delete_issue: "block" } } },
          spend: { monthMicros: 12_000_000, budgetMicros: 80_000_000, overBudget: false },
          audience: { organization: false, teams: [] },
          sharedWith: [],
        },
      ],
    },
    "/v1/gateway/usage-limits/members/m_dana": {
      memberId: "m_dana",
      state: "within_limit",
      buckets: [{ policyId: "p_all", timeframe: "week", allowanceMicroUsd: 50_000_000, usedMicroUsd: 18_000_000, resetAt: "2026-12-07T00:00:00.000Z", hardLimit: true }],
    },
  }
  const loaded = await loadOrgGraph(den.fetch, SESSION)
  assert.equal(loaded.snapshot?.maxAgentsPerMember, 5)
  assert.deepEqual(loaded.snapshot?.connectors[0]?.connectedMemberIds, ["m_dana"])
  assert.deepEqual(loaded.snapshot?.connectors[0]?.toolPolicy, { allDisabled: false, disabledToolCount: 4 })
  assert.deepEqual(loaded.snapshot?.connectors[0]?.memberToolOverrides?.m_dana, { allDisabled: false, disabledToolCount: 1 })
  assert.deepEqual(loaded.snapshot?.agents[0]?.spend, { monthMicros: 12_000_000, budgetMicros: 80_000_000, overBudget: false })
  assert.equal(loaded.snapshot?.memberSpend?.length, 1)
  assert.equal(loaded.snapshot?.memberSpend?.[0]?.buckets[0]?.usedMicroUsd, 18_000_000)
})

test("a narrowed connector reads its tool list so the map can say how many of the total are allowed", async () => {
  const names = Array.from({ length: 23 }, (_, index) => `tool_${index + 1}`)
  const den = fakeOrg()
  den.responses = {
    "/v1/org/tool-permissions": {
      rules: [
        { id: "r1", subject: { kind: "member", id: "m_dana", name: "Dana Reyes" }, connectionId: "c_linear", toolName: "tool_1", rule: "block" },
        { id: "r2", subject: { kind: "member", id: "m_dana", name: "Dana Reyes" }, connectionId: "c_linear", toolName: "tool_20", rule: "block" },
      ],
    },
    "/v1/mcp-connections?scope=manageable": {
      connections: [
        { id: "c_linear", name: "Linear", connected: true, toolPolicySummary: { allDisabled: false, disabledToolCount: 10 }, access: { orgWide: false, teamIds: ["t_eng"], memberIds: [] } },
        { id: "c_slack", name: "Slack", connected: true, toolPolicySummary: { allDisabled: false, disabledToolCount: 0 }, access: { orgWide: true, teamIds: [], memberIds: [] } },
        { id: "c_notion", name: "Notion", connected: true, toolPolicySummary: { allDisabled: false, disabledToolCount: 2 }, access: { orgWide: true, teamIds: [], memberIds: [] } },
      ],
    },
    "/v1/mcp-connections/c_linear/tools": {
      tools: names.map((name) => ({ name, inputSchema: {} })),
      policy: { allDisabled: false, disabledTools: [...names.slice(0, 9), "tool_removed_upstream"] },
    },
  }
  const loaded = await loadOrgGraph(den.fetch, SESSION)
  assert.deepEqual(loaded.partial, [])
  assert.deepEqual(den.calls.filter((call) => call.endsWith("/tools")).sort(), ["GET /v1/mcp-connections/c_linear/tools", "GET /v1/mcp-connections/c_notion/tools"])

  const [linear, slack, notion] = loaded.snapshot?.connectors ?? []
  assert.deepEqual(linear?.toolPolicy, { allDisabled: false, disabledToolCount: 9, totalToolCount: 23 })
  assert.deepEqual(linear?.memberToolOverrides?.m_dana, { allDisabled: false, disabledToolCount: 10, totalToolCount: 23 })
  assert.deepEqual(slack?.toolPolicy, { allDisabled: false, disabledToolCount: 0 })
  assert.deepEqual(notion?.toolPolicy, { allDisabled: false, disabledToolCount: 2 })

  assert.ok(loaded.snapshot)
  const graph = buildOrgGraph(loaded.snapshot)
  const label = (member: string, connector: string) => graph.guards?.find((guard) => guard.actor === nodeId("member", member) && guard.connector === nodeId("connector", connector))?.label
  assert.equal(label("m_sam", "c_linear"), "14 of 23 tools")
  assert.equal(label("m_dana", "c_linear"), "13 of 23 tools")
  assert.equal(label("m_sam", "c_notion"), "2 tools off")
  assert.equal(label("m_sam", "c_slack"), "all tools")
})

test("an empty tool list is never shown as a total", async () => {
  const den = fakeOrg()
  den.responses = {
    "/v1/mcp-connections?scope=manageable": {
      connections: [{ id: "c_linear", name: "Linear", connected: true, toolPolicySummary: { allDisabled: false, disabledToolCount: 3 }, access: { orgWide: true, teamIds: [], memberIds: [] } }],
    },
    "/v1/mcp-connections/c_linear/tools": { tools: [], policy: { allDisabled: false, disabledTools: ["tool_1", "tool_2", "tool_3"] } },
  }
  const loaded = await loadOrgGraph(den.fetch, SESSION)
  assert.deepEqual(loaded.snapshot?.connectors[0]?.toolPolicy, { allDisabled: false, disabledToolCount: 3 })
})

test("a member without admin permissions is never asked for what they cannot see", async () => {
  const den = fakeOrg(orgBody({ permissions: [], role: "member" }))
  const loaded = await loadOrgGraph(den.fetch, SESSION)
  assert.deepEqual([...den.calls].sort(), ["GET /v1/automations?limit=100", "GET /v1/mcp-connections", "GET /v1/org", "GET /v1/personal-agents?limit=100", "GET /v1/personal-agents?limit=100&cursor=page2"])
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

test("scheduled tasks load with their schedule, including those of agents shared with the viewer", async () => {
  const den = fakeOrg()
  const loaded = await loadOrgGraph(den.fetch, SESSION)
  assert.deepEqual(loaded.partial, [])
  assert.deepEqual(loaded.snapshot?.routines, [
    {
      id: "au_digest",
      name: "Morning bug digest",
      ownerMemberId: "m_dana",
      agentId: "a_bugs",
      paused: false,
      facts: [["Runs", "Weekdays at 9:00"], ["Time zone", "America/Los_Angeles"], ["Next run", "Dec 1, 9:00 AM"], ["Runs on", "OpenWork Cloud"]],
    },
    {
      id: "au_inbox",
      name: "Inbox sweep",
      ownerMemberId: "m_dana",
      agentId: null,
      paused: true,
      facts: [["Runs", "Every day, every 3 hours from 9:00 to 18:00"], ["Time zone", "UTC"], ["Runs on", "Desktop"]],
    },
    {
      id: "au_pipeline",
      name: "Friday pipeline",
      ownerMemberId: "m_priya",
      agentId: "a_sales",
      paused: true,
      facts: [["Status", "Needs attention"], ["Runs", "Every day at 8:30"], ["Time zone", "UTC"], ["Runs on", "OpenWork Cloud"]],
    },
  ])
  assert.ok(den.calls.includes("GET /v1/personal-agents/a_sales/routines"))
  assert.ok(!den.calls.includes("GET /v1/personal-agents/a_bugs/routines"))
  assert.equal(JSON.stringify(loaded).includes("PRIVATE INSTRUCTIONS"), false)
})

test("a schedule reads the way a person would say it", () => {
  assert.equal(describeSchedule({ kind: "weekly", daysOfWeek: [1, 3], hour: 14, minute: 5 }), "Mon, Wed at 14:05")
  assert.equal(describeSchedule({ kind: "interval", everyHours: 1, daysOfWeek: [1, 2, 3, 4, 5], startHour: 0, endHour: 24 }), "Weekdays, every hour from 0:00 to 24:00")
  assert.equal(describeSchedule({ kind: "calendar", edge: "start" }), "Around the start of each meeting")
  assert.equal(describeSchedule({ kind: "once" }), "Once")
  assert.equal(describeSchedule({ kind: "later" }), "")
})

test("permission sets load with who they apply to, only for someone allowed to see them", async () => {
  const den = fakeOrg()
  const loaded = await loadOrgGraph(den.fetch, SESSION)
  assert.deepEqual(loaded.snapshot?.permissionSets, [
    { id: "ps_member", name: "Member permissions", audience: { everyone: true, teamIds: [], memberIds: [] }, facts: [["Applies to", "Everyone"], ["Allows", "12 permissions"]] },
    { id: "ps_admin", name: "Admin permissions", audience: { everyone: false, teamIds: ["t_eng"], memberIds: ["m_dana"] }, facts: [["Applies to", "Admins (1 person)"], ["Allows", "40 permissions"]] },
    { id: "ps_sales", name: "Sales permissions", audience: { everyone: false, teamIds: ["t_sales"], memberIds: ["m_sam"] }, facts: [["Applies to", "2 people"], ["Allows", "7 permissions"]] },
  ])

  const member = fakeOrg(orgBody({ permissions: [], role: "member" }))
  const limited = await loadOrgGraph(member.fetch, SESSION)
  assert.ok(!member.calls.includes("GET /v1/permissions/sets"))
  assert.deepEqual(limited.snapshot?.permissionSets, [])
})

test("scheduled tasks and permission sets that are refused stay empty, and a failure is named", async () => {
  const refused = fakeOrg()
  refused.overrides = { "/v1/automations?limit=100": 403, "/v1/permissions/sets": 404, "/v1/personal-agents/a_sales/routines": 403 }
  const quiet = await loadOrgGraph(refused.fetch, SESSION)
  assert.deepEqual(quiet.partial, [])
  assert.deepEqual(quiet.snapshot?.routines, [])
  assert.deepEqual(quiet.snapshot?.permissionSets, [])

  const broken = fakeOrg()
  broken.overrides = { "/v1/automations?limit=100": 500, "/v1/permissions/sets": 502 }
  const loaded = await loadOrgGraph(broken.fetch, SESSION)
  assert.deepEqual([...loaded.partial].sort(), ["permission sets", "scheduled tasks"])
  assert.equal(loaded.snapshot?.agents.length, 3)
})
