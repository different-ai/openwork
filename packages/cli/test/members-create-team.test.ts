import assert from "node:assert/strict"
import { test } from "node:test"
import { harness, type Route } from "./harness.ts"

const ORG = { id: "organization_1", name: "Example Org", slug: "example" }
const OWNER = { id: "user_1", email: "owner@example.com", name: "Owner" }
const EXISTING_TEAM = { id: "tem_platform", name: "Platform", memberIds: [] }
const NEW_TEAM = { id: "tem_reviewers", name: "Reviewers" }
const FIRST = "first@example.com"
const SECOND = "second@example.com"
const PENDING = "pending@example.com"

function setUp(options: { teams?: typeof EXISTING_TEAM[]; routes?: Route; profile?: boolean; interactive?: boolean } = {}) {
  const cli = harness({
    env: options.profile ? {} : { OPENWORK_API_KEY: "den_key" },
    interactive: options.interactive,
    routes: (call) => {
      const reply = options.routes?.(call)
      if (reply) return reply
      if (call.path === "/v1/org" && call.method === "GET") return { body: {
        organization: ORG,
        currentMember: { role: "owner", permissions: ["members.update"] },
        members: [{ id: "member_1", role: "owner", user: OWNER }],
        invitations: [{ id: "invitation_1", email: PENDING, role: "member", status: "pending" }],
        teams: options.teams ?? [EXISTING_TEAM],
      } }
      if (call.path === "/v1/me") return { body: { user: OWNER } }
      if (call.path === "/v1/me/orgs") return { body: { orgs: [ORG], activeOrgId: ORG.id, activeOrgSlug: ORG.slug } }
      if (call.path === "/v1/teams" && call.method === "POST") return { status: 201, body: { team: NEW_TEAM } }
      if (call.path === "/v1/invitations" && call.method === "POST") return { status: 201, body: { invitationId: "invitation_2" } }
      return undefined
    },
  })
  return {
    ...cli,
    add: (...args: string[]) => cli.run("members", "add", ...args, "--json"),
    lastJson: () => JSON.parse(cli.out.at(-1) ?? "null"),
    lastError: () => JSON.parse(cli.err.at(-1) ?? "null"),
    posts: () => cli.calls.filter((call) => call.method === "POST").map(({ path, body }) => ({ path, body })),
  }
}

test("members add suggests --create-team for an unknown team name without posting", async () => {
  const cli = setUp()
  assert.equal(await cli.add(FIRST, "--team", NEW_TEAM.name), 1)
  assert.equal(cli.lastError().error, "unknown_team")
  assert.match(cli.lastError().message, /--create-team/)
  assert.deepEqual(cli.posts(), [])
})

test("members add creates one team before sending invitations into it", async () => {
  const cli = setUp()
  assert.equal(await cli.add(FIRST, SECOND, "--team", NEW_TEAM.name, "--create-team"), 0)
  assert.deepEqual(cli.posts(), [
    { path: "/v1/teams", body: { name: NEW_TEAM.name, memberIds: [] } },
    { path: "/v1/invitations", body: { email: FIRST, role: "member", teamId: NEW_TEAM.id } },
    { path: "/v1/invitations", body: { email: SECOND, role: "member", teamId: NEW_TEAM.id } },
  ])
  assert.equal(cli.lastJson().teamCreated, true)
  assert.deepEqual(cli.lastJson().team, NEW_TEAM)
})

test("members add uses a team someone else created a moment earlier instead of stopping", async () => {
  let raced = false
  const cli = setUp({ routes: (call) => {
    if (call.path === "/v1/teams" && call.method === "POST") {
      raced = true
      return { status: 409, body: { error: "team_exists", message: "A team with this name already exists." } }
    }
    if (raced && call.path === "/v1/org" && call.method === "GET") return { body: {
      organization: ORG,
      currentMember: { role: "owner", permissions: ["members.update"] },
      members: [{ id: "member_1", role: "owner", user: OWNER }],
      invitations: [],
      teams: [EXISTING_TEAM, { ...NEW_TEAM, memberIds: [] }],
    } }
    return undefined
  } })
  assert.equal(await cli.add(FIRST, "--team", NEW_TEAM.name, "--create-team"), 0)
  assert.deepEqual(cli.posts().at(-1), { path: "/v1/invitations", body: { email: FIRST, role: "member", teamId: NEW_TEAM.id } })
  assert.equal(cli.lastJson().teamCreated, false)
  assert.deepEqual(cli.lastJson().team, NEW_TEAM)
})

test("members add reuses an existing team with --create-team", async () => {
  const cli = setUp()
  assert.equal(await cli.add(FIRST, "--team", "platform", "--create-team"), 0)
  assert.deepEqual(cli.posts(), [{ path: "/v1/invitations", body: { email: FIRST, role: "member", teamId: EXISTING_TEAM.id } }])
  assert.equal(cli.lastJson().teamCreated, false)
})

