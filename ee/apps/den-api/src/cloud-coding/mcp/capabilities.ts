import { createHash } from "node:crypto"
import { and, desc, eq } from "@openwork-ee/den-db/drizzle"
import { CloudCodingPullRequestTable as PullRequests, CloudCodingPushApprovalTable as Approvals } from "@openwork-ee/den-db/schema"
import { isDenTypeId } from "@openwork-ee/utils/typeid"
import { CLOUD_CODING_CONNECTION_ID, CLOUD_CODING_CONNECTION_NAME, CLOUD_CODING_TASK_TOKEN_TTL_MS, cloudCodingTestReportSchema, type CloudCodingReadiness } from "@openwork/types/den/cloud-coding"
import { z } from "zod"
import { AuditUnavailableError, auditUnavailableToolResult, runMcpServiceAction, toolResultStatus } from "../../audit/mcp-service-audit.js"
import { appendAuditChanges, type AuditChangeCapture } from "../../audit/request-capture.js"
import { db } from "../../db.js"
import { env } from "../../env.js"
import { markFeaturesUsed } from "../../feature-usage.js"
import { organizationFeatureEnabled } from "../../features.js"
import { unknownCapabilityResult, type CapabilityRegistryContext, type CapabilitySource, type ExecuteCapabilityToolResult } from "../../mcp/capability-registry.js"
import { connectionActionAppMeta, connectionActionPayloadFromStatus } from "../../mcp/connection-action.js"
import type { ExternalConnectionStatus } from "../../mcp/external-capabilities.js"
import { DEN_MCP_WRITE_SCOPE } from "../../mcp/scopes.js"
import { scoreText, tokenize, type CapabilityMatch } from "../../mcp/search.js"
import { LIMITED_AGENT_RUN_MESSAGE, personalAgentExecution } from "../../mcp/workbot-turn-limits.js"
import { CLOUD_CODING_AGENT_CONNECTION_ID, CLOUD_CODING_AGENT_CONNECTION_NAME, CLOUD_CODING_AGENT_TOOLS } from "../../personal-agents/connector-access.js"
import { personalAgentExecutionContext } from "../../personal-agents/permissions-dispatch.js"
import { toolPermissionRefusal } from "../../tool-permissions/dispatch.js"
import { getCloudCodingReadiness } from "../access.js"
import { findCloudCodingRepository, listCloudCodingRepositories, readInstalledRepository } from "../installation.js"
import { createCloudCodingTask, findCloudCodingTask, finishCloudCodingTask, renewCloudCodingSetupCode, type CloudCodingTaskOrigin, type CloudCodingTaskRow } from "../tasks.js"
import { buildCloudCodingSetup } from "./setup-instructions.js"

const statusArgs = z.strictObject({ taskId: z.string().trim().min(1).max(64).describe("Task ID returned by cloud-coding:start.") })
const startArgs = z.strictObject({
  repository: z.string().trim().min(1).max(255).describe("GitHub repository as owner/name or an unambiguous short name."),
  task: z.string().min(1).max(8000).refine((value) => value.trim().length > 0).describe("What to change, in the person's words, plus any useful detail."),
  baseBranch: z.string().trim().min(1).max(255).optional().describe("Branch to start from. Defaults to the repository's current default branch."),
  title: z.string().trim().min(1).max(120).optional().describe("Short title for the task. Defaults to a title derived from the request."),
  taskId: statusArgs.shape.taskId.optional().describe("Resume an open task in the same conversation after its credential ended. Keep the same repository."),
  originSessionId: z.string().min(1).max(128).optional().describe("Conversation ID supplied by OpenWork Web; ignored on Workbot and Slack."),
  noShell: z.boolean().optional().describe("Set to true only if this chat has no shell."),
})
const repositoriesArgs = z.strictObject({})
const finishArgs = z.strictObject({ taskId: statusArgs.shape.taskId })

