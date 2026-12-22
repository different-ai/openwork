import assert from "node:assert/strict"
import { test } from "node:test"
import { harness, type Route } from "./harness.ts"

const FRIDAY = { kind: "weekly", timezone: "America/New_York", daysOfWeek: [5], hour: 16, minute: 0 }
const MINE = {
  agent: { id: "agent_1", name: "Accounting Bot", state: "active", pausedAt: null },
  revision: { brief: "Close the books every month.", toolPolicy: { connections: { connection_1: "allow" }, tools: {} } },
  role: "owner",
  owner: { memberId: "member_1", name: "Owner" },
  routines: [{ id: "automation_1", name: "Month-end close", state: "active", schedule: FRIDAY, nextDueAt: "2026-12-04T21:00:00.000Z" }],
  spend: { monthMicros: 12_340_000, budgetMicros: 80_000_000, overBudget: false },
}
const SHARED = { ...MINE, agent: { ...MINE.agent, id: "agent_2", name: "Support Bot" }, role: "manager", owner: { memberId: "member_2", name: "Sam" }, routines: [] }
const SOMEONE_ELSES = { agent: { id: "agent_3", name: "Research Bot", state: "active", pausedAt: null }, owner: { memberId: "member_2", name: "Sam" }, routines: [], spend: { monthMicros: 0, budgetMicros: null, overBudget: false } }
const ROUTINE = { automation: { id: "automation_1", name: "Month-end close", state: "active", nextDueAt: "2026-12-04T21:00:00.000Z" }, revision: { schedule: FRIDAY, instructions: "Close the month." } }

function agents(options: { admin?: boolean; given?: Record<string, string> } = {}): Route {
  return (call) => {
    if (call.path === "/v1/personal-agents" && call.method === "GET") return { body: { items: [MINE, SHARED, { ...MINE, agent: { ...MINE.agent, id: "agent_0", state: "archived" } }] } }
    if (call.path === "/v1/personal-agents" && call.method === "POST") {
      const body = call.body as { name: string; brief: string; monthlyBudgetMicros?: number | null }
      return { status: 201, body: { ...MINE, agent: { ...MINE.agent, id: "agent_9", name: body.name }, revision: { brief: body.brief, toolPolicy: { connections: options.given ?? {}, tools: {} } }, routines: [], spend: { monthMicros: 0, budgetMicros: body.monthlyBudgetMicros ?? null, overBudget: false } } }
    }
    if (call.path === "/v1/org/personal-agents") return options.admin === false ? { status: 403, body: { error: "forbidden" } } : { body: { items: [SOMEONE_ELSES, { ...MINE, role: undefined }], policy: {}, monthMicros: 0 } }
    if (call.path === "/v1/personal-agents/agent_1" && call.method === "GET") return { body: MINE }
    if (call.path === "/v1/personal-agents/agent_1" && call.method === "PATCH") return { body: { ...MINE, spend: { ...MINE.spend, budgetMicros: (call.body as { monthlyBudgetMicros: number | null }).monthlyBudgetMicros } } }
    if (call.path === "/v1/personal-agents/agent_1" && call.method === "DELETE") return { body: MINE }
    if (call.path === "/v1/personal-agents/agent_1/routines" && call.method === "GET") return { body: { items: [ROUTINE] } }
    if (call.path === "/v1/personal-agents/agent_1/routines" && call.method === "POST") {
      const body = call.body as { name: string; schedule: unknown; instructions: string }
      return { status: 201, body: { automation: { id: "automation_9", name: body.name, state: "active", nextDueAt: "2026-12-04T21:00:00.000Z" }, revision: { schedule: body.schedule, instructions: body.instructions } } }
    }
    if (call.path === "/v1/personal-agents/agent_2/routines" && call.method === "POST") return { status: 202, body: { request: { id: "request_1" } } }
    if (call.path === "/v1/personal-agents/agent_1/run") return { status: 202, body: { run: { id: "run_1", status: "queued" }, routine: { automation: { name: "Month-end close" } } } }
    if (call.path === "/v1/org/personal-agents/agent_3/pause") return { body: { ...SOMEONE_ELSES, agent: { ...SOMEONE_ELSES.agent, pausedAt: "2026-11-30T00:00:00.000Z" } } }
    if (call.path === "/v1/org/personal-agents/agent_3/resume") return { body: SOMEONE_ELSES }
    if (call.path === "/v1/org/personal-agents/agent_3/budget") return { body: { ...SOMEONE_ELSES, spend: { monthMicros: 0, budgetMicros: (call.body as { monthlyBudgetMicros: number | null }).monthlyBudgetMicros, overBudget: false } } }
    if (call.path === "/v1/org/personal-agents/agent_3/archive") return { body: SOMEONE_ELSES }
    return undefined
  }
}

function setUp(routes: Route, options: { interactive?: boolean } = {}) {
  const cli = harness({ interactive: options.interactive, env: { OPENWORK_API_KEY: "den_key" }, routes })
  return { ...cli, lastJson: () => JSON.parse(cli.out.at(-1) ?? "null"), lastError: () => JSON.parse(cli.err.at(-1) ?? "null") }
}

test("agents list shows your active agents, and the whole organization's with --all", async () => {
  const cli = setUp(agents(), { interactive: true })
  assert.equal(await cli.run("agents", "list"), 0)
  assert.equal(cli.sent("GET", "/v1/personal-agents")[0]?.query, "?limit=100")
  assert.match(cli.out.at(-1) ?? "", /^ID\s+NAME\s+OWNER\s+STATUS\s+SPENT THIS MONTH\s+BUDGET\s+ROUTINES\nagent_1\s+Accounting Bot\s+Owner\s+active\s+\$12\.34\s+\$80\.00 a month\s+Month-end close \(Fri 16:00 America\/New_York\)\nagent_2\s+Support Bot\s+Sam\s+active\s+\$12\.34\s+\$80\.00 a month\s+none$/)
  assert.equal(await cli.run("agents", "list", "--all", "--json"), 0)
  assert.deepEqual(cli.lastJson().agents.map((agent: { name: string; budgetMicros: number | null }) => [agent.name, agent.budgetMicros]), [["Research Bot", null], ["Accounting Bot", 80_000_000]])
})

test("agents create sends the brief, connectors and monthly budget, and says when a connector was not given", async () => {
  const cli = setUp(agents({ given: { connection_1: "allow" } }), { interactive: true })
  assert.equal(await cli.run("agents", "create", "Accounting Bot", "--brief", "Close the books.", "--connectors", "NetSuite, Slack", "--budget", "80"), 0)
  assert.deepEqual(cli.sent("POST", "/v1/personal-agents")[0]?.body, { name: "Accounting Bot", brief: "Close the books.", connectorNames: ["NetSuite", "Slack"], monthlyBudgetMicros: 80_000_000 })
  assert.match(cli.out.at(-1) ?? "", /^Created the agent Accounting Bot \(agent_9\)\. Budget: \$80\.00 a month\.\nIt was given 1 of the 2 connectors you named\./)

  assert.equal(await cli.run("agents", "create", "Accounting Bot"), 1)
  assert.match(cli.err.at(-1) ?? "", /Say what the agent does/)
  assert.equal(cli.sent("POST", "/v1/personal-agents").length, 1)
})

test("agents schedule turns --on and --at into a weekly schedule", async () => {
  const cli = setUp(agents())
  assert.equal(await cli.run("agents", "schedule", "accounting bot", "Month-end close", "--instructions", "Close the month.", "--at", "16:00", "--on", "Friday", "--timezone", "America/New_York"), 0)
  assert.deepEqual(cli.sent("POST", "/v1/personal-agents/agent_1/routines")[0]?.body, { name: "Month-end close", instructions: "Close the month.", schedule: FRIDAY })
  assert.equal(cli.lastJson().routine.schedule, "Fri 16:00 America/New_York")

  assert.equal(await cli.run("agents", "schedule", "agent_1", "Digest", "--instructions", "Summarize.", "--at", "9:05", "--on", "weekdays,sat", "--timezone", "UTC"), 0)
  assert.deepEqual((cli.sent("POST", "/v1/personal-agents/agent_1/routines")[1]?.body as { schedule: unknown }).schedule, { kind: "weekly", timezone: "UTC", daysOfWeek: [1, 2, 3, 4, 5, 6], hour: 9, minute: 5 })

  assert.equal(await cli.run("agents", "schedule", "agent_1", "Digest", "--instructions", "Summarize.", "--at", "09:00", "--timezone", "UTC"), 0)
  assert.deepEqual((cli.sent("POST", "/v1/personal-agents/agent_1/routines")[2]?.body as { schedule: unknown }).schedule, { kind: "daily", timezone: "UTC", hour: 9, minute: 0 })
})

test("agents schedule creates an event-only routine without a clock", async () => {
  const cli = setUp(agents())
  const args = ["agents", "schedule", "agent_1", "Triage", "--instructions", "Summarize.", "--event-only"]
  assert.equal(await cli.run(...args), 0)
  assert.deepEqual(cli.sent("POST", "/v1/personal-agents/agent_1/routines")[0]?.body, { name: "Triage", instructions: "Summarize.", schedule: { kind: "event" } })
  for (const flags of [["--at", "09:00"], ["--on", "Friday"], ["--timezone", "UTC"]]) assert.equal(await cli.run(...args, ...flags), 1)
  assert.equal(cli.sent("POST", "/v1/personal-agents/agent_1/routines").length, 1)
})

test("agents schedule refuses a time or day it cannot read before asking the API", async () => {
  const cli = setUp(agents())
  assert.equal(await cli.run("agents", "schedule", "agent_1", "Digest", "--instructions", "Summarize.", "--at", "4pm"), 1)
  assert.equal(cli.lastError().error, "usage")
  assert.equal(await cli.run("agents", "schedule", "agent_1", "Digest", "--instructions", "Summarize.", "--at", "16:00", "--on", "someday"), 1)
  assert.equal(cli.lastError().error, "usage")
  assert.equal(await cli.run("agents", "schedule", "agent_1", "Digest", "--at", "16:00"), 1)
  assert.equal(cli.lastError().error, "usage")
  assert.equal(cli.calls.length, 0)
})

