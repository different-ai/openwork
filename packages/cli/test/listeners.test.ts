import assert from "node:assert/strict"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { harness, type Route } from "./harness.ts"

const AGENT = {
  agent: { id: "agent_1", name: "Dispute Desk", state: "active", pausedAt: null },
  revision: { brief: "Handle disputes.", toolPolicy: { connections: {}, tools: {} } },
  role: "owner",
  owner: { memberId: "member_1", name: "Owner" },
  routines: [{ id: "automation_1", name: "Handle a dispute", state: "active", schedule: { kind: "daily", timezone: "UTC", hour: 9, minute: 0 }, nextDueAt: "2026-12-04T21:00:00.000Z" }],
  spend: { monthMicros: 0, budgetMicros: null, overBudget: false },
}
const STRIPE = {
  id: "lsn_1", name: "stripe-dispute", provider: "stripe", event: "charge.dispute.created", filter: null,
  target: { automationId: "automation_1", name: "Handle a dispute", agentId: "agent_1", available: true },
  url: "https://den.test/v1/listeners/webhooks/lsn_1", hasSecret: false, lastEventAt: null,
}
const GITHUB = {
  ...STRIPE, id: "lsn_2", name: "pr-clip", provider: "github", event: "pull_request.labeled", filter: 'label.name == "demo"',
  url: "https://den.test/v1/listeners/webhooks/lsn_2", hasSecret: true, lastEventAt: "2026-12-01T10:00:00.000Z",
}

function file(name: string, contents: string): string {
  const path = join(mkdtempSync(join(tmpdir(), "openwork-cli-listeners-")), name)
  writeFileSync(path, contents)
  return path
}

function setUp(routes: Route = () => undefined, options: { interactive?: boolean; confirm?: boolean } = {}) {
  const withListeners: Route = (call) => routes(call) ?? (
    call.path === "/v1/personal-agents" && call.method === "GET" ? { body: { items: [AGENT] } }
      : call.path === "/v1/listeners" && call.method === "GET" ? { body: { listeners: [GITHUB, STRIPE] } }
        : undefined
  )
  const cli = harness({ interactive: options.interactive, confirm: options.confirm, env: { OPENWORK_API_KEY: "den_key" }, routes: withListeners })
  return { ...cli, lastJson: () => JSON.parse(cli.out.at(-1) ?? "null"), lastError: () => JSON.parse(cli.err.at(-1) ?? "null") }
}

test("listeners create finds the agent by name and says how to connect Stripe", async () => {
  const cli = setUp((call) => call.method === "POST" && call.path === "/v1/listeners" ? { status: 201, body: { listener: STRIPE, secret: null } } : undefined, { interactive: true })
  assert.equal(await cli.run("listeners", "create", "stripe-dispute", "--on", "webhook:stripe/charge.dispute.created", "--run", "agent:Dispute Desk"), 0)
  assert.deepEqual(cli.sent("POST", "/v1/listeners")[0]?.body, { name: "stripe-dispute", provider: "stripe", event: "charge.dispute.created", target: { agentId: "agent_1" } })
  assert.equal(cli.out.at(-1), [
    "Created stripe-dispute. Each stripe event charge.dispute.created runs Handle a dispute once, as you.",
    "Send events to: https://den.test/v1/listeners/webhooks/lsn_1",
    "In Stripe, add this address as a webhook endpoint for charge.dispute.created, then store the signing secret Stripe shows:",
    "  openwork listeners secret stripe-dispute --file <file-holding-the-secret>",
    "It accepts nothing until that secret is stored.",
  ].join("\n"))
})

test("listeners create sends the filter and shows a generated secret once", async () => {
  const cli = setUp((call) => call.method === "POST" && call.path === "/v1/listeners" ? { status: 201, body: { listener: GITHUB, secret: "f".repeat(64) } } : undefined, { interactive: true })
  assert.equal(await cli.run("listeners", "create", "pr-clip", "--on", "webhook:github/pull_request.labeled", "--filter", 'label.name == "demo"', "--run", "automation:atm_01kr9a00000000000000000000"), 0)
  assert.deepEqual(cli.sent("POST", "/v1/listeners")[0]?.body, {
    name: "pr-clip", provider: "github", event: "pull_request.labeled", filter: 'label.name == "demo"', target: { automationId: "atm_01kr9a00000000000000000000" },
  })
  assert.equal(cli.sent("GET", "/v1/personal-agents").length, 0)
  assert.match(cli.out.at(-1) ?? "", /where label\.name == "demo" runs Handle a dispute once, as you\./)
  assert.match(cli.out.at(-1) ?? "", new RegExp(`Signing secret \\(shown once\\): ${"f".repeat(64)}`))
})

