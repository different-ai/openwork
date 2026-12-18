import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { DETAILS, harness, type Call, type Reply, type Route } from "./harness.ts"

const TEAMS = [{ id: "team_1", name: "Platform", memberIds: ["member_1"], managedByScim: false, grantsOrganizationAdmin: false }]
const ORGANIZATION = { ...DETAILS, teams: TEAMS }

function setUp(routes: Route, options: { interactive?: boolean } = {}) {
  const cli = harness({ interactive: options.interactive, env: { OPENWORK_API_KEY: "den_key" }, routes: (call) => routes(call) ?? (call.path === "/v1/org" ? { body: ORGANIZATION } : undefined) })
  return { ...cli, lastJson: () => JSON.parse(cli.out.at(-1) ?? "null"), lastError: () => JSON.parse(cli.err.at(-1) ?? "null") }
}

test("members add invites the people who are new and skips the ones already here", async () => {
  const cli = setUp((call) => (call.path === "/v1/invitations" ? { status: 201, body: { invitationId: "invitation_9" } } : undefined))
  const file = join(cli.configDir, "team.csv")
  writeFileSync(file, "Name,Email\r\nAda,ada@acme.test\r\nSam,SAM@acme.test\r\n\"Lin\",\"lin@acme.test\"\r\n")
  assert.equal(await cli.run("members", "add", "new@acme.test,kai@acme.test", "--file", file, "--team", "platform"), 0)
  assert.deepEqual(cli.sent("POST", "/v1/invitations").map((call) => call.body), [
    { email: "kai@acme.test", role: "member", teamId: "team_1" },
    { email: "ada@acme.test", role: "member", teamId: "team_1" },
    { email: "lin@acme.test", role: "member", teamId: "team_1" },
  ])
  const answer = cli.lastJson()
  assert.deepEqual([answer.invited, answer.alreadyMembers, answer.alreadyInvited, answer.unfinished], [3, 1, 1, 0])
})

test("members add counts someone who has not accepted yet as invited, though the API lists them among the members", async () => {
  const invited = { id: "member_3", role: "member", effectiveRole: "member", isOwner: false, joinedAt: null, userId: null, inviteId: "invitation_1", user: { id: "member_3", email: "new@acme.test", name: "new" } }
  const cli = setUp((call) => (call.path === "/v1/org" ? { body: { ...ORGANIZATION, members: [...ORGANIZATION.members, invited] } } : undefined))
  assert.equal(await cli.run("members", "add", "new@acme.test", "sam@acme.test"), 0)
  assert.deepEqual(cli.lastJson().results, [{ email: "new@acme.test", status: "already_invited" }, { email: "sam@acme.test", status: "already_member" }])
  assert.equal(cli.sent("POST", "/v1/invitations").length, 0)
})

test("members add invites nobody when one address is not an email", async () => {
  const cli = setUp(() => undefined)
  assert.equal(await cli.run("members", "add", "kai@acme.test", "not-an-email"), 1)
  assert.equal(cli.lastError().error, "invalid_email")
  assert.equal(cli.calls.length, 0)
})

test("members add stops at a failure that would repeat, and says who is left", async () => {
  const cli = setUp((call) => {
    if (call.path !== "/v1/invitations") return undefined
    const email = (call.body as { email: string }).email
    if (email === "ada@acme.test") return { status: 502, body: { error: "invitation_email_failed" } }
    if (email === "kai@acme.test") return { status: 403, body: { error: "forbidden", message: "You may not invite people." } }
    return { status: 201, body: {} }
  })
  assert.equal(await cli.run("members", "add", "ada@acme.test", "kai@acme.test", "lin@acme.test"), 1)
  assert.equal(cli.sent("POST", "/v1/invitations").length, 2)
  assert.deepEqual(JSON.parse(cli.out.at(-1) ?? "null").results.map((result: { status: string }) => result.status), ["email_not_sent", "failed", "not_attempted"])
  assert.equal(cli.lastError().error, "members_not_added")
})