const definitions = {
  start: {
    args: startArgs,
    summary: "Prepare this chat's computer for a code change in a GitHub repository. Only when the person asks to publish, run tests and use request-push to open a pull request in their name with OpenWork credited. Interactive tasks publish without a separate approval; agent tasks still require push approval. Requires write access.",
    result: "Returns ok, taskId, repository, baseBranch, status ready, workFolder, setupCommand, instructions and expiresInMinutes. Run the setup command in this chat. A GitHub connection error tells the person how to connect.",
    aliases: "code coding bug fix repository repo GitHub pull request PR branch commit change code open a PR",
  },
  status: {
    args: statusArgs,
    summary: "Check the person's own Cloud coding task for progress, push approval status if applicable, or the GitHub pull request link.",
    result: "Returns taskId, repository, baseBranch, status, approval (id, status, branch, headSha or null before push, fileCount, tests, approvalUrl) or null, pullRequest (number, url, state) or null, and a note about what to tell the person.",
    aliases: "progress check follow status",
  },
  repositories: {
    args: repositoriesArgs,
    summary: "List GitHub repositories the person's organization has selected for Cloud coding. Takes no arguments.",
    result: "Returns repositories with fullName, defaultBranch (or null), and private (true or false), or tells the person what they need to set up first.",
    aliases: "list repositories repos available",
  },
  finish: {
    args: finishArgs,
    summary: "Close the person's own Cloud coding task when the work ended with nothing to push, such as a bug that couldn't be reproduced or needed no change. Ends the task's credentials. A task waiting for push approval or already pushed is left as it is. Requires write access.",
    result: "Returns ok, taskId, status, finished (true when this call closed the task) and a note about what to tell the person.",
    aliases: "finish close end done abandon skip cancel nothing to push no change",
  },
}

const actionSchema = z.enum(["start", "status", "repositories", "finish"])
type Action = z.infer<typeof actionSchema>
const writeActions: ReadonlySet<Action> = new Set(["start", "finish"])
const writeActionLabels: Partial<Record<Action, string>> = { start: "Starting a code change", finish: "Finishing a code change" }
type Scope = Parameters<typeof getCloudCodingReadiness>[0]

const cloudCodingUrl = `${env.webUrl.replace(/\/+$/, "")}/dashboard/cloud-coding`

function output(payload: Record<string, unknown>, isError = false): ExecuteCapabilityToolResult {
  return {
    ...(isError ? { isError: true } : {}),
    content: [{ type: "text", text: JSON.stringify(payload) }],
    structuredContent: payload,
  }
}

function failure(error: string, message: string, extra?: Record<string, unknown>): ExecuteCapabilityToolResult {
  return output({ ok: false, error, message, retryable: false, ...extra }, true)
}

const readinessMessages: Record<Exclude<CloudCodingReadiness, "ready">, string> = {
  feature_disabled: "Cloud coding is not available.",
  not_configured: "Cloud coding isn't set up on this deployment yet.",
  github_not_connected: "GitHub isn't connected for your organization yet. An admin can connect it from Cloud coding in OpenWork.",
  turned_off: "Cloud coding is turned off for your organization. An admin can turn it on from Cloud coding in OpenWork.",
  not_allowed: "You're not included in Cloud coding yet. Ask an admin to add you.",
  github_suspended: "GitHub paused OpenWork's access. An admin can resume it on GitHub.",
  account_not_linked: "Link your GitHub account so the pull request opens in your name.",
}

function readinessError(reason: Exclude<CloudCodingReadiness, "ready">): ExecuteCapabilityToolResult {
  const message = readinessMessages[reason]
  if (reason !== "github_not_connected" && reason !== "account_not_linked") return failure(reason, message)
  const personal = reason === "account_not_linked"
  const url = personal ? `${cloudCodingUrl}/link` : cloudCodingUrl
  const connectionStatus: ExternalConnectionStatus = {
    version: 1, kind: "connection_action", source: "openwork-cloud", layer: "mcp_connection", errorCode: "not_connected",
    connectionId: CLOUD_CODING_CONNECTION_ID, connectionName: CLOUD_CODING_CONNECTION_NAME, authType: "oauth",
    credentialMode: personal ? "per_member" : "shared", state: "needs_connection", actor: personal ? "member" : "organization_admin",
    action: { type: "connect", label: "Connect GitHub", surface: personal ? "openwork_your_connections" : "openwork_organization_connections", retry: "search_capabilities", url },
    message,
  }
  const result = output({ ok: false, error: reason, message, connectionStatus, ...(personal
    ? { linkUrl: url, note: 'In OpenWork chats, use the native connection question for "GitHub", then call cloud-coding:start again with the same arguments. Elsewhere, give the person linkUrl.' }
    : { setupUrl: url }) }, true)
  return { ...result, structuredContent: connectionActionPayloadFromStatus(connectionStatus), _meta: connectionActionAppMeta(connectionStatus.connectionId) }
}

