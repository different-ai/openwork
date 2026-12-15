import { z } from "zod"
import type { listUsableExternalMcpConnections } from "../capability-sources/external-mcp-connections.js"
import { agentReadScopes } from "../mcp/agent-read-sources.js"
import type { executeExternalCapability, resolveMcpMemberIdentity, searchExternalCapabilities } from "../mcp/external-capabilities.js"
import { DEN_MCP_READ_SCOPE } from "../mcp/scopes.js"
import type { CloudActor } from "./cloud-actor.js"
import { callCloudNativeRead, searchCloudNativeReads } from "./cloud-native.js"

const maxInputBytes = 32 * 1024
const maxResultChars = 24_000
const externalName = z.string().regex(/^mcp:[\w-]{1,128}:[\w.-]{1,128}$/)
const nativeName = z.string().regex(/^native:[\w-]{1,128}:[\w.-]{1,128}$/)
const schemaDigest = z.string().regex(/^sha256:[a-f0-9]{64}$/)
const callFields = { schemaDigest, arguments: z.record(z.string(), z.unknown()) }
const callInput = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("search"), query: z.string().trim().min(1).max(256) }),
  z.strictObject({ action: z.literal("call"), name: z.union([externalName, nativeName]), ...callFields }),
  z.strictObject({ action: z.literal("invoke"), name: externalName, ...callFields }),
])

function reply(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { "cache-control": "no-store" } })
}

async function readInput(request: Request): Promise<unknown> {
  const reader = request.body?.getReader()
  if (!reader) return null
  const decoder = new TextDecoder("utf-8", { fatal: true })
  let size = 0
  let text = ""
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) return JSON.parse(text + decoder.decode())
      size += value.byteLength
      if (size > maxInputBytes) {
        await reader.cancel()
        return null
      }
      text += decoder.decode(value, { stream: true })
    }
  } catch {
    return null
  } finally {
    reader.releaseLock()
  }
}

type CloudConnection = Pick<Awaited<ReturnType<typeof listUsableExternalMcpConnections>>[number], "id" | "kind" | "url">
type DiscoveryPolicyInput = {
  organizationId: string
  member: NonNullable<Awaited<ReturnType<typeof resolveMcpMemberIdentity>>>
  connectionId: string
  toolName: string
}

