import { personalAgentConnectorState } from "../personal-agents/connector-access.js"
import { and, eq, isNull } from "@openwork-ee/den-db/drizzle"
import { AutomationRunTable, AutomationTable } from "@openwork-ee/den-db/schema"
import { isDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { createExtensionPolicy, type ExtensionPolicy } from "@openwork/types/extension-points"
import { db } from "../db.js"
import { env } from "../env.js"
import { organizationFeatureEnabled } from "../features.js"
import { listTeamsForMember } from "../member-teams.js"
import { AGENT_TOOL_WITHHELD_MESSAGE, automationRunId, personalAgentExecution, type PersonalAgentExecution } from "../mcp/workbot-turn-limits.js"
import { personalAgentPeople, personOrUnknown } from "../personal-agents/access.js"
import { personalAgentRequestEventDetail, recordPersonalAgentEvent } from "../personal-agents/events.js"
import { PERSONAL_AGENT_UNAPPROVABLE_WRITE, personalAgentExecutionContext, personalAgentPolicyRefusal } from "../personal-agents/permissions-dispatch.js"
import { personalAgentToolIsReadOnly, personalAgentToolTitle } from "../personal-agents/permissions-policy.js"
import type { RecordPermissionDecision } from "../personal-agents/record-permissions.js"
import { agentApprovalContext, claimAgentConnectorToolApproval, claimOrRequestToolApproval, type AgentConnectorApprovalKey, type ToolApprovalKey } from "./approvals.js"
import { evaluateToolPermission, loadApplicableToolPermissionRules } from "./evaluate.js"
import { operatorToolPolicies } from "./extensions.js"

export type ToolPermissionFacts = {
  organizationId: string
  connectionId: string
  toolName: string
  agentId: string | null
  readOnly: boolean
  destructive: boolean
}

export function createToolPermissionPolicy(policies: readonly ExtensionPolicy<ToolPermissionFacts>[], options?: { timeoutMs?: number }) {
  return createExtensionPolicy<ToolPermissionFacts>({ id: "tool.permission", kind: "policy", version: 1 }, policies, options)
}

export type ToolPermissionPolicy = ReturnType<typeof createToolPermissionPolicy>
const operatorPolicy = operatorToolPolicies.length ? createToolPermissionPolicy(operatorToolPolicies) : undefined
export const hasOperatorToolPolicy = Boolean(operatorPolicy)

export type ToolPermissionDispatchInput = {
  scopes: ReadonlySet<string>
  connection: { id: string; name: string; organizationId: string }
  tool: { name: string; title?: string; annotations?: { title?: string; readOnlyHint?: boolean; destructiveHint?: boolean } }
  parentToolName?: string
  actingMemberId?: string
  teamIds?: readonly string[]
  browserApprovalUserId?: string
  recordPermission?: (toolAlreadyAllows: boolean) => Promise<RecordPermissionDecision>
  policy?: ToolPermissionPolicy
  signal?: AbortSignal
}

export type ToolPermissionRefusal =
  | { error: "forbidden"; message: string }
  | { error: "policy_blocked"; message: string; retryable: false; sameArgumentsRetryable: false }
  | { error: "needs_approval"; message: string; retryable: false; sameArgumentsRetryable: false; approvalUrl?: string }

async function extensionDecision({ connection, tool, signal, policy, parentToolName }: ToolPermissionDispatchInput, agentId: string | null) {
  const facts = {
    organizationId: connection.organizationId,
    connectionId: connection.id,
    toolName: tool.name,
    agentId,
    readOnly: personalAgentToolIsReadOnly(tool.annotations),
    destructive: tool.annotations?.destructiveHint === true,
  }
  let ask = false
  for (const rules of [operatorPolicy, policy]) {
    if (!rules) continue
    for (const toolName of parentToolName ? [parentToolName, tool.name] : [tool.name]) {
      const decision = await rules.decide({ ...facts, toolName }, signal)
      if (decision === "ask") ask = true
      else if (decision !== "pass") return "deny"
    }
  }
  return ask ? "ask" : "pass"
}

function extensionRefusal() {
  return personalAgentPolicyRefusal("This tool is blocked by server policy.")
}

async function ordinaryToolPermissionRefusal(input: ToolPermissionDispatchInput): Promise<ToolPermissionRefusal | null> {
  const { connection, tool, scopes } = input
  if (env.features.deployment !== "cloud") {
    if ((!operatorPolicy && !input.policy) || await extensionDecision(input, null) === "pass") return null
    return extensionRefusal()
  }
  const organizationId = normalizeDenTypeId("organization", connection.organizationId)
  const memberId = input.actingMemberId && normalizeDenTypeId("member", input.actingMemberId)
  const teamIds = memberId ? (await listTeamsForMember({ organizationId, memberId })).map(({ id }) => id) : undefined
  const rules = await loadApplicableToolPermissionRules({ mode: "ordinary", organizationId, memberId: memberId || undefined, teamIds, connectionId: connection.id, toolName: tool.name })
  const access = evaluateToolPermission(rules.map(({ rule }) => rule), { kind: "ordinary" })
  const title = personalAgentToolTitle(tool)
  if (access === "block") return personalAgentPolicyRefusal(`${title} is blocked by your organization's tool permissions.`)
  const extension = operatorPolicy || input.policy ? await extensionDecision(input, null) : "pass"
  if (extension === "deny") return extensionRefusal()
  if (access === "allow" && extension === "pass") return null
  if (!memberId) return { error: "forbidden", message: "This tool needs an active organization member to approve it." }
  if (tool.name.length > 128 || tool.name === "*") return personalAgentPolicyRefusal("This tool cannot be approved.")
  const runId = automationRunId(scopes)
  let context: ToolApprovalKey["context"] = { kind: "chat", id: null, label: null, runId: null }
  if (runId !== undefined) {
    const [automation] = isDenTypeId("automationRun", runId) ? await db.$primary.select({ id: AutomationTable.id, name: AutomationTable.name })
      .from(AutomationRunTable).innerJoin(AutomationTable, eq(AutomationTable.id, AutomationRunTable.automation_id))
      .where(and(eq(AutomationRunTable.id, normalizeDenTypeId("automationRun", runId)), eq(AutomationTable.organization_id, organizationId),
        isNull(AutomationTable.agent_id), eq(AutomationRunTable.status, "running"), eq(AutomationTable.owner_member_id, memberId))).limit(1) : []
    if (!automation) return { error: "forbidden", message: "This Automation run is no longer active." }
    context = { kind: "automation", id: automation.id, label: automation.name, runId }
  }
  const approval = await claimOrRequestToolApproval({ organizationId, memberId, context, connectionId: connection.id,
    connectionName: connection.name, toolName: tool.name, toolTitle: title })
  if (approval.status === "claimed") return null
  if (approval.status === "member_missing") return { error: "forbidden", message: "This tool needs an active organization member to approve it." }
  if (context.kind === "chat" && input.browserApprovalUserId) {
    const next = "This tool did not run and will not resume automatically. Do not retry unless the person approves and explicitly asks you to try again."
    const url = new URL("/tool-approvals", env.webUrl)
    url.searchParams.set("org", organizationId)
    url.searchParams.set("id", approval.id)
    const approvalUrl = url.href
    return {
      error: "needs_approval",
      message: `${title} needs your yes first. Review the request in OpenWork:\n${approvalUrl}\nShare the review link and wait. ${next}`,
      approvalUrl, retryable: false, sameArgumentsRetryable: false,
    }
  }
  return {
    error: "needs_approval",
    message: context.kind === "automation"
      ? `${title} needs a yes from a person first. I asked in OpenWork, on this Automation. Do not try it again in this run: finish what you can and say what is waiting.`
      : `${title} needs your yes first. I asked in OpenWork. Do not try it again yet: say in one short sentence what you asked to use; OpenWork continues automatically once approved.`,
    retryable: false, sameArgumentsRetryable: false,
  }
}

async function agentToolPermissionRefusal(input: ToolPermissionDispatchInput, execution: PersonalAgentExecution): Promise<ToolPermissionRefusal | null> {
  const { connection, tool } = input
  const organizationId = normalizeDenTypeId("organization", connection.organizationId)
  const context = input.actingMemberId && await personalAgentExecutionContext(execution, organizationId, input.actingMemberId)
  if (!context) return { error: "forbidden", message: "This run is no longer active or no longer has access to this agent." }
  if (context.paused) return personalAgentPolicyRefusal("An admin paused this agent.")
  const memberId = context.memberId
  const teamAndMember = env.features.deployment === "cloud"
  const teamIds = teamAndMember ? input.teamIds ?? (await listTeamsForMember({ organizationId, memberId })).map(({ id }) => id) : undefined
  const rules = await loadApplicableToolPermissionRules({ mode: "agent", organizationId, agentId: context.agentId,
    memberId: teamAndMember ? memberId : undefined, teamIds, connectionId: connection.id, toolName: tool.name })
  const wildcard = rules.find(({ kind, toolName }) => kind === "agent" && toolName === "*")?.rule
  const state = personalAgentConnectorState(context, { connections: wildcard ? { [connection.id]: wildcard } : {} }, connection.id)
  const explicitRules = rules.filter(({ kind, toolName }) => kind !== "agent" || toolName !== "*").map(({ rule }) => rule)
  if (input.parentToolName) {
    if (!rules.some((row) => row.kind === "agent" && row.toolName === tool.name && row.rule !== "block")) {
      return personalAgentPolicyRefusal("The agent no longer has permission to post to this channel.")
    }
    const parent = await loadApplicableToolPermissionRules({ mode: "agent", organizationId, agentId: context.agentId,
      memberId: teamAndMember ? memberId : undefined, teamIds, connectionId: connection.id, toolName: input.parentToolName })
    const parentRules = parent.filter((row) => row.kind !== "agent" || row.toolName !== "*")
    if (state === "off" && !parentRules.some((row) => row.kind === "agent" && row.toolName === input.parentToolName)) {
      return personalAgentPolicyRefusal("Enable Slack messaging on the agent’s OpenWork connection first.")
    }
    explicitRules.push(evaluateToolPermission(parentRules.map(({ rule }) => rule), { kind: "agent", readOnly: false }))
  }
  const access = evaluateToolPermission(explicitRules, {
    kind: "agent", readOnly: personalAgentToolIsReadOnly(tool.annotations),
  })
  if (state === "blocked" || access === "block") return personalAgentPolicyRefusal(`${tool.name} ${AGENT_TOOL_WITHHELD_MESSAGE}`)
  const extension = operatorPolicy || input.policy ? await extensionDecision(input, context.agentId) : "pass"
  if (extension === "deny") return extensionRefusal()
  const key: AgentConnectorApprovalKey = { organizationId, memberId, context: agentApprovalContext(context, execution),
    connectionId: connection.id, toolName: tool.name }
  const chosen = wildcard === "ask" && rules.some(({ kind, toolName, rule }) => kind === "agent" && toolName !== "*" && rule !== "block")
  if (state === "off" && !chosen) {
    if (await organizationFeatureEnabled(organizationId, "personalAgents", { userId: context.userId ?? undefined })
      && await claimAgentConnectorToolApproval(key)) return null
    return personalAgentPolicyRefusal(`${connection.name} is off for this agent. Ask for access to use it.`)
  }
  if (!explicitRules.includes("ask")) {
    const decision = await input.recordPermission?.(access === "allow")
    if (decision?.kind === "refuse") return personalAgentPolicyRefusal(decision.message)
    if (extension === "pass" && (decision?.kind === "allow" || (access === "allow" && decision?.kind !== "ask"))) return null
  }
  if (tool.name.length > 128 || tool.name === "*") return personalAgentPolicyRefusal(PERSONAL_AGENT_UNAPPROVABLE_WRITE)
  const title = personalAgentToolTitle(tool)
  const approval = await claimOrRequestToolApproval({ ...key, connectionName: connection.name, toolTitle: title })
  if (approval.status === "claimed") return null
  if (approval.status === "member_missing") return { error: "forbidden", message: "This run is no longer active or no longer has access to this agent." }
  if (approval.status === "created") {
    const people = await personalAgentPeople(organizationId, [memberId])
    await recordPersonalAgentEvent({ organizationId, agentId: context.agentId, actorMemberId: memberId, action: "request.asked",
      detail: personalAgentRequestEventDetail({ requester: personOrUnknown(people, memberId).name, kind: "tool", tool: title, connection: connection.name.slice(0, 160) }),
    })
  }
  return {
    error: "needs_approval",
    message: `${title} needs a yes from a person first. I asked in this agent's chat. Do not try it again in this run: finish what you can and say what is waiting.`,
    retryable: false, sameArgumentsRetryable: false,
  }
}

export function toolPermissionRefusal(input: ToolPermissionDispatchInput): Promise<ToolPermissionRefusal | null> {
  const execution = personalAgentExecution(input.scopes)
  return execution ? agentToolPermissionRefusal(input, execution) : ordinaryToolPermissionRefusal(input)
}
