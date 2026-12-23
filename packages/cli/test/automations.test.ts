import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { harness, type Route } from "./harness.ts"

const PATH = "/v1/automations"
const CREATE = "/v1/cloud-automations"
const TARGET = `${PATH}/atm_01aaaaaaaaaaaaaaaaaaaaaaaa`
const NAME = "Weekly digest"
const INSTRUCTIONS = "Summarize open tasks."
const MODEL = { providerId: "openwork-cloud", modelId: "default" }
const NEXT = "2027-01-04T09:05:00.000Z"
const DAILY = { kind: "daily", timezone: "UTC", hour: 9, minute: 5 }
const LATEST_RUN = { id: "atr_previous", status: "succeeded" }
const DETAIL = {
  automation: { id: "atm_01aaaaaaaaaaaaaaaaaaaaaaaa", name: NAME, state: "active", agentId: null, nextDueAt: Date.parse(NEXT) },
  revision: { executionTarget: "cloud", schedule: DAILY, instructions: INSTRUCTIONS, model: MODEL },
  latestRun: { ...LATEST_RUN, internalField: "not in the CLI summary" },
}
const OUTPUT_STATE = { id: "atm_01aaaaaaaaaaaaaaaaaaaaaaaa", name: NAME, state: "active", nextDueAt: NEXT }
const OUTPUT_SUMMARY = { ...OUTPUT_STATE, schedule: "daily 09:05 UTC", latestRun: LATEST_RUN }
const CREATE_ARGS = ["create", NAME, "--instructions", INSTRUCTIONS]

function setUp(routes: Route, options: { interactive?: boolean; confirm?: boolean } = {}) {
  const cli = harness({ env: { OPENWORK_API_KEY: "test_key" }, routes, ...options })
  return {
    ...cli,
    run: (...args: string[]) => cli.run("automations", ...args),
    lastJson: () => JSON.parse(cli.out.at(-1) ?? "null"),
    lastError: () => JSON.parse(cli.err.at(-1) ?? "null"),
    writes: () => cli.calls.filter((call) => call.method !== "GET"),
  }
}

const ARCHIVED = { ...DETAIL, automation: { ...DETAIL.automation, id: "atm_archived", name: "Archived review", state: "archived", nextDueAt: null }, latestRun: null }
const DESKTOP = { ...DETAIL, automation: { ...DETAIL.automation, id: "atm_01dddddddddddddddddddddddd" }, revision: { ...DETAIL.revision, executionTarget: "desktop" } }
const ROUTINE = { ...DETAIL, automation: { ...DETAIL.automation, id: "atm_01eeeeeeeeeeeeeeeeeeeeeeee", agentId: "agt_routine" } }

const normal: Route = (call) => {
  if (call.method === "GET" && call.path === PATH) return { body: { items: [DETAIL], nextCursor: null } }
  if (call.method === "GET" && call.path === TARGET) return { body: DETAIL }
  if (call.method === "POST" && call.path === CREATE) return { status: 201, body: DETAIL }
  if (call.method === "POST" && call.path === `${TARGET}/run`) return { status: 202, body: { run: { id: "atr_new", status: "queued" } } }
  if (call.method === "POST" && call.path === `${TARGET}/deactivate`) return { body: { ...DETAIL, automation: { ...DETAIL.automation, state: "inactive", nextDueAt: null } } }
  if (call.method === "POST" && call.path === `${TARGET}/activate`) return { body: DETAIL }
  if (call.method === "DELETE" && call.path === TARGET) return { body: { ...DETAIL, automation: { ...DETAIL.automation, state: "archived", nextDueAt: null } } }
  return undefined
}

const paginated: Route = (call) => {
  if (call.path !== PATH || call.method !== "GET") return normal(call)
  const query = new URLSearchParams(call.query)
  if (query.get("limit") !== "100") return undefined
  if (!query.has("cursor")) return { body: { items: [DESKTOP, ROUTINE, ARCHIVED], nextCursor: "next+/=" } }
  if (query.get("cursor") === "next+/=") return { body: { items: [DETAIL], nextCursor: null } }
  return undefined
}

