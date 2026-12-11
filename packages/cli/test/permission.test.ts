import assert from "node:assert/strict"
import { test } from "node:test"
import { harness, type Call, type Route } from "./harness.ts"

const AGENTS = "/v1/personal-agents"
const AGENT = { id: "pga_morningbrief", name: "Morning Brief", state: "active" }
const PATH = "/v1/record-permissions"
const RECORD_QUERY = `?record=agent%3A${AGENT.id}`
const ROUTINES_QUERY = `${RECORD_QUERY}%2Froutines`
const HISTORY_QUERY = `${RECORD_QUERY}%2Fhistory`
const WHO_QUERY = `?for=agent%3A${AGENT.id}`
const RESET = `${PATH}/reset`
const WHO = 'agent:"Morning Brief"'
const ROUTINES = `${WHO}/routines`
const AGENT_REF = { kind: "agent", id: AGENT.id }
const RESET_REQUEST = { method: "POST", path: RESET, body: { record: AGENT_REF } }
const DANA = { memberId: "member_dana", name: "Dana" }
const UNTIL = "2027-01-31T23:59:59.999Z"
const READ = { record: { ...AGENT_REF, part: "routines" }, who: AGENT_REF, access: "read" }
const WRITE = { ...READ, access: "write" }

function rowRecord(part: string | null) {
  return { ...AGENT_REF, part, name: AGENT.name }
}

const READ_ROW = {
  id: "rcp_routines_read",
  ...READ,
  record: rowRecord("routines"),
  who: { ...AGENT_REF, name: AGENT.name },
  asksFirst: false,
  once: false,
  expiresAt: null,
  source: "starter",
  createdBy: DANA,
  createdAt: "2026-12-01T09:00:00.000Z",
}
const WRITE_ROW = { ...READ_ROW, id: "rcp_routines_write", access: "write", source: "person", once: true }
const BRIEF_ROW = { ...WRITE_ROW, id: "rcp_brief_write", record: rowRecord("brief"), asksFirst: true, once: false, expiresAt: UNTIL }
const OTHER_SUBJECT_ROW = {
  ...WRITE_ROW,
  id: "rcp_other_subject",
  who: { kind: "agent", id: "pga_eveningbrief", name: "Evening Brief" },
  once: false,
}
const ROWS = [BRIEF_ROW, READ_ROW, WRITE_ROW, OTHER_SUBJECT_ROW]
const STARTER_ROWS = [READ_ROW, { ...WRITE_ROW, id: "rcp_starter_write", source: "starter", once: false, asksFirst: true }]
const GRANT_ARGS = ["permission", "grant", ROUTINES, WHO]
const REVOKE_ARGS = ["permission", "revoke", ROUTINES, WHO]

function setUp(options: { interactive?: boolean; route?: Route } = {}) {
  const routes: Route = (call) => {
    const reply = options.route?.(call)
    if (reply) return reply
    if (call.method === "GET" && call.path === AGENTS) return { body: { items: [{ agent: AGENT, role: "owner", owner: DANA }] } }
    if (call.method === "GET" && call.path === PATH) {
      const query = new URLSearchParams(call.query)
      const record = query.get("record")
      const who = query.get("for")
      const agentRef = `agent:${AGENT.id}`
      if (record === agentRef) return { body: { permissions: ROWS } }
      if (record?.startsWith(`${agentRef}/`)) return { body: { permissions: ROWS.filter((row) => record === `${agentRef}/${row.record.part}`) } }
      if (who === agentRef) return { body: { permissions: ROWS.filter((row) => row.who.id === AGENT.id) } }
    }
    if (call.method === "POST" && call.path === RESET) return { body: { permissions: STARTER_ROWS } }
    if (call.method === "DELETE") {
      const row = ROWS.find(({ id }) => call.path === `${PATH}/${id}`)
      if (row) return { body: { permission: row } }
    }
    return undefined
  }
  const cli = harness({ env: { OPENWORK_API_KEY: "den_key" }, interactive: options.interactive, routes })
  return {
    ...cli,
    lastJson: () => JSON.parse(cli.out.at(-1) ?? "null"),
    lastError: () => JSON.parse(cli.err.at(-1) ?? "null"),
    writes: () => cli.calls.filter((call) => call.method !== "GET").map(request),
  }
}

function request({ method, path, body }: Call) {
  return { method, path, ...(body === undefined ? {} : { body }) }
}

function listRequest(call: Call) {
  return { ...request(call), query: call.query }
}

function post(body: unknown) {
  return { method: "POST", path: PATH, body }
}