test("agents schedule on an agent shared with you waits for its owner", async () => {
  const cli = setUp(agents())
  assert.equal(await cli.run("agents", "schedule", "Support Bot", "Digest", "--instructions", "Summarize.", "--at", "09:00", "--timezone", "UTC"), 0)
  assert.equal(cli.lastJson().waitingForOwner, true)
})

test("agents run starts a named routine now", async () => {
  const cli = setUp(agents())
  assert.equal(await cli.run("agents", "run", "Accounting Bot", "--routine", "month-end close"), 0)
  assert.deepEqual(cli.sent("POST", "/v1/personal-agents/agent_1/run")[0]?.body, { routineId: "automation_1" })
  assert.deepEqual([cli.lastJson().runId, cli.lastJson().status], ["run_1", "queued"])
  assert.equal(await cli.run("agents", "run", "Accounting Bot", "--routine", "missing"), 1)
  assert.equal(cli.lastError().error, "unknown_routine")
  assert.equal(await cli.run("agents", "run", "Research Bot"), 1)
  assert.equal(cli.lastError().error, "unknown_agent")
})

test("agents budget sets your own limit on your agent and the admin's limit on someone else's", async () => {
  const cli = setUp(agents())
  assert.equal(await cli.run("agents", "budget", "Accounting Bot", "$20"), 0)
  assert.deepEqual(cli.sent("PATCH", "/v1/personal-agents/agent_1")[0]?.body, { monthlyBudgetMicros: 20_000_000 })
  assert.equal(await cli.run("agents", "budget", "Research Bot", "12.50"), 0)
  assert.deepEqual(cli.sent("PUT", "/v1/org/personal-agents/agent_3/budget")[0]?.body, { monthlyBudgetMicros: 12_500_000 })
  assert.equal(await cli.run("agents", "budget", "Research Bot", "none"), 0)
  assert.deepEqual(cli.sent("PUT", "/v1/org/personal-agents/agent_3/budget")[1]?.body, { monthlyBudgetMicros: null })
  assert.equal(await cli.run("agents", "budget", "Research Bot", "lots"), 1)
  assert.equal(cli.lastError().error, "usage")
})

test("someone who is not an admin cannot reach an agent that is not theirs", async () => {
  const cli = setUp(agents({ admin: false }))
  assert.equal(await cli.run("agents", "budget", "Research Bot", "20"), 1)
  assert.equal(cli.lastError().error, "unknown_agent")
  assert.equal(await cli.run("agents", "pause", "Accounting Bot"), 1)
  assert.equal(cli.lastError().error, "forbidden")
  assert.equal(cli.calls.filter((call) => call.method !== "GET").length, 0)
})

test("agents pause and resume go through the admin routes", async () => {
  const cli = setUp(agents())
  assert.equal(await cli.run("agents", "pause", "Research Bot"), 0)
  assert.equal(cli.lastJson().paused, true)
  assert.equal(await cli.run("agents", "resume", "agent_3"), 0)
  assert.equal(cli.lastJson().paused, false)
  assert.deepEqual(cli.calls.filter((call) => call.method === "POST").map((call) => call.path), ["/v1/org/personal-agents/agent_3/pause", "/v1/org/personal-agents/agent_3/resume"])
})

test("agents archive asks first, and uses the owner's route for your own agent", async () => {
  const cli = setUp(agents())
  assert.equal(await cli.run("agents", "archive", "Accounting Bot"), 1)
  assert.equal(cli.lastError().error, "confirmation_required")
  assert.equal(await cli.run("agents", "archive", "Accounting Bot", "--force"), 0)
  assert.equal(cli.sent("DELETE", "/v1/personal-agents/agent_1").length, 1)
  assert.equal(await cli.run("agents", "archive", "Research Bot", "--force"), 0)
  assert.equal(cli.sent("POST", "/v1/org/personal-agents/agent_3/archive").length, 1)
})

function agentComputer(options: { offered?: boolean; on?: boolean; locked?: boolean } = {}): Route {
  const computer = { connectionId: "computer", name: "Computer", available: true, blocked: !options.on, lockedByOrganization: options.locked === true, tools: [] }
  const connections = [{ connectionId: "connection_1", name: "NetSuite", available: true, blocked: false, lockedByOrganization: false, tools: [] }, ...(options.offered === false ? [] : [computer])]
  return (call) => {
    if (call.path.endsWith("/tools") && call.method === "GET") return { body: { connections, skills: [] } }
    if (call.path === "/v1/personal-agents/agent_2" && call.method === "GET") return { body: SHARED }
    if (call.path === "/v1/personal-agents/agent_2" && call.method === "PATCH") return { status: 202, body: { request: { id: "request_2" } } }
    return agents()(call)
  }
}

test("agents computer turns the agent's own computer on and keeps its other rules", async () => {
  const cli = setUp(agentComputer())
  assert.equal(await cli.run("agents", "computer", "Accounting Bot", "maybe"), 1)
  assert.equal(cli.lastError().error, "usage")
  assert.equal(await cli.run("agents", "computer", "Accounting Bot", "on", "--dry-run"), 0)
  assert.equal(cli.sent("PATCH", "/v1/personal-agents/agent_1").length, 0)
  assert.equal(await cli.run("agents", "computer", "Accounting Bot", "on"), 0)
  assert.deepEqual(cli.sent("PATCH", "/v1/personal-agents/agent_1").map((call) => call.body), [{ toolPolicy: { connections: { connection_1: "allow", computer: "allow" }, tools: {} } }])
  assert.deepEqual(cli.lastJson(), { agent: { id: "agent_1", name: "Accounting Bot" }, computer: true, changed: true, waitingForOwner: false })
})

test("agents computer off blocks it, and changes nothing when it is already that way", async () => {
  const cli = setUp(agentComputer({ on: true }), { interactive: true })
  assert.equal(await cli.run("agents", "computer", "Accounting Bot", "on"), 0)
  assert.equal(cli.out.at(-1), "Accounting Bot already has its own computer. Nothing changed.")
  assert.equal(cli.sent("PATCH", "/v1/personal-agents/agent_1").length, 0)
  assert.equal(await cli.run("agents", "computer", "Accounting Bot", "off"), 0)
  assert.deepEqual(cli.sent("PATCH", "/v1/personal-agents/agent_1").map((call) => call.body), [{ toolPolicy: { connections: { connection_1: "allow", computer: "block" }, tools: {} } }])
  assert.equal(cli.out.at(-1), "Accounting Bot no longer has a computer, from its next run.")
})

test("agents computer refuses when the organization has it off or locked, and waits for the owner of a shared agent", async () => {
  const off = setUp(agentComputer({ offered: false }))
  assert.equal(await off.run("agents", "computer", "Accounting Bot", "on"), 1)
  assert.equal(off.lastError().error, "agent_computers_off")
  const locked = setUp(agentComputer({ locked: true }))
  assert.equal(await locked.run("agents", "computer", "Accounting Bot", "on"), 1)
  assert.equal(locked.lastError().error, "locked_by_organization")
  assert.equal(locked.calls.filter((call) => call.method === "PATCH").length, 0)
  const shared = setUp(agentComputer())
  assert.equal(await shared.run("agents", "computer", "Support Bot", "on"), 0)
  assert.deepEqual(shared.lastJson(), { agent: { id: "agent_2", name: "Support Bot" }, computer: true, changed: false, waitingForOwner: true, request: { id: "request_2" } })
})

const TRACKER_ID = "emc_01hzy3k5m7p9r1t3v5x7z9b2d4"

function agentConnectors(options: { has?: boolean; off?: boolean } = {}): Route {
  let has = options.has === true
  const listed = () => [
    { connectionId: "computer", name: "Computer", available: true, blocked: true, lockedByOrganization: false, tools: [] },
    { connectionId: TRACKER_ID, name: "Acme Tracker", available: true, blocked: !has, lockedByOrganization: false, onlyChosenTools: false, tools: [] },
    { connectionId: "emc_01hzy3k5m7p9r1t3v5x7z9b2d5", name: "Acme Ledger", available: true, blocked: true, lockedByOrganization: true, tools: [] },
  ]
  const off = { status: 404, body: { error: "feature_disabled", feature: "personalAgents", message: "Personal agents are not turned on for this organization." } }
  return (call) => {
    if (call.path.endsWith("/tools") && call.method === "GET") return { body: { connections: listed(), skills: [] } }
    if (call.path === "/v1/personal-agents/agent_1/connectors" && call.method === "POST") {
      if (options.off) return off
      const changed = !has
      has = true
      return { body: { changed, connectionId: TRACKER_ID, name: "Acme Tracker", enabled: true } }
    }
    if (call.path === `/v1/personal-agents/agent_1/connectors/${TRACKER_ID}` && call.method === "DELETE") {
      if (options.off) return off
      const changed = has
      has = false
      return { body: { changed, connectionId: TRACKER_ID, name: "Acme Tracker", enabled: false } }
    }
    if (call.path.startsWith("/v1/personal-agents/agent_2/connectors")) return { status: 202, body: { request: { id: "request_3" } } }
    return agents()(call)
  }
}

test("agents connectors list shows what an agent can use", async () => {
  const cli = setUp(agentConnectors({ has: true }), { interactive: true })
  assert.equal(await cli.run("agents", "connectors", "list", "Accounting Bot"), 0)
  assert.match(cli.out.at(-1) ?? "", /^ID\s+NAME\s+AGENT CAN USE\ncomputer\s+Computer\s+no\nemc_\w+\s+Acme Tracker\s+yes\nemc_\w+\s+Acme Ledger\s+blocked by your organization$/)
  assert.equal(await cli.run("agents", "connectors", "list", "Accounting Bot", "extra"), 1)
  assert.equal(await cli.run("agents", "connectors", "show", "Accounting Bot"), 1)
  assert.equal(await cli.run("agents", "connectors", "list"), 1)
  assert.deepEqual(cli.calls.filter((call) => call.method !== "GET"), [])
})

