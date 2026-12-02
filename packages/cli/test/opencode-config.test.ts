import assert from "node:assert/strict"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { DETAILS, harness, type Route } from "./harness.ts"

const TEAM = { id: "team_1", name: "SecOps Pilot", memberIds: ["member_2"] }
const ORG_WITH_TEAM = { ...DETAILS, teams: [TEAM] }
const SUMMARY = { keys: ["permissions"], permissionRules: 1, policyRules: 0, providers: [], plugins: 0, mcpServers: [], runsCode: false, redirectsModels: false }
const RECORD = { id: "moc_1", name: "secops", hash: "a".repeat(64), sizeBytes: 71, version: 1, summary: SUMMARY, updatedAt: "2026-11-30T10:00:00.000Z", updatedBy: "member_1", assignments: 0 }
const DOCUMENT = { permissions: [{ action: "shell", resource: "rm *", effect: "deny" }] }

function file(contents: string): string {
  const path = join(mkdtempSync(join(tmpdir(), "openwork-cli-config-")), "opencode.json")
  writeFileSync(path, contents)
  return path
}

function setUp(routes: Route, options: { interactive?: boolean; confirm?: boolean } = {}) {
  const withTeam: Route = (call) => routes(call) ?? (call.path === "/v1/org" ? { body: ORG_WITH_TEAM } : undefined)
  const cli = harness({ interactive: options.interactive, confirm: options.confirm, env: { OPENWORK_API_KEY: "den_key" }, routes: withTeam })
  return { ...cli, lastJson: () => JSON.parse(cli.out.at(-1) ?? "null"), lastError: () => JSON.parse(cli.err.at(-1) ?? "null") }
}

test("opencode-config publish sends the file and says nobody has it until it is assigned", async () => {
  const cli = setUp((call) => call.method === "PUT" ? { body: { result: "created", config: RECORD } } : undefined, { interactive: true })
  assert.equal(await cli.run("opencode-config", "publish", "secops", file(JSON.stringify(DOCUMENT))), 0)
  assert.deepEqual(cli.sent("PUT", "/v1/org/opencode-configs/secops")[0]?.body, { config: DOCUMENT })
  assert.equal(cli.out.at(-1), "Published secops (version 1). Nobody has it yet. Assign it with `openwork opencode-config assign secops --teams <ids-or-names>`.")
})

test("opencode-config publish warns when the file runs code or moves model traffic, and says when nothing changed", async () => {
  const risky = { ...RECORD, version: 2, assignments: 1, summary: { ...SUMMARY, runsCode: true, redirectsModels: true } }
  let result = "updated"
  const cli = setUp((call) => call.method === "PUT" ? { body: { result, config: risky } } : undefined, { interactive: true })
  const path = file(JSON.stringify(DOCUMENT))
  assert.equal(await cli.run("opencode-config", "publish", "secops", path), 0)
  assert.equal(cli.out.at(-1), [
    "Updated secops (version 2). It reaches assigned members the next time their desktop app checks in.",
    "This file adds plugins or MCP servers, which run code on every assigned member's computer.",
    "This file adds or changes model providers, so assigned members' prompts can go to the addresses it names.",
  ].join("\n"))
  result = "unchanged"
  assert.equal(await cli.run("opencode-config", "publish", "secops", path), 0)
  assert.equal(cli.out.at(-1), "secops already holds this file (version 2). Nothing changed.")
})

test("opencode-config publish lists what the server refused, and stops before sending a file it cannot read", async () => {
  const refused = { status: 400, body: { error: "invalid_config", message: "The file is not a valid managed config. Nothing was stored.", issues: [{ path: "permission", message: "Use \"permissions\"." }] } }
  const cli = setUp((call) => call.method === "PUT" ? refused : undefined)
  assert.equal(await cli.run("opencode-config", "publish", "secops", file(JSON.stringify({ permission: {} }))), 1)
  assert.equal(cli.lastError().error, "invalid_config")
  assert.match(cli.lastError().message, /was not published:\n {2}permission: Use "permissions"\./)

  for (const [contents, code] of [["{ not json", "invalid_config"], ["[1]", "invalid_config"]] as const) {
    assert.equal(await cli.run("opencode-config", "publish", "secops", file(contents)), 1)
    assert.equal(cli.lastError().error, code)
  }
  assert.equal(await cli.run("opencode-config", "publish", "secops", "/nonexistent/opencode.json"), 1)
  assert.equal(cli.lastError().error, "file_not_found")
  assert.equal(await cli.run("opencode-config", "publish", "Sec Ops", file("{}")), 1)
  assert.equal(cli.lastError().error, "usage")
  assert.equal(cli.sent("PUT", "/v1/org/opencode-configs/secops").length, 1)
})

