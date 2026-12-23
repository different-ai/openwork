import assert from "node:assert/strict"
import { test } from "node:test"
import { DETAILS, ORG, harness, type Call, type Route } from "./harness.ts"

const PREFERENCES = "/v1/org/model-preferences"
const PREVIEW = `${PREFERENCES}/preview`
const WORKBOT = "/v1/org/workbot-settings"
const TEAMS = [
  { id: "team_1", name: "Engineering", memberIds: ["member_2"], managedByScim: false, grantsOrganizationAdmin: false },
  { id: "team_2", name: "Support", memberIds: ["member_1"], managedByScim: false, grantsOrganizationAdmin: false },
]
const OWNER = DETAILS.members[0]!
const SAM = DETAILS.members[1]!
const FIRST = { providerId: "provider_1", modelId: "example-primary" }
const FALLBACK = { providerId: "provider_2", modelId: "example-fallback" }
const MODELS = [`${FIRST.providerId}/${FIRST.modelId}`, FALLBACK.modelId]
const DEFAULT = ["models", "default", ...MODELS, "--for", "workbot", "--everyone"]
const CHANGE = { experience: "workbot", teamIds: [], models: MODELS }
const SELECTED = {
  experience: "workbot", source: "organization", teamConflict: false, status: "selected", selected: FALLBACK,
  skipped: [{ modelId: FIRST.modelId, reason: "no_grant" }],
  spend: { state: "ok", buckets: [{ name: "Gateway", timeframe: "month", usedMicroUsd: 12_400_000, allowanceMicroUsd: 50_000_000, hardLimit: true }] },
}
const OFF = { experience: "workbot", source: "organization", teamConflict: false, status: "off", selected: null, skipped: [], reason: "workbot_off" }
const REPORT = {
  members: [
    { memberId: SAM.id, email: SAM.user.email, decisions: [SELECTED] },
    { memberId: OWNER.id, email: OWNER.user.email, decisions: [OFF] },
  ],
}
const BLOCKED = {
  members: [{ ...REPORT.members[0]!, decisions: [{
    ...SELECTED, status: "blocked", selected: null, reason: "budget_exhausted",
    spend: { state: "blocked", buckets: SELECTED.spend.buckets.map((bucket) => ({ ...bucket, usedMicroUsd: bucket.allowanceMicroUsd })) },
  }] }],
}

function setUp(routes: Route) {
  const cli = harness({
    env: { OPENWORK_API_KEY: "den_key" },
    routes: (call) => routes(call) ?? (call.method === "GET" && call.path === "/v1/org" ? { body: { ...DETAILS, teams: TEAMS } } : undefined),
  })
  return {
    ...cli,
    lastError: () => JSON.parse(cli.err.at(-1) ?? "null"),
    lastJson: () => JSON.parse(cli.out.at(-1) ?? "null"),
    mutations: () => cli.calls.filter(({ method, path }) => method !== "GET" && !(method === "POST" && path === PREVIEW)),
  }
}

function assertChange(call: Call | undefined, expected: { experience: string; teamIds: string[]; models: string[] }, allowBlocked = false) {
  assert.ok(call)
  assert.equal(call.headers.get("x-api-key"), "den_key")
  assert.equal(call.query, "")
  const { allowBlocked: ack, ...body } = call.body as typeof expected & { allowBlocked?: boolean }
  assert.deepEqual(body, expected)
  assert.equal(ack ?? false, allowBlocked)
}

test("models default --dry-run sends the ordered models to server preview but changes nothing", async () => {
  const cli = setUp(({ method, path }) => method === "POST" && path === PREVIEW ? { body: REPORT } : undefined)
  assert.equal(await cli.run(...DEFAULT, "--dry-run", "--json"), 0, cli.err.join("\n"))
  assert.equal(cli.sent("POST", PREVIEW).length, 1)
  assertChange(cli.sent("POST", PREVIEW)[0], CHANGE)
  assert.deepEqual(cli.mutations(), [])
  const answer = cli.lastJson()
  assert.deepEqual((answer.report ?? answer).members, REPORT.members)
})

test("preview compares the current selection to the proposed fallback", async () => {
  const report = { members: [{ ...REPORT.members[0], previous: { ...SELECTED, selected: FIRST, skipped: [] } }] }
  const cli = harness({ interactive: true, env: { OPENWORK_API_KEY: "den_key" }, routes: ({ path }) => path === PREVIEW ? { body: report } : undefined })
  assert.equal(await cli.run(...DEFAULT, "--dry-run"), 0)
  assert.match(cli.out.join("\n"), /example-primary \(provider_1\) → example-fallback \(provider_2\)/)
})