function taskNotFound() {
  return failure("task_not_found", "This Cloud coding task couldn't be found.")
}

function findTask(scope: Scope, taskId: string) {
  return isDenTypeId("cloudCodingTask", taskId) ? findCloudCodingTask({ ...scope, taskId }) : Promise.resolve(null)
}

const taskNotes: Record<CloudCodingTaskRow["status"], string> = {
  created: "The task is ready for setup on this chat’s computer.",
  running: "The work is running on this chat’s computer. No pull request has opened yet.",
  awaiting_approval: "The change is waiting for the person's approval. No pull request has opened yet.",
  pushed: "The branch was pushed. No pull request has opened yet.",
  pull_request_opened: "Check again shortly for the pull request link.",
  failed: "The task couldn't finish. No pull request link is available.",
  cancelled: "The task was cancelled. No pull request link is available.",
}

function taskProgress(task: CloudCodingTaskRow) {
  return {
    taskId: task.id, repository: task.repositoryFullName, baseBranch: task.baseBranch,
    status: task.status,
  } as const
}

async function taskStatus(task: CloudCodingTaskRow) {
  const [row] = await db.$primary.select({
    id: Approvals.id, status: Approvals.status, branch: Approvals.branch, headSha: Approvals.headSha, summary: Approvals.summary, expiresAt: Approvals.expiresAt,
    number: PullRequests.number, url: PullRequests.url, state: PullRequests.state,
  }).from(Approvals).leftJoin(PullRequests, and(
    eq(PullRequests.approvalId, Approvals.id), eq(PullRequests.organizationId, Approvals.organizationId),
    eq(PullRequests.taskId, Approvals.taskId), eq(PullRequests.openedByOrgMembershipId, Approvals.orgMembershipId),
  )).where(and(
    eq(Approvals.taskId, task.id), eq(Approvals.organizationId, task.organizationId), eq(Approvals.orgMembershipId, task.orgMembershipId),
  )).orderBy(desc(Approvals.createdAt), desc(Approvals.id)).limit(1)
  const approval = row ? {
    id: row.id, status: (row.status === "pending" || row.status === "approved") && row.expiresAt.getTime() <= Date.now() ? "expired" : row.status,
    branch: row.branch, headSha: row.headSha, fileCount: row.summary.fileCount,
    tests: cloudCodingTestReportSchema.parse(row.summary.tests), approvalUrl: `${cloudCodingUrl}/approvals/${row.id}`,
  } : null
  const pullRequest = row?.number && row.url && row.state ? { number: row.number, url: row.url, state: row.state } : null
  const progress = taskProgress(task)
  const note = pullRequest ? `A pull request was opened. Share this link: ${pullRequest.url}`
    : approval?.status === "pending" ? `The push is waiting for the person's approval. They can decide in their OpenWork chat or at ${approval.approvalUrl}.`
    : approval?.status === "denied" ? "The push was denied. Nothing was pushed."
    : approval?.status === "expired" ? "The approval expired. Nothing was pushed."
    : approval?.status === "approved" ? "The push was approved. No pull request has opened yet."
    : taskNotes[progress.status]
  return output({ ...progress, approval, pullRequest, note })
}

