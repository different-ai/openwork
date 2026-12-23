import type { DenSession, Fetch } from "../den.ts"
import type { OrgSnapshot } from "./model.ts"

export const API = "https://api.example.test"
export const SESSION: DenSession = { apiBaseUrl: API, token: "den_session_token_1", orgId: "org_acme" }

export const ALL_PERMISSIONS = ["computers.view", "gateway_providers.view", "gateway_limits.view", "connections.view", "permissions.view"]

export function orgBody(input: { readonly enabled?: boolean; readonly permissions?: readonly string[]; readonly role?: string } = {}) {
  return {
    organization: { id: "org_acme", name: "Acme Corp" },
    features: input.enabled === false ? {} : { orgGraph: true },
    deploymentCapabilities: { deployment: "cloud" },
    currentMember: { id: "m_dana", role: input.role ?? "admin", isOwner: false, permissions: input.permissions ?? ALL_PERMISSIONS },
    teams: [
      { id: "t_eng", name: "Engineering", memberIds: ["m_dana", "m_sam"] },
      { id: "t_sales", name: "Sales", memberIds: ["m_priya"] },
    ],
    members: [
      { id: "m_dana", role: "admin", user: { name: "Dana Reyes", email: "dana@acme.test" } },
      { id: "m_sam", role: "member", user: { name: "Sam Okafor", email: "sam@acme.test" } },
      { id: "m_priya", role: "member", isOwner: true, user: { name: "Priya Nair", email: "priya@acme.test" } },
    ],
    invitations: [
      { id: "i_kim", email: "kim@acme.test", status: "pending" },
      { id: "i_old", email: "lee@acme.test", status: "accepted" },
    ],
  }
}

export const ROUTES: Record<string, unknown> = {
  "/v1/org/computers?page=1&instancePage=1": {
    total: 2,
    instancesTotal: 1,
    devices: [
      { id: "d_mac", label: "Dana's MacBook", kind: "desktop", availability: "online", owner: { memberId: "m_dana" } },
      { id: "d_box", label: "build-box", kind: "vm", shared: true, availability: "paused", computerId: "w_box", owner: { memberId: "m_sam" } },
      { id: "d_gone", label: "Old laptop", removedAt: "2026-01-01T00:00:00.000Z" },
    ],
    instances: [
      { id: "w_box", name: "build-box", status: "healthy", destination: "cloud" },
      { id: "w_sam", name: "sam-cloud-1", status: "stopped", destination: "cloud", owner: { memberId: "m_sam" } },
    ],
  },
  "/v1/inference-providers?scope=manageable": {
    inferenceProviders: [
      { id: "ip_anthropic", name: "Anthropic", status: "active", modelIds: ["a", "b"], accessGrants: [{ audience: { type: "organization" } }] },
      { id: "ip_bedrock", name: "Amazon Bedrock", status: "disabled", modelIds: [], accessGrants: [{ audience: { type: "team", teamId: "t_eng" } }] },
    ],
  },
  "/v1/gateway/usage-limit-policies": {
    policies: [
      { id: "p_all", name: "Everyone", assignments: [{ organization: true }], limits: [{ costLimitMicroUsd: 50_000_000, timeframe: "week" }] },
      { id: "p_old", name: "Retired", archivedAt: "2026-01-01T00:00:00.000Z", assignments: [], limits: [] },
    ],
  },
  "/v1/mcp-connections?scope=manageable": {
    connections: [
      { id: "c_linear", name: "Linear", access: { orgWide: false, teamIds: ["t_eng"], memberIds: [] } },
      { id: "c_slack", name: "Slack", access: { orgWide: true, teamIds: [], memberIds: [] } },
    ],
  },
  "/v1/mcp-connections": { connections: [{ id: "c_linear", name: "Linear" }] },
  "/v1/personal-agents?limit=100": {
    items: [
      {
        agent: { id: "a_bugs", name: "Bug triage", ownerMemberId: "m_dana", state: "active", brief: "PRIVATE BRIEF TEXT" },
        revision: { brief: "PRIVATE BRIEF TEXT", toolPolicy: { connections: { c_linear: "allow", c_slack: "block" } } },
        audience: { organization: false, teams: [{ teamId: "t_eng" }] },
        sharedWith: [{ memberId: "m_sam" }],
        routineCount: 2,
      },
      { agent: { id: "a_gone", name: "Archived", ownerMemberId: "m_dana", archivedAt: "2026-01-01T00:00:00.000Z" } },
    ],
    nextCursor: "page2",
  },
  "/v1/personal-agents?limit=100&cursor=page2": {
    items: [{ agent: { id: "a_notes", name: "Release notes", ownerMemberId: "m_sam", state: "active", pausedAt: "2026-02-01T00:00:00.000Z" } }],
  },
  "/v1/org/personal-agents": {
    items: [
      { agent: { id: "a_bugs", name: "Bug triage", ownerMemberId: "m_dana", state: "active" } },
      { agent: { id: "a_sales", name: "Pipeline digest", ownerMemberId: "m_priya", state: "active" }, audience: { organization: true }, routineCount: 1 },
    ],
  },
}