test("automations list follows the cursor even when the first page has no visible items", async () => {
  const cli = setUp(paginated)
  assert.equal(await cli.run("list"), 0)
  assert.deepEqual(cli.sent("GET", PATH).map((call) => call.query), ["?limit=100", "?limit=100&cursor=next%2B%2F%3D"])
  assert.deepEqual(cli.lastJson(), { automations: [OUTPUT_SUMMARY] })

  assert.equal(await cli.run("list", "--all"), 0)
  assert.deepEqual(cli.lastJson(), { automations: [
    { ...OUTPUT_SUMMARY, id: "atm_archived", name: "Archived review", state: "archived", nextDueAt: null, latestRun: null },
    OUTPUT_SUMMARY,
  ] })
})

test("automations list renders a readable table", async () => {
  const cli = setUp(normal, { interactive: true })
  assert.equal(await cli.run("list"), 0)
  assert.match(cli.out.at(-1) ?? "", /^NAME\s+STATE\s+SCHEDULE\s+NEXT RUN\s+LAST RUN STATUS\s+ID\nWeekly digest\s+active\s+daily 09:05 UTC\s+2027-01-04T09:05:00\.000Z\s+succeeded\s+atm_01aaaaaaaaaaaaaaaaaaaaaaaa$/)
})

test("automations get fetches details by exact id or a case-insensitive name", async () => {
  const cli = setUp(paginated)
  const expected = { ...OUTPUT_SUMMARY, instructions: INSTRUCTIONS, model: MODEL }
  assert.equal(await cli.run("get", "atm_01aaaaaaaaaaaaaaaaaaaaaaaa"), 0)
  assert.deepEqual(cli.lastJson(), expected)
  assert.deepEqual(cli.calls.map((call) => call.path), [TARGET])
  assert.equal(await cli.run("get", "wEEKLY DiGeST"), 0)
  assert.deepEqual(cli.lastJson(), expected)
  assert.deepEqual(cli.calls.slice(1).map((call) => call.path), [PATH, PATH, TARGET])
})

test("automations reports ambiguous and unknown names with a next step", async () => {
  const cli = setUp((call) => call.path === PATH
    ? { body: { items: [DESKTOP, ROUTINE, DETAIL, { ...DETAIL, automation: { ...DETAIL.automation, id: "atm_duplicate" } }], nextCursor: null } }
    : normal(call))
  for (const [target, error] of [[NAME, "ambiguous_automation"], ["Unlisted digest", "unknown_automation"], ["atm_missing", "unknown_automation"], ["atm_01ffffffffffffffffffffffff", "unknown_automation"]] as const) {
    assert.equal(await cli.run("run", target), 1)
    assert.equal(cli.lastError().error, error)
    assert.match(cli.lastError().message, /openwork automations list/)
  }
  assert.deepEqual(cli.writes(), [])
})

test("automations prefers a real id over a matching name and refuses non-standalone ids", async () => {
  const cli = setUp((call) => {
    if (call.path === PATH) return { body: { items: [{ ...DETAIL, automation: { ...DETAIL.automation, id: "atm_other", name: "atm_01aaaaaaaaaaaaaaaaaaaaaaaa" } }, DESKTOP, ROUTINE], nextCursor: null } }
    if (call.path === `${PATH}/atm_01dddddddddddddddddddddddd`) return { body: DESKTOP }
    if (call.path === `${PATH}/atm_01eeeeeeeeeeeeeeeeeeeeeeee`) return { body: ROUTINE }
    return normal(call)
  })
  assert.equal(await cli.run("get", "atm_01aaaaaaaaaaaaaaaaaaaaaaaa"), 0)
  assert.equal(cli.lastJson().id, "atm_01aaaaaaaaaaaaaaaaaaaaaaaa")
  for (const id of ["atm_01dddddddddddddddddddddddd", "atm_01eeeeeeeeeeeeeeeeeeeeeeee"]) {
    assert.equal(await cli.run("run", id), 1)
    assert.equal(cli.lastError().error, "unknown_automation")
  }
  assert.deepEqual(cli.writes(), [])
})