async function repositoryUnavailable(organizationId: Scope["organizationId"], unavailableId?: number) {
  const names = (await listCloudCodingRepositories(organizationId)).filter((row) => row.githubRepositoryId !== unavailableId).slice(0, 10).map((row) => row.fullName)
  const choices = names.length ? ` Available repositories include: ${names.join(", ")}.` : " No other repositories are listed."
  return failure("repository_not_available", `That repository isn't available for Cloud coding.${choices} An admin chooses repositories on GitHub.`)
}

const taskClosed = () => failure("task_closed", "This Cloud coding task is not open in this conversation for that repository.")

async function startTask(ctx: CapabilityRegistryContext, scope: Scope, caller: CloudCodingTaskOrigin, args: z.infer<typeof startArgs>, capture: AuditChangeCapture | null): Promise<ExecuteCapabilityToolResult> {
  const origin = caller.surface === "web" ? { ...caller, conversationId: args.originSessionId ?? null } : caller
  const existing = args.taskId === undefined ? null : await findTask(scope, args.taskId)
  if (args.taskId !== undefined && (!existing || existing.surface !== origin.surface || existing.conversationId !== origin.conversationId)) return taskClosed()
  const execution = personalAgentExecution(ctx.principal.scopes)
  const agentContext = execution
    ? await personalAgentExecutionContext(
      execution,
      scope.organizationId,
      scope.memberId,
      execution.kind === "chat" ? scope.userId : undefined,
    )
    : null

  if (execution && !agentContext) return taskClosed()
  const agentId = agentContext?.agentId ?? null
  if (existing && existing.agentId !== agentId) return taskClosed()

  const repository = await findCloudCodingRepository({ organizationId: scope.organizationId, fullName: args.repository })
  if (!repository) return repositoryUnavailable(scope.organizationId)
  if (existing && (existing.githubRepositoryId !== repository.githubRepositoryId || (args.baseBranch && args.baseBranch !== existing.baseBranch))) return taskClosed()
  const live = await readInstalledRepository({ organizationId: scope.organizationId, githubRepositoryId: repository.githubRepositoryId })
  if (!live || live.archived) return repositoryUnavailable(scope.organizationId, repository.githubRepositoryId)

  const prepared = existing ? { task: existing, setupCode: await renewCloudCodingSetupCode({ ...scope, taskId: existing.id, origin }) } : await createCloudCodingTask({
    ...scope, origin, agentId, repository: { ...repository, fullName: live.fullName }, baseBranch: args.baseBranch ?? live.defaultBranch,
    title: args.title ?? args.task.trim().replace(/\s+/g, " ").slice(0, 120).trimEnd(),
  })
  const { task, setupCode } = prepared
  if (!setupCode) return taskClosed()
  const key = origin.conversationId ? createHash("sha256").update(origin.conversationId).digest("hex").slice(0, 16) : "shared"
  const root = `${origin.surface === "web" ? `/tmp/openwork-cloud-coding/${key}` : "/workspace/cloud-coding"}/${task.id}`
  const workFolder = `${root}/${live.fullName.split("/").at(-1)}`
  const setup = buildCloudCodingSetup({ apiBaseUrl: ctx.redirectUriBase, root, workFolder, setupCode })
  if (capture) await db.transaction((tx) => appendAuditChanges(tx, capture, [{
    action: "cloud_coding.task.started",
    resources: [
      { type: "cloud_coding_task", id: task.id, relationship: "target" },
      { type: "github_repository", id: live.fullName, relationship: "parent" },
      { type: "git_branch", id: task.baseBranch, relationship: "related" },
    ],
    changes: { before: null, after: { surface: origin.surface, conversationId: origin.conversationId }, changedFields: ["surface", "conversationId"] },
  }]))
  return output({ ok: true, taskId: task.id, repository: live.fullName, baseBranch: task.baseBranch, status: "ready", workFolder, ...setup,
    expiresInMinutes: CLOUD_CODING_TASK_TOKEN_TTL_MS / 60_000 })
}

