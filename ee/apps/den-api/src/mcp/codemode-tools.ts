import { personalAgentConnectorAccess } from "../personal-agents/connector-access.js"
import { Tool, toolError } from "@openwork/codemode"
import type { CapabilityUsageSource } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { Effect } from "effect"
import { z } from "zod"
import type { ExternalMcpConnectionRow } from "../capability-sources/external-mcp-connections.js"
import type { NativeProviderConnectionEntry } from "../capability-sources/native-provider-connections.js"
import { listExternalMcpTools } from "../capability-sources/enterprise-mcp-client-adapter.js"
import { createExternalMcpLifecycleDeadline, EXTERNAL_MCP_TOOL_LIFECYCLE_TIMEOUT_MS } from "../capability-sources/external-mcp-lifecycle.js"
import { isToolDisabled } from "../capability-sources/external-mcp-tool-policy.js"
import { isNativeCapabilityPath } from "../capability-sources/provider-registry.js"
import { personalAgentCredentialMember } from "../personal-agents/shared-logins.js"
import type { ToolPermissionPolicy } from "../tool-permissions/dispatch.js"
import type { McpPrincipal } from "./auth.js"
import type { InternalApp, McpToolOperation } from "./catalog.js"
import {
  codemodeScriptPath,
  resolveCodemodeConnectionNamespaceContext,
  type CodemodeConnectionNamespaceContext,
} from "./codemode-namespaces.js"
import {
  buildExternalCapabilityName,
  executeExternalCapability,
  externalMcpToolWithheld,
  EXTERNAL_MCP_SEARCH_CONCURRENCY,
  parseExternalCapabilityName,
  providerMarksReadOnly,
  type McpMemberIdentity,
} from "./external-capabilities.js"
import { invokeMcpOperation, normalizeToolBody, normalizeToolRecord } from "./invoke.js"
import {
  buildNativeCapabilityName,
  executeNativeCapability,
  nativeOperations,
} from "./native-capabilities.js"

export {
  buildCodemodeConnectionNamespaceMaps,
  buildExternalNamespaceMap,
  codemodeScriptPath,
  isCodemodeEligibleConnection,
  sanitizeNamespaceSegment,
} from "./codemode-namespaces.js"

export type CodemodeToolTree = Record<string, Record<string, Tool.Definition>>

export type CodemodeManifestEntry = {
  scriptPath: string
  capabilityName: string
  readOnly?: boolean
  authority?: "den" | "external"
}

export type BuiltCodemodeTools = {
  tools: CodemodeToolTree
  manifest: CodemodeManifestEntry[]
}

export type RequiredCapability = Pick<CodemodeManifestEntry, "capabilityName">

export type BuildCodemodeTools = (required?: readonly RequiredCapability[]) => Promise<BuiltCodemodeTools>

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export function stripUndefinedEntries(value: unknown): unknown {
  if (Array.isArray(value)) {
    return Array.from(value, (entry) => entry === undefined ? null : stripUndefinedEntries(entry))
  }
  if (!isRecord(value)) return value
  const prototype = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) return value
  const stripped: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value)) {
    if (entry !== undefined) stripped[key] = stripUndefinedEntries(entry)
  }
  return stripped
}

function isCodemodeJsonSchema(value: unknown): value is Tool.JsonSchema {
  return isRecord(value)
}

export function denInputJsonSchema(operation: McpToolOperation): Tool.JsonSchema {
  const serialized = JSON.stringify(z.toJSONSchema(operation.inputSchema), (key, value: unknown) => key === "~standard" ? undefined : value)
  const schema: unknown = JSON.parse(serialized)
  return isCodemodeJsonSchema(schema) ? schema : {}
}