ROUTES["/v1/automations?limit=100"] = {
  items: [
    {
      automation: { id: "au_digest", name: "Morning bug digest", ownerMemberId: "m_dana", agentId: "a_bugs", state: "active", nextDueAt: Date.UTC(2026, 11, 1, 17, 0), latestRunAt: null, archivedAt: null },
      revision: { instructions: "PRIVATE INSTRUCTIONS", executionTarget: "cloud", schedule: { kind: "weekly", timezone: "America/Los_Angeles", daysOfWeek: [1, 2, 3, 4, 5], hour: 9, minute: 0 } },
    },
    {
      automation: { id: "au_inbox", name: "Inbox sweep", ownerMemberId: "m_dana", state: "inactive", nextDueAt: null, latestRunAt: null, archivedAt: null },
      revision: { instructions: "PRIVATE INSTRUCTIONS", schedule: { kind: "interval", timezone: "UTC", everyHours: 3, daysOfWeek: [0, 1, 2, 3, 4, 5, 6], startHour: 9, endHour: 18 } },
    },
    { automation: { id: "au_old", name: "Retired", ownerMemberId: "m_dana", state: "archived", archivedAt: 1 }, revision: {} },
  ],
  nextCursor: null,
}
ROUTES["/v1/personal-agents/a_sales/routines"] = {
  items: [
    {
      automation: { id: "au_pipeline", name: "Friday pipeline", ownerMemberId: "m_priya", agentId: "a_sales", state: "needs_attention", nextDueAt: null, latestRunAt: null, archivedAt: null },
      revision: { instructions: "PRIVATE INSTRUCTIONS", executionTarget: "cloud", schedule: { kind: "daily", timezone: "UTC", hour: 8, minute: 30 } },
    },
  ],
}
ROUTES["/v1/permissions/sets"] = {
  sets: [
    { id: "ps_member", name: "Member permissions", kind: "member_default", teams: [], directMemberIds: [], allowedCount: 12, appliesTo: { kind: "everyone", memberCount: 3 } },
    { id: "ps_admin", name: "Admin permissions", kind: "admin_default", teams: [], directMemberIds: [], allowedCount: 40, appliesTo: { kind: "admins", directAdminCount: 1, adminTeams: [{ id: "t_eng", name: "Engineering", memberCount: 2 }] } },
    { id: "ps_sales", name: "Sales permissions", kind: "team", teams: [{ id: "t_sales", name: "Sales" }], directMemberIds: ["m_sam"], allowedCount: 7, appliesTo: { kind: "team", team: null, teams: [], memberCount: 1 } },
  ],
}

export interface FakeOrg {
  readonly fetch: Fetch
  readonly calls: string[]
  readonly headers: Record<string, string>[]
  readonly bodies: string[]
  org: unknown
  overrides: Record<string, number>
  responses: Record<string, unknown>
}