const FUTURE = new Date(Date.now() + 86_400_000).toISOString()
const CREATE_CASES = [
  { label: "daily in the local zone", flags: ["--at", "9:05"], schedule: { ...DAILY, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone }, model: MODEL },
  { label: "weekly with Sunday numbered zero and an explicit model", flags: ["--at", "09:05", "--on", "wed,Sun,wed", "--timezone", "UTC", "--provider", "example-provider", "--model", "example-model"], schedule: { ...DAILY, kind: "weekly", daysOfWeek: [0, 3] }, model: { providerId: "example-provider", modelId: "example-model" } },
  { label: "every few hours", flags: ["--every", "24", "--timezone", "UTC"], schedule: { kind: "interval", timezone: "UTC", everyHours: 24 }, model: MODEL },
  { label: "once in the future", flags: ["--once", FUTURE, "--timezone", "UTC"], schedule: { kind: "once", timezone: "UTC", at: Date.parse(FUTURE) }, model: MODEL },
]
for (const { label, flags, schedule, model } of CREATE_CASES) {
  test(`automations create sends the exact request for ${label}`, async () => {
    const cli = setUp(normal)
    assert.equal(await cli.run(...CREATE_ARGS, ...flags), 0)
    assert.deepEqual(cli.sent("POST", CREATE).map((call) => call.body), [
      { name: NAME, schedule, action: { kind: "agent", instructions: INSTRUCTIONS, model } },
    ])
    assert.deepEqual(cli.lastJson(), OUTPUT_STATE)
  })
}

test("automations create reads the instructions file as text", async () => {
  const cli = setUp(normal)
  const file = join(cli.configDir, "instructions.txt")
  const instructions = "Summarize open tasks.\nGroup by project.\n"
  writeFileSync(file, instructions)
  assert.equal(await cli.run("create", NAME, "--instructions-file", file, "--at", "09:05", "--timezone", "UTC"), 0)
  assert.deepEqual(cli.sent("POST", CREATE).map((call) => call.body), [
    { name: NAME, schedule: DAILY, action: { kind: "agent", instructions, model: MODEL } },
  ])
})

test("automations create validates instructions and schedules before any request", async () => {
  const cli = setUp(normal)
  for (const args of [
    ["--at", "09:05"],
    ["--at", "09:05", "--instructions", "", "--instructions-file", "unused.txt"],
    ["--at", "09:05", "--instructions", " "],
    ["--instructions", INSTRUCTIONS],
    ["--instructions", INSTRUCTIONS, "--at", "09:05", "--every", "3"],
    ["--instructions", INSTRUCTIONS, "--every", "3", "--once", FUTURE],
    ["--instructions", INSTRUCTIONS, "--every", "3", "--on", "mon"],
    ["--instructions", INSTRUCTIONS, "--at", "25:00"],
    ["--instructions", INSTRUCTIONS, "--at", "09:05", "--on", "someday"],
    ...["", "0", "1.5", "25", "junk"].map((value) => ["--instructions", INSTRUCTIONS, "--every", value]),
    ...["nowish", "2000-01-01T00:00:00Z"].map((value) => ["--instructions", INSTRUCTIONS, "--once", value]),
  ]) {
    assert.equal(await cli.run("create", NAME, ...args), 1, args.join(" "))
    assert.equal(cli.lastError().error, "usage", args.join(" "))
  }
  assert.deepEqual(cli.calls, [])
})

test("automations run posts an empty object and returns the queued run without waiting", async () => {
  const cli = setUp(normal, { interactive: true })
  assert.equal(await cli.run("run", "atm_01aaaaaaaaaaaaaaaaaaaaaaaa"), 0)
  assert.match(cli.out.at(-1) ?? "", /Asked for a run .*atr_new \(queued\)/)
  assert.deepEqual(cli.calls.map((call) => call.path), [TARGET, `${TARGET}/run`])
  assert.deepEqual(cli.sent("POST", `${TARGET}/run`).map((call) => call.body), [{}])
  assert.equal(await cli.run("run", NAME, "--json"), 0)
  assert.deepEqual(cli.lastJson(), { runId: "atr_new", status: "queued" })
})

test("automations pause and resume call the public state endpoints", async () => {
  const cli = setUp(normal)
  assert.equal(await cli.run("pause", NAME), 0)
  assert.deepEqual(cli.lastJson(), { ...OUTPUT_STATE, state: "inactive", nextDueAt: null })
  assert.equal(await cli.run("resume", NAME), 0)
  assert.deepEqual(cli.lastJson(), OUTPUT_STATE)
  assert.deepEqual(cli.writes().map(({ method, path, body }) => [method, path, body]), [
    ["POST", `${TARGET}/deactivate`, {}], ["POST", `${TARGET}/activate`, {}],
  ])
})

