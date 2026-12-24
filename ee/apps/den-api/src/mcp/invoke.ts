import { connectorResultFailure, markConnectorFailure } from "../observability/connector-outcome.js"
import { personalAgentOperationGate } from "../personal-agents/builtin-connection.js"
import { createInternalCapabilityConnectorHeader, createInternalMcpPrincipalHeader, INTERNAL_CAPABILITY_CONNECTOR_HEADER } from "../session.js"
import { mcpPrincipalCredentialId, type McpPrincipal } from "./auth.js"
import type { InternalApp, McpToolOperation } from "./catalog.js"
import { requiredScopeForMethod } from "./policy.js"
import { buildRestToolContent } from "./tool-content.js"

type ToolInput = {
  path?: Record<string, unknown>
  query?: Record<string, unknown>
  body?: unknown
}

function encodeQueryValue(value: unknown) {
  if (value === null || value === undefined) {
    return null
  }
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return String(value)
  }
  return JSON.stringify(value)
}

export function normalizeToolBody(body: unknown): unknown {
  if (typeof body !== "string") {
    return body
  }
  const trimmed = body.trim()
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) {
    return body
  }
  try {
    return JSON.parse(trimmed)
  } catch {
    return body
  }
}

export function normalizeToolRecord(value: unknown): Record<string, unknown> | undefined {
  const parsed = typeof value === "string" ? normalizeToolBody(value) : value
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return undefined
  }
  const record: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(parsed)) {
    record[key] = entry
  }
  return record
}

function buildPath(template: string, values: Record<string, unknown>) {
  return template.replace(/\{([^}]+)\}/g, (_match, key: string) => {
    const value = values[key]
    if (value === null || value === undefined) {
      throw new Error(`Missing path parameter: ${key}`)
    }
    const segment = String(value)
    if (!segment || segment === "." || segment === ".." || segment.includes("/") || segment.includes("\\")) {
      throw new Error(`Invalid path parameter: ${key}`)
    }
    return encodeURIComponent(segment)
  })
}

function buildInternalRequest(input: {
  operation: McpToolOperation
  toolInput: ToolInput
  principal: McpPrincipal
  nativeConnectionId?: string
  runAgentId?: string | null
  conversationId?: string
}) {
  const path = buildPath(input.operation.path, input.toolInput.path ?? {})
  const origin = "http://den-api.local"
  const url = new URL(path, origin)
  if (url.origin !== origin || url.pathname !== path) {
    throw new Error("Invalid internal operation path")
  }

  for (const [key, value] of Object.entries(input.toolInput.query ?? {})) {
    const encoded = encodeQueryValue(value)
    if (encoded !== null) {
      url.searchParams.set(key, encoded)
    }
  }

  const headers = new Headers({
    accept: "application/json",
    "x-den-internal-mcp-principal": createInternalMcpPrincipalHeader({
      userId: input.principal.userId,
      organizationId: input.principal.organizationId,
      credentialId: input.conversationId && path === "/v1/drive/access"
        ? `agent_conversation:${input.conversationId}`
        : mcpPrincipalCredentialId(input.principal),
      agentId: input.runAgentId,
    }),
  })
  if (input.nativeConnectionId) {
    headers.set(INTERNAL_CAPABILITY_CONNECTOR_HEADER, createInternalCapabilityConnectorHeader({
      userId: input.principal.userId,
      organizationId: input.principal.organizationId,
      connectorId: input.nativeConnectionId,
    }))
  }

  let body: BodyInit | undefined
  if (input.operation.method !== "GET" && input.operation.method !== "HEAD" && input.toolInput.body !== undefined) {
    headers.set("content-type", "application/json")
    body = JSON.stringify(normalizeToolBody(input.toolInput.body))
  }

  return new Request(url, {
    method: input.operation.method,
    headers,
    body,
  })
}

export type McpOperationResult = {
  isError: boolean
  content: Awaited<ReturnType<typeof buildRestToolContent>>
  payload?: unknown
}

export async function invokeMcpOperation(input: {
  app: InternalApp
  env: unknown
  operation: McpToolOperation
  principal: McpPrincipal
  nativeConnectionId?: string
  nativeConnectionName?: string
  toolInput: ToolInput
  includePayload?: boolean
}): Promise<McpOperationResult> {
  const { refusal, agentId: runAgentId, conversationId } = await personalAgentOperationGate({
    scopes: input.principal.scopes,
    organizationId: input.principal.organizationId,
    userId: input.principal.userId,
    operation: input.operation,
    toolInput: { path: input.toolInput.path, body: normalizeToolBody(input.toolInput.body) },
    ...(input.nativeConnectionId ? { connection: { id: input.nativeConnectionId, name: input.nativeConnectionName ?? input.nativeConnectionId } } : {}),
  })
  if (refusal) return markConnectorFailure({ isError: true, content: [{ type: "text", text: JSON.stringify(refusal) }], payload: refusal }, "policy_block")
  const requiredScope = requiredScopeForMethod(input.operation.method)
  if (!input.principal.scopes.has(requiredScope)) {
    return markConnectorFailure({
      isError: true,
      content: [{ type: "text" as const, text: JSON.stringify({ error: "insufficient_mcp_scope", requiredScope }) }],
    }, "policy_block")
  }

  let request: Request
  try {
    request = buildInternalRequest({ ...input, runAgentId, conversationId })
  } catch (error) {
    return {
      isError: true,
      content: [{ type: "text" as const, text: JSON.stringify({ error: "invalid_tool_input", message: error instanceof Error ? error.message : String(error) }) }],
    }
  }

  const response = await input.app.fetch(request, input.env)
  const contentType = response.headers.get("content-type") ?? ""
  const payload = contentType.includes("application/json") ? await response.json() : await response.text()

  const result = {
    isError: response.status >= 400,
    content: await buildRestToolContent(payload),
    ...(input.includePayload ? { payload } : {}),
  }
  if (!input.nativeConnectionId) return result
  const failure = connectorResultFailure(payload)
    ?? (response.status === 401 ? "needs_reauthorization" : response.status === 504 ? "timeout" : response.status >= 502 ? "provider_error" : null)
  return failure ? markConnectorFailure(result, failure) : result
}
