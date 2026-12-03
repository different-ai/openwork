import { NATIVE_OAUTH_PROVIDERS } from "../capability-sources/provider-registry.js"
import { personalAgentExecution } from "../mcp/workbot-turn-limits.js"
import { toolPermissionRefusal, type ToolPermissionRefusal } from "../tool-permissions/dispatch.js"
import { SKILLS_CONNECTION_ID, SKILLS_CONNECTION_NAME } from "./agent-member.js"
import { CLOUD_CODING_AGENT_CONNECTION_ID, COMPUTER_CONNECTION_ID, OPENWORK_CONNECTION_ID, OPENWORK_CONNECTION_NAME } from "./connector-access.js"
import {
  openWorkConnectionTools,
  operationTool,
  personalAgentOperationAlwaysRefused,
  widensAgentAccess,
  type OpenWorkOperation,
} from "./openwork-operation-policy.js"
import { personalAgentExecutionContext, personalAgentPolicyRefusal } from "./permissions-dispatch.js"

export { OPENWORK_CONNECTION_ID, OPENWORK_CONNECTION_NAME, SKILLS_CONNECTION_ID, SKILLS_CONNECTION_NAME }
export { REMOTE_SESSION_AGENT_TOOLS, personalAgentRemoteSessionToolForExecution, remoteSessionAgentTool } from "./remote-session-policy.js"
export { openWorkConnectionTools, operationTool, personalAgentOperationAlwaysRefused }

export function isBuiltInAgentConnection(connectionId: string): boolean {
  return connectionId === OPENWORK_CONNECTION_ID
    || connectionId === COMPUTER_CONNECTION_ID
    || connectionId === CLOUD_CODING_AGENT_CONNECTION_ID
    || connectionId === SKILLS_CONNECTION_ID
    || Object.hasOwn(NATIVE_OAUTH_PROVIDERS, connectionId)
}

const NATIVE_CAPABILITY_PATH_PREFIXES = Object.keys(NATIVE_OAUTH_PROVIDERS)
  .map((providerKey) => `/v1/capabilities/${providerKey}/`)

export function shouldCheckOpenWorkOperationPolicy(input: {
  operation: Pick<OpenWorkOperation, "path">
  connection?: { id: string }
}): boolean {
  const connectionId = input.connection?.id ?? OPENWORK_CONNECTION_ID
  if (connectionId === OPENWORK_CONNECTION_ID) return true
  return !NATIVE_CAPABILITY_PATH_PREFIXES.some((prefix) => input.operation.path.startsWith(prefix))
}

export async function personalAgentOperationRefusal(input: {
  scopes: ReadonlySet<string>
  organizationId: string
  userId: string
  operation: OpenWorkOperation
  toolInput: { path?: Record<string, unknown>; body?: unknown }
  connection?: { id: string; name: string }
}): Promise<ToolPermissionRefusal | null> {
  const execution = personalAgentExecution(input.scopes)
  if (!execution) return null
  const context = await personalAgentExecutionContext(execution, input.organizationId, undefined, execution.kind === "chat" ? input.userId : undefined)
  if (!context) return personalAgentPolicyRefusal("This run is no longer active or no longer has access to this agent.")
  if (context.paused) return personalAgentPolicyRefusal("An admin paused this agent.")
  if (shouldCheckOpenWorkOperationPolicy(input)) {
    const widening = widensAgentAccess(input.operation, input.toolInput, context.agentId)
    if (widening) return personalAgentPolicyRefusal(widening)
  }
  return toolPermissionRefusal({
    scopes: input.scopes,
    connection: { ...(input.connection ?? { id: OPENWORK_CONNECTION_ID, name: OPENWORK_CONNECTION_NAME }), organizationId: input.organizationId },
    tool: operationTool(input.operation),
    actingMemberId: context.memberId,
  })
}