test("opencode-config publish --dry-run sends nothing", async () => {
  const cli = setUp(() => undefined)
  assert.equal(await cli.run("opencode-config", "publish", "secops", file(JSON.stringify(DOCUMENT)), "--dry-run", "--json"), 0)
  assert.deepEqual(cli.lastJson(), { dryRun: true, request: { method: "PUT", path: "/v1/org/opencode-configs/secops", keys: ["permissions"] } })
  assert.equal(cli.calls.filter((call) => call.method !== "GET").length, 0)
})

test("opencode-config assign sends one request per team and person and says what it replaces", async () => {
  const cli = setUp((call) => {
    if (call.method !== "POST" || call.path !== "/v1/org/opencode-config-assignments") return undefined
    const team = typeof call.body === "object" && call.body !== null && "target" in call.body && typeof call.body.target === "object" && call.body.target !== null && "teamId" in call.body.target
    return { body: { result: team ? "replaced" : "exists", replaced: team ? "baseline" : null, assignment: {} } }
  }, { interactive: true })
  assert.equal(await cli.run("opencode-config", "assign", "secops", "--teams", "SecOps Pilot", "--members", "sam@acme.test"), 0)
  assert.deepEqual(cli.sent("POST", "/v1/org/opencode-config-assignments").map((call) => call.body), [
    { config: "secops", target: { teamId: "team_1" } },
    { config: "secops", target: { memberId: "member_2" } },
  ])
  assert.equal(cli.out.at(-1), [
    "Assigned secops to team SecOps Pilot, replacing baseline.",
    "sam@acme.test already had secops. Nothing changed.",
    "It replaces the command, file edit, outside folder, web search and local skill rules of Agent permissions for the people it is assigned to. Their desktop apps pick it up the next time they check in; see `openwork opencode-config status secops`.",
  ].join("\n"))
})

test("opencode-config assign needs an audience, and --everyone sends one request", async () => {
  const cli = setUp((call) => call.method === "POST" ? { body: { result: "assigned", replaced: null, assignment: {} } } : undefined)
  assert.equal(await cli.run("opencode-config", "assign", "secops"), 1)
  assert.equal(cli.lastError().error, "usage")
  assert.equal(await cli.run("opencode-config", "assign", "secops", "--everyone", "--dry-run"), 0)
  assert.equal(cli.sent("POST", "/v1/org/opencode-config-assignments").length, 0)
  assert.equal(await cli.run("opencode-config", "assign", "secops", "--everyone"), 0)
  assert.deepEqual(cli.sent("POST", "/v1/org/opencode-config-assignments")[0]?.body, { config: "secops", target: { everyone: true } })
  assert.equal(cli.lastJson().changed, true)
})

test("opencode-config unassign asks first, and stops when no one is at the terminal", async () => {
  const routes: Route = (call) => call.path === "/v1/org/opencode-config-assignments/remove" ? { body: { result: "unassigned", config: "secops" } } : undefined
  const unattended = setUp(routes)
  assert.equal(await unattended.run("opencode-config", "unassign", "--teams", "SecOps Pilot"), 1)
  assert.equal(unattended.lastError().error, "confirmation_required")
  assert.equal(unattended.sent("POST", "/v1/org/opencode-config-assignments/remove").length, 0)

  const cli = setUp(routes, { interactive: true, confirm: true })
  assert.equal(await cli.run("opencode-config", "unassign", "--teams", "SecOps Pilot"), 0)
  assert.deepEqual(cli.sent("POST", "/v1/org/opencode-config-assignments/remove")[0]?.body, { target: { teamId: "team_1" } })
  assert.equal(cli.out.at(-1), "Unassigned secops from team SecOps Pilot.")
})