export function fakeOrg(org: unknown = orgBody()): FakeOrg {
  const fake: FakeOrg = {
    calls: [],
    headers: [],
    bodies: [],
    org,
    overrides: {},
    responses: {},
    fetch: async (input, init) => {
      const path = input.slice(API.length)
      fake.calls.push(`${init?.method ?? "GET"} ${path}`)
      const sent: Record<string, string> = {}
      new Headers(init?.headers).forEach((value, name) => {
        sent[name] = value
      })
      fake.headers.push(sent)
      if (typeof init?.body === "string") fake.bodies.push(init.body)
      const forced = fake.overrides[path]
      if (forced) return new Response(JSON.stringify({ error: "forced" }), { status: forced, headers: { "content-type": "application/json" } })
      const body = path === "/v1/org" ? fake.org : (path in fake.responses ? fake.responses[path] : ROUTES[path])
      if (body === undefined) return new Response(JSON.stringify({ error: "not_found" }), { status: 404, headers: { "content-type": "application/json" } })
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } })
    },
  }
  return fake
}

export const ACME: OrgSnapshot = {
  org: { id: "org_acme", name: "Acme Corp" },
  viewerMemberId: "m_dana",
  teams: [
    { id: "t_eng", name: "Engineering" },
    { id: "t_sales", name: "Sales" },
  ],
  members: [
    { id: "m_dana", name: "Dana Reyes", email: "dana@acme.test", role: "admin", teamIds: ["t_eng"] },
    { id: "m_sam", name: "Sam Okafor", email: "sam@acme.test", role: "member", teamIds: ["t_eng"] },
    { id: "m_priya", name: "Priya Nair", email: "priya@acme.test", role: "owner", teamIds: ["t_sales"] },
    { id: "m_noor", name: "", email: "noor@acme.test", role: "member", teamIds: [] },
  ],
  invitations: [{ id: "i_kim", email: "kim@acme.test", teamIds: [] }],
  agents: [
    { id: "a_bugs", name: "Bug triage", ownerMemberId: "m_dana", paused: false, connectorIds: ["c_linear", "c_missing"], audience: { everyone: false, teamIds: ["t_eng"], memberIds: [] } },
    { id: "a_notes", name: "Release notes", ownerMemberId: "m_gone", paused: true, connectorIds: [], audience: { everyone: true, teamIds: [], memberIds: [] } },
  ],
  connectors: [
    { id: "c_linear", name: "Linear", audience: { everyone: false, teamIds: ["t_eng"], memberIds: ["m_priya"] } },
    { id: "c_slack", name: "Slack", audience: { everyone: true, teamIds: [], memberIds: [] } },
  ],
  models: [{ id: "ip_anthropic", name: "Anthropic", audience: { everyone: false, teamIds: [], memberIds: [] } }],
  computers: [
    { id: "d_mac", name: "Dana's MacBook", ownerMemberId: "m_dana", kind: "Desktop", state: "Online", idle: false },
    { id: "d_box", name: "build-box", ownerMemberId: null, kind: "Shared", state: "Paused", idle: true },
  ],
  limits: [{ id: "p_all", name: "Everyone, $50 a week", audience: { everyone: true, teamIds: [], memberIds: [] } }],
  routines: [
    { id: "au_digest", name: "Morning bug digest", ownerMemberId: "m_dana", agentId: "a_bugs", paused: false, facts: [["Runs", "Weekdays at 9:00"]] },
    { id: "au_inbox", name: "Inbox sweep", ownerMemberId: "m_sam", agentId: null, paused: true },
  ],
  permissionSets: [
    { id: "ps_member", name: "Member permissions", audience: { everyone: true, teamIds: [], memberIds: [] }, facts: [["Applies to", "Everyone"]] },
    { id: "ps_sales", name: "Sales permissions", audience: { everyone: false, teamIds: ["t_sales"], memberIds: [] }, facts: [["Applies to", "1 person"]] },
  ],
}