function remove(id: string) {
  return { method: "DELETE", path: `${PATH}/${id}` }
}

function grantReplies(...permissions: (Omit<typeof READ_ROW, "expiresAt"> & { expiresAt: string | null })[]): Route {
  let index = 0
  return (call) => call.method === "POST" && call.path === PATH
    ? { body: { permission: permissions[index++] } }
    : undefined
}

test("permission grant --write keeps the server response in JSON", async () => {
  const permission = { ...WRITE_ROW, once: false }
  const cli = setUp({ route: grantReplies(permission) })
  assert.equal(await cli.run(...GRANT_ARGS, "--write", "--json"), 0)
  assert.deepEqual(cli.writes(), [post(WRITE)])
  assert.deepEqual(cli.lastJson(), { permission })
})

test("permission grant sends read before write and only the write asks first", async () => {
  const cli = setUp({ interactive: true, route: grantReplies(READ_ROW, { ...WRITE_ROW, asksFirst: true, once: false }) })
  assert.equal(await cli.run(...GRANT_ARGS, "--read", "--write", "--ask-first"), 0)
  assert.deepEqual(cli.writes(), [post(READ), post({ ...WRITE, asksFirst: true })])
  assert.equal(cli.out.at(-1), "Recorded: Morning Brief may read its routines. Reads are not limited by these rows yet.\nBy default, Morning Brief asks first before it can change its routines.")
})

test("permission grant accepts a bare --once at the end of the command", async () => {
  const cli = setUp({ interactive: true, route: grantReplies(WRITE_ROW) })
  assert.equal(await cli.run(...GRANT_ARGS, "--write", "--once"), 0)
  assert.deepEqual(cli.writes(), [post({ ...WRITE, once: true })])
  assert.equal(cli.out.at(-1), "Morning Brief can change its routines once without asking first.")
})

test("permission grant accepts a bare --once before the positional arguments", async () => {
  const cli = setUp({ route: grantReplies(WRITE_ROW) })
  assert.equal(await cli.run("permission", "grant", "--once", "--write", ROUTINES, WHO), 0)
  assert.deepEqual(cli.writes(), [post({ ...WRITE, once: true })])
})

test("permission grant accepts a bare --once before --dry-run", async () => {
  const cli = setUp()
  assert.equal(await cli.run(...GRANT_ARGS, "--write", "--once", "--dry-run"), 0)
  assert.deepEqual(cli.lastJson(), { dryRun: true, request: post({ ...WRITE, once: true }) })
  assert.deepEqual(cli.sent("POST", PATH), [])
  assert.deepEqual(cli.writes(), [])
})

test("permission grant --until makes a date expire at the end of that day UTC", async (t) => {
  t.mock.method(Date, "now", () => Date.parse("2026-12-01T00:00:00.000Z"))
  const cli = setUp({ interactive: true, route: grantReplies({ ...WRITE_ROW, once: false, expiresAt: UNTIL }) })
  assert.equal(await cli.run(...GRANT_ARGS, "--write", "--until", "2027-01-31"), 0)
  assert.deepEqual(cli.writes(), [post({ ...WRITE, expiresAt: "2027-01-31T23:59:59.999Z" })])
  assert.equal(cli.out.at(-1), "Morning Brief can change its routines without asking first until 2027-01-31.")
})

test("permission grant --until sends an offset date-time as the same instant in UTC", async (t) => {
  t.mock.method(Date, "now", () => Date.parse("2026-12-01T00:00:00.000Z"))
  const expiresAt = "2027-01-31T09:00:00.000Z"
  const cli = setUp({ interactive: true, route: grantReplies({ ...WRITE_ROW, once: false, expiresAt }) })
  assert.equal(await cli.run(...GRANT_ARGS, "--write", "--until", "2027-01-31T10:00:00+01:00"), 0)
  assert.deepEqual(cli.writes(), [post({ ...WRITE, expiresAt })])
  assert.equal(cli.out.at(-1), `Morning Brief can change its routines without asking first until ${expiresAt}.`)
})