test("opencode-config list, show and status read what the organization has", async () => {
  const assignment = { scope: "team", teamId: "team_1", memberId: null, label: "team SecOps Pilot", config: "secops", assignedAt: "2026-11-30T10:05:00.000Z" }
  const member = { memberId: "member_2", name: "Sam", email: "sam@acme.test", config: "secops", via: "team SecOps Pilot", state: "applied", version: 1, deliveredVersion: 1, deliveredAt: "2026-11-30T10:06:00.000Z", appliedAt: "2026-11-30T10:07:00.000Z" }
  const cli = setUp((call) => {
    if (call.method !== "GET") return undefined
    if (call.path === "/v1/org/opencode-configs") return { body: { configs: [{ ...RECORD, assignments: 1 }], assignments: [assignment], replaces: [] } }
    if (call.path === "/v1/org/opencode-configs/secops") return { body: { config: RECORD, content: DOCUMENT, assignments: [assignment] } }
    if (call.path === "/v1/org/opencode-config-status") return { body: { members: [member] } }
    return undefined
  }, { interactive: true })
  assert.equal(await cli.run("opencode-config", "list"), 0)
  assert.match(cli.out.at(-1) ?? "", /^NAME\s+VERSION\s+BYTES\s+ASSIGNED TO\s+UPDATED\nsecops\s+1\s+71\s+team SecOps Pilot\s+2026-11-30T10:00:00\.000Z$/)
  assert.equal(await cli.run("opencode-config", "show", "secops", "--json"), 0)
  assert.deepEqual(cli.lastJson().content, DOCUMENT)
  assert.equal(await cli.run("opencode-config", "status", "secops"), 0)
  assert.equal(cli.sent("GET", "/v1/org/opencode-config-status")[0]?.query, "?config=secops")
  assert.match(cli.out.at(-1) ?? "", /^MEMBER\s+CONFIG\s+VIA\s+STATE\s+VERSION\s+LAST CHECK-IN\nsam@acme\.test\s+secops\s+team SecOps Pilot\s+applied\s+1\s+2026-11-30T10:07:00\.000Z\napplied: /)
})

test("opencode-config remove passes on that a config is still assigned, and the feature being off", async () => {
  let reply: { status: number; body: unknown } = { status: 409, body: { error: "still_assigned", message: "This config is still assigned in 1 place. Unassign it first. Nothing was removed." } }
  const cli = setUp((call) => call.path.startsWith("/v1/org/opencode-config") ? reply : undefined)
  assert.equal(await cli.run("opencode-config", "remove", "secops", "--force"), 1)
  assert.equal(cli.lastError().error, "still_assigned")
  reply = { status: 404, body: { error: "feature_disabled", message: "Managed OpenCode config is not turned on for this organization." } }
  assert.equal(await cli.run("opencode-config", "list"), 1)
  assert.equal(cli.lastError().message, "Managed OpenCode config is not turned on for this organization.")
  reply = { status: 200, body: { result: "not_found" } }
  assert.equal(await cli.run("opencode-config", "remove", "secops", "--force", "--json"), 0)
  assert.deepEqual(cli.lastJson(), { name: "secops", removed: false })
})

test("policies publish stores the file and assigns it to one team, locked", async () => {
  const cli = setUp((call) => {
    if (call.method === "PUT") return { body: { result: "created", config: RECORD } }
    if (call.method === "POST") return { body: { result: "assigned", replaced: null, assignment: { locked: true } } }
    return undefined
  }, { interactive: true })
  assert.equal(await cli.run("policies", "publish", file(JSON.stringify(DOCUMENT)), "--team", "SecOps Pilot", "--lock"), 0)
  assert.deepEqual(cli.sent("PUT", "/v1/org/opencode-configs/secops-pilot")[0]?.body, { config: DOCUMENT })
  assert.deepEqual(cli.sent("POST", "/v1/org/opencode-config-assignments")[0]?.body, { config: "secops-pilot", target: { teamId: "team_1" }, lock: true })
  assert.equal(cli.out.at(-1), [
    "Published secops-pilot (version 1).",
    "Assigned secops-pilot to team SecOps Pilot.",
    "It replaces the command, file edit, outside folder, web search and local skill rules of Agent permissions for the people it is assigned to. Their desktop apps pick it up the next time they check in; see `openwork opencode-config status secops-pilot`.",
    "Locked: each desktop app checks the file every 30 seconds and puts this version back when it was edited. An edit can be in effect until the next check.",
  ].join("\n"))
})