export function restrictCodemodeToolTree(input: {
  built: BuiltCodemodeTools
  requiredCapabilities: readonly CodemodeManifestEntry[]
}): { tools: CodemodeToolTree; missing: CodemodeManifestEntry[] } {
  const manifest = new Set(input.built.manifest.map((entry) => `${entry.scriptPath}\n${entry.capabilityName}`))
  const available = new Map<string, { namespace: string; name: string; definition: Tool.Definition }>()
  for (const [namespace, tools] of Object.entries(input.built.tools)) {
    for (const [name, definition] of Object.entries(tools)) {
      available.set(codemodeScriptPath(namespace, name), { namespace, name, definition })
    }
  }

  const namespaceTools = new Map<string, Map<string, Tool.Definition>>()
  const missing: CodemodeManifestEntry[] = []
  for (const required of input.requiredCapabilities) {
    const resolved = available.get(required.scriptPath)
    if (!resolved || !manifest.has(`${required.scriptPath}\n${required.capabilityName}`)) {
      missing.push(required)
      continue
    }
    const tools = namespaceTools.get(resolved.namespace) ?? new Map<string, Tool.Definition>()
    tools.set(resolved.name, resolved.definition)
    namespaceTools.set(resolved.namespace, tools)
  }
  return {
    tools: Object.fromEntries([...namespaceTools].map(([namespace, tools]) => [namespace, Object.fromEntries(tools)])),
    missing,
  }
}

function textParts(value: unknown): string[] {
  if (!isRecord(value) || !Array.isArray(value.content)) return []
  return value.content.flatMap((part) => isRecord(part) && part.type === "text" && typeof part.text === "string" ? [part.text] : [])
}

function toolResultValue(value: unknown): unknown {
  if (isRecord(value) && "payload" in value) return value.payload
  if (isRecord(value) && value.structuredContent !== undefined) return value.structuredContent
  const text = textParts(value)
  if (text.length === 0) return null
  if (text.length > 1) return text.join("\n")
  try {
    return JSON.parse(text[0] ?? "")
  } catch {
    return text[0] ?? ""
  }
}

function toolResultError(value: unknown): string {
  const text = textParts(value).join("\n").trim()
  return text || "Capability execution failed."
}

export function isCredentialBoundNativeOperation(operation: Pick<McpToolOperation, "path">): boolean {
  return isNativeCapabilityPath(operation.path)
}

export function buildDenCatalogToolTree(input: {
  app: InternalApp
  env: unknown
  catalog: readonly McpToolOperation[]
  principal: McpPrincipal
}): BuiltCodemodeTools {
  const operations = input.catalog.filter((operation) => !isCredentialBoundNativeOperation(operation))
  const definitions = operations.map((operation) => [operation.name, Tool.make({
    description: operation.operation.summary ?? operation.operation.description ?? operation.name,
    input: denInputJsonSchema(operation),
    output: operation.outputSchema,
    run: (toolInput) => Effect.promise(() => invokeMcpOperation({
      app: input.app,
      env: input.env,
      operation,
      principal: input.principal,
      includePayload: true,
      toolInput: {
        path: normalizeToolRecord(isRecord(toolInput) ? toolInput.path : undefined),
        query: normalizeToolRecord(isRecord(toolInput) ? toolInput.query : undefined),
        body: normalizeToolBody(isRecord(toolInput) ? toolInput.body : undefined),
      },
    })).pipe(Effect.flatMap((result) => result.isError
      ? Effect.fail(toolError(toolResultError(result)))
      : Effect.succeed(toolResultValue(result)))),
  })] satisfies [string, Tool.Definition])
  return {
    tools: { den: Object.fromEntries(definitions) },
    manifest: operations.map((operation) => ({
      scriptPath: codemodeScriptPath("den", operation.name),
      capabilityName: operation.name,
      readOnly: operation.method === "GET",
      authority: "den" as const,
    })),
  }
}

type NativeManifestConnection = Pick<NativeProviderConnectionEntry, "id" | "nativeProviderKey">

export function buildNativeProviderManifest(input: {
  connections: readonly NativeManifestConnection[]
  catalog: readonly McpToolOperation[]
  namespaces: ReadonlyMap<string, string>
}): CodemodeManifestEntry[] {
  return input.connections.flatMap((connection) => {
    const namespace = input.namespaces.get(connection.id)
    if (!namespace) return []
    return nativeOperations(input.catalog, connection.nativeProviderKey).map((operation) => ({
      scriptPath: codemodeScriptPath(namespace, operation.name),
      capabilityName: buildNativeCapabilityName(connection.id, operation.name),
      readOnly: operation.method === "GET",
      authority: "den" as const,
    }))
  })
}