export function createCloudChatMcp<Connection extends CloudConnection>(deps: {
  resolveMember: typeof resolveMcpMemberIdentity
  listConnections: (input: Parameters<typeof listUsableExternalMcpConnections>[0]) => Promise<Connection[]>
  search: (input: Parameters<typeof searchExternalCapabilities>[0], connections: Connection[]) => ReturnType<typeof searchExternalCapabilities>
  mayDiscover: (input: DiscoveryPolicyInput) => Promise<boolean>
  execute: typeof executeExternalCapability
  native?: { search: typeof searchCloudNativeReads; call: typeof callCloudNativeRead }
  redirectUriBase: (request: Request) => string
  parseName: (name: string) => { connectionId: string; toolName: string } | null
}) {
  return async function cloudChatMcp(actor: CloudActor, request: Request): Promise<Response> {
    const parsed = callInput.safeParse(await readInput(request))
    if (!parsed.success) return reply({ error: "invalid_connector_request" }, 400)
    const input = parsed.data
    const organizationId = actor.organizationId
    const member = await deps.resolveMember(actor)
    if (!member || member.orgMembershipId !== actor.memberId || member.userId !== actor.userId) {
      return reply({ error: "connector_access_denied" }, 403)
    }

    if (input.action === "invoke") {
      return reply({ error: "insufficient_mcp_scope", message: "This Cloud chat cannot run connector writes." }, 403)
    }
    if (input.action === "call" && nativeName.safeParse(input.name).success) {
      return deps.native ? deps.native.call(actor, input, request.signal) : reply({ error: "connector_access_denied" }, 403)
    }

    const connections = (await deps.listConnections({ organizationId, orgMembershipId: member.orgMembershipId,
      teamIds: member.teamIds, withheldConnectionIds: member.withheldConnectionIds }))
      .filter((connection) => {
        const url = URL.parse(connection.url)
        return connection.kind === "external_mcp" && url?.protocol === "https:" && !url.port && !url.username && !url.password
      })
    const allowed = new Map(connections.map((connection) => [String(connection.id), connection]))
    const redirectUriBase = deps.redirectUriBase(request)
    if (input.action === "search") {
      request.signal.throwIfAborted()
      const [matches, native] = await Promise.all([
        connections.length ? deps.search({ organizationId, member, scopes: new Set([DEN_MCP_READ_SCOPE]),
          query: input.query, redirectUriBase, limit: 20 }, connections) : [],
        deps.native?.search(actor, input.query, request.signal) ?? [],
      ])
      const visible = await Promise.all(matches.map(async (match) => {
        const target = deps.parseName(match.name)
        if (!target || !allowed.has(target.connectionId) || !externalName.safeParse(match.name).success ||
            !schemaDigest.safeParse(match.schemaDigest).success || match.readOnly !== true ||
            match.annotations?.destructiveHint === true || match.kind || !match.argumentsSchema || !match.schemaDigest ||
            JSON.stringify(match.argumentsSchema).length > 8_000 ||
            !await deps.mayDiscover({ organizationId, member, ...target })) return null
        return { name: match.name, summary: match.summary.slice(0, 500), argumentsSchema: match.argumentsSchema,
          schemaDigest: match.schemaDigest, readOnly: true }
      }))
      const external = visible.filter((match) => match !== null)
      const combined = []
      for (let i = 0; i < Math.max(external.length, native.length) && combined.length < 10; i++) {
        if (external[i]) combined.push(external[i])
        if (native[i]) combined.push(native[i])
      }
      return reply({ matches: combined.slice(0, 10) })
    }

    const target = deps.parseName(input.name)
    const connection = target && allowed.get(target.connectionId)
    if (!target || !connection) return reply({ error: "connector_access_denied" }, 403)
    const scopes = new Set([DEN_MCP_READ_SCOPE, ...agentReadScopes({ kinds: [], connectionIds: [connection.id],
      tools: [{ connectionId: connection.id, names: [target.toolName] }] })])
    request.signal.throwIfAborted()
    const result = await deps.execute({
      ...target, organizationId, member, scopes, redirectUriBase,
      args: input.arguments, schemaDigest: input.schemaDigest,
      requireReadOnly: true, refuseDestructive: true, requireSchemaMatch: true,
      browserApprovalUserId: actor.userId, usageSource: "agent",
    })
    if (!result.ok) {
      if (result.error === "needs_approval") {
        return reply({ error: result.error, message: result.message, approvalUrl: result.approvalUrl }, 403)
      }
      return reply({ error: result.error }, 403)
    }
    if (result.result.isError) return reply({ error: "connector_tool_failed" }, 502)
    const text = result.result.content.flatMap((part) => part.type === "text" ? [part.text] : []).join("\n")
    return reply({ text: text.slice(0, maxResultChars), truncated: text.length > maxResultChars })
  }
}

export async function cloudChatMcp(actor: CloudActor, request: Request): Promise<Response> {
  const [external, { listUsableExternalMcpConnections }, { resolvePublicOrigin }, { env }, { withPrimaryReads }, permissions] = await Promise.all([
    import("../mcp/external-capabilities.js"),
    import("../capability-sources/external-mcp-connections.js"),
    import("../capability-sources/generic-oauth.js"),
    import("../env.js"),
    import("../read-routing.js"),
    import("../tool-permissions/evaluate.js"),
  ])
  const handler = createCloudChatMcp({
    resolveMember: external.resolveMcpMemberIdentity,
    parseName: external.parseExternalCapabilityName,
    listConnections: listUsableExternalMcpConnections,
    search: (input, connections) => external.searchExternalCapabilities({ ...input, namespaceContext: {
      nativeProviderEntries: [],
      externalMcpConnections: connections,
      codemodeNativeProviderEntries: [],
      codemodeExternalMcpConnections: [],
      namespaces: { native: new Map(), externalMcp: new Map() },
    } }),
    mayDiscover: async ({ organizationId, member, connectionId, toolName }) => {
      const rules = await permissions.loadApplicableToolPermissionRules({ mode: "ordinary", organizationId,
        memberId: member.orgMembershipId, teamIds: member.teamIds, connectionId, toolName })
      return permissions.evaluateToolPermission(rules.map(({ rule }) => rule), { kind: "ordinary" }) !== "block"
    },
    execute: external.executeExternalCapability,
    native: { search: searchCloudNativeReads, call: callCloudNativeRead },
    redirectUriBase: (request) => resolvePublicOrigin(request, env.apiPublicUrl),
  })
  return withPrimaryReads(() => handler(actor, request))
}