test("policies publish needs a team, takes --name, sends nothing on --dry-run, and says the file was stored when locking is off", async () => {
  let assignReply: { status?: number; body: unknown } = { status: 404, body: { error: "feature_disabled", feature: "managedOpencodeConfigLock", message: "Locking a managed OpenCode config is not turned on for this organization. Nothing was assigned." } }
  const cli = setUp((call) => {
    if (call.method === "PUT") return { body: { result: "created", config: RECORD } }
    if (call.method === "POST") return assignReply
    return undefined
  })
  const path = file(JSON.stringify(DOCUMENT))
  assert.equal(await cli.run("policies", "publish", path), 1)
  assert.equal(cli.lastError().error, "usage")
  assert.equal(await cli.run("policies", "publish", path, "--team", "SecOps Pilot", "--lock", "--unlock"), 1)
  assert.equal(cli.lastError().error, "usage")
  assert.equal(await cli.run("policies", "publish", path, "--team", "Nobody"), 1)
  assert.equal(cli.lastError().error, "unknown_team")
  assert.equal(await cli.run("policies", "publish", path, "--team", "team_1", "--name", "secops", "--dry-run"), 0)
  assert.deepEqual(cli.lastJson(), { dryRun: true, requests: [
    { method: "PUT", path: "/v1/org/opencode-configs/secops", keys: ["permissions"] },
    { method: "POST", path: "/v1/org/opencode-config-assignments", body: { config: "secops", target: { teamId: "team_1" } } },
  ] })
  assert.equal(cli.calls.filter((call) => call.method !== "GET").length, 0)
  assert.equal(await cli.run("policies", "publish", path, "--team", "team_1", "--name", "secops", "--lock"), 1)
  assert.equal(cli.lastError().error, "feature_disabled")
  assert.equal(cli.lastError().message, "Published secops (version 1). It was not assigned to team SecOps Pilot: Locking a managed OpenCode config is not turned on for this organization. Nothing was assigned.")
  assignReply = { body: { result: "exists", replaced: null, assignment: { locked: false } } }
  assert.equal(await cli.run("policies", "publish", path, "--team", "team_1", "--name", "secops"), 0)
  assert.equal(cli.lastJson().changed, true)
  assert.equal(cli.lastJson().results[0].result, "exists")
})

test("opencode-config assign --lock and --unlock change only the lock", async () => {
  let locked = true
  const cli = setUp((call) => call.method === "POST" ? { body: { result: "updated", replaced: null, assignment: { locked } } } : undefined, { interactive: true })
  assert.equal(await cli.run("opencode-config", "assign", "secops", "--teams", "SecOps Pilot", "--lock"), 0)
  assert.equal(cli.out.at(-1), [
    "Locked secops for team SecOps Pilot.",
    "Locked: each desktop app checks the file every 30 seconds and puts this version back when it was edited. An edit can be in effect until the next check.",
  ].join("\n"))
  locked = false
  assert.equal(await cli.run("opencode-config", "assign", "secops", "--teams", "SecOps Pilot", "--unlock"), 0)
  assert.deepEqual(cli.sent("POST", "/v1/org/opencode-config-assignments").map((call) => call.body), [
    { config: "secops", target: { teamId: "team_1" }, lock: true },
    { config: "secops", target: { teamId: "team_1" }, lock: false },
  ])
  assert.equal(cli.out.at(-1), "Unlocked secops for team SecOps Pilot. Local edits are no longer put back.")
  assert.equal(await cli.run("opencode-config", "publish", "secops", file("{}"), "--lock"), 1)
  assert.match(cli.err.at(-1) ?? "", /--lock is not an option of this command/)
})

test("policies status --team keeps the members of that team and shows local edits of a locked config", async () => {
  const row = { name: "Sam", config: "secops", via: "team SecOps Pilot", state: "applied", version: 1, deliveredVersion: 1, deliveredAt: "2026-11-30T10:06:00.000Z", appliedAt: "2026-11-30T10:07:00.000Z", locked: true }
  const members = [
    { ...row, memberId: "member_2", email: "sam@acme.test", changedLocallyAt: "2026-11-30T11:00:00.000Z", localChanges: 2 },
    { ...row, memberId: "member_9", email: "kim@acme.test", changedLocallyAt: null, localChanges: 0 },
  ]
  const cli = setUp((call) => call.path === "/v1/org/opencode-config-status" ? { body: { members } } : undefined, { interactive: true })
  assert.equal(await cli.run("policies", "status", "--team", "SecOps Pilot"), 0)
  assert.match(cli.out.at(-1) ?? "", /^MEMBER\s+CONFIG\s+VIA\s+STATE\s+VERSION\s+LAST CHECK-IN\s+LOCKED\s+LOCAL EDITS\s+LAST EDIT\nsam@acme\.test\s+secops\s+team SecOps Pilot\s+applied\s+1\s+2026-11-30T10:07:00\.000Z\s+yes\s+2\s+2026-11-30T11:00:00\.000Z\napplied: [^\n]+\nlocal edits: /)
  assert.doesNotMatch(cli.out.at(-1) ?? "", /kim@acme\.test/)
  assert.equal(await cli.run("policies", "status", "--json"), 0)
  assert.equal(cli.lastJson().members.length, 2)
})