export async function buildNativeProviderToolTree(input: {
  app: InternalApp
  env: unknown
  catalog: readonly McpToolOperation[]
  principal: McpPrincipal
  organizationId: string
  member: McpMemberIdentity | null
  namespaceContext?: CodemodeConnectionNamespaceContext
  usageSource: CapabilityUsageSource
}): Promise<BuiltCodemodeTools> {
  if (!input.member) return { tools: {}, manifest: [] }
  const memberIdentity = input.member
  const namespaceContext = input.namespaceContext ?? await resolveCodemodeConnectionNamespaceContext({
    organizationId: input.organizationId,
    member: memberIdentity,
  })
  const organizationId = normalizeDenTypeId("organization", input.organizationId)
  const catalog = input.catalog
  const namespaceEntries = namespaceContext.codemodeNativeProviderEntries.flatMap((connection) => {
    const namespace = namespaceContext.namespaces.native.get(connection.id)
    if (!namespace) return []
    const definitions = nativeOperations(catalog, connection.nativeProviderKey).map((operation) => [operation.name, Tool.make({
      description: operation.operation.summary ?? operation.operation.description ?? operation.name,
      input: denInputJsonSchema(operation),
      output: operation.outputSchema,
      run: (toolInput) => Effect.promise(() => executeNativeCapability({
        app: input.app,
        env: input.env,
        name: buildNativeCapabilityName(connection.id, operation.name),
        organizationId,
        member: memberIdentity,
        catalog: input.catalog,
        principal: input.principal,
        includePayload: true,
        path: normalizeToolRecord(isRecord(toolInput) ? toolInput.path : undefined),
        query: normalizeToolRecord(isRecord(toolInput) ? toolInput.query : undefined),
        body: normalizeToolBody(isRecord(toolInput) ? toolInput.body : undefined),
        usageSource: input.usageSource,
      })).pipe(Effect.flatMap((result) => !result || result.isError
        ? Effect.fail(toolError(toolResultError(result)))
        : Effect.succeed(toolResultValue(result)))),
    })] satisfies [string, Tool.Definition])
    return [[namespace, Object.fromEntries(definitions)] satisfies [string, Record<string, Tool.Definition>]]
  })

  return {
    tools: Object.fromEntries(namespaceEntries),
    manifest: buildNativeProviderManifest({
      connections: namespaceContext.codemodeNativeProviderEntries,
      catalog,
      namespaces: namespaceContext.namespaces.native,
    }),
  }
}

export async function mapConcurrent<T, R>(items: readonly T[], limit: number, visit: (item: T) => Promise<R>): Promise<Array<R | undefined>> {
  const results: Array<R | undefined> = Array.from({ length: items.length })
  let nextIndex = 0
  const worker = async () => {
    while (nextIndex < items.length) {
      const index = nextIndex
      nextIndex += 1
      const item = items[index]
      if (item === undefined) return
      results[index] = await visit(item)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()))
  return results
}

function externalRedirectUri(redirectUriBase: string, connectionId: string): string {
  return `${redirectUriBase}/v1/mcp-connections/${encodeURIComponent(connectionId)}/connect/callback`
}

type ListedExternalConnection = {
  connection: ExternalMcpConnectionRow
  tools: Awaited<ReturnType<typeof listExternalMcpTools>>
}

function isListedExternalConnection(value: ListedExternalConnection | undefined): value is ListedExternalConnection {
  return value !== undefined
}

export function connectionsRequiredBy<Connection extends { id: string }>(connections: Connection[], required: readonly RequiredCapability[] | undefined): Connection[] {
  if (!required) return connections
  const ids = new Set(required.flatMap(({ capabilityName }) => parseExternalCapabilityName(capabilityName)?.connectionId ?? []))
  return connections.filter((connection) => ids.has(connection.id))
}