for (const [label, record, flags, message] of [
  ["no access flag", ROUTINES, [], /Choose --read, --write, or both/],
  ["both --once and --until", ROUTINES, ["--write", "--once", "--until", "2027-01-31"], /Choose --once or --until/],
  ["both --ask-first and --once", ROUTINES, ["--write", "--ask-first", "--once"], /^Choose --ask-first or --once, not both\.$/],
  ["an end date in 2038", ROUTINES, ["--write", "--until", "2038-01-01"], /^Choose an end date before 2038\.$/],
  ["an offset date-time at the 2038 cutoff in UTC", ROUTINES, ["--write", "--until", "2037-12-31T23:00:00-01:00"], /^Choose an end date before 2038\.$/],
  ["--ask-first with read only", ROUTINES, ["--read", "--ask-first"], /only with --write/],
  ["an invalid date", ROUTINES, ["--write", "--until", "2027-02-30"], /Give --until a date/],
  ["a record without the agent prefix", "Morning Brief/routines", ["--write"], /Name the record with agent:/],
] as const) {
  test(`permission grant rejects ${label} before making a request`, async () => {
    const cli = setUp()
    assert.equal(await cli.run("permission", "grant", record, WHO, ...flags), 1)
    assert.equal(cli.lastError().error, "usage")
    assert.match(cli.lastError().message, message)
    assert.deepEqual(cli.sent("POST", PATH), [])
    assert.deepEqual(cli.calls, [])
    assert.deepEqual(cli.out, [])
  })
}

test("permission grant treats an unrecognized slash suffix as part of the agent name", async () => {
  const cli = setUp()
  assert.equal(await cli.run("permission", "grant", "agent:Morning Brief/bar", WHO, "--write"), 1)
  assert.deepEqual(cli.lastError(), {
    error: "unknown_agent",
    message: 'No agent with the id or name "Morning Brief/bar". Run `openwork agents list`, or `openwork agents list --all` as an admin.',
  })
  assert.deepEqual(cli.calls.map(request), [{ method: "GET", path: AGENTS }])
  assert.deepEqual(cli.sent("POST", PATH), [])
})

for (const who of ["dana@example.test", "team:Design"]) {
  test(`permission grant rejects ${who} as an unsupported subject before any request`, async () => {
    const cli = setUp()
    assert.equal(await cli.run("permission", "grant", ROUTINES, who, "--write"), 1)
    assert.deepEqual(cli.lastError(), {
      error: "unsupported_who",
      message: `For now a permission on an agent's records can only be given to that agent itself, for example ${WHO}.`,
    })
    assert.deepEqual(cli.sent("POST", PATH), [])
    assert.deepEqual(cli.calls, [])
  })
}

for (const [record, part, label] of [
  ["agent:Morning Brief/brief", "brief", "change its brief"],
  [`${WHO}/brief`, "brief", "change its brief"],
  [ROUTINES, "routines", "change its routines"],
  [`agent:${AGENT.id}/memory`, "memory", "add a note to its memory"],
  [WHO, null, "change its name"],
] as const) {
  test(`permission grant resolves ${record} to ${part === null ? "agent" : `agent_${part}`}`, async () => {
    const cli = setUp({ interactive: true, route: grantReplies({ ...WRITE_ROW, record: rowRecord(part), once: false }) })
    assert.equal(await cli.run("permission", "grant", record, WHO, "--write"), 0)
    assert.deepEqual(cli.writes(), [post({ ...WRITE, record: part === null ? AGENT_REF : { ...AGENT_REF, part } })])
    assert.equal(cli.out.at(-1), `Morning Brief can now ${label} without asking first. A Block or Ask tool rule still wins.`)
  })
}

test("permission grant reports that a history read row changes nothing", async () => {
  const cli = setUp({ interactive: true, route: grantReplies({ ...READ_ROW, record: rowRecord("history") }) })
  assert.equal(await cli.run("permission", "grant", `${WHO}/history`, WHO, "--read"), 0)
  assert.equal(cli.out.at(-1), "Recorded: Morning Brief may read its history. Reads are not limited by these rows yet.")
})

for (const flags of [["--write"], ["--read", "--write"]]) {
  test(`permission grant rejects ${flags.join(" ")} on history before making a request`, async () => {
    const cli = setUp()
    assert.equal(await cli.run("permission", "grant", `${WHO}/history`, WHO, ...flags), 1)
    assert.deepEqual(cli.lastError(), { error: "usage", message: "An agent's history can only be read. Use --read." })
    assert.deepEqual(cli.calls, [])
  })
}

test("permission grant dry-run prints one request or ordered requests without sending a POST", async () => {
  const cli = setUp()
  assert.equal(await cli.run(...GRANT_ARGS, "--write", "--dry-run"), 0)
  assert.deepEqual(cli.lastJson(), { dryRun: true, request: post(WRITE) })
  assert.equal(await cli.run(...GRANT_ARGS, "--read", "--write", "--dry-run"), 0)
  assert.deepEqual(cli.lastJson(), { dryRun: true, requests: [post(READ), post(WRITE)] })
  assert.deepEqual(cli.sent("POST", PATH), [])
  assert.deepEqual(cli.writes(), [])
})

