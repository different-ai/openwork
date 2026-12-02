export type OpenWorkOperation = { name: string; method: string; path: string; operation: { summary?: string } }

const ORGANIZATION_AGENT_PATHS = ["/v1/org/personal-agent-policy", "/v1/org/personal-agents"]
const AUTOMATION_PATHS = ["/v1/automations", "/v1/cloud-automations", "/v1/shared-automations"]
const AGENTS_PATH = "/v1/personal-agents"
const AGENT_PATH = "/v1/personal-agents/{id}"
const AGENT_SHARES_PATH = "/v1/personal-agents/{id}/shares"
const AGENT_DUPLICATE_PATH = "/v1/personal-agents/{id}/duplicate"
const AGENT_STANDING_CHAT_PATH = "/v1/personal-agents/{id}/standing-chat"
const OWNER_ONLY_FIELDS = ["toolPolicy", "monthlyBudgetMicros"]

function underPath(path: string, prefixes: readonly string[]): boolean {
  return prefixes.some((prefix) => path === prefix || path.startsWith(`${prefix}/`))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export function operationTool(operation: OpenWorkOperation) {
  const method = operation.method.toUpperCase()
  return {
    name: operation.name,
    title: (operation.operation.summary ?? operation.name).slice(0, 240),
    annotations: { readOnlyHint: method === "GET" || method === "HEAD", destructiveHint: method === "DELETE" },
  }
}

export function personalAgentOperationAlwaysRefused(operation: OpenWorkOperation): string | null {
  if (underPath(operation.path, [AGENT_STANDING_CHAT_PATH])) return "An agent cannot read or send messages in a private agent chat."
  const method = operation.method.toUpperCase()
  if (method === "GET" || method === "HEAD") return null
  if (underPath(operation.path, ["/v1/inference-providers"])) return "An agent cannot change your organization's AI Gateway providers or model access."
  if (underPath(operation.path, ORGANIZATION_AGENT_PATHS)) return "An agent cannot change what your organization allows agents to do."
  if (underPath(operation.path, AUTOMATION_PATHS)) return "An agent cannot change Automations, because they run without this agent's limits. It can add a routine to itself instead."
  if (!underPath(operation.path, [AGENTS_PATH])) return null
  if (!underPath(operation.path, [AGENT_PATH]) || underPath(operation.path, [AGENT_DUPLICATE_PATH])) return "An agent cannot make another agent."
  if (underPath(operation.path, [AGENT_SHARES_PATH])) return "An agent cannot change who it is shared with."
  return null
}

export function openWorkConnectionTools(operations: readonly OpenWorkOperation[]) {
  return operations.filter((operation) => !personalAgentOperationAlwaysRefused(operation)).map(operationTool)
}

export function widensAgentAccess(operation: OpenWorkOperation, input: { path?: Record<string, unknown>; body?: unknown }, agentId: string): string | null {
  const alwaysRefused = personalAgentOperationAlwaysRefused(operation)
  if (alwaysRefused) return alwaysRefused
  const method = operation.method.toUpperCase()
  if (method === "GET" || method === "HEAD") return null
  if (!underPath(operation.path, [AGENTS_PATH])) return null
  if (String(input.path?.id ?? "") !== agentId) return "An agent can only change itself, not another agent."
  const body = input.body
  if (isRecord(body) && OWNER_ONLY_FIELDS.some((field) => Object.hasOwn(body, field))) {
    return "An agent cannot change what it is allowed to use or spend. It can ask its owner with a change request."
  }
  return null
}
