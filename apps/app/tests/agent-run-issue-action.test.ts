import { expect, test } from "bun:test"
import type { AutomationRunIssue } from "@openwork/types/automation-run-card"
import { personalAgentDetailSchema, type PersonalAgentRequest } from "@openwork/types/den/personal-agents"

import { agentRunIssueFix } from "../src/react-app/domains/agents/agent-run-issue-action"

const denBaseUrl = "https://den.example.test"
const timestamp = "2026-01-01T09:00:00Z"
const agent = personalAgentDetailSchema.parse({
  agent: { id: "agent", organizationId: "org", ownerMemberId: "owner", name: "Triage", state: "active", currentRevisionId: "revision", createdAt: timestamp, updatedAt: timestamp, archivedAt: null },
  revision: { id: "revision", agentId: "agent", version: 1, brief: "Triage", toolPolicy: {}, defaultExecutionTarget: "cloud", monthlyBudgetMicros: null, digest: "0123456789abcdef", createdAt: timestamp },
  routineCount: 1,
})

function request(id: string, overrides: Partial<PersonalAgentRequest> = {}): PersonalAgentRequest {
  return {
    id, agentId: agent.agent.id, kind: "tool", status: "pending",
    requestedBy: { memberId: "owner", name: "Owner" }, requestedByCaller: true,
    runId: "run", connectionId: "tracker-a", connectionName: "Tracker", toolName: "create_issue", toolTitle: null,
    summary: null, change: null, decidedBy: null, decidedAt: null, createdAt: timestamp, canDecide: ["allow_once"],
    ...overrides,
  }
}

const approval: AutomationRunIssue = {
  key: "step", kind: "approval", tool: "create_issue", connectionId: "tracker-a", connectionName: "Tracker", needsConnection: false,
}
const connection: AutomationRunIssue = { ...approval, kind: "connection", tool: null, needsConnection: true }

function fix(issue: AutomationRunIssue, ...requests: PersonalAgentRequest[]) {
  return agentRunIssueFix({ issue, requests, agent, denBaseUrl })
}

test("a connection issue opens the specific connection and keeps the sign-in state", () => {
  for (const needsConnection of [true, false]) {
    expect(fix({ ...connection, connectionId: "tracker / personal", needsConnection })).toEqual({
      kind: "connect", url: "https://den.example.test/dashboard/your-connections?connectionId=tracker+%2F+personal",
      connectionName: "Tracker", needsConnection,
    })
  }
})

test("a connection issue has no action without both a connection and a safe Den URL", () => {
  for (const url of ["", "not a URL", "javascript:alert(1)", "ftp://den.example.test"]) {
    expect(agentRunIssueFix({ issue: connection, agent, requests: [], denBaseUrl: url })).toBeNull()
  }
  expect(fix({ ...connection, connectionId: null })).toBeNull()
  expect(fix({ ...connection, connectionName: null })).toBeNull()
})

test("a tool approval stays on the same connection and prefers the newest specific request over a whole connection", () => {
  expect(fix(approval,
    request("other-connection", { connectionId: "tracker-b", createdAt: "2026-01-01T13:00:00Z" }),
    request("newest-tool", { createdAt: "2026-01-01T10:00:00Z" }),
    request("older-tool", { createdAt: "2026-01-01T11:00:00+02:00" }),
    request("newer-connector", { connectorAccess: true, toolName: null, createdAt: "2026-01-01T12:00:00Z" }),
    request("different-tool", { toolName: "delete_issue", createdAt: "2026-01-01T12:30:00Z" }),
  )).toEqual({ kind: "review_request", requestId: "newest-tool" })
})

test("namespaced calls match the complete tool name and cannot cross connections", () => {
  const matching = request("match")
  for (const prefix of ["mcp", "native"]) {
    expect(fix({ ...approval, tool: `${prefix}:tracker-a:create_issue` }, matching)).toEqual({ kind: "review_request", requestId: "match" })
    expect(fix({ ...approval, tool: `${prefix}:tracker-b:create_issue` }, matching)).toBeNull()
    expect(fix({ ...approval, tool: `${prefix}:tracker-a:bulk_create_issue` }, matching)).toBeNull()
  }
  for (const tool of ["bulk_create_issue", "create_issues", "CREATE_ISSUE", "unknown:tracker-a:create_issue"]) {
    expect(fix({ ...approval, tool }, matching)).toBeNull()
  }
})

test("only a real whole-connection request is a fallback, with the newest first", () => {
  const older = request("older", { connectorAccess: true, toolName: null })
  const newer = request("newer", { connectorAccess: true, toolName: null, createdAt: "2026-01-02T09:00:00Z" })
  for (const tool of [approval.tool, null]) {
    expect(fix({ ...approval, tool }, older, newer,
      request("other-connection", { connectorAccess: true, toolName: null, connectionId: "tracker-b" }),
      request("other-tool", { connectorAccess: true, toolName: "delete_issue" }),
    )).toEqual({ kind: "review_request", requestId: "newer" })
  }
  expect(fix(approval, request("unscoped", { toolName: null }))).toBeNull()
})

test("without a connection ID the viewer needs exactly one decidable tool match", () => {
  const issue = { ...approval, connectionId: null }
  const matching = request("match")
  const other = request("other", { connectionId: "tracker-b" })
  expect(fix(issue, matching, { ...other, canDecide: [] })).toEqual({ kind: "review_request", requestId: "match" })
  expect(fix(issue, matching, other)).toBeNull()
  expect(fix(issue, matching, request("duplicate"))).toBeNull()
  expect(fix(issue, request("connector", { connectorAccess: true, toolName: null }))).toBeNull()
  expect(fix({ ...issue, tool: "mcp:tracker-a:create_issue" }, other)).toBeNull()
  expect(fix({ ...issue, tool: "mcp:tracker-a:create_issue" }, matching, other)).toBeNull()
  expect(fix({ ...issue, tool: "mcp:tracker-a:create_issue" }, matching)).toEqual({ kind: "review_request", requestId: "match" })
})

test("resolved requests and requests waiting on someone else do not offer a review", () => {
  expect(fix(approval, request("already-decided", { status: "always_allowed" }))).toBeNull()
  expect(fix(approval, request("not-a-tool", { kind: "change", canDecide: ["approve"] }))).toBeNull()
  expect(fix(approval, request("different-agent", { agentId: "other-agent" }))).toBeNull()
  const waiting = request("waiting-on-owner", { status: "awaiting_owner", canDecide: [], requestedByCaller: false })
  expect(agentRunIssueFix({ issue: approval, requests: [waiting], agent: { ...agent, role: "collaborator" }, denBaseUrl })).toBeNull()
  expect(fix(approval, { ...waiting, canDecide: ["deny", "turn_on"] })).toEqual({ kind: "review_request", requestId: "waiting-on-owner" })
})

test("requests hidden by the agent's current permissions do not offer a review", () => {
  const toolPolicy: typeof agent.revision.toolPolicy = {
    connections: { "tracker-a": "allow" },
    tools: { "tracker-a": { create_issue: "block" } },
  }
  expect(agentRunIssueFix({
    issue: approval, denBaseUrl,
    agent: { ...agent, revision: { ...agent.revision, toolPolicy } },
    requests: [request("tool"), request("enabled-connector", { connectorAccess: true, toolName: null })],
  })).toBeNull()
})

test("blocked and failed steps have no fix button even with an open request", () => {
  expect(fix({ ...approval, kind: "blocked" }, request("match"))).toBeNull()
  expect(fix({ ...approval, kind: "failed" }, request("match"))).toBeNull()
})