test("permission revoke --write deletes only the matching active write row", async () => {
  const cli = setUp({ interactive: true })
  assert.equal(await cli.run(...REVOKE_ARGS, "--write"), 0)
  assert.deepEqual(cli.sent("GET", PATH).map(listRequest), [{ method: "GET", path: PATH, query: ROUTINES_QUERY }])
  assert.deepEqual(cli.writes(), [remove(WRITE_ROW.id)])
  assert.equal(cli.out.at(-1), "By default, Morning Brief asks first again before it can change its routines.")
})

test("permission revoke --read says the row was removed, not that reading is blocked", async () => {
  const cli = setUp({ interactive: true })
  assert.equal(await cli.run(...REVOKE_ARGS, "--read"), 0)
  assert.deepEqual(cli.writes(), [remove(READ_ROW.id)])
  assert.equal(cli.out.at(-1), "Removed: read on its routines for Morning Brief.")
})

test("permission revoke says the ask-first row was removed, since it does not change the default", async () => {
  const cli = setUp({ interactive: true })
  assert.equal(await cli.run("permission", "revoke", `${WHO}/brief`, WHO, "--write"), 0)
  assert.deepEqual(cli.writes(), [remove(BRIEF_ROW.id)])
  assert.equal(cli.out.at(-1), "Removed: write on its brief for Morning Brief.")
})

test("permission revoke without an access flag deletes both matching rows", async () => {
  const cli = setUp()
  assert.equal(await cli.run(...REVOKE_ARGS), 0)
  assert.deepEqual(cli.sent("GET", PATH).map(listRequest), [{ method: "GET", path: PATH, query: ROUTINES_QUERY }])
  assert.deepEqual(cli.writes(), [remove(READ_ROW.id), remove(WRITE_ROW.id)])
  assert.deepEqual(cli.lastJson(), { permissions: [READ_ROW, WRITE_ROW] })
})

test("permission revoke reports unknown_permission and sends no DELETE when no row matches", async () => {
  const cli = setUp()
  assert.equal(await cli.run("permission", "revoke", `${WHO}/history`, WHO, "--write"), 1)
  assert.deepEqual(cli.lastError(), { error: "unknown_permission", message: "Morning Brief has no matching permission on that record." })
  assert.deepEqual(cli.sent("GET", PATH).map(listRequest), [{ method: "GET", path: PATH, query: HISTORY_QUERY }])
  assert.deepEqual(cli.writes(), [])
})

test("permission revoke dry-run shows the matching deletes without sending them", async () => {
  const cli = setUp()
  assert.equal(await cli.run(...REVOKE_ARGS, "--dry-run"), 0)
  assert.deepEqual(cli.lastJson(), { dryRun: true, requests: [remove(READ_ROW.id), remove(WRITE_ROW.id)] })
  assert.deepEqual(cli.sent("GET", PATH).map(listRequest), [{ method: "GET", path: PATH, query: ROUTINES_QUERY }])
  assert.deepEqual(cli.writes(), [])
})

for (const [label, flags, query, permissions] of [
  ["all rows on the agent", ["--on", WHO], RECORD_QUERY, ROWS],
  ["only rows on routines", ["--on", ROUTINES], ROUTINES_QUERY, [READ_ROW, WRITE_ROW, OTHER_SUBJECT_ROW]],
  ["only rows with the agent as subject", ["--for", WHO], WHO_QUERY, [BRIEF_ROW, READ_ROW, WRITE_ROW]],
] as const) {
  test(`permission list --json prints ${label}`, async () => {
    const cli = setUp({ interactive: true })
    assert.equal(await cli.run("permission", "list", ...flags, "--json"), 0)
    assert.deepEqual(cli.sent("GET", PATH).map(listRequest), [{ method: "GET", path: PATH, query }])
    assert.deepEqual(cli.lastJson(), { permissions })
    assert.deepEqual(cli.writes(), [])
  })
}

test("permission list --on sends an encoded reference for the requested part", async () => {
  const cli = setUp()
  assert.equal(await cli.run("permission", "list", "--on", ROUTINES), 0)
  assert.deepEqual(cli.sent("GET", PATH).map(({ query }) => query), [ROUTINES_QUERY])
  assert.equal(new URLSearchParams(cli.sent("GET", PATH)[0]?.query).get("record"), `agent:${AGENT.id}/routines`)
})

