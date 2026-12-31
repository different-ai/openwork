import { isNativeCapabilityPath, NATIVE_OAUTH_PROVIDERS } from "../capability-sources/provider-registry.js"
import { personalAgentExecution } from "../mcp/workbot-turn-limits.js"
import { toolPermissionRefusal, type ToolPermissionRefusal } from "../tool-permissions/dispatch.js"
import { SKILLS_CONNECTION_ID, SKILLS_CONNECTION_NAME } from "./agent-member.js"
import { CLOUD_CODING_AGENT_CONNECTION_ID, COMPUTER_CONNECTION_ID, OPENWORK_CONNECTION_ID, OPENWORK_CONNECTION_NAME } from "./connector-access.js"
import {
  decidedBySecretGrant,
  openWorkConnectionTools,
  operationTool,
  personalAgentOperationAlwaysRefused,
  widensAgentAccess,
  type OpenWorkOperation,
} from "./openwork-operation-policy.js"
import { personalAgentExecutionContext, personalAgentPolicyRefusal } from "./permissions-dispatch.js"
import { recordPermissionDecision } from "./record-permissions.js"

export { OPENWORK_CONNECTION_ID, OPENWORK_CONNECTION_NAME, SKILLS_CONNECTION_ID, SKILLS_CONNECTION_NAME }
export { REMOTE_SESSION_AGENT_TOOLS, personalAgentRemoteSessionToolForExecution, remoteSessionAgentTool } from "./remote-session-policy.js"
export { decidedBySecretGrant, openWorkConnectionTools, operationTool, personalAgentOperationAlwaysRefused }

export function isBuiltInAgentConnection(connectionId: string): boolean {
  return connectionId === OPENWORK_CONNECTION_ID
    || connectionId === COMPUTER_CONNECTION_ID
    || connectionId === CLOUD_CODING_AGENT_CONNECTION_ID
    || connectionId === SKILLS_CONNECTION_ID
    || Object.hasOwn(NATIVE_OAUTH_PROVIDERS, connectionId)
}

export function shouldCheckOpenWorkOperationPolicy(input: {
  operation: Pick<OpenWorkOperation, "path">
  connection?: { id: string }
}): boolean {
  const connectionId = input.connection?.id ?? OPENWORK_CONNECTION_ID
  if (connectionId === OPENWORK_CONNECTION_ID) return true
  return !isNativeCapabilityPath(input.operation.path)
}

type PersonalAgentOperationInput = {
  scopes: ReadonlySet<string>
  organizationId: string
  userId: string
  operation: OpenWorkOperation
  toolInput: { path?: Record<string, unknown>; body?: unknown }
  connection?: { id: string; name: string }
}

export async function personalAgentOperationGate(input: PersonalAgentOperationInput): Promise<{ refusal: ToolPermissionRefusal | null; agentId: string | null; conversationId?: string }> {
  const execution = personalAgentExecution(input.scopes)
  if (!execution) return { refusal: null, agentId: null }
  const context = await personalAgentExecutionContext(execution, input.organizationId, undefined, execution.kind === "chat" ? input.userId : undefined)
  if (!context) return { refusal: personalAgentPolicyRefusal("This run is no longer active or no longer has access to this agent."), agentId: null }
  if (context.paused) return { refusal: personalAgentPolicyRefusal("An admin paused this agent."), agentId: null }
  if (shouldCheckOpenWorkOperationPolicy(input)) {
    const widening = widensAgentAccess(input.operation, input.toolInput, context.agentId)
    if (widening) return { refusal: personalAgentPolicyRefusal(widening), agentId: null }
  }
  if (!input.connection && decidedBySecretGrant(input.operation)) return { refusal: null, agentId: context.agentId }
  const refusal = await toolPermissionRefusal({
    scopes: input.scopes,
    connection: { ...(input.connection ?? { id: OPENWORK_CONNECTION_ID, name: OPENWORK_CONNECTION_NAME }), organizationId: input.organizationId },
    tool: operationTool(input.operation),
    actingMemberId: context.memberId,
    recordPermission: shouldCheckOpenWorkOperationPolicy(input) && (!input.connection || input.connection.id === OPENWORK_CONNECTION_ID)
      ? (toolAlreadyAllows) => recordPermissionDecision({
        toolAlreadyAllows,
        operation: input.operation,
        toolInput: input.toolInput,
        organizationId: input.organizationId,
        agentId: context.agentId,
        actingMemberId: context.memberId,
      })
      : undefined,
  })
  return {
    refusal, agentId: refusal ? null : context.agentId,
    ...(!refusal && "conversationId" in context && typeof context.conversationId === "string" ? { conversationId: context.conversationId } : {}),
  }
}

export async function personalAgentOperationRefusal(input: PersonalAgentOperationInput): Promise<ToolPermissionRefusal | null> {
  return (await personalAgentOperationGate(input)).refusal
}