test("members add --dry-run lists the invitations without sending them", async () => {
  const cli = setUp(() => undefined)
  assert.equal(await cli.run("members", "add", "kai@acme.test", "sam@acme.test", "--role", "admin", "--dry-run"), 0)
  assert.deepEqual(cli.lastJson(), {
    dryRun: true,
    requests: [{ method: "POST", path: "/v1/invitations", body: { email: "kai@acme.test", role: "admin" } }],
    skipped: [{ email: "sam@acme.test", status: "already_member" }],
  })
  assert.equal(cli.sent("POST", "/v1/invitations").length, 0)
})

const PRESETS = [
  { presetId: "slack", displayName: "Slack", description: "Messages", url: "https://mcp.slack.test/mcp", authType: "oauth" },
  { presetId: "notion", displayName: "Notion", description: "Pages", url: "https://mcp.notion.test/mcp", authType: "oauth" },
]
const CONNECTIONS = [
  { id: "connection_1", name: "Ledger", url: "https://ledger.test/mcp", authType: "apikey", credentialMode: "shared", connected: true, access: { orgWide: false, teamIds: ["team_1"], memberIds: [] } },
]
const LEDGER_TOOLS = [
  { name: "list_invoices", annotations: { readOnlyHint: true } },
  { name: "get_invoice", annotations: { readOnlyHint: true } },
  { name: "post_journal_entry", annotations: { readOnlyHint: false } },
  { name: "delete_invoice" },
]

function connectors(tools: unknown[] = LEDGER_TOOLS): Route {
  return (call) => {
    if (call.path === "/v1/mcp-connections/presets") return { body: { presets: PRESETS } }
    if (call.path === "/v1/mcp-connections" && call.method === "GET") return { body: { connections: CONNECTIONS } }
    if (call.path === "/v1/mcp-connections" && call.method === "POST") {
      const body = call.body as Record<string, unknown>
      return { status: 201, body: { id: "connection_9", ...body, connected: false, links: { signIn: "https://den.test/connect/connection_9" } } }
    }
    if (call.path === "/v1/mcp-connections/connection_1/tools") return { body: { tools, policy: { allDisabled: false, disabledTools: [] } } }
    if (call.path.startsWith("/v1/mcp-connections/connection_1/")) return { body: {} }
    return undefined
  }
}

test("connectors add takes a known service by name, with each person signing in themselves", async () => {
  const cli = setUp(connectors())
  assert.equal(await cli.run("connectors", "add", "Slack", "--everyone"), 0)
  assert.deepEqual(cli.sent("POST", "/v1/mcp-connections")[0]?.body, {
    name: "Slack", url: "https://mcp.slack.test/mcp", authType: "oauth", credentialMode: "per_member", access: { orgWide: true, teamIds: [], memberIds: [] },
  })
  assert.equal(cli.lastJson().signInLink, "https://den.test/connect/connection_9")
})

test("connectors add stops before any change when nobody, or an unknown service, is named", async () => {
  const cli = setUp(connectors())
  assert.equal(await cli.run("connectors", "add", "slack"), 1)
  assert.equal(cli.lastError().error, "usage")
  assert.equal(await cli.run("connectors", "add", "slack", "--everyone", "--teams", "Platform"), 1)
  assert.equal(cli.lastError().error, "usage")
  assert.equal(await cli.run("connectors", "add", "netsuite", "--everyone"), 1)
  assert.equal(cli.lastError().error, "unknown_connector")
  assert.equal(await cli.run("connectors", "add", "netsuite", "--url", "https://erp.test/mcp", "--auth", "apikey", "--members", "nobody@acme.test"), 1)
  assert.equal(cli.lastError().error, "unknown_member")
  assert.equal(cli.sent("POST", "/v1/mcp-connections").length, 0)
})