test("models default --dry-run does not turn a denied server preview into a local success", async () => {
  const cli = setUp(({ method, path }) => method === "POST" && path === PREVIEW
    ? { status: 403, body: { error: "forbidden" } }
    : undefined)
  assert.equal(await cli.run(...DEFAULT, "--dry-run", "--allow-blocked"), 1)
  assert.equal(cli.sent("POST", PREVIEW).length, 1)
  assert.equal(cli.lastError().error, "forbidden")
  assert.deepEqual(cli.mutations(), [])
})

test("models default saves only the requested experience and resolves team names to organization IDs", async () => {
  const cli = setUp(({ method, path }) => {
    if (method === "POST" && path === PREVIEW) return { body: { members: [] } }
    if (method === "PUT" && path === PREFERENCES) return { body: { members: [], saved: true } }
    return undefined
  })
  assert.equal(await cli.run("models", "default", ...MODELS, "--for", "slack", "--teams", "Engineering,Support"), 0, cli.err.join("\n"))
  assert.equal(cli.mutations().length, 1)
  const targeted = { experience: "slack", models: MODELS, teamIds: ["team_1", "team_2"] }
  const preferenceCalls = cli.calls.filter(({ path }) => path === PREVIEW || path === PREFERENCES)
  assert.deepEqual(preferenceCalls.map(({ method, path }) => [method, path]), [["POST", PREVIEW], ["PUT", PREFERENCES]])
  assertChange(preferenceCalls[0], targeted)
  assertChange(preferenceCalls[1], targeted)
})

test("models default --inherit sends an empty list for the named team and experience", async () => {
  const cli = setUp(({ method, path }) => method === "POST" && path === PREVIEW ? { body: { members: [] } } : undefined)
  assert.equal(await cli.run("models", "default", "--inherit", "--dry-run", "--for", "agent-chat", "--teams", "Engineering"), 0, cli.err.join("\n"))
  assertChange(cli.sent("POST", PREVIEW)[0], { experience: "agent-chat", models: [], teamIds: ["team_1"] })
  assert.deepEqual(cli.mutations(), [])
})

test("models default rejects invalid or ambiguous input before preview or mutation", async () => {
  const cli = setUp(() => undefined)
  for (const args of [
    [...DEFAULT, "--teams", "Engineering"],
    [...DEFAULT, "--strict"],
    [...DEFAULT, "--inherit"],
    ["models", "default", FIRST.modelId, "--for", "workbot"],
    ["models", "default", FIRST.modelId, "--for", "unknown", "--everyone"],
    ["models", "default", FIRST.modelId, "--for", "workbot", "--teams", "Engineering,Missing"],
  ]) {
    assert.equal(await cli.run(...args), 1, args.join(" "))
  }
  assert.equal(cli.lastError().error, "unknown_team")
  assert.equal(cli.sent("POST", PREVIEW).length, 0)
  assert.deepEqual(cli.mutations(), [])
})

test("models default --strict accepts one model without adding a fallback", async () => {
  const cli = setUp(({ method, path }) => method === "POST" && path === PREVIEW ? { body: { members: [] } } : undefined)
  assert.equal(await cli.run("models", "default", FIRST.modelId, "--for", "desktop", "--everyone", "--strict", "--dry-run"), 0, cli.err.join("\n"))
  assertChange(cli.sent("POST", PREVIEW)[0], { experience: "desktop", teamIds: [], models: [FIRST.modelId] })
  assert.deepEqual(cli.mutations(), [])
})

test("models default does not attempt a write if preview reports blocked or unverified members", async () => {
  const unverified = { members: [{ memberId: SAM.id, email: SAM.user.email, decisions: [{
    ...SELECTED, status: "unverified", selected: null, reason: "model_source_unavailable", spend: undefined,
  }] }] }
  for (const report of [BLOCKED, unverified]) {
    const cli = setUp(({ method, path }) => method === "POST" && path === PREVIEW ? { body: report } : undefined)
    assert.equal(await cli.run(...DEFAULT), 1)
    assert.equal(cli.lastError().error, "blocked_members")
    assert.match(cli.lastError().message, /--allow-blocked/)
    assertChange(cli.sent("POST", PREVIEW)[0], CHANGE)
    assert.deepEqual(cli.mutations(), [])
  }
})

test("models default exposes the server's refusal if a member becomes blocked before save", async () => {
  const cli = setUp(({ method, path }) => {
    if (method === "POST" && path === PREVIEW) return { body: REPORT }
    if (method === "PUT" && path === PREFERENCES) return { status: 409, body: { error: "blocked_members", report: BLOCKED } }
    return undefined
  })
  assert.equal(await cli.run(...DEFAULT), 1)
  assert.equal(cli.lastError().error, "blocked_members")
  assert.equal(cli.mutations().length, 1)
  assertChange(cli.sent("PUT", PREFERENCES)[0], CHANGE)
  const output = [...cli.out, ...cli.err].join("\n")
  assert.ok(output.includes(SAM.user.email), output)
  assert.match(output, /budget_exhausted/)
})