test("automations delete needs force without a terminal and archives instead of dropping history", async () => {
  const cli = setUp(normal)
  assert.equal(await cli.run("delete", "atm_01aaaaaaaaaaaaaaaaaaaaaaaa"), 1)
  assert.equal(cli.lastError().error, "confirmation_required")
  assert.deepEqual(cli.writes(), [])
  assert.equal(await cli.run("delete", "atm_01aaaaaaaaaaaaaaaaaaaaaaaa", "--force"), 0)
  assert.deepEqual(cli.lastJson(), { ...OUTPUT_STATE, state: "archived", nextDueAt: null })
  assert.deepEqual(cli.writes().map(({ method, path, body }) => [method, path, body]), [["DELETE", TARGET, undefined]])

  const terminal = setUp(normal, { interactive: true, confirm: true })
  assert.equal(await terminal.run("delete", "atm_01aaaaaaaaaaaaaaaaaaaaaaaa"), 0)
  assert.match(terminal.out.at(-1) ?? "", /Archived Weekly digest\. Its run history is kept\./)
})

test("automations dry-run previews all five writes and sends none", async () => {
  const cli = setUp(normal)
  assert.equal(await cli.run(...CREATE_ARGS, "--at", "09:05", "--timezone", "UTC", "--dry-run"), 0)
  assert.deepEqual(cli.lastJson(), { dryRun: true, request: { method: "POST", path: CREATE, body: { name: NAME, schedule: DAILY, action: { kind: "agent", instructions: INSTRUCTIONS, model: MODEL } } } })
  for (const [verb, tail] of [["run", "run"], ["pause", "deactivate"], ["resume", "activate"]] as const) {
    assert.equal(await cli.run(verb, NAME, "--dry-run"), 0)
    assert.deepEqual(cli.lastJson(), { dryRun: true, request: { method: "POST", path: `${TARGET}/${tail}`, body: {} } })
  }
  assert.equal(await cli.run("delete", NAME, "--dry-run"), 0)
  assert.deepEqual(cli.lastJson(), { dryRun: true, request: { method: "DELETE", path: TARGET } })
  assert.deepEqual(cli.writes(), [])
})

test("automations explains a cloud-disabled response from reads or writes", async () => {
  const disabled = { status: 403, body: { error: "automation_cloud_disabled" } }
  const cli = setUp((call) => call.path === PATH || call.method === "POST" ? disabled : normal(call))
  for (const args of [["list"], [...CREATE_ARGS, "--every", "2"], ["run", "atm_01aaaaaaaaaaaaaaaaaaaaaaaa"]]) {
    assert.equal(await cli.run(...args), 1)
    assert.equal(cli.lastError().error, "automation_cloud_disabled")
    assert.match(cli.lastError().message, /Cloud Automations are not available for this organization\./)
  }
})

test("automations uses the shared recent sign-in flow for writes", async () => {
  const cli = setUp((call) => call.method !== "GET"
    ? { status: 403, body: { reason: "fresh_auth_required" } }
    : normal(call))
  assert.equal(await cli.run("pause", "atm_01aaaaaaaaaaaaaaaaaaaaaaaa"), 1)
  assert.equal(cli.lastError().error, "recent_sign_in_required")
})

test("openwork help automations lists every subcommand", async () => {
  const cli = harness()
  assert.equal(await cli.run("help", "automations"), 0)
  for (const verb of ["list", "get", "create", "run", "pause", "resume", "delete"]) {
    assert.match(cli.out.join("\n"), new RegExp(`\\bautomations ${verb}\\b`))
  }
})

test("automations create takes --model and --provider together or not at all", async () => {
  const cli = setUp(normal)
  assert.equal(await cli.run("create", "Daily report", "--instructions", "Prepare the report.", "--at", "09:00", "--model", "example-model"), 1)
  assert.equal(cli.lastError().error, "usage")
  assert.match(cli.lastError().message, /--model and --provider together/)
  assert.equal(cli.sent("POST", "/v1/cloud-automations").length, 0)
})