test("permission list --for sends the agent as a who reference", async () => {
  const cli = setUp()
  assert.equal(await cli.run("permission", "list", "--for", WHO), 0)
  assert.deepEqual(cli.sent("GET", PATH).map(({ query }) => query), [WHO_QUERY])
  assert.equal(new URLSearchParams(cli.sent("GET", PATH)[0]?.query).get("for"), `agent:${AGENT.id}`)
})

test("permission list shows typed records, approval, limits and sources in the table", async () => {
  const cli = setUp({ interactive: true })
  assert.equal(await cli.run("permission", "list", "--on", WHO), 0)
  assert.deepEqual(cli.sent("GET", PATH).map(listRequest), [{ method: "GET", path: PATH, query: RECORD_QUERY }])
  assert.deepEqual(cli.out.at(-1)?.split("\n").map((line) => line.split(/ {2,}/)), [
    ["Record", "Who", "Access", "Asks first", "Limit", "From"],
    [`${WHO}/brief`, WHO, "write", "yes", "until 2027-01-31", "person (Dana)"],
    [`${WHO}/routines`, WHO, "read", "no", "starter"],
    [`${WHO}/routines`, WHO, "write", "no", "once", "person (Dana)"],
    [`${WHO}/routines`, 'agent:"Evening Brief"', "write", "no", "person (Dana)"],
  ])
})

for (const [label, flags] of [
  ["both --on and --for", ["--on", WHO, "--for", WHO]],
  ["neither --on nor --for", []],
] as const) {
  test(`permission list rejects ${label} before any request`, async () => {
    const cli = setUp()
    assert.equal(await cli.run("permission", "list", ...flags), 1)
    assert.deepEqual(cli.lastError(), { error: "usage", message: "Choose --on <record> or --for <who>, not both." })
    assert.deepEqual(cli.sent("GET", PATH), [])
    assert.deepEqual(cli.calls, [])
  })
}

test("permission reset --force sends the whole agent record in the body and prints the starter permissions", async () => {
  const cli = setUp()
  assert.equal(await cli.run("permission", "reset", AGENT.name, "--force"), 0)
  assert.deepEqual(cli.writes(), [RESET_REQUEST])
  assert.deepEqual(cli.lastJson(), { permissions: STARTER_ROWS })
})

test("permission reset sends the whole agent record in the body", async () => {
  const cli = setUp({ interactive: true })
  assert.equal(await cli.run("permission", "reset", AGENT.name, "--force"), 0)
  assert.deepEqual(cli.sent("POST", RESET).map(({ body }) => body), [{ record: { kind: "agent", id: AGENT.id } }])
  assert.equal(cli.out.at(-1), "Morning Brief is back to its starter permissions.")
})

test("permission reset dry-run prints the reset request without sending it", async () => {
  const cli = setUp()
  assert.equal(await cli.run("permission", "reset", AGENT.name, "--dry-run"), 0)
  assert.deepEqual(cli.lastJson(), { dryRun: true, request: RESET_REQUEST })
  assert.deepEqual(cli.sent("POST", RESET), [])
  assert.deepEqual(cli.writes(), [])
})

test("automations create still takes a date-time after --once even with permission in argv", async () => {
  const cli = setUp()
  const future = new Date(Date.now() + 86_400_000).toISOString()
  const path = "/v1/cloud-automations"
  assert.equal(await cli.run("automations", "create", "permission", "--instructions", "Summarize open tasks.", "--timezone", "UTC", "--dry-run", "--once", future), 0)
  assert.deepEqual(cli.lastJson(), {
    dryRun: true,
    request: {
      method: "POST",
      path,
      body: {
        name: "permission",
        schedule: { kind: "once", timezone: "UTC", at: Date.parse(future) },
        action: { kind: "agent", instructions: "Summarize open tasks.", model: { providerId: "openwork-cloud", modelId: "default" } },
      },
    },
  })
  assert.deepEqual(cli.sent("POST", path), [])
  assert.deepEqual(cli.calls, [])
})

for (const args of [["help", "permission"], ["permission", "--help"]]) {
  test(`${args.join(" ")} shows usage for all four commands`, async () => {
    const cli = setUp()
    assert.equal(await cli.run(...args), 0)
    assert.deepEqual(cli.out.at(-1)?.split("\n").map((line) => line.trim()).filter((line) => line.startsWith("openwork permission ")), [
      "openwork permission grant <record> <who> --read|--write [--ask-first] [--once|--until <date>]",
      "openwork permission revoke <record> <who> [--read|--write]",
      "openwork permission list --on <record> | --for <who>",
      "openwork permission reset <agent>",
    ])
    assert.deepEqual(cli.calls, [])
  })
}