test("connectors add takes any server by address, for a team", async () => {
  const cli = setUp(connectors())
  assert.equal(await cli.run("connectors", "add", "netsuite", "--url", "https://erp.test/mcp", "--auth", "apikey", "--name", "NetSuite", "--teams", "Platform"), 0)
  assert.deepEqual(cli.sent("POST", "/v1/mcp-connections")[0]?.body, {
    name: "NetSuite", url: "https://erp.test/mcp", authType: "apikey", credentialMode: "shared", access: { orgWide: false, teamIds: ["team_1"], memberIds: [] },
  })
})

test("connectors access replaces who can use a connector", async () => {
  const cli = setUp(connectors())
  assert.equal(await cli.run("connectors", "access", "ledger", "--members", "sam@acme.test"), 0)
  assert.deepEqual(cli.sent("PUT", "/v1/mcp-connections/connection_1/access")[0]?.body, { access: { orgWide: false, teamIds: [], memberIds: ["member_2"] } })
})

test("connectors read-only turns off every tool the server does not mark read-only", async () => {
  const cli = setUp(connectors())
  assert.equal(await cli.run("connectors", "read-only", "Ledger"), 0)
  assert.deepEqual(cli.sent("PUT", "/v1/mcp-connections/connection_1/tool-policy")[0]?.body, { allDisabled: false, disabledTools: ["post_journal_entry", "delete_invoice"] })
  assert.deepEqual(cli.lastJson().allowed, ["list_invoices", "get_invoice"])

  assert.equal(await cli.run("connectors", "read-write", "Ledger"), 0)
  assert.deepEqual(cli.sent("PUT", "/v1/mcp-connections/connection_1/tool-policy")[1]?.body, { allDisabled: false, disabledTools: [] })
})

test("connectors read-only changes nothing when the server does not say which tools are safe", async () => {
  const unmarked = setUp(connectors([{ name: "list_invoices" }, { name: "delete_invoice" }]))
  assert.equal(await unmarked.run("connectors", "read-only", "Ledger"), 1)
  assert.equal(unmarked.lastError().error, "read_only_unknown")
  const empty = setUp(connectors([]))
  assert.equal(await empty.run("connectors", "read-only", "Ledger"), 1)
  assert.equal(empty.lastError().error, "no_tools_listed")
  assert.equal(unmarked.sent("PUT", "/v1/mcp-connections/connection_1/tool-policy").length + empty.sent("PUT", "/v1/mcp-connections/connection_1/tool-policy").length, 0)
})