test("agents connectors add sends one connector by name or id and says when nothing changed", async () => {
  const cli = setUp(agentConnectors())
  assert.equal(await cli.run("agents", "connectors", "add", "Accounting Bot"), 1)
  assert.equal(cli.lastError().error, "usage")
  assert.equal(await cli.run("agents", "connectors", "add", "Accounting Bot", "Acme Tracker", "--dry-run"), 0)
  assert.equal(cli.sent("POST", "/v1/personal-agents/agent_1/connectors").length, 0)
  assert.equal(await cli.run("agents", "connectors", "add", "Accounting Bot", "Acme Tracker"), 0)
  assert.deepEqual(cli.lastJson(), { agent: { id: "agent_1", name: "Accounting Bot" }, connector: { id: TRACKER_ID, name: "Acme Tracker" }, enabled: true, changed: true, waitingForOwner: false })
  assert.equal(await cli.run("agents", "connectors", "add", "agent_1", TRACKER_ID), 0)
  assert.equal(cli.lastJson().changed, false)
  assert.deepEqual(cli.sent("POST", "/v1/personal-agents/agent_1/connectors").map((call) => call.body), [{ name: "Acme Tracker" }, { connectionId: TRACKER_ID }])
  assert.equal(cli.sent("PATCH", "/v1/personal-agents/agent_1").length, 0)
  const words = setUp(agentConnectors({ has: true }), { interactive: true })
  assert.equal(await words.run("agents", "connectors", "add", "Accounting Bot", "Acme Tracker"), 0)
  assert.equal(words.out.at(-1), "Accounting Bot can already use Acme Tracker. Nothing changed.")
})

test("agents connectors remove finds the connector by name, and waits for the owner of a shared agent", async () => {
  const cli = setUp(agentConnectors({ has: true }), { interactive: true })
  assert.equal(await cli.run("agents", "connectors", "remove", "Accounting Bot", "acme  tracker"), 0)
  assert.equal(cli.out.at(-1), "Accounting Bot can no longer use Acme Tracker, from its next run.")
  assert.equal(await cli.run("agents", "connectors", "remove", "Accounting Bot", TRACKER_ID), 0)
  assert.equal(cli.out.at(-1), "Accounting Bot does not use Acme Tracker. Nothing changed.")
  assert.equal(cli.sent("DELETE", `/v1/personal-agents/agent_1/connectors/${TRACKER_ID}`).length, 2)
  const unknown = setUp(agentConnectors())
  assert.equal(await unknown.run("agents", "connectors", "remove", "Accounting Bot", "Acme Payroll"), 1)
  assert.equal(unknown.lastError().error, "unknown_connector")
  assert.deepEqual(unknown.calls.filter((call) => call.method === "DELETE"), [])
  const shared = setUp(agentConnectors())
  assert.equal(await shared.run("agents", "connectors", "add", "Support Bot", "Acme Tracker"), 0)
  assert.deepEqual(shared.lastJson(), { agent: { id: "agent_2", name: "Support Bot" }, connector: { id: null, name: "Acme Tracker" }, enabled: true, changed: false, waitingForOwner: true, request: { id: "request_3" } })
  assert.equal(await shared.run("agents", "connectors", "remove", "Support Bot", "Acme Tracker"), 0)
  assert.equal(shared.lastJson().waitingForOwner, true)
  assert.equal(shared.lastJson().connector.id, TRACKER_ID)
})

test("agents connectors add and remove report that the feature is off", async () => {
  const cli = setUp(agentConnectors({ off: true }))
  assert.equal(await cli.run("agents", "connectors", "add", "Accounting Bot", "Acme Tracker"), 1)
  assert.equal(cli.lastError().error, "feature_disabled")
  assert.equal(await cli.run("agents", "connectors", "remove", "Accounting Bot", TRACKER_ID), 1)
  assert.equal(cli.lastError().error, "feature_disabled")
})

function policy(start: number | null, options: { admin?: boolean } = {}): Route {
  let maxAgentsPerMember = start
  return (call) => {
    if (call.path !== "/v1/org/personal-agent-policy") return undefined
    if (options.admin === false) return { status: 403, body: { error: "forbidden" } }
    if (call.method === "PUT") maxAgentsPerMember = (call.body as { maxAgentsPerMember: number | null }).maxAgentsPerMember
    return { body: { toolPolicy: { connections: {}, tools: {} }, monthlyBudgetMicros: null, shareMode: "everyone", sharedLogins: false, rules: "", maxAgentsPerMember } }
  }
}

test("agents limit shows and sets how many agents each member may have", async () => {
  const cli = setUp(policy(null), { interactive: true })
  assert.equal(await cli.run("agents", "limit"), 0)
  assert.equal(cli.out.at(-1), "Members may have any number of agents.")
  assert.equal(await cli.run("agents", "limit", "5"), 0)
  assert.equal(cli.out.at(-1), "Each member may have 5 agents. Someone at the limit archives an agent before making another; agents people already have are kept.")
  assert.deepEqual(cli.sent("PUT", "/v1/org/personal-agent-policy").map((call) => call.body), [{ maxAgentsPerMember: 5 }])
  assert.equal(await cli.run("agents", "limit", "--json"), 0)
  assert.deepEqual(cli.lastJson(), { maxAgentsPerMember: 5 })
  assert.equal(await cli.run("agents", "limit", "1", "--json"), 0)
  assert.deepEqual(cli.lastJson(), { maxAgentsPerMember: 1 })
  assert.equal(await cli.run("agents", "limit", "none"), 0)
  assert.equal(cli.out.at(-1), "Members may have any number of agents.")
  assert.deepEqual(cli.sent("PUT", "/v1/org/personal-agent-policy").at(-1)?.body, { maxAgentsPerMember: null })
})

test("agents limit refuses anything but a whole number of agents, and sends nothing with --dry-run", async () => {
  const cli = setUp(policy(3))
  for (const value of ["0", "-1", "2.5", "five", "1001"]) {
    assert.equal(await cli.run("agents", "limit", value), 1, value)
    assert.equal(cli.lastError().error, "usage", value)
  }
  assert.equal(await cli.run("agents", "limit", "2", "3"), 1)
  assert.equal(await cli.run("agents", "limit", "4", "--dry-run"), 0)
  assert.deepEqual(cli.lastJson(), { dryRun: true, request: { method: "PUT", path: "/v1/org/personal-agent-policy", body: { maxAgentsPerMember: 4 } } })
  assert.equal(cli.calls.length, 0)
})

test("agents limit is for admins, and says so when the server has no such limit", async () => {
  const member = setUp(policy(3, { admin: false }))
  assert.equal(await member.run("agents", "limit", "9"), 1)
  assert.equal(member.lastError().error, "forbidden")
  const older = setUp((call) => call.path === "/v1/org/personal-agent-policy" ? { body: { rules: "" } } : undefined)
  assert.equal(await older.run("agents", "limit"), 1)
  assert.equal(older.lastError().error, "unsupported")
})

test("agents create passes on why someone at the limit cannot make another agent", async () => {
  const message = "Your organization allows each member 2 agents, and you have that many. Archive one to make room, or ask an admin to raise the limit."
  const cli = setUp((call) => call.method === "POST" ? { status: 409, body: { error: "personal_agent_limit_reached", message } } : undefined)
  assert.equal(await cli.run("agents", "create", "Third Bot", "--brief", "One too many."), 1)
  assert.equal(cli.lastError().error, "personal_agent_limit_reached")
  assert.equal(cli.lastError().message, message)
})

test("agents commands say when agents are not turned on", async () => {
  const cli = setUp(() => ({ status: 404, body: { error: "feature_disabled", message: "Agents are not turned on for this organization." } }))
  assert.equal(await cli.run("agents", "list"), 1)
  assert.deepEqual(cli.lastError(), { error: "feature_disabled", message: "Agents are not turned on for this organization.", details: { error: "feature_disabled", message: "Agents are not turned on for this organization." } })
})

const DESKTOP = { id: "device_1", kind: "desktop", provider: "local", label: "Sam's MacBook", availability: "online", lastSeenAt: "2026-11-30T10:00:00.000Z", owner: { memberId: "member_2", name: "Sam", email: "sam@acme.test", former: false }, shared: false, canRemove: false, canDisconnect: true }
const OLD = { ...DESKTOP, id: "device_2", label: "Old iMac", availability: "disconnected", canRemove: true, canDisconnect: false }
const CLOUD = { id: "worker_1", name: "Cloud", destination: "cloud", status: "healthy", owner: { memberId: "member_1", name: "Owner", email: "owner@acme.test" }, provider: "daytona", lastSeenAt: null }
const SAMS_CLOUD = { ...CLOUD, id: "worker_2", owner: { memberId: "member_2", name: "Sam", email: "sam@acme.test" } }

const computers: Route = (call) => {
  if (call.path === "/v1/org/computers") return { body: { devices: [DESKTOP, OLD], total: 2, instances: [CLOUD, { ...CLOUD, id: "install_1", destination: "local" }] } }
  if (call.path === "/v1/org/computers/device_1/disconnect") return { body: { device: DESKTOP, signedOut: true } }
  if (call.path === "/v1/org/computers/device_2" && call.method === "DELETE") return { status: 204 }
  return undefined
}