async function finishTask(scope: Scope, taskId: string, capture: AuditChangeCapture | null): Promise<ExecuteCapabilityToolResult> {
  if (!isDenTypeId("cloudCodingTask", taskId)) return taskNotFound()
  const result = await finishCloudCodingTask({ ...scope, taskId })
  if (!result) return taskNotFound()
  const { finished, task } = result
  if (finished && capture) await db.transaction((tx) => appendAuditChanges(tx, capture, [{
    action: "cloud_coding.task.finished",
    resources: [
      { type: "cloud_coding_task", id: task.id, relationship: "target" },
      { type: "github_repository", id: task.repositoryFullName, relationship: "parent" },
    ],
    changes: { before: null, after: { status: task.status, failureCode: task.failureCode }, changedFields: ["status", "failureCode"] },
  }]))
  const note = finished ? "The task is closed. Nothing was pushed."
    : task.status === "cancelled" || task.status === "failed" ? "The task was already closed. Nothing changed."
    : `The task is ${task.status.replaceAll("_", " ")}, so it was left open. Check it with cloud-coding:status.`
  return output({ ok: true, taskId: task.id, status: task.status, finished, note })
}

async function available(ctx: CapabilityRegistryContext) {
  if (!ctx.cloudCodingCaller || !ctx.member) return false
  if (ctx.agentExecution && !await organizationFeatureEnabled(ctx.organizationId, "personalAgents", { userId: ctx.principal.userId })) {
    return false
  }
  return organizationFeatureEnabled(ctx.organizationId, "cloudCoding", { userId: ctx.principal.userId })
}

function cloudCodingAgentTool(action: Action) {
  return CLOUD_CODING_AGENT_TOOLS.find((tool) => tool.name === `cloud-coding:${action}`) ?? {
    name: `cloud-coding:${action}`,
    title: action === "start" ? "Start a code change" : action === "finish" ? "Finish a code change without pushing" : action === "status" ? "Check code change status" : "List Cloud coding repositories",
    annotations: { readOnlyHint: !writeActions.has(action) },
  }
}