test("listeners create refuses what it cannot do before sending anything", async () => {
  const cli = setUp()
  assert.equal(await cli.run("listeners", "create", "pr-clip", "--on", "webhook:github/pull_request.labeled", "--run", "computer:data-box", "--json"), 1)
  assert.equal(cli.lastError().error, "not_supported")
  assert.equal(await cli.run("listeners", "create", "Bad Name", "--on", "webhook:github/push", "--run", "agent:Dispute Desk", "--json"), 1)
  assert.equal(cli.lastError().error, "usage")
  assert.equal(await cli.run("listeners", "create", "pr-clip", "--on", "webhook:slack/message", "--run", "agent:Dispute Desk", "--json"), 1)
  assert.equal(cli.lastError().error, "usage")
  assert.equal(await cli.run("listeners", "create", "pr-clip", "--on", "webhook:github/push", "--run", "agent:Nobody", "--json"), 1)
  assert.equal(cli.lastError().error, "unknown_agent")
  assert.equal(await cli.run("listeners", "create", "pr-clip", "--on", "webhook:github/push", "--run", "automation:nope", "--json"), 1)
  assert.equal(cli.lastError().error, "usage")
  assert.equal(cli.sent("POST", "/v1/listeners").length, 0)
})

test("listeners create --dry-run sends nothing, and the server's refusal is passed on", async () => {
  const dry = setUp()
  assert.equal(await dry.run("listeners", "create", "ping", "--on", "webhook:custom/*", "--run", "agent:agent_1", "--dry-run", "--json"), 0)
  assert.equal(dry.sent("POST", "/v1/listeners").length, 0)
  assert.deepEqual(dry.lastJson().request.body, { name: "ping", provider: "custom", event: "*", target: { agentId: "agent_1" } })

  const off = setUp((call) => call.method === "POST" ? { status: 404, body: { error: "feature_disabled", feature: "eventListeners", message: "Listeners are not turned on for this organization." } } : undefined)
  assert.equal(await off.run("listeners", "create", "ping", "--on", "webhook:custom/*", "--run", "agent:agent_1", "--json"), 1)
  assert.equal(off.lastError().error, "feature_disabled")
})

test("listeners list shows what each waits for and whether it is ready", async () => {
  const cli = setUp(undefined, { interactive: true })
  assert.equal(await cli.run("listeners", "list"), 0)
  const shown = cli.out.at(-1) ?? ""
  assert.match(shown, /pr-clip\s+webhook:github\/pull_request\.labeled\s+label\.name == "demo"\s+Handle a dispute\s+yes/)
  assert.match(shown, /stripe-dispute\s+webhook:stripe\/charge\.dispute\.created\s+.*needs secret/)

  const none = setUp((call) => call.path === "/v1/listeners" ? { body: { listeners: [] } } : undefined, { interactive: true })
  assert.equal(await none.run("listeners", "list"), 0)
  assert.match(none.out.at(-1) ?? "", /^You have no listeners\./)
})

test("listeners test sends one event and explains each answer", async () => {
  let result = "queued"
  const cli = setUp((call) => call.method === "POST" && call.path === "/v1/listeners/lsn_2/test" ? { body: { result, event: "pull_request.labeled" } } : undefined, { interactive: true })
  const data = { label: { name: "demo" } }
  assert.equal(await cli.run("listeners", "test", "pr-clip", "--file", file("event.json", JSON.stringify(data))), 0)
  assert.deepEqual(cli.sent("POST", "/v1/listeners/lsn_2/test")[0]?.body, { data })
  assert.equal(cli.out.at(-1), "Sent a test pull_request.labeled event to pr-clip. Handle a dispute runs once; see it with `openwork listeners events pr-clip`.")
  result = "filtered"
  assert.equal(await cli.run("listeners", "test", "lsn_2"), 0)
  assert.deepEqual(cli.sent("POST", "/v1/listeners/lsn_2/test")[1]?.body, {})
  assert.match(cli.out.at(-1) ?? "", /does not pass the filter of pr-clip .* Nothing ran\./)

  assert.equal(await cli.run("listeners", "test", "pr-clip", "--file", file("event.json", "not json"), "--json"), 1)
  assert.equal(JSON.parse(cli.err.at(-1) ?? "null").error, "invalid_event")
  assert.equal(await cli.run("listeners", "test", "missing", "--json"), 1)
  assert.equal(JSON.parse(cli.err.at(-1) ?? "null").error, "unknown_listener")
})