export async function buildExternalMcpToolTree(input: {
  externalToolPolicy?: ToolPermissionPolicy
  organizationId: string
  member: McpMemberIdentity | null
  scopes: ReadonlySet<string>
  browserApprovalUserId?: string
  redirectUriBase: string
  namespaceContext?: CodemodeConnectionNamespaceContext
  required?: readonly RequiredCapability[]
  usageSource: CapabilityUsageSource
}): Promise<BuiltCodemodeTools> {
  if (!input.member) return { tools: {}, manifest: [] }
  const memberIdentity = input.member
  const namespaceContext = input.namespaceContext ?? await resolveCodemodeConnectionNamespaceContext({
    organizationId: input.organizationId,
    member: memberIdentity,
  })
  const access = await personalAgentConnectorAccess({ scopes: input.scopes, organizationId: input.organizationId, memberId: memberIdentity.orgMembershipId })
  const once = new Map<string, Set<string>>()
  const candidates = connectionsRequiredBy(namespaceContext.codemodeExternalMcpConnections, input.required)
  const connections = (await Promise.all(candidates.map(async (connection) => {
    const state = access?.state(connection.id)
    if (state === "blocked") return null
    if (state === "off" && access) {
      const tools = await access.tools(connection.id)
      if (!tools.size) return null
      once.set(connection.id, tools)
    }
    return connection
  }))).filter((connection) => connection !== null)
  const toolAvailable = (connection: ExternalMcpConnectionRow, tool: { name: string }) => (
    !isToolDisabled(connection.toolPolicy, tool.name)
    && !externalMcpToolWithheld(memberIdentity, connection.id, tool.name)
    && !access?.toolBlocked(connection.id, tool.name)
    && (once.get(connection.id)?.has(tool.name) ?? true)
  )
  const deadline = createExternalMcpLifecycleDeadline(EXTERNAL_MCP_TOOL_LIFECYCLE_TIMEOUT_MS)
  const listed = (await mapConcurrent(connections, EXTERNAL_MCP_SEARCH_CONCURRENCY, async (connection) => {
    try {
      const member = connection.credentialMode === "per_member"
        ? { orgMembershipId: await personalAgentCredentialMember({ scopes: input.scopes, connection, actingMemberId: memberIdentity.orgMembershipId }) }
        : undefined
      const tools = await listExternalMcpTools(
        connection,
        externalRedirectUri(input.redirectUriBase, connection.id),
        member,
        undefined,
        deadline,
      )
      return { connection, tools }
    } catch {
      return undefined
    }
  })).filter(isListedExternalConnection)
  const namespaces = namespaceContext.namespaces.externalMcp
  const namespaceEntries = listed.flatMap(({ connection, tools }) => {
    const namespace = namespaces.get(connection.id)
    if (!namespace) return []
    const enabledTools = tools.filter((tool) => toolAvailable(connection, tool))
    const definitions = enabledTools.map((tool) => [tool.name, Tool.make({
      description: tool.description ?? tool.title ?? tool.name,
      input: tool.inputSchema,
      run: (args) => Effect.promise(() => executeExternalCapability({
        externalToolPolicy: input.externalToolPolicy,
        organizationId: input.organizationId,
        member: memberIdentity,
        scopes: input.scopes,
        browserApprovalUserId: input.browserApprovalUserId,
        connectionId: connection.id,
        toolName: tool.name,
        args: stripUndefinedEntries(args),
        redirectUriBase: input.redirectUriBase,
        usageSource: input.usageSource,
      })).pipe(Effect.flatMap((result) => result.ok
        ? Effect.succeed(toolResultValue(result.result))
        : Effect.fail(toolError(result.error === "needs_approval" ? `needs_approval: ${result.message}` : result.message)))),
    })] satisfies [string, Tool.Definition])
    return [[namespace, Object.fromEntries(definitions)] satisfies [string, Record<string, Tool.Definition>]]
  })
  return {
    tools: Object.fromEntries(namespaceEntries),
    manifest: listed.flatMap(({ connection, tools }) => {
      const namespace = namespaces.get(connection.id)
      if (!namespace) return []
      return tools
        .filter((tool) => toolAvailable(connection, tool))
        .map((tool) => ({
          scriptPath: codemodeScriptPath(namespace, tool.name),
          capabilityName: buildExternalCapabilityName(connection.id, tool.name),
          readOnly: providerMarksReadOnly(tool.annotations),
          authority: "external" as const,
        }))
    }),
  }
}
