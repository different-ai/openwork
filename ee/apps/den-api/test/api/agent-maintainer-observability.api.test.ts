import assert from "node:assert/strict"
import { after, test } from "node:test"
import {
  AdminAllowlistTable,
  AutomationRunEventTable,
  AutomationRunTable,
  CloudCodingPullRequestTable,
  CloudCodingPushApprovalTable,
  CloudCodingTaskTable,
  HarnessFeedbackGroupTable,
  HarnessFeedbackReportTable,
  WorkflowRunTable,
} from "@openwork-ee/den-db/schema"
import { createHeadlessRunnerClient } from "@openwork-ee/headless-protocol"
import { createDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { automationDetailSchema } from "@openwork/types/automations"
import { cloudCodingGithubCallbackResultSchema, cloudCodingRedirectSchema } from "@openwork/types/den/cloud-coding"
import { personalAgentDetailSchema, personalAgentToolCatalogSchema } from "@openwork/types/den/personal-agents"
import { startFakeGithub } from "./cloud-coding-fake-github.js"
import { gatewayFixtureEnv, grantGatewayModels, stubPublicModelCatalog } from "./gateway-fixture.js"
import { bootDen, field, list, summary, text } from "./harness.js"

const restoreCatalog = stubPublicModelCatalog()
const github = await startFakeGithub()
const den = await bootDen({
  env: {
    ...gatewayFixtureEnv,
    ...github.env,
    DEN_DEPLOYMENT: "cloud",
    DEN_AUDIT_CAPTURE_ENABLED: "true",
    DEN_AUDIT_SELF_HOSTED_ENABLED: "true",
    DEN_HEADLESS_RUNNER_URL: "http://127.0.0.1:9",
    DEN_HEADLESS_RUNNER_TOKEN: "fixture-runner-token-at-least-thirty-two-characters",
  },
})
after(async () => {
  await github.close()
  await den.close()
  restoreCatalog()
})

const { db } = await import("../../src/db.js")
const { mintHeadlessRunMcpToken } = await import("../../src/mcp/headless-run-token-mint.js")
const { personalAgentRunScope, personalAgentChatTurnScope } = await import("../../src/mcp/workbot-turn-limits.js")
const { automationRepository } = await import("../../src/automations/repository.js")
const { executeHeadlessAgent } = await import("../../src/automations/headless-agent-executor.js")
const { PersonalAgentConversationTable, PersonalAgentChatTurnTable } = await import("@openwork-ee/den-db/schema")

const opsAdmin = await den.signUp("Ops Admin", "ops-admin@acme.test")
await db.insert(AdminAllowlistTable).values({
  id: createDenTypeId("adminAllowlist"),
  email: opsAdmin.email.toLowerCase(),
})
const internal = await den.createOrg(await den.signUp("Ada Founder", "ada@acme.test"), "Internal Lab")
const regularMember = await den.newMember(internal.owner, internal.orgId, "Casey Member", "member")
const outside = await den.createOrg(await den.signUp("Blake Outside", "blake@other.test"), "Outside Org")

const internalOrgId = normalizeDenTypeId("organization", internal.orgId)
const outsideOrgId = normalizeDenTypeId("organization", outside.orgId)
const ownerMemberId = normalizeDenTypeId("member", internal.owner.memberId)
const asOwner = den.as(internal.owner, internal.orgId)

github.addRepository({ id: 101, full_name: "acme/openwork-core", default_branch: "dev", private: true, archived: false })
github.addInstallation({
  id: 901,
  account: { id: 42, login: "acme", type: "Organization" },
  repository_selection: "selected",
  suspended_at: null,
  html_url: `${github.url}/settings/installations/901`,
  repositoryIds: [101],
})
github.addUser({ id: 7, name: "Ada Founder", login: "ada-founder", installationIds: [901] })

async function authorizeGithub(kind: "install" | "link") {
  const begin = await asOwner("POST", `/v1/cloud-coding/github/${kind}/start`, kind === "install" ? { existing: true } : {})
  assert.equal(begin.status, 200, summary(begin))
  const redirect = new URL(cloudCodingRedirectSchema.parse(begin.body).redirectUrl)
  const state = redirect.searchParams.get("state")
  assert.ok(state)
  const done = await asOwner("POST", "/v1/cloud-coding/github/callback", { state, code: github.issueCode(7) })
  assert.equal(done.status, 200, summary(done))
  assert.equal(cloudCodingGithubCallbackResultSchema.parse(done.body).outcome, kind === "link" ? "linked" : "connected")
}

test("agentCloudCoding gates Cloud coding on personal agents while keeping push approvals mandatory", async () => {
  assert.equal((await den.setFeature(internal.orgId, "personalAgents", true)).status, 200)
  assert.equal((await den.setFeature(internal.orgId, "cloudCoding", true)).status, 200)
  await grantGatewayModels(den, internal.owner, internal.orgId, [internal.owner, regularMember])
  await authorizeGithub("install")
  await authorizeGithub("link")

  const created = await asOwner("POST", "/v1/personal-agents", {
    name: "Harness Maintainer",
    brief: "Secret maintainer brief that must never leak in observability.",
  })
  assert.equal(created.status, 201, summary(created))
  const agent = personalAgentDetailSchema.parse(created.body).agent
  assert.equal((await asOwner("PATCH", `/v1/personal-agents/${agent.id}`, {
    toolPolicy: { connections: { computer: "allow", openwork: "allow" }, tools: {} },
  })).status, 200)

  const routineCreated = await asOwner("POST", `/v1/personal-agents/${agent.id}/routines`, {
    name: "Daily harness sweep",
    instructions: "Inspect open harness issues and prepare fixes.",
    schedule: { kind: "daily", hour: 9, minute: 0, timezone: "UTC" },
  })
  assert.equal(routineCreated.status, 201, summary(routineCreated))
  const parsedRoutine = automationDetailSchema.parse(routineCreated.body)
  const claimed = await automationRepository.claim({
    automation: parsedRoutine.automation,
    revision: parsedRoutine.revision,
    trigger: "manual",
    scheduledFor: null,
    nonce: "maintainer-1",
    leaseOwner: "test-worker",
    leaseMs: 120_000,
    now: Date.now(),
  })
  const { eq } = await import("@openwork-ee/den-db/drizzle")
  await db.update(AutomationRunTable)
    .set({ status: "running", started_at: new Date() })
    .where(eq(AutomationRunTable.id, normalizeDenTypeId("automationRun", claimed.run.id)))

  // Verify scheduled agent routine execution attaches computer: true when Computer is allowed on the agent.
  const runnerSessionPayloads: Array<Record<string, unknown>> = []
  let activeMessageId = ""
  const fakeRunnerClient = createHeadlessRunnerClient({
    config: { url: "http://runner.internal", token: "fixture-runner-token" },
    maxTokenTtlMs: 3_600_000,
    mintToken: async () => ({ token: "fixture-mcp-token" }),
    fetch: async (urlInput, init) => {
      const url = new URL(String(urlInput))
      if (url.pathname === "/v1/sessions" && init?.method === "POST") {
        runnerSessionPayloads.push(JSON.parse(String(init.body ?? "{}")))
        return Response.json({ id: `hs_${runnerSessionPayloads.length}` }, { status: 201 })
      }
      if (url.pathname.endsWith("/turns") && init?.method === "POST") {
        const body = JSON.parse(String(init.body ?? "{}"))
        activeMessageId = String(body.messageId ?? "")
        return Response.json({ state: "queued" }, { status: 202 })
      }
      return Response.json({
        turns: [{ messageId: activeMessageId, status: "completed", model: "fixture-model", error: null }],
        messages: [{ role: "assistant", messageId: activeMessageId, text: "Checked issues.", toolCalls: [] }],
        finalAssistantText: "Checked issues.",
        status: "idle",
      })
    },
  })
  const routineExec = await executeHeadlessAgent(
    {
      organizationId: internal.orgId,
      ownerMemberId: internal.owner.memberId,
      automationRunId: claimed.run.id,
      automationName: parsedRoutine.automation.name,
      action: { kind: "agent", instructions: "Inspect open harness issues.", model: { providerId: "fixture", modelId: "fixture-model" } },
      maximumRuntimeMs: 60_000,
      previousReceipt: null,
      signal: new AbortController().signal,
      onAdmitted: async () => {},
      forAgent: true,
      mcpScopes: [personalAgentRunScope(claimed.run.id)],
    },
    {
      client: fakeRunnerClient,
      stillHeadless: async () => true,
      cloudModel: async () => "fixture-model",
      gatewayCatalog: async () => ({ defaultModel: "fixture-model", models: [{ id: "fixture-model", name: "Fixture", provider: "fixture" }], verified: true }),
      stepTurns: async () => false,
      sleep: async () => {},
      pollIntervalMs: 1,
    },
  )
  assert.equal(routineExec.ok, true)
  assert.equal(runnerSessionPayloads[0]?.computer, true)

  const agentRunToken = (await mintHeadlessRunMcpToken({
    userId: internal.owner.userId,
    organizationId: internal.orgId,
    scopes: [personalAgentRunScope(claimed.run.id)],
  })).token

  // 1. With agentCloudCoding OFF: tool catalog omits Cloud coding and cloud-coding:start is refused.
  const catalogOff = personalAgentToolCatalogSchema.parse((await asOwner("GET", `/v1/personal-agents/${agent.id}/tools`)).body)
  assert.equal(catalogOff.connections.some((c) => c.connectionId === "github-cloud-coding"), false)
  const blockedWhileFlagOff = await den.callMcpTool(agentRunToken, "execute_capability", {
    name: "cloud-coding:start",
    arguments: { repository: "acme/openwork-core", task: "Fix missing archived check." },
  })
  assert.equal(blockedWhileFlagOff.isError, true)
  assert.equal(field(blockedWhileFlagOff.body, "error"), "policy_blocked")

  // 2. Turn agentCloudCoding ON: Cloud coding appears in agent tool catalog (off by default on the agent).
  assert.equal((await den.setFeature(internal.orgId, "agentCloudCoding", true)).status, 200)
  const catalogOn = personalAgentToolCatalogSchema.parse((await asOwner("GET", `/v1/personal-agents/${agent.id}/tools`)).body)
  const cloudConn = catalogOn.connections.find((c) => c.connectionId === "github-cloud-coding")
  assert.ok(cloudConn)
  assert.equal(cloudConn.name, "Cloud coding")
  assert.equal(cloudConn.blocked, true)
  assert.deepEqual(
    cloudConn.tools.map((t) => [t.name, t.write]),
    [["cloud-coding:repositories", false], ["cloud-coding:status", false], ["cloud-coding:start", true], ["cloud-coding:finish", true]],
  )

  const offRefusal = await den.callMcpTool(agentRunToken, "execute_capability", {
    name: "cloud-coding:start",
    arguments: { repository: "acme/openwork-core", task: "Fix missing archived check." },
  })
  assert.equal(offRefusal.isError, true)
  assert.match(String(field(offRefusal.body, "message")), /Cloud coding is off for this agent/)

  // 3. Turn Cloud coding connection ON without explicit write allow -> cloud-coding:repositories works, start asks first.
  assert.equal((await asOwner("PATCH", `/v1/personal-agents/${agent.id}`, {
    toolPolicy: { connections: { computer: "allow", openwork: "allow", "github-cloud-coding": "allow" }, tools: {} },
  })).status, 200)
  const reposResult = await den.callMcpTool(agentRunToken, "execute_capability", { name: "cloud-coding:repositories", arguments: {} })
  assert.equal(reposResult.isError, false, reposResult.raw)
  assert.deepEqual(field(reposResult.body, "repositories"), [{ fullName: "acme/openwork-core", defaultBranch: "dev", private: true }])

  const needsYes = await den.callMcpTool(agentRunToken, "execute_capability", {
    name: "cloud-coding:start",
    arguments: { repository: "acme/openwork-core", task: "Fix missing archived check." },
  })
  assert.equal(needsYes.isError, true)
  assert.equal(field(needsYes.body, "error"), "needs_approval")

  // 4. Owner explicitly allows cloud-coding:start -> routine starts task cleanly!
  assert.equal((await asOwner("PATCH", `/v1/personal-agents/${agent.id}`, {
    toolPolicy: {
      connections: { computer: "allow", openwork: "allow", "github-cloud-coding": "allow" },
      tools: { "github-cloud-coding": { "cloud-coding:start": "allow" } },
    },
  })).status, 200)
  const started = await den.callMcpTool(agentRunToken, "execute_capability", {
    name: "cloud-coding:start",
    arguments: { repository: "acme/openwork-core", task: "Fix missing archived check." },
  })
  assert.equal(started.isError, false, started.raw)
  const taskId = text(field(started.body, "taskId"), "cloud coding taskId")
  assert.equal(field(started.body, "repository"), "acme/openwork-core")
  assert.ok(taskId.startsWith("cct_") || taskId.length > 5)

  // Seed a pending push approval and a merged PR for observability verification in the next test.
  const approvalId = createDenTypeId("cloudCodingPushApproval")
  const sha = "b".repeat(40)
  await db.insert(CloudCodingPushApprovalTable).values({
    id: approvalId,
    organizationId: internalOrgId,
    orgMembershipId: ownerMemberId,
    taskId: normalizeDenTypeId("cloudCodingTask", taskId),
    githubRepositoryId: 101,
    repositoryFullName: "acme/openwork-core",
    branch: "openwork/fix-session-archive",
    baseBranch: "dev",
    baseSha: sha,
    treeSha: sha,
    headSha: sha,
    commitTime: 1,
    authorName: "Ada Founder",
    authorEmail: "ada@acme.test",
    commitMessage: "fix: validate required archived flag",
    title: "fix: validate required archived flag",
    summary: { files: [{ path: "session.ts", change: "modified" }], fileCount: 1, tests: { status: "passed", command: "pnpm check", summary: "All checks green" } },
    status: "pending",
    expiresAt: new Date(Date.now() + 3_600_000),
  })
  const mergedTaskId = createDenTypeId("cloudCodingTask")
  const mergedApprovalId = createDenTypeId("cloudCodingPushApproval")
  await db.insert(CloudCodingTaskTable).values({
    id: mergedTaskId,
    organizationId: internalOrgId,
    orgMembershipId: ownerMemberId,
    repositoryId: createDenTypeId("cloudCodingRepository"),
    githubRepositoryId: 101,
    repositoryFullName: "acme/openwork-core",
    baseBranch: "dev",
    title: "fix: timezone formatting",
    status: "pull_request_opened",
  })
  await db.insert(CloudCodingPushApprovalTable).values({
    id: mergedApprovalId,
    organizationId: internalOrgId,
    orgMembershipId: ownerMemberId,
    taskId: mergedTaskId,
    githubRepositoryId: 101,
    repositoryFullName: "acme/openwork-core",
    branch: "openwork/fix-tz",
    baseBranch: "dev",
    baseSha: sha,
    treeSha: sha,
    headSha: sha,
    commitTime: 1,
    authorName: "Ada Founder",
    authorEmail: "ada@acme.test",
    commitMessage: "fix: timezone formatting",
    title: "fix: timezone formatting",
    summary: { files: [{ path: "tz.ts", change: "modified" }], fileCount: 1, tests: { status: "passed", command: "pnpm check", summary: "Green" } },
    status: "pushed",
    expiresAt: new Date(Date.now() + 3_600_000),
  })
  await db.insert(CloudCodingPullRequestTable).values({
    id: createDenTypeId("cloudCodingPullRequest"),
    organizationId: internalOrgId,
    openedByOrgMembershipId: ownerMemberId,
    openedByName: "Ada Founder",
    approvalId: mergedApprovalId,
    taskId: mergedTaskId,
    githubRepositoryId: 101,
    repositoryFullName: "acme/openwork-core",
    number: 42,
    title: "fix: timezone formatting",
    url: "https://github.com/acme/openwork-core/pull/42",
    branch: "openwork/fix-tz",
    headSha: sha,
    state: "merged",
  })

  // Record a tool step + failed completion on the routine run so den_agents_health & den_review_inbox see real run state.
  await db.insert(AutomationRunEventTable).values([
    {
      id: createDenTypeId("automationRunEvent"),
      run_id: normalizeDenTypeId("automationRun", claimed.run.id),
      attempt: 1,
      sequence: 1,
      event_type: "user",
      payload: { text: "Confidential user prompt that must not appear in admin health timeline." },
    },
    {
      id: createDenTypeId("automationRunEvent"),
      run_id: normalizeDenTypeId("automationRun", claimed.run.id),
      attempt: 1,
      sequence: 2,
      event_type: "capability_execution",
      payload: { name: "harness-feedback:issues", status: "completed" },
    },
  ])
  const startedAt = new Date(Date.now() - 4_000)
  const finishedAt = new Date()
  await db.update(AutomationRunTable).set({
    status: "failed",
    started_at: startedAt,
    finished_at: finishedAt,
    error: { code: "execution_timed_out", message: "Timed out", retryable: false },
    usage: { inputTokens: 1200, outputTokens: 300, costMicros: 25_000 },
  }).where(eq(AutomationRunTable.id, normalizeDenTypeId("automationRun", claimed.run.id)))

  // Also seed a standing chat turn and a compiled WorkflowRun.
  const chatId = createDenTypeId("personalAgentChat")
  const turnId = createDenTypeId("personalAgentChatTurn")
  const turnNow = new Date()
  await db.insert(PersonalAgentConversationTable).values({
    id: chatId,
    organization_id: internalOrgId,
    agent_id: normalizeDenTypeId("personalAgent", agent.id),
    member_id: ownerMemberId,
    created_at: turnNow,
    updated_at: turnNow,
  })
  await db.insert(PersonalAgentChatTurnTable).values({
    id: turnId,
    conversation_id: chatId,
    client_message_id: "msg-standing-1",
    message: "Check open issues",
    status: "running",
    created_at: turnNow,
    updated_at: turnNow,
  })
  await db.insert(WorkflowRunTable).values({
    id: createDenTypeId("workflowRun"),
    organization_id: internalOrgId,
    org_membership_id: ownerMemberId,
    source: "workflow:triage",
    code_digest: "sha256:test",
    status: "succeeded",
    tool_call_count: 2,
    duration_ms: 180,
    started_at: new Date(Date.now() - 200),
    finished_at: new Date(),
  })

  // Verify /mcp/agent-chat exposes harness_feedback and cloudCoding when enabled.
  assert.equal((await den.asPlatformAdmin("PUT", `/v1/admin/harness-feedback/settings/organizations/${internalOrgId}`)).status, 200)
  const chatToken = (await mintHeadlessRunMcpToken({
    userId: internal.owner.userId,
    organizationId: internal.orgId,
    scopes: [personalAgentChatTurnScope(turnId)],
    agentChatOnly: true,
  })).token
  const chatToolsList = await den.request(chatToken, "POST", "/mcp/agent-chat", {
    headers: { accept: "application/json, text/event-stream" },
    body: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
  })
  assert.equal(chatToolsList.status, 200, summary(chatToolsList))
  assert.match(chatToolsList.text, /"name":"harness_feedback"/)
  await db.update(PersonalAgentChatTurnTable)
    .set({ status: "succeeded", reply: "Found 1 open issue", finished_at: new Date() })
    .where(eq(PersonalAgentChatTurnTable.id, turnId))
})

test("harness-feedback agent reader isolates tenants and admin MCP observability tools report end-to-end health", async () => {
  assert.equal((await den.asPlatformAdmin("PUT", `/v1/admin/harness-feedback/settings/organizations/${internalOrgId}`)).status, 200)
  assert.equal((await den.asPlatformAdmin("PUT", `/v1/admin/harness-feedback/settings/organizations/${outsideOrgId}`)).status, 200)

  const internalGroupId = createDenTypeId("harnessFeedbackGroup")
  const quietGroupId = createDenTypeId("harnessFeedbackGroup")
  const outsideGroupId = createDenTypeId("harnessFeedbackGroup")
  const tenDaysAgo = new Date(Date.now() - 10 * 86_400_000)

  await db.insert(HarnessFeedbackGroupTable).values([
    {
      id: internalGroupId,
      organizationId: internalOrgId,
      fingerprint: "v2:internal-1",
      title: "session.archive accepts missing archived argument",
      theme: "sessions",
      category: "tool_error",
      surface: "tool",
      tool: "session.archive",
      reportCount: 2,
      linearIssueIdentifier: "ENG-401",
      linearIssueUrl: "https://linear.app/acme/issue/ENG-401",
      notifyState: "delivered",
    },
    {
      id: quietGroupId,
      organizationId: internalOrgId,
      fingerprint: "v2:internal-quiet",
      title: "Old resolved timezone issue",
      theme: "connections",
      category: "tool_error",
      surface: "tool",
      tool: "execute_capability_script",
      reportCount: 1,
      firstSeenAt: tenDaysAgo,
      lastSeenAt: tenDaysAgo,
      notifyState: "delivered",
    },
    {
      id: outsideGroupId,
      organizationId: outsideOrgId,
      fingerprint: "v2:outside-1",
      title: "Outside tenant issue must stay isolated",
      theme: "browser",
      category: "tool_error",
      surface: "tool",
      tool: "browser_act",
      reportCount: 1,
      notifyState: "delivered",
    },
  ])

  await db.insert(HarnessFeedbackReportTable).values([
    {
      id: createDenTypeId("harnessFeedbackReport"),
      organizationId: internalOrgId,
      memberId: ownerMemberId,
      clientKind: "app",
      surface: "tool",
      tool: "session.archive",
      symptom: "session.archive returned ok:true without archived boolean.",
      workaround: "Pass archived: true explicitly.",
      state: "classified",
      category: "tool_error",
      groupId: internalGroupId,
    },
    {
      id: createDenTypeId("harnessFeedbackReport"),
      organizationId: internalOrgId,
      memberId: ownerMemberId,
      clientKind: "headless",
      surface: "instructions",
      tool: "use_private_values",
      symptom: "Unclear reuse prompt.",
      workaround: "Re-read prompt docs.",
      state: "needs_review",
    },
    {
      id: createDenTypeId("harnessFeedbackReport"),
      organizationId: outsideOrgId,
      memberId: normalizeDenTypeId("member", outside.owner.memberId),
      clientKind: "app",
      surface: "tool",
      tool: "browser_act",
      symptom: "Outside org secret symptom.",
      workaround: "Outside workaround.",
      state: "classified",
      category: "tool_error",
      groupId: outsideGroupId,
    },
  ])

  const ownerMcpToken = await den.mintMcpToken(internal.owner, internal.orgId)
  const memberMcpToken = await den.mintMcpToken(regularMember, internal.orgId)
  const adminOrg = await den.createOrg(opsAdmin, "Admin Control Org")
  const adminMcpToken = await den.mintMcpToken(opsAdmin, adminOrg.orgId)

  // 1. Non-admin org member cannot read org harness-feedback issues; org owner/admin CAN, scoped strictly to their own org!
  const memberDenied = await den.callMcpTool(memberMcpToken, "execute_capability", { name: "harness-feedback:issues", arguments: {} })
  assert.equal(memberDenied.isError, true)
  assert.equal(field(memberDenied.body, "error"), "unknown_capability")

  const ownerIssues = await den.callMcpTool(ownerMcpToken, "execute_capability", { name: "harness-feedback:issues", arguments: { theme: "sessions" } })
  assert.equal(ownerIssues.isError, false, ownerIssues.raw)
  const ownerGroups = list(field(ownerIssues.body, "groups"))
  assert.equal(ownerGroups.length, 1)
  assert.equal(ownerGroups[0]?.id, internalGroupId)
  assert.equal(ownerGroups[0]?.title, "session.archive accepts missing archived argument")
  assert.equal(ownerIssues.raw.includes("Outside tenant issue"), false)

  const crossTenantBlocked = await den.callMcpTool(ownerMcpToken, "execute_capability", {
    name: "harness-feedback:issue",
    arguments: { groupId: outsideGroupId },
  })
  assert.equal(crossTenantBlocked.isError, true)
  assert.equal(field(crossTenantBlocked.body, "error"), "group_not_found")

  const ownerDetail = await den.callMcpTool(ownerMcpToken, "execute_capability", {
    name: "harness-feedback:issue",
    arguments: { groupId: internalGroupId },
  })
  assert.equal(ownerDetail.isError, false, ownerDetail.raw)
  assert.equal(list(field(ownerDetail.body, "reports"))[0]?.symptom, "session.archive returned ok:true without archived boolean.")
  assert.equal(list(field(ownerDetail.body, "reports"))[0]?.workaround, "Pass archived: true explicitly.")

  // 2. Non-platform-admin gets unknown_capability on all 4 admin:den_* observability tools.
  for (const name of ["admin:den_review_inbox", "admin:den_harness_issues", "admin:den_agents_health", "admin:den_compounding_scorecard"]) {
    const denied = await den.callMcpTool(ownerMcpToken, "execute_capability", { name, arguments: {} })
    assert.equal(denied.isError, true, name)
    assert.equal(field(denied.body, "error"), "unknown_capability")
  }

  // 3. Platform admin discovers & runs all 4 observability tools!
  const searched = await den.callMcpTool(adminMcpToken, "search_capabilities", { query: "review inbox harness agents scorecard", type: "admin", limit: 10 })
  assert.equal(searched.isError, false, searched.raw)
  const matchedNames = list(field(searched.body, "matches")).map((m) => m.name)
  for (const expected of ["admin:den_review_inbox", "admin:den_harness_issues", "admin:den_agents_health", "admin:den_compounding_scorecard"]) {
    assert.ok(matchedNames.includes(expected), `expected ${expected} in ${JSON.stringify(matchedNames)}`)
  }

  const inbox = await den.callMcpTool(adminMcpToken, "execute_capability", { name: "admin:den_review_inbox", arguments: { org: internalOrgId } })
  assert.equal(inbox.isError, false, inbox.raw)
  assert.equal(field(inbox.body, "summary", "pendingPushApprovals"), 1)
  assert.equal(field(inbox.body, "summary", "failingRoutinesAndAutomations"), 1)
  assert.equal(field(inbox.body, "summary", "harnessNeedsReview"), 1)
  assert.equal(list(field(inbox.body, "pendingPushApprovals"))[0]?.branch, "openwork/fix-session-archive")
  assert.equal(list(field(inbox.body, "failingRoutinesAndAutomations"))[0]?.latestErrorCode, "execution_timed_out")

  const cutoff = new Date(Date.now() - 60_000).toISOString()
  const harnessObs = await den.callMcpTool(adminMcpToken, "execute_capability", {
    name: "admin:den_harness_issues",
    arguments: { org: internalOrgId, groupId: internalGroupId, since: cutoff },
  })
  assert.equal(harnessObs.isError, false, harnessObs.raw)
  const obsGroup = list(field(harnessObs.body, "groups")).find((g) => g.id === internalGroupId)
  assert.equal(obsGroup?.stillHappeningSinceCutoff, true)
  assert.equal(list(field(harnessObs.body, "selectedGroup", "reports"))[0]?.workaround, "Pass archived: true explicitly.")

  const latestFailedRunId = String(list(field(inbox.body, "failingRoutinesAndAutomations"))[0]?.latestFailedRunId)
  const agentsHealth = await den.callMcpTool(adminMcpToken, "execute_capability", {
    name: "admin:den_agents_health",
    arguments: { org: internalOrgId, runId: latestFailedRunId },
  })
  assert.equal(agentsHealth.isError, false, agentsHealth.raw)
  assert.equal(field(agentsHealth.body, "summary", "agentsListed"), 1)
  assert.equal(field(agentsHealth.body, "summary", "routineRunsFailed"), 1)
  assert.equal(list(field(agentsHealth.body, "agents"))[0]?.standingChatTurnsWindow?.succeeded, 1)
  assert.equal(list(field(agentsHealth.body, "runDetail", "stepTimeline"))[0]?.tool, "harness-feedback:issues")
  // Never leaks private agent brief or user prompt text!
  assert.equal(agentsHealth.raw.includes("Secret maintainer brief"), false)
  assert.equal(agentsHealth.raw.includes("Confidential user prompt"), false)

  const scorecard = await den.callMcpTool(adminMcpToken, "execute_capability", {
    name: "admin:den_compounding_scorecard",
    arguments: { org: internalOrgId, interval: "day", periods: 7 },
  })
  assert.equal(scorecard.isError, false, scorecard.raw)
  assert.equal(field(scorecard.body, "harnessIssueHoldSummary", "totalGroups"), 2)
  assert.equal(field(scorecard.body, "harnessIssueHoldSummary", "quietLast7d"), 1)
  assert.equal(field(scorecard.body, "harnessIssueHoldSummary", "holdRatePercent"), 50)
  const todayBucket = list(field(scorecard.body, "series")).at(-1)
  assert.equal(todayBucket?.compiledWorkflowRuns, 1)
  assert.equal(todayBucket?.cloudCodingPrsMerged, 1)
})