test("listeners events lists recent events with why one did not run", async () => {
  const deliveries = [
    { id: "lsd_2", event: "pull_request.labeled", status: "failed", attempts: 3, runId: null, error: "target_missing", receivedAt: "2026-12-01T10:05:00.000Z" },
    { id: "lsd_1", event: "pull_request.labeled", status: "delivered", attempts: 1, runId: "atr_1", error: null, receivedAt: "2026-12-01T10:00:00.000Z" },
  ]
  const cli = setUp((call) => call.path === "/v1/listeners/lsn_2/deliveries" ? { body: { deliveries } } : undefined, { interactive: true })
  assert.equal(await cli.run("listeners", "events", "pr-clip"), 0)
  assert.match(cli.out.at(-1) ?? "", /failed\s+.*target_missing/)
  assert.match(cli.out.at(-1) ?? "", /delivered\s+atr_1/)
  assert.equal(await cli.run("listeners", "events", "pr-clip", "--json"), 0)
  assert.deepEqual(JSON.parse(cli.out.at(-1) ?? "null").events.map((entry: { id: string }) => entry.id), ["lsd_2", "lsd_1"])
})

test("listeners secret takes Stripe's secret from a file only and never prints it", async () => {
  const cli = setUp((call) => call.method === "POST" && call.path === "/v1/listeners/lsn_1/secret" ? { body: { secret: null } } : undefined, { interactive: true })
  assert.equal(await cli.run("listeners", "secret", "stripe-dispute", "--json"), 1)
  assert.equal(JSON.parse(cli.err.at(-1) ?? "null").error, "usage")
  assert.equal(await cli.run("listeners", "secret", "stripe-dispute", "--file", file("secret.txt", "whsec_fixtureSecret0001\n")), 0)
  assert.deepEqual(cli.sent("POST", "/v1/listeners/lsn_1/secret")[0]?.body, { secret: "whsec_fixtureSecret0001" })
  assert.equal(cli.out.join("\n").includes("whsec_fixtureSecret0001"), false)
  assert.equal(await cli.run("listeners", "secret", "stripe-dispute", "--file", file("secret.txt", "whsec_fixtureSecret0002"), "--dry-run", "--json"), 0)
  assert.equal(cli.sent("POST", "/v1/listeners/lsn_1/secret").length, 1)
  assert.equal(cli.out.join("\n").includes("whsec_fixtureSecret0002"), false)
})

test("listeners secret replaces a generated secret only when confirmed", async () => {
  const route: Route = (call) => call.method === "POST" && call.path === "/v1/listeners/lsn_2/secret" ? { body: { secret: "e".repeat(64) } } : undefined
  const unattended = setUp(route)
  assert.equal(await unattended.run("listeners", "secret", "pr-clip", "--json"), 1)
  assert.equal(unattended.lastError().error, "confirmation_required")
  assert.equal(unattended.sent("POST", "/v1/listeners/lsn_2/secret").length, 0)
  assert.equal(await unattended.run("listeners", "secret", "pr-clip", "--file", file("secret.txt", "abc"), "--json"), 1)
  assert.equal(unattended.lastError().error, "usage")

  const forced = setUp(route, { interactive: true })
  assert.equal(await forced.run("listeners", "secret", "pr-clip", "--force"), 0)
  assert.deepEqual(forced.sent("POST", "/v1/listeners/lsn_2/secret")[0]?.body, {})
  assert.match(forced.out.at(-1) ?? "", new RegExp(`Signing secret \\(shown once\\): ${"e".repeat(64)}`))
})

test("listeners remove asks first", async () => {
  const route: Route = (call) => call.method === "DELETE" && call.path === "/v1/listeners/lsn_2" ? { body: { result: "removed" } } : undefined
  const unattended = setUp(route)
  assert.equal(await unattended.run("listeners", "remove", "pr-clip", "--json"), 1)
  assert.equal(unattended.lastError().error, "confirmation_required")
  assert.equal(unattended.sent("DELETE", "/v1/listeners/lsn_2").length, 0)

  const forced = setUp(route, { interactive: true })
  assert.equal(await forced.run("listeners", "remove", "pr-clip", "--force"), 0)
  assert.equal(forced.sent("DELETE", "/v1/listeners/lsn_2").length, 1)
  assert.equal(forced.out.at(-1), "Removed pr-clip. Its address no longer accepts events.")
})