test("computers list shows desktops and the cloud computers OpenWork runs", async () => {
  const cli = setUp(computers, { interactive: true })
  assert.equal(await cli.run("computers", "list"), 0)
  assert.match(cli.out.at(-1) ?? "", /^ID\s+NAME\s+KIND\s+OWNER\s+STATUS\s+LAST SEEN\ndevice_1\s+Sam's MacBook\s+desktop\s+sam@acme\.test\s+online\s+2026-11-30T10:00:00\.000Z\ndevice_2\s+Old iMac\s+desktop\s+sam@acme\.test\s+disconnected\s+2026-11-30T10:00:00\.000Z\nworker_1\s+Cloud\s+cloud\s+owner@acme\.test\s+healthy\s+-$/)
})

const TEAM_OF_TEN = Array.from({ length: 10 }, (_, index) => ({ id: `member_${index + 1}`, role: "member", user: { email: `person${index + 1}@acme.test`, name: `Person ${index + 1}` } }))

function computerSetup(have: Set<string>): Route {
  return (call) => {
    if (call.path === "/v1/org" && call.method === "GET") {
      return { body: { organization: { id: "org_1", name: "Acme", slug: "acme" }, currentMember: { role: "owner", permissions: [] }, members: TEAM_OF_TEN, invitations: [], teams: [{ id: "team_1", name: "Design", memberIds: ["member_2", "member_3"] }] } }
    }
    if (call.path === "/v1/org/computers" && call.method === "POST") {
      const memberIds = (call.body as { memberIds: string[] }).memberIds
      if (memberIds.length > 8) return { status: 400, body: { error: "invalid_request" } }
      return { body: { results: memberIds.map((memberId) => {
        const person = { memberId, name: memberId, email: TEAM_OF_TEN.find((member) => member.id === memberId)?.user.email }
        if (memberId === "member_10") return { ...person, result: "skipped", reason: "no_openwork_web" }
        if (have.has(memberId)) return { ...person, result: "exists", computerId: `worker_${memberId}`, status: "healthy" }
        have.add(memberId)
        return { ...person, result: "created", computerId: `worker_${memberId}`, status: "provisioning" }
      }) } }
    }
    return undefined
  }
}

test("computers create gives everyone a cloud computer in batches, and a second run changes nothing", async () => {
  const cli = setUp(computerSetup(new Set(["member_1"])))
  assert.equal(await cli.run("computers", "create"), 1)
  assert.equal(cli.lastError().error, "usage")
  assert.equal(await cli.run("computers", "create", "--everyone", "--dry-run"), 0)
  assert.deepEqual((cli.lastJson() as { requests: { body: { memberIds: string[] } }[] }).requests.map((request) => request.body.memberIds.length), [8, 2])
  assert.equal(cli.calls.filter((call) => call.method === "POST").length, 0)

  assert.equal(await cli.run("computers", "create", "--everyone"), 0)
  const first = cli.lastJson() as { created: number; existing: number; skipped: number; results: { email: string; result: string; reason: string | null }[] }
  assert.deepEqual([first.created, first.existing, first.skipped], [8, 1, 1])
  assert.deepEqual(first.results.at(-1), { memberId: "member_10", email: "person10@acme.test", result: "skipped", reason: "no_openwork_web", computerId: null, status: null })
  assert.deepEqual(cli.calls.filter((call) => call.method === "POST").map((call) => (call.body as { memberIds: string[] }).memberIds.length), [8, 2])

  assert.equal(await cli.run("computers", "create", "--everyone"), 0)
  const second = cli.lastJson() as { created: number; existing: number; skipped: number }
  assert.deepEqual([second.created, second.existing, second.skipped], [0, 9, 1])
})

test("computers create reaches only the teams and people named, and reads plainly in a terminal", async () => {
  const cli = setUp(computerSetup(new Set(["member_2"])), { interactive: true })
  assert.equal(await cli.run("computers", "create", "--teams", "Design", "--members", "person3@acme.test,person10@acme.test"), 0)
  assert.deepEqual(cli.calls.filter((call) => call.method === "POST").map((call) => call.body), [{ memberIds: ["member_2", "member_3", "member_10"] }])
  assert.match(cli.out.at(-1) ?? "", /^MEMBER\s+COMPUTER\s+RESULT\nperson2@acme\.test\s+worker_member_2\s+already has one\nperson3@acme\.test\s+worker_member_3\s+being set up\nperson10@acme\.test\s+-?\s*skipped: no OpenWork Web\n1 set up, 1 already had one, 1 skipped\.$/)
  const piped = setUp(computerSetup(new Set()))
  assert.equal(await piped.run("computers", "create", "--members", "stranger@acme.test"), 1)
  assert.equal(piped.lastError().error, "unknown_member")
  assert.equal(piped.calls.filter((call) => call.method === "POST").length, 0)
})

test("computers create says who has not joined yet", async () => {
  const cli = setUp((call) => call.path === "/v1/org/computers" && call.method === "POST"
    ? { body: { results: [{ memberId: "member_4", result: "not_joined" }] } }
    : computerSetup(new Set())(call), { interactive: true })
  assert.equal(await cli.run("computers", "create", "--members", "person4@acme.test"), 0)
  assert.match(cli.out.at(-1) ?? "", /person4@acme\.test\s+-?\s*skipped: has not joined yet\n0 set up, 0 already had one, 1 skipped\.$/)
})

test("computers create says when admin computer setup is off", async () => {
  const off = { error: "feature_disabled", feature: "adminComputerSetup", message: "This feature is not turned on for this organization." }
  const cli = setUp((call) => call.method === "POST" ? { status: 404, body: off } : computerSetup(new Set())(call))
  assert.equal(await cli.run("computers", "create", "--members", "person1@acme.test"), 1)
  assert.equal(cli.lastError().error, "feature_disabled")
})

function sizedSetup(have: Map<string, string | null>, available: string[]): Route {
  return (call) => {
    if (call.path === "/v1/org/computers" && call.method === "POST") {
      const body = call.body as { memberIds: string[]; size?: string }
      if (body.size && !available.includes(body.size)) {
        return { status: 409, body: { error: "size_unavailable", message: `This deployment has not set up the ${body.size} size. No computer was created.` } }
      }
      return { body: { results: body.memberIds.map((memberId) => {
        const person = { memberId, name: memberId, email: TEAM_OF_TEN.find((member) => member.id === memberId)?.user.email }
        const existing = have.get(memberId)
        if (existing !== undefined) return { ...person, result: "exists", computerId: `worker_${memberId}`, status: "healthy", size: existing }
        have.set(memberId, body.size ?? null)
        return { ...person, result: "created", computerId: `worker_${memberId}`, status: "provisioning", size: body.size ?? null }
      }) } }
    }
    return computerSetup(new Set())(call)
  }
}

test("computers create --size sends the size with every batch and shows the size each computer has", async () => {
  const cli = setUp(sizedSetup(new Map([["member_1", null]]), ["small", "large"]))
  assert.equal(await cli.run("computers", "create", "--everyone", "--size", "huge"), 1)
  assert.equal(cli.lastError().error, "usage")
  assert.equal(cli.calls.length, 0, "an unknown size is refused before anything is sent")

  assert.equal(await cli.run("computers", "create", "--everyone", "--size", "Large", "--dry-run"), 0)
  assert.deepEqual((cli.lastJson() as { requests: { body: { memberIds: string[]; size: string } }[] }).requests.map((request) => [request.body.memberIds.length, request.body.size]), [[8, "large"], [2, "large"]])
  assert.equal(cli.calls.filter((call) => call.method === "POST").length, 0)

  assert.equal(await cli.run("computers", "create", "--everyone", "--size", "large"), 0)
  const answer = cli.lastJson() as { created: number; existing: number; results: { memberId: string; result: string; size: string | null }[] }
  assert.deepEqual([answer.created, answer.existing], [9, 1])
  assert.deepEqual(answer.results.slice(0, 2).map((entry) => [entry.memberId, entry.result, entry.size]), [["member_1", "exists", null], ["member_2", "created", "large"]])
  assert.deepEqual(cli.calls.filter((call) => call.method === "POST").map((call) => (call.body as { size?: string }).size), ["large", "large"])
})

test("computers create --size reads plainly in a terminal and says which computers kept another size", async () => {
  const cli = setUp(sizedSetup(new Map<string, string | null>([["member_2", null], ["member_3", "small"]]), ["small", "large"]), { interactive: true })
  assert.equal(await cli.run("computers", "create", "--members", "person2@acme.test,person3@acme.test,person4@acme.test", "--size", "small"), 0)
  assert.match(cli.out.at(-1) ?? "", /^MEMBER\s+COMPUTER\s+SIZE\s+RESULT\nperson2@acme\.test\s+worker_member_2\s+default\s+already has one\nperson3@acme\.test\s+worker_member_3\s+small\s+already has one\nperson4@acme\.test\s+worker_member_4\s+small\s+being set up\n1 set up, 2 already had one\.\n1 already had a computer of another size, which was not changed\.$/)
})

test("computers create --size says when the size is not set up or sizes are off, and creates nothing", async () => {
  const have = new Map<string, string | null>()
  const cli = setUp(sizedSetup(have, ["small"]))
  assert.equal(await cli.run("computers", "create", "--members", "person1@acme.test", "--size", "medium"), 1)
  assert.equal(cli.lastError().error, "size_unavailable")
  assert.equal(have.size, 0)

  const off = { error: "feature_disabled", feature: "adminComputerSetup", message: "Cloud computer setup is not turned on for this organization." }
  const without = setUp((call) => call.method === "POST" ? { status: 404, body: off } : computerSetup(new Set())(call))
  assert.equal(await without.run("computers", "create", "--members", "person1@acme.test", "--size", "small"), 1)
  assert.deepEqual([without.lastError().error, without.lastError().message], ["feature_disabled", off.message])
})

test("computers create without --size sends no size", async () => {
  const cli = setUp(computerSetup(new Set()))
  assert.equal(await cli.run("computers", "create", "--members", "person1@acme.test"), 0)
  assert.deepEqual(cli.calls.filter((call) => call.method === "POST").map((call) => call.body), [{ memberIds: ["member_1"] }])
  assert.deepEqual(Object.keys((cli.lastJson() as { results: object[] }).results[0] ?? {}).sort(), ["computerId", "email", "memberId", "reason", "result", "status"])
})

const SIZE_LIST = { sizes: [
  { size: "small", available: true, cpu: 1, memoryGb: 2, diskGb: 4 },
  { size: "medium", available: false, cpu: null, memoryGb: null, diskGb: null },
  { size: "large", available: true, cpu: null, memoryGb: null, diskGb: null },
] }

test("computers sizes lists each size and whether the deployment has set it up", async () => {
  const cli = setUp((call) => call.path === "/v1/org/computers/sizes" ? { body: SIZE_LIST } : undefined)
  assert.equal(await cli.run("computers", "sizes"), 0)
  assert.deepEqual(cli.lastJson(), SIZE_LIST)

  const terminal = setUp((call) => call.path === "/v1/org/computers/sizes" ? { body: SIZE_LIST } : undefined, { interactive: true })
  assert.equal(await terminal.run("computers", "sizes"), 0)
  assert.match(terminal.out.at(-1) ?? "", /^SIZE\s+AVAILABLE\s+CPU\s+MEMORY\s+DISK\nsmall\s+yes\s+1\s+2 GB\s+4 GB\nmedium\s+no\s+-\s+-\s+-\nlarge\s+yes\s+-\s+-\s+-\nChoose one with `openwork computers create --size <size>`\. A size marked no has not been set up on this deployment\.$/)

  const none = setUp((call) => call.path === "/v1/org/computers/sizes"
    ? { body: { sizes: SIZE_LIST.sizes.map((entry) => ({ ...entry, available: false, cpu: null, memoryGb: null, diskGb: null })) } }
    : undefined, { interactive: true })
  assert.equal(await none.run("computers", "sizes"), 0)
  assert.match(none.out.at(-1) ?? "", /This deployment has not set up any size\. Cloud computers are created with its default\.$/)

  const off = setUp(() => ({ status: 404, body: { error: "feature_disabled", feature: "adminComputerSetup", message: "Cloud computer setup is not turned on for this organization." } }))
  assert.equal(await off.run("computers", "sizes"), 1)
  assert.deepEqual([off.lastError().error, off.lastError().message], ["feature_disabled", "Cloud computer setup is not turned on for this organization."])
})

test("computers list shows a size column only when the API reports sizes", async () => {
  const sized: Route = (call) => call.path === "/v1/org/computers"
    ? { body: { devices: [DESKTOP], total: 1, instances: [{ ...CLOUD, size: "large" }, { ...SAMS_CLOUD, size: null }] } }
    : undefined
  const cli = setUp(sized, { interactive: true })
  assert.equal(await cli.run("computers", "list"), 0)
  assert.match(cli.out.at(-1) ?? "", /^ID\s+NAME\s+KIND\s+OWNER\s+STATUS\s+SIZE\s+LAST SEEN\ndevice_1\s+Sam's MacBook\s+desktop\s+sam@acme\.test\s+online\s+-\s+2026-11-30T10:00:00\.000Z\nworker_1\s+Cloud\s+cloud\s+owner@acme\.test\s+healthy\s+large\s+-\nworker_2\s+Cloud\s+cloud\s+sam@acme\.test\s+healthy\s+default\s+-$/)
  const piped = setUp(sized)
  assert.equal(await piped.run("computers", "list"), 0)
  assert.deepEqual((piped.lastJson() as { cloud: { id: string; size?: string | null }[] }).cloud.map((computer) => [computer.id, computer.size]), [["worker_1", "large"], ["worker_2", null]])
  const plain = setUp(computers)
  assert.equal(await plain.run("computers", "list"), 0)
  assert.equal("size" in ((plain.lastJson() as { cloud: object[] }).cloud[0] ?? {}), false)
})

test("computers disconnect and remove ask first and only act on what the API allows", async () => {
  const cli = setUp(computers)
  assert.equal(await cli.run("computers", "disconnect", "device_1"), 1)
  assert.equal(cli.lastError().error, "confirmation_required")
  assert.equal(await cli.run("computers", "disconnect", "device_1", "--force"), 0)
  assert.deepEqual(cli.lastJson(), { id: "device_1", label: "Sam's MacBook", disconnected: true, signedOut: true })
  assert.equal(await cli.run("computers", "disconnect", "device_2", "--force"), 1)
  assert.equal(cli.lastError().error, "cannot_disconnect")
  assert.equal(await cli.run("computers", "remove", "device_1", "--force"), 1)
  assert.equal(cli.lastError().error, "cannot_remove")
  assert.equal(await cli.run("computers", "remove", "device_2", "--force"), 0)
  assert.equal(await cli.run("computers", "disconnect", "worker_1", "--force"), 1)
  assert.equal(cli.lastError().error, "unknown_computer")
  assert.deepEqual(cli.calls.filter((call) => call.method !== "GET").map((call) => `${call.method} ${call.path}`), ["POST /v1/org/computers/device_1/disconnect", "DELETE /v1/org/computers/device_2"])
})

const PRIYAS_CLOUD = { ...CLOUD, id: "worker_3", status: "stopped", owner: { memberId: "member_3", name: "Priya", email: "priya@acme.test" } }

function cloudFleet(stop: (id: string) => { status?: number; body: unknown }): Route {
  return (call) => {
    if (call.path === "/v1/org/computers" && call.method === "GET") {
      const secondPage = call.query.includes("instancePage=2")
      return { body: { devices: [DESKTOP], total: 1, instances: secondPage ? [PRIYAS_CLOUD] : [CLOUD, SAMS_CLOUD], instancesTotal: 3 } }
    }
    const stopped = /^\/v1\/org\/computers\/instances\/([^/]+)\/stop$/.exec(call.path)
    if (stopped?.[1] && call.method === "POST") return stop(stopped[1])
    return undefined
  }
}

const stopsIt = (id: string) => ({ body: { result: id === "worker_3" ? "already_stopped" : "stopped", computer: { id, name: "Cloud", status: "stopped", ownerMemberId: "member_2" } } })

test("computers stop finds a cloud computer by id or by its owner, asks first, and stops it", async () => {
  const cli = setUp(cloudFleet(stopsIt))
  assert.equal(await cli.run("computers", "stop", "sam@acme.test"), 1)
  assert.equal(cli.lastError().error, "confirmation_required")
  assert.equal(await cli.run("computers", "stop", "worker_2", "--dry-run"), 0)
  assert.deepEqual(cli.lastJson(), { dryRun: true, request: { method: "POST", path: "/v1/org/computers/instances/worker_2/stop" } })
  assert.equal(cli.calls.filter((call) => call.method !== "GET").length, 0)

  assert.equal(await cli.run("computers", "stop", "Sam@Acme.test", "--force"), 0)
  assert.deepEqual(cli.lastJson(), { id: "worker_2", name: "Cloud", owner: "sam@acme.test", stopped: true, changed: true })
  assert.deepEqual(cli.calls.filter((call) => call.method !== "GET").map((call) => `${call.method} ${call.path}`), ["POST /v1/org/computers/instances/worker_2/stop"])
  assert.ok(cli.sent("GET", "/v1/org/computers").every((call) => call.query.includes("instanceDestination=cloud")))
})

test("computers stop reads plainly in a terminal, and a computer that is already stopped needs no confirmation", async () => {
  const cli = setUp(cloudFleet(stopsIt), { interactive: true })
  assert.equal(await cli.run("computers", "stop", "worker_1"), 1)
  assert.equal(cli.err.at(-1), "Error: Aborted.")
  assert.equal(await cli.run("computers", "stop", "worker_1", "--force"), 0)
  assert.equal(cli.out.at(-1), "Stopped Cloud (owner@acme.test). It starts again the next time it is needed.")
  assert.equal(await cli.run("computers", "stop", "priya@acme.test"), 0)
  assert.equal(cli.out.at(-1), "Cloud (priya@acme.test) was already stopped. Nothing changed.")
})

test("computers stop refuses a name several computers share, a desktop and a computer nobody has", async () => {
  const cli = setUp(cloudFleet(stopsIt))
  assert.equal(await cli.run("computers", "stop", "Cloud", "--force"), 1)
  assert.equal(cli.lastError().error, "ambiguous_computer")
  assert.match(cli.lastError().message, /^3 cloud computers match "Cloud"/)
  assert.equal(await cli.run("computers", "stop", "device_1", "--force"), 1)
  assert.equal(cli.lastError().error, "unknown_computer")
  assert.equal(await cli.run("computers", "stop", "kim@acme.test", "--force"), 1)
  assert.equal(cli.lastError().error, "unknown_computer")
  assert.equal(await cli.run("computers", "stop"), 1)
  assert.equal(cli.lastError().error, "usage")
  assert.equal(cli.calls.filter((call) => call.method !== "GET").length, 0)
})

test("computers stop passes on why the API refused", async () => {
  const off = { error: "feature_disabled", feature: "adminComputerStop", message: "Stopping cloud computers is not turned on for this organization." }
  const disabled = setUp(cloudFleet(() => ({ status: 404, body: off })))
  assert.equal(await disabled.run("computers", "stop", "worker_2", "--force"), 1)
  assert.deepEqual([disabled.lastError().error, disabled.lastError().message], ["feature_disabled", off.message])

  const busy = { error: "computer_busy", message: "This computer is in the middle of work. Try again when it has finished." }
  const working = setUp(cloudFleet(() => ({ status: 409, body: busy })))
  assert.equal(await working.run("computers", "stop", "worker_2", "--force"), 1)
  assert.deepEqual([working.lastError().error, working.lastError().message], ["computer_busy", busy.message])
})

const ACME = [
  { id: "member_1", role: "owner", user: { email: "dana@acme.test", name: "Dana Reyes" } },
  { id: "member_2", role: "member", user: { email: "sam@acme.test", name: "Sam Okafor" } },
  { id: "member_3", role: "member", user: { email: "priya@acme.test", name: "Priya Nair" } },
]
const GRANTS_OFF = { error: "feature_disabled", feature: "computerGrants", message: "Shared computer grants are not turned on for this organization." }

type FakeGrant = { memberId: string; kind: string; name: string | null; email: string | null; agentId: string | null; grantedAt: string; grantedByMemberId: string }

// A stand-in for the shared computer routes: computers by name, and who each one is granted to.
type FakeTeamGrant = { teamId: string; name: string; members: number; grantedAt: string; grantedByMemberId: string }
const DATA_TEAM = { id: "team_data", name: "Data", memberIds: ["member_2", "member_3"] }

function sharedFleet(state: { computers: Map<string, string | null>; grants: Map<string, FakeGrant[]>; teams: Map<string, FakeTeamGrant[]> }, sizesOn = false): Route {
  const idOf = (name: string) => `worker_${name}`
  const view = (name: string) => ({
    id: idOf(name), name, status: "stopped", grants: state.grants.get(name)?.length ?? 0, teamGrants: state.teams.get(name)?.length ?? 0, createdAt: "2026-11-30T10:00:00.000Z",
    ...(sizesOn ? { size: state.computers.get(name) ?? null } : {}),
  })
  return (call) => {
    if (call.path === "/v1/org" && call.method === "GET") {
      return { body: { organization: { id: "org_1", name: "Acme Corp", slug: "acme" }, currentMember: { role: "owner", permissions: [] }, members: ACME, invitations: [], teams: [DATA_TEAM] } }
    }
    if (call.path === "/v1/org/computers/shared" && call.method === "GET") return { body: { computers: [...state.computers.keys()].map(view) } }
    if (call.path === "/v1/org/computers/shared" && call.method === "POST") {
      const body = call.body as { name: string; size?: string }
      if (state.computers.has(body.name)) return { body: { result: "exists", computer: view(body.name) } }
      state.computers.set(body.name, body.size ?? null)
      return { body: { result: "created", computer: view(body.name) } }
    }
    const [, teamComputerId, teamId] = call.path.match(/^\/v1\/org\/computers\/shared\/([^/]+)\/team-grants(?:\/([^/]+))?$/) ?? []
    const teamComputer = [...state.computers.keys()].find((entry) => idOf(entry) === teamComputerId)
    if (teamComputerId && teamComputer) {
      const held = state.teams.get(teamComputer) ?? []
      if (call.method === "DELETE") {
        state.teams.set(teamComputer, held.filter((entry) => entry.teamId !== teamId))
        return { body: { result: held.some((entry) => entry.teamId === teamId) ? "revoked" : "not_granted", computer: view(teamComputer), teamId } }
      }
      const wantedTeam = (call.body as { teamId: string }).teamId
      const already = held.find((entry) => entry.teamId === wantedTeam)
      const grant = already ?? { teamId: wantedTeam, name: DATA_TEAM.name, members: DATA_TEAM.memberIds.length, grantedAt: "2026-11-30T11:00:00.000Z", grantedByMemberId: "member_1" }
      if (!already) state.teams.set(teamComputer, [...held, grant])
      return { body: { result: already ? "exists" : "granted", computer: view(teamComputer), grant } }
    }
    const [, id, memberId] = call.path.match(/^\/v1\/org\/computers\/shared\/([^/]+)\/grants(?:\/([^/]+))?$/) ?? []
    const name = [...state.computers.keys()].find((entry) => idOf(entry) === id)
    if (!id) return agents()(call)
    if (!name) return { status: 404, body: { error: "computer_not_found", message: "Shared computer not found." } }
    const granted = state.grants.get(name) ?? []
    if (call.method === "GET") return { body: { computer: view(name), grants: granted, teams: state.teams.get(name) ?? [] } }
    if (call.method === "DELETE") {
      state.grants.set(name, granted.filter((entry) => entry.memberId !== memberId))
      return { body: { result: granted.some((entry) => entry.memberId === memberId) ? "revoked" : "not_granted", computer: view(name), memberId } }
    }
    const body = call.body as { memberId?: string; agentId?: string }
    const person = ACME.find((member) => member.id === body.memberId)
    const wanted: FakeGrant = body.agentId
      ? { memberId: `member_of_${body.agentId}`, kind: "agent", name: body.agentId === "agent_1" ? "Accounting Bot" : "Research Bot", email: null, agentId: body.agentId, grantedAt: "2026-11-30T11:00:00.000Z", grantedByMemberId: "member_1" }
      : { memberId: body.memberId ?? "", kind: "member", name: person?.user.name ?? null, email: person?.user.email ?? null, agentId: null, grantedAt: "2026-11-30T11:00:00.000Z", grantedByMemberId: "member_1" }
    const existing = granted.find((entry) => entry.memberId === wanted.memberId)
    if (!existing) state.grants.set(name, [...granted, wanted])
    return { body: { result: existing ? "exists" : "granted", computer: view(name), grant: existing ?? wanted } }
  }
}

function emptyFleet() {
  return { computers: new Map<string, string | null>(), grants: new Map<string, FakeGrant[]>(), teams: new Map<string, FakeTeamGrant[]>() }
}

test("computers create --name creates a shared computer once, and says nobody can open it yet", async () => {
  const cli = setUp(sharedFleet(emptyFleet()), { interactive: true })
  assert.equal(await cli.run("computers", "create", "--name", "build-box", "--dry-run"), 0)
  assert.equal(cli.out.at(-1), 'Would send POST /v1/org/computers/shared {"name":"build-box"}')
  assert.equal(cli.sent("POST", "/v1/org/computers/shared").length, 0)

  assert.equal(await cli.run("computers", "create", "--name", "build-box"), 0)
  assert.deepEqual(cli.sent("POST", "/v1/org/computers/shared")[0]?.body, { name: "build-box" })
  assert.equal(cli.out.at(-1), "Created the shared computer build-box. It is not started, and nobody can open a shared computer yet.\nGrant it with `openwork computers grant build-box <email>`.")
  assert.equal(await cli.run("computers", "create", "--name", "build-box"), 0)
  assert.match(cli.out.at(-1) ?? "", /^A shared computer named build-box already exists\. Nothing changed\./)
  assert.equal(cli.sent("POST", "/v1/org/computers").length, 0, "no member's own computer is set up")
})

test("computers create --name sends a size, and says when an existing shared computer kept its own", async () => {
  const cli = setUp(sharedFleet(emptyFleet(), true), { interactive: true })
  assert.equal(await cli.run("computers", "create", "--name", "render-box", "--size", "Large", "--json"), 0)
  assert.deepEqual(cli.sent("POST", "/v1/org/computers/shared")[0]?.body, { name: "render-box", size: "large" })
  assert.deepEqual(cli.lastJson(), { created: true, computer: { id: "worker_render-box", name: "render-box", status: "stopped", grants: 0, teamGrants: 0, size: "large" } })
  assert.equal(await cli.run("computers", "create", "--name", "render-box", "--size", "small"), 0)
  assert.match(cli.out.at(-1) ?? "", /already exists\. Nothing changed\.\nIt has another size, which was not changed\./)
})

test("computers create --name refuses a bad name and an audience before anything is sent", async () => {
  const cli = setUp(sharedFleet(emptyFleet()))
  for (const name of ["Build Box", "-build", "build_box", "", "b".repeat(49)]) {
    assert.equal(await cli.run("computers", "create", "--name", name), 1, name)
    assert.equal(cli.lastError().error, "usage", name)
  }
  assert.equal(await cli.run("computers", "create", "--name", "build-box", "--everyone"), 1)
  assert.match(cli.lastError().message, /belongs to the organization, not to a person/)
  assert.equal(await cli.run("computers", "create", "--name", "build-box", "--members", "sam@acme.test"), 1)
  assert.equal(cli.lastError().error, "usage")
  assert.equal(cli.calls.filter((call) => call.method !== "GET").length, 0)
})

test("computers grant gives a shared computer to one member or one agent, found by name", async () => {
  const state = emptyFleet()
  state.computers.set("build-box", null)
  const cli = setUp(sharedFleet(state), { interactive: true })
  assert.equal(await cli.run("computers", "grant", "build-box", "Priya@Acme.test", "--dry-run"), 0)
  assert.equal(cli.out.at(-1), 'Would send POST /v1/org/computers/shared/worker_build-box/grants {"memberId":"member_3"}')
  assert.equal(cli.calls.filter((call) => call.method !== "GET").length, 0)

  assert.equal(await cli.run("computers", "grant", "build-box", "priya@acme.test"), 0)
  assert.deepEqual(cli.sent("POST", "/v1/org/computers/shared/worker_build-box/grants")[0]?.body, { memberId: "member_3" })
  assert.equal(cli.out.at(-1), "Granted build-box to priya@acme.test. Nobody can open a shared computer yet; the grant is recorded for when they can.")
  assert.equal(await cli.run("computers", "grant", "worker_build-box", "priya@acme.test"), 0)
  assert.equal(cli.out.at(-1), "build-box was already granted to priya@acme.test. Nothing changed.")

  assert.equal(await cli.run("computers", "grant", "build-box", "--agent", "accounting bot"), 0)
  assert.deepEqual(cli.sent("POST", "/v1/org/computers/shared/worker_build-box/grants")[2]?.body, { agentId: "agent_1" })
  assert.match(cli.out.at(-1) ?? "", /^Granted build-box to the agent Accounting Bot\./)
  assert.equal(await cli.run("computers", "grant", "build-box", "--agent", "agent_3", "--json"), 0)
  assert.deepEqual([cli.lastJson().grant.agentId, cli.lastJson().changed, cli.lastJson().computer.grants], ["agent_3", true, 3])
})

test("computers grant refuses a member's own computer, a stranger, an unknown agent and a missing or doubled target", async () => {
  const state = emptyFleet()
  state.computers.set("build-box", null)
  const cli = setUp(sharedFleet(state))
  assert.equal(await cli.run("computers", "grant", "worker_2", "priya@acme.test"), 1)
  assert.equal(cli.lastError().error, "unknown_computer")
  assert.match(cli.lastError().message, /A member's own computer can never be granted/)
  assert.equal(await cli.run("computers", "grant", "build-box", "noor@northstar.test"), 1)
  assert.equal(cli.lastError().error, "unknown_member")
  assert.equal(await cli.run("computers", "grant", "build-box", "--agent", "Nobody Bot"), 1)
  assert.equal(cli.lastError().error, "unknown_agent")
  for (const args of [["build-box"], ["build-box", "priya@acme.test", "--agent", "agent_1"], ["build-box", "priya@acme.test", "sam@acme.test"], []]) {
    assert.equal(await cli.run("computers", "grant", ...args), 1, args.join(" "))
    assert.equal(cli.lastError().error, "usage", args.join(" "))
  }
  assert.equal(await cli.run("computers", "grant", "build-box", "--teams", "Design"), 1)
  assert.match(cli.lastError().message, /--teams is not an option of this command/)
  assert.equal(cli.calls.filter((call) => call.method !== "GET").length, 0)
})

test("computers revoke asks first, ends one grant and leaves the others", async () => {
  const state = emptyFleet()
  state.computers.set("build-box", null)
  const cli = setUp(sharedFleet(state))
  assert.equal(await cli.run("computers", "grant", "build-box", "priya@acme.test"), 0)
  assert.equal(await cli.run("computers", "grant", "build-box", "--agent", "Accounting Bot"), 0)

  assert.equal(await cli.run("computers", "revoke", "build-box", "priya@acme.test"), 1)
  assert.equal(cli.lastError().error, "confirmation_required")
  assert.equal(await cli.run("computers", "revoke", "build-box", "priya@acme.test", "--dry-run"), 0)
  assert.deepEqual(cli.lastJson(), { dryRun: true, request: { method: "DELETE", path: "/v1/org/computers/shared/worker_build-box/grants/member_3" } })
  assert.equal(cli.calls.filter((call) => call.method === "DELETE").length, 0)

  assert.equal(await cli.run("computers", "revoke", "build-box", "Priya@Acme.test", "--force"), 0)
  assert.deepEqual(cli.lastJson(), { id: "worker_build-box", name: "build-box", memberId: "member_3", revoked: true, changed: true })
  assert.equal(await cli.run("computers", "revoke", "build-box", "priya@acme.test", "--force"), 0)
  assert.deepEqual(cli.lastJson(), { id: "worker_build-box", name: "build-box", revoked: true, changed: false })
  assert.equal(cli.calls.filter((call) => call.method === "DELETE").length, 1, "a grant that is not there sends nothing")

  assert.equal(await cli.run("computers", "grants", "build-box"), 0)
  assert.deepEqual(cli.lastJson().grants.map((entry: { kind: string; name: string }) => [entry.kind, entry.name]), [["agent", "Accounting Bot"]])
  assert.equal(await cli.run("computers", "revoke", "build-box", "--agent", "accounting bot", "--force"), 0)
  assert.deepEqual(cli.calls.filter((call) => call.method === "DELETE").map((call) => call.path), [
    "/v1/org/computers/shared/worker_build-box/grants/member_3",
    "/v1/org/computers/shared/worker_build-box/grants/member_of_agent_1",
  ])
  assert.equal(await cli.run("computers", "grants", "build-box"), 0)
  assert.deepEqual(cli.lastJson().grants, [])
})

test("computers grants lists the shared computers, and who one is granted to", async () => {
  const state = emptyFleet()
  const cli = setUp(sharedFleet(state), { interactive: true })
  assert.equal(await cli.run("computers", "grants"), 0)
  assert.equal(cli.out.at(-1), "No shared computers. Create one with `openwork computers create --name <name>`.")
  state.computers.set("build-box", null)
  assert.equal(await cli.run("computers", "grants", "build-box"), 0)
  assert.equal(cli.out.at(-1), "build-box is granted to nobody. Grant it with `openwork computers grant build-box <email>` or `--team <id-or-name>`.")

  assert.equal(await cli.run("computers", "grant", "build-box", "sam@acme.test"), 0)
  assert.equal(await cli.run("computers", "grant", "build-box", "--agent", "agent_1"), 0)
  assert.equal(await cli.run("computers", "grants"), 0)
  assert.match(cli.out.at(-1) ?? "", /^ID\s+NAME\s+STATUS\s+GRANTED TO\s+TEAMS\nworker_build-box\s+build-box\s+stopped\s+2\s+0$/)
  assert.equal(await cli.run("computers", "grants", "build-box"), 0)
  assert.match(cli.out.at(-1) ?? "", /^GRANTED TO\s+KIND\s+ID\s+SINCE\nsam@acme\.test\s+member\s+member_2\s+2026-11-30T11:00:00\.000Z\nAccounting Bot\s+agent\s+agent_1\s+2026-11-30T11:00:00\.000Z$/)
  assert.equal(await cli.run("computers", "grants", "render-box"), 1)
  assert.equal(cli.err.at(-1)?.startsWith('Error: No shared computer with the id or name "render-box".'), true)
})

test("computers grant --team covers a whole team, create --team does both steps, and revoke --team ends only the team grant", async () => {
  const state = emptyFleet()
  const cli = setUp(sharedFleet(state))
  assert.equal(await cli.run("computers", "create", "--name", "data-box", "--team", "data", "--dry-run"), 0)
  assert.deepEqual(cli.lastJson().requests.map((request: { path: string }) => request.path), ["/v1/org/computers/shared", "/v1/org/computers/shared/<computer-id>/team-grants"])
  assert.equal(cli.calls.filter((call) => call.method !== "GET").length, 0)

  assert.equal(await cli.run("computers", "create", "--name", "data-box", "--team", "Data"), 0)
  assert.deepEqual(cli.sent("POST", "/v1/org/computers/shared/worker_data-box/team-grants")[0]?.body, { teamId: "team_data" })
  assert.deepEqual([cli.lastJson().created, cli.lastJson().teamChanged, cli.lastJson().computer.teamGrants, cli.lastJson().teamGrant.members], [true, true, 1, 2])
  assert.equal(await cli.run("computers", "create", "--name", "other-box", "--team", "Nobody"), 1)
  assert.equal(cli.lastError().error, "unknown_team")
  assert.equal(state.computers.has("other-box"), false, "an unknown team stops the create before anything is sent")

  assert.equal(await cli.run("computers", "grant", "data-box", "--team", "team_data"), 0)
  assert.equal(cli.lastJson().changed, false)
  assert.equal(await cli.run("computers", "grant", "data-box", "sam@acme.test"), 0)
  for (const args of [["data-box", "sam@acme.test", "--team", "Data"], ["data-box", "--team", "Data", "--agent", "agent_1"], ["data-box", "--team", ""]]) {
    assert.equal(await cli.run("computers", "grant", ...args), 1, args.join(" "))
    assert.equal(cli.lastError().error, "usage", args.join(" "))
  }

  assert.equal(await cli.run("computers", "grants", "data-box"), 0)
  assert.deepEqual(cli.lastJson().teams.map((entry: { teamId: string; name: string; members: number }) => [entry.teamId, entry.name, entry.members]), [["team_data", "Data", 2]])
  assert.equal(cli.lastJson().grants.length, 1)

  assert.equal(await cli.run("computers", "revoke", "data-box", "--team", "Data"), 1)
  assert.equal(cli.lastError().error, "confirmation_required")
  assert.equal(await cli.run("computers", "revoke", "data-box", "--team", "data", "--force"), 0)
  assert.deepEqual(cli.lastJson(), { id: "worker_data-box", name: "data-box", teamId: "team_data", revoked: true, changed: true })
  assert.equal(await cli.run("computers", "revoke", "data-box", "--team", "Data", "--force"), 0)
  assert.equal(cli.lastJson().changed, false)
  assert.deepEqual(cli.calls.filter((call) => call.method === "DELETE").map((call) => call.path), ["/v1/org/computers/shared/worker_data-box/team-grants/team_data"])
  assert.equal(state.grants.get("data-box")?.length, 1, "the member's own grant is left alone")
})

test("the shared computer commands pass on that the feature is off", async () => {
  const cli = setUp((call) => call.path.startsWith("/v1/org/computers/shared") ? { status: 404, body: GRANTS_OFF } : sharedFleet(emptyFleet())(call))
  for (const args of [["create", "--name", "build-box"], ["grant", "build-box", "sam@acme.test"], ["revoke", "build-box", "sam@acme.test", "--force"], ["grants"]]) {
    assert.equal(await cli.run("computers", ...args), 1, args.join(" "))
    assert.deepEqual([cli.lastError().error, cli.lastError().message], ["feature_disabled", GRANTS_OFF.message], args.join(" "))
  }
})

function agentSlack(options: { channels?: string[]; conflict?: string } = {}): Route {
  const inside = [...(options.channels ?? [])]
  const listed = () => ({ channels: inside.map((channelId) => ({ channelId, addedByMemberId: "member_1", addedAt: "2026-11-30T09:00:00.000Z" })) })
  const all = agents()
  return (call) => {
    if (call.path === "/v1/personal-agents/agent_1/slack-channels" && call.method === "GET") return { body: listed() }
    if (call.path === "/v1/personal-agents/agent_1/slack-channels" && call.method === "POST") {
      if (options.conflict) return { status: 409, body: { error: options.conflict, message: "This Slack channel already has an agent." } }
      const body = call.body as { channelId?: string; channel?: string; displayName?: string }
      const channelId = String(body.channelId ?? (body.channel === "#accounting-help" ? "C0999ACCT" : body.channel ?? ""))
      if (!inside.includes(channelId)) inside.push(channelId)
      return { body: { channelId, channelName: body.channel === "#accounting-help" ? "accounting-help" : null, displayName: body.displayName ?? null, addedByMemberId: "member_1", addedAt: "2026-11-30T09:00:00.000Z" } }
    }
    if (call.path.startsWith("/v1/personal-agents/agent_1/slack-channels/") && call.method === "DELETE") {
      const channelId = call.path.split("/").at(-1) ?? ""
      if (!inside.includes(channelId)) return { status: 404, body: { error: "slack_channel_not_found", message: "This agent is not in that Slack channel." } }
      inside.splice(inside.indexOf(channelId), 1)
      return { body: listed() }
    }
    return all(call)
  }
}

test("agents slack list shows the channels an agent is in, and says to invite the bot when there are none", async () => {
  const cli = setUp(agentSlack({ channels: ["C0123ABCD"] }), { interactive: true })
  assert.equal(await cli.run("agents", "slack", "list", "Accounting Bot"), 0)
  assert.match(cli.out.at(-1) ?? "", /^CHANNEL\s+NAME\s+POSTS AS\s+ADDED\nC0123ABCD\s+—\s+Accounting Bot\s+2026-11-30$/)
  assert.equal(await cli.run("agents", "slack", "list", "agent_1", "--json"), 0)
  assert.deepEqual(cli.lastJson(), { agent: { id: "agent_1", name: "Accounting Bot" }, channels: [{ channelId: "C0123ABCD", addedByMemberId: "member_1", addedAt: "2026-11-30T09:00:00.000Z" }] })
  const empty = setUp(agentSlack(), { interactive: true })
  assert.equal(await empty.run("agents", "slack", "list", "Accounting Bot"), 0)
  assert.match(empty.out.at(-1) ?? "", /is in no Slack channel.*\/invite @openwork/)
})

test("agents slack add and agents channel bind by id or #channel-name with optional --as display name", async () => {
  const cli = setUp(agentSlack(), { interactive: true })
  assert.equal(await cli.run("agents", "slack", "add", "Accounting Bot", "--channel", "C0123ABCD", "--dry-run"), 0)
  assert.equal(cli.sent("POST", "/v1/personal-agents/agent_1/slack-channels").length, 0)
  assert.equal(await cli.run("agents", "slack", "add", "Accounting Bot", "--channel", "C0123ABCD"), 0)
  assert.deepEqual(cli.sent("POST", "/v1/personal-agents/agent_1/slack-channels")[0]?.body, { channelId: "C0123ABCD" })
  assert.match(cli.out.at(-1) ?? "", /C0123ABCD now go to Accounting Bot and reply as "Accounting Bot".*\/invite @openwork/)

  assert.equal(await cli.run("agents", "channel", "Accounting Bot", "#accounting-help", "--as", "Close Bot"), 0)
  assert.deepEqual(cli.sent("POST", "/v1/personal-agents/agent_1/slack-channels")[1]?.body, { channel: "#accounting-help", displayName: "Close Bot" })
  assert.match(cli.out.at(-1) ?? "", /#accounting-help \(C0999ACCT\) now go to Accounting Bot and reply as "Close Bot"/)

  for (const channel of ["D0123ABCD", "bad channel!", ""]) {
    assert.equal(await cli.run("agents", "slack", "add", "Accounting Bot", "--channel", channel, "--json"), 1)
    assert.equal(cli.lastError().error, "usage")
  }
  assert.equal(await cli.run("agents", "slack", "add", "Accounting Bot", "--json"), 1)
  assert.equal(cli.lastError().error, "usage")
  assert.equal(cli.sent("POST", "/v1/personal-agents/agent_1/slack-channels").length, 2)
})

test("agents slack add reports a channel that already has an agent", async () => {
  const cli = setUp(agentSlack({ conflict: "slack_channel_taken" }))
  assert.equal(await cli.run("agents", "slack", "add", "Accounting Bot", "--channel", "C0123ABCD"), 1)
  assert.match(cli.lastError().message, /already has an agent/)
})

test("agents slack remove asks first, then takes the agent out of the channel", async () => {
  const cli = setUp(agentSlack({ channels: ["C0123ABCD", "C0456EFGH"] }))
  assert.equal(await cli.run("agents", "slack", "remove", "Accounting Bot", "--channel", "C0123ABCD"), 1)
  assert.equal(cli.lastError().error, "confirmation_required")
  assert.equal(cli.calls.filter((call) => call.method === "DELETE").length, 0)
  assert.equal(await cli.run("agents", "slack", "remove", "Accounting Bot", "--channel", "C0123ABCD", "--force"), 0)
  assert.equal(cli.sent("DELETE", "/v1/personal-agents/agent_1/slack-channels/C0123ABCD").length, 1)
  assert.deepEqual(cli.lastJson().channels.map((channel: { channelId: string }) => channel.channelId), ["C0456EFGH"])
  assert.equal(await cli.run("agents", "slack", "remove", "Accounting Bot", "--channel", "C0999ZZZZ", "--force"), 1)
  assert.match(cli.lastError().message, /not in that Slack channel/)
})

test("agents slack refuses an unknown subcommand and options it does not take, and help says to invite the bot", async () => {
  const cli = setUp(agentSlack())
  assert.equal(await cli.run("agents", "slack"), 1)
  assert.equal(cli.lastError().error, "usage")
  assert.equal(await cli.run("agents", "slack", "list", "Accounting Bot", "--channel", "C0123ABCD"), 1)
  assert.equal(cli.lastError().error, "usage")
  assert.equal(await cli.run("help", "agents"), 0)
  assert.match(cli.out.at(-1) ?? "", /agents slack add <id-or-name> --channel <#channel-or-id> \[--as <name>\]\n\s+Put an agent in a Slack channel \(invite the bot there first: \/invite @openwork\)/)
})

test("agents connectors tools lists tools and sets chosen tools only, per-tool blocks, or all tools", async () => {
  const patches: unknown[] = []
  const route: Route = (call) => {
    if (call.path === "/v1/personal-agents" && call.method === "GET") {
      return { body: { items: [{ agent: { id: "agent_1", name: "Accounting Bot", ownerMemberId: "member_1", state: "active" }, role: "owner", routineCount: 0 }] } }
    }
    if (call.path === "/v1/personal-agents/agent_1" && call.method === "GET") {
      return {
        body: {
          agent: { id: "agent_1", name: "Accounting Bot", ownerMemberId: "member_1", state: "active" },
          revision: { toolPolicy: { connections: { emc_01aaaaaaaaaaaaaaaaaaaaaaaa: "allow" }, tools: {} } },
        },
      }
    }
    if (call.path === "/v1/personal-agents/agent_1/tools" && call.method === "GET") {
      return {
        body: {
          connections: [
            {
              connectionId: "emc_01aaaaaaaaaaaaaaaaaaaaaaaa",
              name: "NetSuite",
              blocked: false,
              lockedByOrganization: false,
              onlyChosenTools: false,
              tools: [
                { name: "list_invoices", title: "List invoices", write: false, access: "allow", chosen: null, lockedByOrganization: false },
                { name: "get_invoice", title: "Get invoice", write: false, access: "allow", chosen: null, lockedByOrganization: false },
                { name: "post_entry", title: "Post entry", write: true, access: "ask", chosen: null, lockedByOrganization: false },
              ],
            },
          ],
        },
      }
    }
    if (call.path === "/v1/personal-agents/agent_1" && call.method === "PATCH") {
      patches.push(call.body)
      return { body: { agent: { id: "agent_1", name: "Accounting Bot" }, revision: { toolPolicy: (call.body as { toolPolicy: unknown }).toolPolicy } } }
    }
    return undefined
  }
  const cli = setUp(route, { interactive: true })

  assert.equal(await cli.run("agents", "connectors", "tools", "Accounting Bot", "NetSuite"), 0)
  assert.match(cli.out.at(-1) ?? "", /list_invoices\s+no\s+allow/)

  assert.equal(await cli.run("agents", "connectors", "tools", "Accounting Bot", "NetSuite", "--allow", "list_invoices,get_invoice"), 0)
  assert.deepEqual(patches[0], {
    toolPolicy: {
      connections: { emc_01aaaaaaaaaaaaaaaaaaaaaaaa: "ask" },
      tools: { emc_01aaaaaaaaaaaaaaaaaaaaaaaa: { list_invoices: "allow", get_invoice: "allow" } },
    },
  })
  assert.match(cli.out.at(-1) ?? "", /only 2 chosen tools on NetSuite: list_invoices, get_invoice/)

  assert.equal(await cli.run("agents", "connectors", "tools", "Accounting Bot", "NetSuite", "--block", "post_entry"), 0)
  assert.deepEqual(patches[1], {
    toolPolicy: {
      connections: { emc_01aaaaaaaaaaaaaaaaaaaaaaaa: "allow" },
      tools: { emc_01aaaaaaaaaaaaaaaaaaaaaaaa: { post_entry: "block" } },
    },
  })

  assert.equal(await cli.run("agents", "connectors", "tools", "Accounting Bot", "NetSuite", "--all"), 0)
  assert.deepEqual(patches[2], {
    toolPolicy: {
      connections: { emc_01aaaaaaaaaaaaaaaaaaaaaaaa: "allow" },
      tools: {},
    },
  })

  assert.equal(await cli.run("agents", "connectors", "tools", "Accounting Bot", "NetSuite", "--allow", "does_not_exist", "--json"), 1)
  assert.equal(cli.lastError().error, "unknown_tool")
})

test("agents slack posting changes only the selected agent, workspace and channel", async () => {
  const cli = setUp((call) => {
    if (call.path.endsWith("/tools")) return { body: { connections: [
      { connectionId: "openwork", name: "OpenWork", blocked: false, tools: [
        { name: "slack_send_as_bot", write: true, access: "allow" },
      ] },
    ] } }
    if (call.path === "/v1/personal-agents/agent_1" && call.method === "GET") {
      return { body: { ...MINE, revision: { toolPolicy: {
        connections: { openwork: "allow" }, tools: { openwork: { slack_send_as_bot: "allow", other: "block" } },
      } } } }
    }
    return agents()(call)
  })
  const post = (channel: string, access: string) => cli.run("agents", "slack", "posting", "agent_1", access, "--team", "T0123ABCD", "--channel", channel)
  assert.equal(await post("D0123ABCD", "allow"), 1)
  assert.equal(await post("#general", "allow"), 1)
  assert.equal(cli.sent("PATCH", "/v1/personal-agents/agent_1").length, 0)
  for (const access of ["allow", "ask", "block"]) {
    assert.equal(await post("C0123ABCD", access), 0)
    assert.deepEqual(cli.sent("PATCH", "/v1/personal-agents/agent_1").at(-1)?.body, { toolPolicy: {
      connections: { openwork: "allow" }, tools: { openwork: {
        slack_send_as_bot: "allow", other: "block", "slack_post:agent_1:T0123ABCD:C0123ABCD": access,
      } },
    } })
  }
})
