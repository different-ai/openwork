const BLOCKED_TAGS = new Set(["Admin", "Authentication", "System", "Webhooks"])
const SAFE_INCLUDED_TAGS = new Set([
  "Users",
  "Organizations",
  "Invitations",
  "API Keys",
  "Members",
  "Permissions",
  "Teams",
  "Templates",
  "LLM Providers",
  "Workers",
  "Worker Activity",
  "Config Objects",
  "Plugins",
  "Marketplaces",
  "Connectors",
  "Desktop Policies",
  "GitHub",
  "Capability Sources",
  "Automations",
  "Codemode Runs",
  "Workflows",
])

const BLOCKED_OPERATION_IDS = new Set([
  "postApiKeys",
  "postV1ApiKeys",
  "deleteApiKeysByApiKeyId",
  "deleteV1ApiKeysByApiKeyId",
  "deleteOrg",
  "deleteV1Org",
  "deleteV1OrgsByOrgId",
  "postOauthProvidersByProviderIdDisconnect",
  "postV1OauthProvidersByProviderIdDisconnect",
  "mintAutomationRunnerToken",
])

export type OpenApiOperation = {
  operationId?: string
  summary?: string
  description?: string
  tags?: string[]
  parameters?: unknown[]
  requestBody?: unknown
  security?: unknown
  [key: string]: unknown
}

export function isMcpOperationAllowed(input: {
  method: string
  path: string
  operation: OpenApiOperation
}) {
  const explicit = input.operation["x-mcp"]
  if (explicit === false || explicit === "false") {
    return false
  }

  const operationId = input.operation.operationId
  if (!operationId || BLOCKED_OPERATION_IDS.has(operationId)) {
    return false
  }

  if (input.path.startsWith("/api/auth") || input.path.includes("/webhooks") || input.path.includes("/admin")) {
    return false
  }

  const tags = input.operation.tags ?? []
  if (tags.some((tag) => BLOCKED_TAGS.has(tag))) {
    return false
  }

  if (explicit === true || explicit === "true") {
    return true
  }

  return tags.some((tag) => SAFE_INCLUDED_TAGS.has(tag))
}

export function requiredScopeForMethod(method: string) {
  return method.toUpperCase() === "GET" ? "mcp:read" : "mcp:write"
}

const OPENAPI_HTTP_METHODS = new Set(["get", "post", "put", "patch", "delete", "head", "options", "trace"])

export function findDeadMcpSearchAliases(paths: Record<string, Record<string, OpenApiOperation>>): string[] {
  const dead: string[] = []
  for (const [path, item] of Object.entries(paths)) {
    for (const [method, operation] of Object.entries(item)) {
      if (!OPENAPI_HTTP_METHODS.has(method.toLowerCase())) continue
      if (typeof operation !== "object" || operation === null) continue
      if (operation["x-mcp-search-aliases"] === undefined) continue
      if (!isMcpOperationAllowed({ method, path, operation })) {
        dead.push(`${method.toUpperCase()} ${path}`)
      }
    }
  }
  return dead.sort()
}
