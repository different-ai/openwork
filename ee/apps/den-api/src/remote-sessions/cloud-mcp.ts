import { z } from "zod"
import type { listUsableExternalMcpConnections } from "../capability-sources/external-mcp-connections.js"
import { agentReadableConnection, agentReadScopes, agentReadTool } from "../mcp/agent-read-sources.js"
import type { executeExternalCapability, resolveMcpMemberIdentity, searchExternalCapabilities } from "../mcp/external-capabilities.js"
import { DEN_MCP_READ_SCOPE } from "../mcp/scopes.js"
import type { CloudActor } from "./cloud-actor.js"

const maxInputBytes = 32 * 1024
const maxResultChars = 24_000
const capabilityName = z.string().regex(/^mcp:[\w-]{1,128}:[\w.-]{1,128}$/)
const schemaDigest = z.string().regex(/^sha256:[a-f0-9]{64}$/)
const callInput = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("search"), query: z.string().trim().min(1).max(256) }),
  z.strictObject({
    action: z.literal("call"),
    name: capabilityName,
    schemaDigest,
    arguments: z.record(z.string(), z.unknown()),
  }),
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

export function createCloudChatMcp(deps: {
  resolveMember: typeof resolveMcpMemberIdentity
  listConnections: (input: Parameters<typeof listUsableExternalMcpConnections>[0]) => Promise<Array<Pick<
    Awaited<ReturnType<typeof listUsableExternalMcpConnections>>[number], "id" | "kind" | "credentialMode" | "url"
  >>>
  search: typeof searchExternalCapabilities
  execute: typeof executeExternalCapability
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

    const connections = (await deps.listConnections({ organizationId, orgMembershipId: actor.memberId, teamIds: member.teamIds }))
      .filter((connection) => {
        const url = URL.parse(connection.url)
        return connection.kind === "external_mcp" && connection.credentialMode === "per_member" &&
          url?.protocol === "https:" && !url.port && !url.username && !url.password && agentReadableConnection(url.href)
      })
    const allowed = new Map(connections.map((connection) => [String(connection.id), connection]))
    const redirectUriBase = deps.redirectUriBase(request)
    if (input.action === "search") {
      if (!connections.length) return reply({ matches: [] })
      const scopes = new Set([DEN_MCP_READ_SCOPE, ...agentReadScopes({ kinds: [], connectionIds: connections.map(({ id }) => id) })])
      request.signal.throwIfAborted()
      const matches = await deps.search({ organizationId, member, scopes, query: input.query, redirectUriBase, limit: 10 })
      return reply({ matches: matches.flatMap((match) => {
        const target = deps.parseName(match.name)
        const connection = target && allowed.get(target.connectionId)
        if (!target || !connection || !agentReadTool(connection.url, { name: target.toolName }) ||
            !capabilityName.safeParse(match.name).success || !schemaDigest.safeParse(match.schemaDigest).success ||
            match.readOnly !== true || match.kind === "mcp_app" || !match.argumentsSchema || !match.schemaDigest ||
            JSON.stringify(match.argumentsSchema).length > 8_000) return []
        return [{ name: match.name, summary: match.summary.slice(0, 500), argumentsSchema: match.argumentsSchema, schemaDigest: match.schemaDigest }]
      }) })
    }

    const target = deps.parseName(input.name)
    const connection = target && allowed.get(target.connectionId)
    if (!target || !connection || !agentReadTool(connection.url, { name: target.toolName })) {
      return reply({ error: "connector_access_denied" }, 403)
    }
    const scopes = new Set([DEN_MCP_READ_SCOPE, ...agentReadScopes({ kinds: [], connectionIds: [connection.id] })])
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
  const [external, { listUsableExternalMcpConnections }, { resolvePublicOrigin }, { env }, { withPrimaryReads }] = await Promise.all([
    import("../mcp/external-capabilities.js"),
    import("../capability-sources/external-mcp-connections.js"),
    import("../capability-sources/generic-oauth.js"),
    import("../env.js"),
    import("../read-routing.js"),
  ])
  const handler = createCloudChatMcp({
    resolveMember: external.resolveMcpMemberIdentity,
    parseName: external.parseExternalCapabilityName,
    listConnections: listUsableExternalMcpConnections,
    search: external.searchExternalCapabilities,
    execute: external.executeExternalCapability,
    redirectUriBase: (request) => resolvePublicOrigin(request, env.apiPublicUrl),
  })
  return withPrimaryReads(() => handler(actor, request))
}