const APPS = [{ id: "emc_1", name: "Linear" }, { id: "emc_2", name: "Docs/Team" }]
const WATCHED = {
  ...STRIPE, id: "lsn_3", name: "new-bug", provider: "mcp", event: "issue.created", url: null,
  source: { connectionId: "emc_1", connectionName: "Linear", arguments: { team: "WEB" }, status: "watching", attention: null, missedEvents: false },
}
const appRoutes: Route = (call) => call.path === "/v1/listeners/sources" ? { body: { connections: APPS } }
  : call.path === "/v1/listeners/sources/emc_1/events" ? { body: { events: [{ name: "issue.created", description: "A new issue.", inputSchema: { properties: { team: {}, label: {} }, required: ["team"] } }] } }
    : call.path === "/v1/listeners" && call.method === "POST" ? { status: 201, body: { listener: WATCHED, secret: null } }
      : undefined

test("listeners sources lists connected apps and the events one offers", async () => {
  const cli = setUp(appRoutes, { interactive: true })
  assert.equal(await cli.run("listeners", "sources"), 0)
  assert.match(cli.out.at(-1) ?? "", /Linear\s+emc_1/)
  assert.equal(await cli.run("listeners", "sources", "linear"), 0)
  assert.match(cli.out.at(-1) ?? "", /issue\.created\s+team \(required\), label\s+A new issue\./)
  assert.equal(await cli.run("listeners", "sources", "Notion", "--json"), 1)
  assert.equal(JSON.parse(cli.err.at(-1) ?? "null").error, "unknown_connection")
})

test("listeners create waits for a connected app's event, by the app's name or id", async () => {
  const cli = setUp(appRoutes, { interactive: true })
  assert.equal(await cli.run("listeners", "create", "new-bug", "--on", "mcp:linear/issue.created", "--args", '{"team":"WEB"}', "--run", "agent:Dispute Desk"), 0)
  assert.deepEqual(cli.sent("POST", "/v1/listeners")[0]?.body, { name: "new-bug", provider: "mcp", connectionId: "emc_1", event: "issue.created", arguments: { team: "WEB" }, target: { agentId: "agent_1" } })
  assert.equal(cli.out.at(-1), [
    "Created new-bug. Each Linear event issue.created runs Handle a dispute once, as you.",
    "OpenWork watches Linear for you. There is no address or secret to set up.",
    "Try it now with `openwork listeners test new-bug`.",
  ].join("\n"))
  assert.equal(await cli.run("listeners", "create", "doc", "--on", "mcp:Docs/Team/page/edited", "--run", "agent:agent_1"), 0)
  assert.deepEqual(cli.sent("POST", "/v1/listeners")[1]?.body, { name: "doc", provider: "mcp", connectionId: "emc_2", event: "page/edited", target: { agentId: "agent_1" } })

  const sent = cli.sent("POST", "/v1/listeners").length
  for (const [on, args, error] of [["mcp:Notion/page", "{}", "unknown_connection"], ["mcp:Linear", "{}", "usage"], ["mcp:Linear/issue.created", "team=WEB", "usage"], ["webhook:github/push", "{}", "usage"]]) {
    assert.equal(await cli.run("listeners", "create", "refused", "--on", String(on), "--args", String(args), "--run", "agent:agent_1", "--json"), 1)
    assert.equal(JSON.parse(cli.err.at(-1) ?? "null").error, error, on)
  }
  assert.equal(cli.sent("POST", "/v1/listeners").length, sent)
})

test("a listener on a connected app says when it needs attention, and has no secret or address", async () => {
  let source: { attention: string | null; missedEvents: boolean } = { ...WATCHED.source, attention: "connection_unavailable" }
  const cli = setUp((call) => call.path === "/v1/listeners" && call.method === "GET" ? { body: { listeners: [{ ...WATCHED, source }] } }
    : call.method === "DELETE" ? { body: { result: "removed" } } : undefined, { interactive: true })
  assert.equal(await cli.run("listeners", "list"), 0)
  assert.match(cli.out.at(-1) ?? "", /mcp:Linear\/issue\.created\s+.*needs attention: reconnect the app/)
  source = { ...WATCHED.source, missedEvents: true }
  assert.equal(await cli.run("listeners", "list"), 0)
  assert.match(cli.out.at(-1) ?? "", /yes, but may have missed events/)
  assert.equal(await cli.run("listeners", "secret", "new-bug", "--json"), 1)
  assert.equal(JSON.parse(cli.err.at(-1) ?? "null").error, "usage")
  assert.equal(await cli.run("listeners", "remove", "new-bug", "--force"), 0)
  assert.equal(cli.out.at(-1), "Removed new-bug. It no longer watches Linear.")
})