test("models default --allow-blocked acknowledges the warning, not authorization", async () => {
  for (const forbidden of [false, true]) {
    const cli = setUp(({ method, path }) => {
      if (method === "POST" && path === PREVIEW) return { body: BLOCKED }
      if (method === "PUT" && path === PREFERENCES) return forbidden
        ? { status: 403, body: { error: "forbidden" } }
        : { body: { ...BLOCKED, saved: true } }
      return undefined
    })
    assert.equal(await cli.run(...DEFAULT, "--allow-blocked"), forbidden ? 1 : 0, cli.err.join("\n"))
    assert.equal(cli.mutations().length, 1)
    assertChange(cli.sent("PUT", PREFERENCES)[0], CHANGE, true)
    if (forbidden) assert.equal(cli.lastError().error, "forbidden")
  }
})

test("models explain resolves an email to the member ID and preserves the decision and spend in JSON", async () => {
  const report = { members: [REPORT.members[0]] }
  const path = `${PREFERENCES}/members/${SAM.id}`
  const cli = setUp((call) => call.method === "GET" && call.path === path ? { body: report } : undefined)
  assert.equal(await cli.run("models", "explain", SAM.user.email, "--for", "workbot", "--org", ORG.slug, "--json"), 0, cli.err.join("\n"))
  assert.deepEqual(cli.sent("GET", path).map((call) => [call.query, call.headers.get("x-openwork-org-id")]), [["?experience=workbot", ORG.id]])
  const answer = cli.lastJson()
  assert.deepEqual((answer.report ?? answer).members, report.members)
  assert.deepEqual(cli.mutations(), [])
})

test("models validate checks the whole organization unless filtered by experience", async () => {
  const path = `${PREFERENCES}/validate`
  const cli = setUp((call) => call.method === "GET" && call.path === path ? { body: REPORT } : undefined)
  assert.equal(await cli.run("models", "validate", "--json"), 0, cli.err.join("\n"))
  assert.equal(await cli.run("models", "validate", "--for", "workbot", "--json"), 0, cli.err.join("\n"))
  assert.deepEqual(cli.sent("GET", path).map(({ query }) => query), ["", "?experience=workbot"])
  const answer = cli.lastJson()
  assert.deepEqual((answer.report ?? answer).members, REPORT.members)
  assert.deepEqual(cli.mutations(), [])
})

test("workbot lists the current policy and only changes enabled for the selected audience", async () => {
  const view = {
    organization: { enabled: true, model: null, name: null },
    teams: TEAMS.map((team) => ({
      teamId: team.id, teamName: team.name, memberCount: team.memberIds.length, conflictingMemberCount: 0,
      model: { inherit: true }, name: { inherit: true }, enabled: { inherit: false, value: true },
    })),
    canEdit: true,
  }
  const cli = setUp(({ method, path }) => {
    if (method === "GET" && path === `${WORKBOT}/teams`) return { body: view }
    if (method === "PUT" && path === `${WORKBOT}/everyone`) return { body: { ...view, organization: { ...view.organization, enabled: false } } }
    if (method === "PUT" && TEAMS.some(({ id }) => path === `${WORKBOT}/teams/${id}`)) return { body: view }
    return undefined
  })
  assert.equal(await cli.run("workbot", "list", "--json"), 0, cli.err.join("\n"))
  assert.equal(cli.sent("GET", `${WORKBOT}/teams`).length, 1)
  assert.match(JSON.stringify(cli.lastJson()), /Engineering/)
  assert.deepEqual(cli.mutations(), [])

  assert.equal(await cli.run("workbot", "enable", "--teams", "Engineering,Missing"), 1)
  assert.deepEqual(cli.mutations(), [])

  assert.equal(await cli.run("workbot", "disable", "--everyone"), 0, cli.err.join("\n"))
  assert.equal(await cli.run("workbot", "enable", "--teams", "Engineering,Support"), 0, cli.err.join("\n"))
  const writes = cli.mutations()
  assert.equal(writes.length, 3)
  assert.ok(writes.every(({ method }) => method === "PUT"))
  assert.deepEqual(cli.sent("PUT", `${WORKBOT}/everyone`).map(({ body }) => body), [{ enabled: false }])
  for (const { id } of TEAMS) {
    assert.deepEqual(cli.sent("PUT", `${WORKBOT}/teams/${id}`).map(({ body }) => body), [{ enabled: { inherit: false, value: true } }])
  }
})