export const cloudCodingSource: CapabilitySource = {
  kind: "cloudCoding",
  parseName: (name) => {
    if (!name.startsWith("cloud-coding:")) return null
    const action = actionSchema.safeParse(name.slice("cloud-coding:".length))
    return action.success ? { kind: "cloudCoding", name, action: action.data } : null
  },
  search: async (ctx, query, limit) => {
    const tokens = tokenize(query)
    if (!(ctx.sourceFilter.api || ctx.sourceFilter.mcp) || tokens.length === 0 || !await available(ctx)) return []
    const visible = await ctx.agentToolFilter(CLOUD_CODING_AGENT_CONNECTION_ID)
    if (!visible) return []
    const scoreStart = scoreText(tokenize(`cloud-coding:start ${definitions.start.aliases}`), tokenize(definitions.start.summary), tokens)
    const readiness = ctx.member && scoreStart === 0 ? await getCloudCodingReadiness({
      organizationId: ctx.organizationId, memberId: ctx.member.orgMembershipId, userId: ctx.principal.userId,
    }) : null
    const repositoryTokens = readiness?.readiness === "ready"
      ? (await listCloudCodingRepositories(ctx.organizationId)).flatMap(({ fullName }) => tokenize(fullName)) : []
    return actionSchema.options.flatMap((action): CapabilityMatch[] => {
      const { args, summary, result, aliases } = definitions[action]
      const name = `cloud-coding:${action}`
      if (!visible(name)) return []
      const score = scoreText(tokenize(`${name} ${aliases}`), tokenize(summary), tokens, repositoryTokens)
        + (query.trim().toLowerCase() === name ? 100 : 0)
      if (score <= 0) return []
      return [{ name, method: "CLOUD", path: name, pathParams: [], queryParams: [], hasBody: action !== "repositories", summary,
        score, argumentsSchema: z.toJSONSchema(args, { io: "input" }), outputSchema: { type: "object", description: result },
        invocation: { argumentsField: "body" }, readOnly: !writeActions.has(action), kind: "cloud_coding" }]
    }).sort((a, b) => b.score - a.score).slice(0, limit)
  },
  enumerate: () => Promise.resolve([]),
  execute: async (ctx, parsed, input) => {
    const caller = ctx.cloudCodingCaller
    if (parsed.kind !== "cloudCoding" || !caller || !ctx.member || !await available(ctx)) return unknownCapabilityResult(input.name)
    const scope = { organizationId: ctx.organizationId, memberId: ctx.member.orgMembershipId, userId: ctx.principal.userId }
    const action: Action = parsed.action
    if (ctx.agentExecution) {
      const refusal = await toolPermissionRefusal({
        scopes: ctx.principal.scopes,
        connection: { id: CLOUD_CODING_AGENT_CONNECTION_ID, name: CLOUD_CODING_AGENT_CONNECTION_NAME, organizationId: ctx.organizationId },
        tool: cloudCodingAgentTool(action),
        actingMemberId: ctx.member.orgMembershipId,
        teamIds: ctx.member.teamIds,
      })
      if (refusal) return output(refusal, true)
    } else if (writeActions.has(action) && ctx.limitedAgentRun) return failure("policy_blocked", LIMITED_AGENT_RUN_MESSAGE)
    const writeLabel = writeActionLabels[action]
    if (writeLabel) {
      if (input.requireReadOnly) return failure("policy_blocked", `${writeLabel} isn't a read-only action.`)
      if (!ctx.principal.scopes.has(DEN_MCP_WRITE_SCOPE)) return failure("insufficient_mcp_scope", `${writeLabel} requires write access.`, { requiredScope: DEN_MCP_WRITE_SCOPE })
    }
    markFeaturesUsed({ organizationId: scope.organizationId, memberId: scope.memberId, keys: ["cloudCoding"] })
    const body = input.body ?? {}
    if (action === "finish") {
      const args = finishArgs.safeParse(body)
      if (!args.success) return failure("invalid_capability_arguments", "Include the task ID returned when the code change started.")
      const run = (capture: AuditChangeCapture | null) => finishTask(scope, args.data.taskId, capture)
      const resourceId = isDenTypeId("cloudCodingTask", args.data.taskId) ? args.data.taskId : null
      try {
        return ctx.audit ? await runMcpServiceAction("cloud_coding.task.finish", ctx.audit, resourceId, run, { result: toolResultStatus }) : await run(null)
      } catch (error) {
        if (error instanceof AuditUnavailableError) return auditUnavailableToolResult()
        throw error
      }
    }
    if (action === "status") {
      const args = statusArgs.safeParse(body)
      if (!args.success) return failure("invalid_capability_arguments", "Include the task ID returned when the code change started.")
      const task = await findTask(scope, args.data.taskId)
      return task ? taskStatus(task) : taskNotFound()
    }
    if (action === "repositories" && !repositoriesArgs.safeParse(body).success) return failure("invalid_capability_arguments", "Listing repositories takes no arguments.")
    const args = action === "start" ? startArgs.safeParse(body) : null
    if (args?.success && args.data.noShell) return failure("no_shell", "This chat has no computer to work on, so cloud coding isn't available here.")
    const readiness = await getCloudCodingReadiness(scope)
    if (readiness.readiness === "feature_disabled") return unknownCapabilityResult(input.name)
    if (readiness.readiness !== "ready") return readinessError(readiness.readiness)
    if (action === "repositories") {
      const repositories = (await listCloudCodingRepositories(scope.organizationId)).map(({ fullName, defaultBranch, isPrivate }) => ({ fullName, defaultBranch, private: isPrivate }))
      return output({ repositories })
    }
    if (!args?.success) return failure("invalid_capability_arguments", "Enter the repository name and describe the code change in 1 to 8,000 characters.")
    const run = (capture: AuditChangeCapture | null) => startTask(ctx, scope, caller, args.data, capture)
    try {
      return ctx.audit ? await runMcpServiceAction("cloud_coding.task.start", ctx.audit, null, run, { result: toolResultStatus }) : run(null)
    } catch (error) {
      if (error instanceof AuditUnavailableError) return auditUnavailableToolResult()
      throw error
    }
  },
}