const PROVIDER = {
  id: "provider_1", providerId: "anthropic", name: "Anthropic", status: "active",
  modelGroups: [{ id: "group_1", name: "Claude Sonnet", modelIds: ["claude-sonnet-5-5"], status: "active" }],
  credentialSets: [{ id: "set_1", name: "Company key", status: "active", configured: true, credentialMode: "org" }],
  accessGrants: [{ id: "grant_1", modelGroupId: "group_1", credentialSetId: "set_1", audience: { type: "team", teamId: "team_1" } }],
}
const CATALOG = [{ id: "claude-opus-5-5", name: "Claude Opus 5.5" }, { id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5" }, { id: "claude-haiku-5-5", name: "Claude Haiku 5.5" }]

function models(provider: Record<string, unknown> = PROVIDER, grant: (call: Call) => Reply = (call) => ({ status: 201, body: { accessGrant: { id: "grant_9", ...(call.body as object) } } })): Route {
  return (call) => {
    if (call.path === "/v1/inference-providers" && call.method === "GET") return { body: { inferenceProviders: [provider] } }
    if (call.path === "/v1/inference-providers/provider_1/models") return { body: { models: CATALOG } }
    if (call.path === "/v1/inference-providers/provider_1/model-groups") return { status: 201, body: { modelGroup: { id: "group_9", status: "active", ...(call.body as object) } } }
    if (call.path === "/v1/inference-providers/provider_1/access-grants") return grant(call)
    if (call.path === "/v1/inference-providers/provider_1/access-grants/grant_1") return { status: 204 }
    return undefined
  }
}

test("models allow makes a group for one model and grants it to everyone", async () => {
  const cli = setUp(models())
  assert.equal(await cli.run("models", "allow", "opus", "--everyone"), 0)
  assert.equal(cli.sent("GET", "/v1/inference-providers")[0]?.query, "?scope=manageable")
  assert.deepEqual(cli.sent("POST", "/v1/inference-providers/provider_1/model-groups")[0]?.body, { name: "Claude Opus 5.5", modelIds: ["claude-opus-5-5"] })
  assert.deepEqual(cli.sent("POST", "/v1/inference-providers/provider_1/access-grants")[0]?.body, { modelGroupId: "group_9", credentialSetId: "set_1", audience: { type: "organization" } })
  assert.equal(cli.lastJson().model, "claude-opus-5-5")
})

test("models allow reuses a group that holds only that model and skips a grant already there", async () => {
  const cli = setUp(models())
  assert.equal(await cli.run("models", "allow", "claude-sonnet-5-5", "--teams", "Platform", "--members", "sam@acme.test"), 0)
  assert.equal(cli.sent("POST", "/v1/inference-providers/provider_1/model-groups").length, 0)
  assert.deepEqual(cli.sent("POST", "/v1/inference-providers/provider_1/access-grants").map((call) => call.body), [
    { modelGroupId: "group_1", credentialSetId: "set_1", audience: { type: "member", memberId: "member_2" } },
  ])
})

test("models allow treats a grant someone else just made as done", async () => {
  const cli = setUp(models(PROVIDER, () => ({ status: 409, body: { error: "access_grant_exists" } })))
  assert.equal(await cli.run("models", "allow", "claude-sonnet-5-5", "--everyone"), 0)
  assert.deepEqual(cli.lastJson().grants, [])
})

test("models allow asks for more when the name fits several models or none", async () => {
  const cli = setUp(models())
  assert.equal(await cli.run("models", "allow", "claude", "--everyone"), 1)
  assert.equal(cli.lastError().error, "ambiguous_model")
  assert.equal(await cli.run("models", "allow", "gpt", "--everyone"), 1)
  assert.equal(cli.lastError().error, "unknown_model")
  assert.equal(cli.calls.filter((call) => call.method === "POST").length, 0)
})

test("models allow asks which credentials pay when a provider has several", async () => {
  const several = { ...PROVIDER, credentialSets: [...PROVIDER.credentialSets, { id: "set_2", name: "Research key", status: "active", configured: true }, { id: "set_3", name: "Old key", status: "disabled", configured: true }] }
  const cli = setUp(models(several))
  assert.equal(await cli.run("models", "allow", "opus", "--everyone"), 1)
  assert.equal(cli.lastError().error, "credential_set_required")
  assert.equal(await cli.run("models", "allow", "opus", "--everyone", "--credential-set", "old key"), 1)
  assert.equal(cli.lastError().error, "unknown_credential_set")
  assert.equal(await cli.run("models", "allow", "opus", "--everyone", "--credential-set", "research key"), 0)
  assert.equal((cli.sent("POST", "/v1/inference-providers/provider_1/access-grants")[0]?.body as { credentialSetId: string }).credentialSetId, "set_2")
})

test("models list shows each grant, and revoke asks before taking one back", async () => {
  const cli = setUp(models())
  assert.equal(await cli.run("models", "list"), 0)
  assert.deepEqual(cli.lastJson().grants.map((grant: { id: string; models: string[]; allowedFor: string }) => [grant.id, grant.models, grant.allowedFor]), [["grant_1", ["claude-sonnet-5-5"], "team Platform"]])
  assert.equal(await cli.run("models", "revoke", "grant_1"), 1)
  assert.equal(cli.lastError().error, "confirmation_required")
  assert.equal(await cli.run("models", "revoke", "grant_1", "--force"), 0)
  assert.equal(cli.sent("DELETE", "/v1/inference-providers/provider_1/access-grants/grant_1").length, 1)
  assert.equal(await cli.run("models", "revoke", "grant_404", "--force"), 1)
  assert.equal(cli.lastError().error, "unknown_grant")
})

const WEEKLY = { id: "policy_1", name: "$50 per week", revision: 3, hardLimit: true, limits: [{ timeframe: "week", costLimitMicroUsd: 50_000_000 }], assignments: [{ id: "assignment_1", teamId: "team_1" }] }
const ARCHIVED = { ...WEEKLY, id: "policy_0", name: "$20 per day", limits: [{ timeframe: "day", costLimitMicroUsd: 20_000_000 }], archivedAt: "2026-10-01T00:00:00.000Z" }

function limits(policies: unknown[] = [WEEKLY, ARCHIVED]): Route {
  return (call) => {
    if (call.path === "/v1/gateway/usage-limit-policies" && call.method === "GET") return { body: { policies } }
    if (call.path === "/v1/gateway/usage-limit-policies" && call.method === "POST") {
      const body = call.body as { name: string; limits: { timeframe: string; costUsd: string }[] }
      return { status: 201, body: { id: "policy_9", name: body.name, revision: 1, limits: body.limits.map((limit) => ({ timeframe: limit.timeframe, costLimitMicroUsd: Number(limit.costUsd) * 1_000_000 })), assignments: [] } }
    }
    if (call.path.endsWith("/assignments")) return { status: 201, body: { ...WEEKLY, id: call.path.split("/")[4], assignments: [{ id: "assignment_9", ...(call.body as object) }] } }
    if (call.path.endsWith("/archive")) return { body: { ...WEEKLY, archivedAt: "2026-11-30T00:00:00.000Z" } }
    if (call.path === "/v1/gateway/usage-limits/me") return { body: { state: "unlimited", buckets: [] } }
    if (call.path === "/v1/gateway/usage-limits/members/member_2") {
      return { body: { state: "blocked", buckets: [{ timeframe: "week", policyName: "$50 per week", allowanceMicroUsd: 50_000_000, usedMicroUsd: 50_120_000, remainingMicroUsd: 0, resetAt: "2026-12-07T00:00:00.000Z" }] } }
    }
    return undefined
  }
}

function agentRoutes(call: Call) {
  if (call.path === "/v1/personal-agents" || call.path === "/v1/org/personal-agents") {
    return { body: { items: [{ agent: { id: "agent_1", memberId: "member_agent", name: "Researcher", state: "active" } }] } }
  }
  if (call.path === "/v1/gateway/usage-limits/members/member_agent") return { body: { state: "unlimited", buckets: [] } }
  return undefined
}

test("models allow resolves the agent membership and rejects mixed audiences and personal sign-in before writing", async () => {
  const cli = setUp(call => agentRoutes(call) ?? models()(call))
  assert.equal(await cli.run("models", "allow", "opus", "--agent", "Researcher", "--everyone"), 1)
  assert.equal(cli.lastError().error, "usage")
  assert.equal(await cli.run("models", "allow", "opus", "--agent", "Researcher", "--credential-set", "Company key"), 0)
  assert.deepEqual(cli.sent("POST", "/v1/inference-providers/provider_1/access-grants").map(call => call.body), [
    { modelGroupId: "group_9", credentialSetId: "set_1", audience: { type: "member", memberId: "member_agent" } },
  ])
  const personal = models({ ...PROVIDER, credentialSets: PROVIDER.credentialSets.map(set => ({ ...set, credentialMode: "member" })) })
  const blocked = setUp(call => agentRoutes(call) ?? personal(call))
  assert.equal(await blocked.run("models", "allow", "opus", "--agent", "agent_1"), 1)
  assert.equal(blocked.lastError().error, "agent_requires_org_credentials")
  assert.equal(blocked.calls.some(call => call.method === "POST"), false)
})

test("limits set and usage use the same agent member, never the signed-in person's usage", async () => {
  const cli = setUp(call => agentRoutes(call) ?? limits()(call))
  assert.equal(await cli.run("limits", "set", "50", "--per", "week", "--agent", "agent_1"), 0)
  assert.deepEqual(cli.sent("POST", "/v1/gateway/usage-limit-policies/policy_1/assignments")[0]?.body, { memberId: "member_agent" })
  assert.equal(await cli.run("limits", "usage", "--agent", "researcher"), 0)
  assert.equal(cli.lastJson().member.id, "member_agent")
  assert.equal(cli.sent("GET", "/v1/gateway/usage-limits/members/member_agent").length, 1)
  assert.equal(await cli.run("limits", "usage", "member_2", "--agent", "Researcher"), 1)
})

test("models and limits name the agent behind an assignment", async () => {
  const provider = models({ ...PROVIDER, accessGrants: [{ ...PROVIDER.accessGrants[0], audience: { type: "member", memberId: "member_agent" } }] })
  const policies = limits([{ ...WEEKLY, assignments: [{ id: "a", memberId: "member_agent" }] }])
  const cli = setUp(call => agentRoutes(call) ?? provider(call) ?? policies(call))
  assert.equal(await cli.run("models", "list"), 0)
  assert.equal(cli.lastJson().grants[0].allowedFor, "agent Researcher")
  assert.equal(await cli.run("limits", "list"), 0)
  assert.equal(cli.lastJson().limits[0].appliesTo, "agent Researcher")
})

test("limits set creates one limit and applies it to everyone", async () => {
  const cli = setUp(limits([]))
  assert.equal(await cli.run("limits", "set", "$50", "--per", "week", "--everyone"), 0)
  assert.deepEqual(cli.sent("POST", "/v1/gateway/usage-limit-policies")[0]?.body, { name: "$50 per week", limits: [{ timeframe: "week", costUsd: "50" }] })
  assert.deepEqual(cli.sent("POST", "/v1/gateway/usage-limit-policies/policy_9/assignments")[0]?.body, { organization: true })
  assert.deepEqual([cli.lastJson().created, cli.lastJson().added], [true, 1])
})

test("limits set adds people to the limit that already has that amount", async () => {
  const cli = setUp(limits())
  assert.equal(await cli.run("limits", "set", "50", "--per", "week", "--teams", "Platform", "--members", "sam@acme.test"), 0)
  assert.equal(cli.sent("POST", "/v1/gateway/usage-limit-policies").length, 0)
  assert.deepEqual(cli.sent("POST", "/v1/gateway/usage-limit-policies/policy_1/assignments").map((call) => call.body), [{ memberId: "member_2" }])
})

test("limits set refuses an amount it cannot read, a missing period and a taken name", async () => {
  const cli = setUp(limits())
  assert.equal(await cli.run("limits", "set", "fifty", "--per", "week", "--everyone"), 1)
  assert.equal(cli.lastError().error, "usage")
  assert.equal(await cli.run("limits", "set", "50", "--everyone"), 1)
  assert.equal(cli.lastError().error, "usage")
  assert.equal(await cli.run("limits", "set", "80", "--per", "week", "--name", "$50 per week", "--everyone"), 1)
  assert.equal(cli.lastError().error, "limit_name_taken")
  assert.equal(cli.calls.filter((call) => call.method === "POST").length, 0)
})

test("limits list leaves out removed limits, and remove sends the revision it read", async () => {
  const cli = setUp(limits())
  assert.equal(await cli.run("limits", "list"), 0)
  assert.deepEqual(cli.lastJson().limits.map((limit: { id: string; appliesTo: string }) => [limit.id, limit.appliesTo]), [["policy_1", "team Platform"]])
  assert.equal(await cli.run("limits", "remove", "$50 per week"), 1)
  assert.equal(cli.lastError().error, "confirmation_required")
  assert.equal(await cli.run("limits", "remove", "$50 per week", "--force"), 0)
  assert.deepEqual(cli.sent("POST", "/v1/gateway/usage-limit-policies/policy_1/archive")[0]?.body, { revision: 3 })
})

test("limits usage shows that a member was stopped at their limit", async () => {
  const cli = setUp(limits(), { interactive: true })
  assert.equal(await cli.run("limits", "usage", "sam@acme.test"), 0)
  assert.match(cli.out.at(-1) ?? "", /^sam@acme\.test: stopped at the limit\.\nLIMIT\s+PER\s+SPENT\s+ALLOWED\s+LEFT\s+RENEWS\n\$50 per week\s+week\s+\$50\.12\s+\$50\.00\s+\$0\.00\s+2026-12-07$/)
  assert.equal(await cli.run("limits", "usage"), 0)
  assert.equal(cli.out.at(-1), "You: no limit.")
})

test("connectors tools, read-only and read-write manage per-member and per-team tool subsets", async () => {
  const storedRules: { subject: { kind: string; id: string; name: string }; connectionId: string; toolName: string; rule: string }[] = []
  const route: Route = (call) => {
    if (call.path === "/v1/org") return { body: { ...ORGANIZATION, deploymentCapabilities: { deployment: "cloud" } } }
    const base = connectors()(call)
    if (base) return base
    if (call.path === "/v1/org/tool-permissions" && call.method === "GET") return { body: { rules: storedRules, writtenRules: "" } }
    if (call.path === "/v1/org/tool-permissions/rule" && call.method === "PUT") {
      const body = call.body as { subject: { kind: string; id: string }; connectionId: string; toolName: string; rule: string | null }
      const idx = storedRules.findIndex((r) => r.subject.kind === body.subject.kind && r.subject.id === body.subject.id && r.toolName === body.toolName)
      if (body.rule === null) {
        if (idx >= 0) storedRules.splice(idx, 1)
      } else {
        const entry = { subject: { ...body.subject, name: body.subject.id }, connectionId: body.connectionId, toolName: body.toolName, rule: body.rule }
        if (idx >= 0) storedRules[idx] = entry
        else storedRules.push(entry)
      }
      return { body: { rules: storedRules, writtenRules: "" } }
    }
    return undefined
  }
  const cli = setUp(route, { interactive: true })

  assert.equal(await cli.run("connectors", "tools", "Ledger", "--members", "sam@acme.test", "--allow", "list_invoices,get_invoice"), 0)
  assert.deepEqual(
    cli.sent("PUT", "/v1/org/tool-permissions/rule").map((c) => {
      const b = c.body as { subject: { kind: string; id: string }; toolName: string; rule: string | null }
      return [b.subject.kind, b.subject.id, b.toolName, b.rule]
    }),
    [
      ["member", "member_2", "list_invoices", "allow"],
      ["member", "member_2", "get_invoice", "allow"],
      ["member", "member_2", "post_journal_entry", "block"],
      ["member", "member_2", "delete_invoice", "block"],
    ],
  )

  assert.equal(await cli.run("connectors", "tools", "Ledger", "--members", "sam@acme.test"), 0)
  assert.match(cli.out.at(-1) ?? "", /post_journal_entry\s+block/)

  assert.equal(await cli.run("connectors", "read-only", "Ledger", "--teams", "Platform"), 0)
  const teamPuts = cli.sent("PUT", "/v1/org/tool-permissions/rule").filter((c) => (c.body as { subject: { kind: string } }).subject.kind === "team")
  assert.deepEqual(teamPuts.map((c) => [(c.body as { toolName: string }).toolName, (c.body as { rule: string }).rule]), [
    ["post_journal_entry", "block"],
    ["delete_invoice", "block"],
  ])

  assert.equal(await cli.run("connectors", "read-write", "Ledger", "--teams", "Platform"), 0)
  assert.equal(storedRules.filter((r) => r.subject.kind === "team").length, 0)

  assert.equal(await cli.run("connectors", "tools", "Ledger", "--members", "sam@acme.test", "--reset"), 0)
  assert.equal(storedRules.filter((r) => r.subject.kind === "member").length, 0)

  assert.equal(await cli.run("connectors", "tools", "Ledger", "--allow", "list_invoices", "--json"), 1)
  assert.equal(cli.lastError().error, "usage")
  assert.equal(await cli.run("connectors", "tools", "Ledger", "--members", "sam@acme.test", "--allow", "nope", "--json"), 1)
  assert.equal(cli.lastError().error, "unknown_tool")
})
