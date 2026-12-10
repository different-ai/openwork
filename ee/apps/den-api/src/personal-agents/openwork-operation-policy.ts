export type OpenWorkOperation = { name: string; method: string; path: string; operation: { summary?: string } }

const AUTOMATION_REFUSAL = "An agent cannot change Automations, because they run without this agent's limits. It can add a routine to itself instead."
const ORGANIZATION_AGENT_REFUSAL = "An agent cannot change what your organization allows agents to do."

type MutationPolicy = "allow" | "self" | { refusal: string }

const PERSONAL_AGENT_MUTATION_POLICY = new Map<string, MutationPolicy>([
  ["artifact-views", "allow"],
  ["automation-runs", "allow"],
  ["automations", { refusal: AUTOMATION_REFUSAL }],
  ["capabilities/google-workspace", "allow"],
  ["capabilities/microsoft-365", "allow"],
  ["cloud-automations", { refusal: AUTOMATION_REFUSAL }],
  ["cloud-coding", "allow"],
  ["config-objects", "allow"],
  ["connector-accounts", "allow"],
  ["connector-instances", "allow"],
  ["connector-mappings", "allow"],
  ["connector-sync-events", "allow"],
  ["connector-targets", "allow"],
  ["connectors", "allow"],
  ["desktop-policies", "allow"],
  ["inference-providers", { refusal: "An agent cannot change your organization's AI Gateway providers or model access." }],
  ["invitations", "allow"],
  ["llm-providers", { refusal: "An agent cannot change your organization's LLM providers or model access." }],
  ["managed-deployments", "allow"],
  ["marketplaces", "allow"],
  ["mcp-connections", "allow"],
  ["me/agent", "allow"],
  ["me/profile", "allow"],
  ["me/send-download-link", "allow"],
  ["members", "allow"],
  ["notifications", "allow"],
  ["org", "allow"],
  ["org/automation-settings", "allow"],
  ["org/brand-assets", "allow"],
  ["org/default-model", "allow"],
  ["org/feature-usage", "allow"],
  ["org/personal-agent-policy", { refusal: ORGANIZATION_AGENT_REFUSAL }],
  ["org/personal-agents", { refusal: ORGANIZATION_AGENT_REFUSAL }],
  ["org/prompts", "allow"],
  ["org/secrets", "allow"],
  ["org/web-origins", "allow"],
  ["org/workbot-settings", "allow"],
  ["orgs", "allow"],
  ["personal-agents", "self"],
  ["plugins", "allow"],
  ["shared-automations", { refusal: AUTOMATION_REFUSAL }],
  ["teams", "allow"],
  ["workers", "allow"],
  ["workflows", "allow"],
])

export function personalAgentMutationPolicy(path: string): MutationPolicy | undefined {
  const [, version, family, resource] = path.split("/")
  if (version !== "v1" || !family) return undefined
  const domain = resource && (family === "org" || family === "me" || family === "capabilities") ? `${family}/${resource}` : family
  return PERSONAL_AGENT_MUTATION_POLICY.get(domain)
}
const SECRET_USE_PATHS = new Set(["/v1/org/my-secrets", "/v1/org/secrets/{secretId}/http-request"])

export function decidedBySecretGrant(operation: Pick<OpenWorkOperation, "path">): boolean {
  return SECRET_USE_PATHS.has(operation.path)
}

const AGENTS_PATH = "/v1/personal-agents"
const AGENT_PATH = "/v1/personal-agents/{id}"
const AGENT_SHARES_PATH = "/v1/personal-agents/{id}/shares"
const AGENT_RECORD_PERMISSIONS_PATH = "/v1/personal-agents/{id}/record-permissions"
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
  const policy = personalAgentMutationPolicy(operation.path)
  if (!policy) return "This operation is not classified for personal agents."
  if (typeof policy === "object") return policy.refusal
  if (policy === "allow") return null
  if (!underPath(operation.path, [AGENT_PATH]) || underPath(operation.path, [AGENT_DUPLICATE_PATH])) return "An agent cannot make another agent."
  if (underPath(operation.path, [AGENT_SHARES_PATH])) return "An agent cannot change who it is shared with."
  if (underPath(operation.path, [AGENT_RECORD_PERMISSIONS_PATH])) return "An agent cannot change its own permissions. It can ask its owner with a change request."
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
