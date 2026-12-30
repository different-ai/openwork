const failures = {
  needs_reauthorization: "user_account",
  policy_block: "openwork",
  provider_error: "provider",
  catalog_error: "provider",
  timeout: "provider",
  tool_error: "provider",
  invalid_request: "user_action",
  internal_error: "openwork",
  unknown: "unknown",
} as const

export type ConnectorFailure = keyof typeof failures

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function record(value: unknown) {
  return isRecord(value) ? value : undefined
}

export function connectorFailureCode(code: unknown): ConnectorFailure | null {
  switch (code) {
    case "needs_connection": case "connection_not_connected": case "reauth_required": case "needs_reauthorization":
    case "invalid_grant": case "invalid_refresh_token": case "MCP_PROVIDER_AUTH_REQUIRED":
      return "needs_reauthorization"
    case "policy_blocked": case "forbidden": case "insufficient_mcp_scope": case "needs_approval": case "tool_blocked": case "MCP_POLICY_BLOCKED":
      return "policy_block"
    case "MCP_REQUEST_TIMEOUT": case "MCP_LIFECYCLE_DEADLINE": case "ETIMEDOUT": case "TimeoutError": case "timeout":
      return "timeout"
    case "connection_failed": case "provider_error": case "mcp_connection_unavailable": return "provider_error"
    case "invalid_tool_input": case "invalid_capability_arguments": case "unknown_capability": case "MCP_INVALID_PARAMS":
      return "invalid_request"
    case "internal_server_error": return "internal_error"
    default: return null
  }
}

export function connectorExceptionFailure(error: unknown): ConnectorFailure {
  const value = record(error)
  const diagnostic = record(value?.diagnostic)
  const reason = connectorFailureCode(diagnostic?.code) ?? connectorFailureCode(value?.name) ?? connectorFailureCode(value?.code)
  if (reason) return reason
  if (diagnostic?.phase === "MCP_TOOL_DISCOVERY") return "catalog_error"
  return diagnostic ? "provider_error" : "unknown"
}

const resultFailures = new WeakMap<object, ConnectorFailure>()
export function markConnectorFailure<T extends object>(result: T, reason: ConnectorFailure): T {
  resultFailures.set(result, reason)
  return result
}

export function connectorResultFailure(result: unknown): ConnectorFailure | null {
  const value = record(result)
  if (!value) return null
  const marked = resultFailures.get(value)
  if (marked) return marked
  const status = record(value.connectionStatus)
  const error = record(value.error)
  const reason = connectorFailureCode(status?.state) ?? connectorFailureCode(status?.errorCode)
    ?? connectorFailureCode(value.diagnosticCode) ?? connectorFailureCode(error?.code ?? value.error)
  if (reason) return reason
  if (value.isError === true || value.ok === false || value.success === false || (typeof value.error === "string" && value.error.length > 0) || (error && ("code" in error || "message" in error))) return "tool_error"
  return null
}

export function connectorToolResultFailure(result: unknown): ConnectorFailure | null {
  const value = record(result)
  const outer = connectorResultFailure(value)
  return outer && outer !== "tool_error" ? outer : connectorResultFailure(value?.structuredContent) ?? outer
}

export function connectorFields(reason: ConnectorFailure | null) {
  return { final_outcome: reason === null ? "ok" : "error", reason: reason ?? "none", responsible: reason === null ? "unknown" : failures[reason] }
}