test("members add does not create a team from an unknown id", async () => {
  const cli = setUp()
  assert.equal(await cli.add(FIRST, "--team", "tem_unknown", "--create-team"), 1)
  assert.equal(cli.lastError().error, "unknown_team")
  assert.deepEqual(cli.posts(), [])
})

test("members add still rejects an ambiguous team name", async () => {
  const cli = setUp({ teams: [EXISTING_TEAM, { ...EXISTING_TEAM, id: "tem_other" }] })
  assert.equal(await cli.add(FIRST, "--team", "Platform", "--create-team"), 1)
  assert.equal(cli.lastError().error, "ambiguous_team")
  assert.deepEqual(cli.posts(), [])
})

test("members add requires --team with --create-team", async () => {
  const cli = setUp()
  assert.equal(await cli.add(FIRST, "--create-team"), 1)
  assert.equal(cli.lastError().error, "usage")
  assert.deepEqual(cli.calls, [])
})

test("members add validates addresses before creating a team", async () => {
  const cli = setUp()
  assert.equal(await cli.add(FIRST, "not-an-email", "--team", NEW_TEAM.name, "--create-team"), 1)
  assert.equal(cli.lastError().error, "invalid_email")
  assert.deepEqual(cli.calls, [])
})

test("members add does not create a team when everyone is already here or invited", async () => {
  const cli = setUp()
  assert.equal(await cli.add(OWNER.email, PENDING, "--team", NEW_TEAM.name, "--create-team"), 0)
  assert.deepEqual(cli.posts(), [])
  assert.equal(cli.lastJson().teamCreated, false)
  assert.deepEqual(cli.lastJson().results, [
    { email: OWNER.email, status: "already_member" },
    { email: PENDING, status: "already_invited" },
  ])
})

test("members add dry-run plans the team first and marks invitations to it", async () => {
  const cli = setUp()
  assert.equal(await cli.add(FIRST, "--team", NEW_TEAM.name, "--create-team", "--dry-run"), 0)
  assert.deepEqual(cli.posts(), [])
  assert.deepEqual(cli.lastJson(), {
    dryRun: true,
    requests: [
      { method: "POST", path: "/v1/teams", body: { name: NEW_TEAM.name, memberIds: [] } },
      { method: "POST", path: "/v1/invitations", body: { email: FIRST, role: "member" }, newTeam: NEW_TEAM.name },
    ],
    skipped: [],
  })
})

test("members add reports the created team even when an invitation fails", async () => {
  const cli = setUp({ routes: (call) => call.path === "/v1/invitations" ? { status: 403, body: { error: "forbidden" } } : undefined })
  assert.equal(await cli.add(FIRST, "--team", NEW_TEAM.name, "--create-team"), 1)
  assert.equal(cli.lastError().error, "members_not_added")
  assert.equal(cli.lastJson().teamCreated, true)
  assert.deepEqual(cli.lastJson().team, NEW_TEAM)
  assert.equal(cli.lastJson().unfinished, 1)
})

const NEEDS_SIGN_IN = { status: 403, body: { reason: "fresh_auth_required" } }

test("members add surfaces the recent sign-in error on team creation in a non-interactive run", async () => {
  const cli = setUp({ profile: true, routes: (call) => call.path === "/v1/teams" ? NEEDS_SIGN_IN : undefined })
  assert.equal(await cli.run("auth", "login", "--json"), 0)
  assert.equal(await cli.add(FIRST, "--team", NEW_TEAM.name, "--create-team"), 1)
  assert.equal(cli.lastError().error, "recent_sign_in_required")
  assert.equal(cli.sent("POST", "/v1/teams").length, 1)
  assert.equal(cli.sent("POST", "/v1/invitations").length, 0)
})

test("members add carries the refreshed session from team creation into invitations", async () => {
  const cli = setUp({ profile: true, interactive: true, routes: (call) => (
    call.path === "/v1/teams" && call.headers.get("authorization") === "Bearer session-1" ? NEEDS_SIGN_IN : undefined
  ) })
  assert.equal(await cli.run("auth", "login", "--json"), 0)
  assert.equal(await cli.add(FIRST, "--team", NEW_TEAM.name, "--create-team"), 0)
  const teams = cli.sent("POST", "/v1/teams")
  assert.equal(teams.length, 2)
  assert.notEqual(teams[0]?.headers.get("authorization"), teams[1]?.headers.get("authorization"))
  assert.equal(cli.sent("POST", "/v1/invitations")[0]?.headers.get("authorization"), teams[1]?.headers.get("authorization"))
})
