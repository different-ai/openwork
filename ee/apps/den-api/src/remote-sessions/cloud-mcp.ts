import { cloudChatConnectorMatches } from "@openwork/types/den/remote-sessions"
import { z } from "zod"
import type { listUsableExternalMcpConnections } from "../capability-sources/external-mcp-connections.js"
import { agentReadScopes } from "../mcp/agent-read-sources.js"
import type { ExternalCapabilityMatch, executeExternalCapability, resolveMcpMemberIdentity, searchExternalCapabilities } from "../mcp/external-capabilities.js"
import { DEN_MCP_READ_SCOPE, DEN_MCP_WRITE_SCOPE } from "../mcp/scopes.js"
import { cloudWriteFields, cloudWriteOutcome, notAllowed, type CloudConnectorWrite, type CloudConnectorWriteOutcome } from "./cloud-mcp-write-contract.js"
import type { CloudActor } from "./cloud-actor.js"
import { callCloudNativeRead, searchCloudNativeReads } from "./cloud-native.js"

const maxInputBytes = 32 * 1024
const maxResultChars = 24_000
const externalName = z.string().regex(/^mcp:[\w-]{1,128}:[\w.-]{1,128}$/)
const nativeName = z.string().regex(/^native:[\w-]{1,128}:[\w.-]{1,128}$/)
const schemaDigest = z.string().regex(/^sha256:[a-f0-9]{64}$/)
const callFields = { schemaDigest, arguments: z.record(z.string(), z.unknown()) }
const callInput = z.union([
  z.strictObject({ action: z.literal("search"), query: z.string().trim().min(1).max(256), includeWrites: z.boolean().optional() }),
  z.strictObject({ action: z.literal("call"), name: z.union([externalName, nativeName]), ...callFields }),
  z.strictObject({ action: z.literal("call"), name: externalName, ...callFields, ...cloudWriteFields }),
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
  mayDiscover: (input: DiscoveryPolicyInput & { write?: boolean }) => Promise<boolean>
  execute: typeof executeExternalCapability
  writes?: {
    actorIsCurrent: (actor: CloudActor) => Promise<boolean>
    call: (actor: CloudActor, input: CloudConnectorWrite, dispatch: () => Promise<CloudConnectorWriteOutcome>) => Promise<CloudConnectorWriteOutcome>
    discover: (actor: CloudActor, connection: Connection, match: ExternalCapabilityMatch) => Promise<string | null>
    digest: (actor: CloudActor, name: string, target: Parameters<NonNullable<Parameters<typeof executeExternalCapability>[0]["cloudWrite"]>["matchesTarget"]>[0]) => string | null
  }
  native?: { search: typeof searchCloudNativeReads; call: typeof callCloudNativeRead }
  redirectUriBase: (request: Request) => string
  parseName: (name: string) => { connectionId: string; toolName: string } | null
}) {
  return async function cloudChatMcp(actor: CloudActor, request: Request): Promise<Response> {
    const parsed = callInput.safeParse(await readInput(request))
    if (!parsed.success) return reply({ error: "invalid_connector_request" }, 400)
    const input = parsed.data
    const organizationId = actor.organizationId
    const resolveMember = async () => {
      const member = await deps.resolveMember(actor)
      return member && member.orgMembershipId === actor.memberId && member.userId === actor.userId ? member : null
    }
    const listConnections = async (member: DiscoveryPolicyInput["member"]) =>
      (await deps.listConnections({ organizationId, orgMembershipId: member.orgMembershipId,
        teamIds: member.teamIds, withheldConnectionIds: member.withheldConnectionIds }))
        .filter((connection) => {
          const url = URL.parse(connection.url)
          return connection.kind === "external_mcp" && url?.protocol === "https:" && !url.port && !url.username && !url.password
        })
    const writes = deps.writes
    if (input.action === "call" && "write" in input && input.write) {
      if (!writes) return reply(notAllowed.body, notAllowed.status)
      const outcome = await writes.call(actor, input, async () => {
        const member = await resolveMember()
        const target = deps.parseName(input.name)
        if (!member || !target || !(await listConnections(member)).some(({ id }) => id === target.connectionId)) return notAllowed
        return cloudWriteOutcome(await deps.execute({
          ...target, organizationId, member, scopes: new Set([DEN_MCP_READ_SCOPE, DEN_MCP_WRITE_SCOPE]),
          redirectUriBase: deps.redirectUriBase(request), args: input.arguments, browserApprovalUserId: actor.userId, usageSource: "agent",
          cloudWrite: { signal: request.signal, resolveMember: async () => await writes.actorIsCurrent(actor) ? resolveMember() : null,
            matchesTarget: (current) => writes.digest(actor, input.name, current) === input.schemaDigest },
        }))
      })
      return reply(outcome.body, outcome.status)
    }
    const member = await resolveMember()
    if (!member) return reply({ error: "connector_access_denied" }, 403)

    if (input.action === "invoke") {
      return reply({ error: "insufficient_mcp_scope", message: "This Cloud chat cannot run connector writes." }, 403)
    }
    if (input.action === "call" && nativeName.safeParse(input.name).success) {
      return deps.native ? deps.native.call(actor, input, request.signal) : reply({ error: "connector_access_denied" }, 403)
    }

    const connections = await listConnections(member)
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
        const connection = target && allowed.get(target.connectionId)
        if (!target || !connection || !externalName.safeParse(match.name).success ||
            !schemaDigest.safeParse(match.schemaDigest).success || match.kind || !match.argumentsSchema || !match.schemaDigest) return null
        const discovery = { organizationId, member, ...target }
        const visibleMatch = { name: match.name, summary: match.summary.slice(0, 500), argumentsSchema: match.argumentsSchema }
        if (match.readOnly === true && match.annotations?.destructiveHint !== true) {
          return await deps.mayDiscover(discovery) ? { ...visibleMatch, schemaDigest: match.schemaDigest, readOnly: true } : null
        }
        if (!input.includeWrites || !writes || match.readOnly !== false || (match.annotations?.title?.length ?? 0) > 500 ||
            !await deps.mayDiscover({ ...discovery, write: true })) return null
        const boundDigest = await writes.discover(actor, connection, match)
        return boundDigest ? { ...visibleMatch, schemaDigest: boundDigest, readOnly: false, annotations: match.annotations ?? {} } : null
      }))
      const external = visible.filter((match) => match !== null)
      const combined = []
      for (let i = 0; i < Math.max(external.length, native.length); i++) {
        if (external[i]) combined.push(external[i])
        if (native[i]) combined.push(native[i])
      }
      return reply({ matches: cloudChatConnectorMatches(combined) })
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
  const [external, { listUsableExternalMcpConnections }, { resolvePublicOrigin }, { env }, { withPrimaryReads }, permissions, approvals, writes, { resolveCloudActor }] = await Promise.all([
    import("../mcp/external-capabilities.js"),
    import("../capability-sources/external-mcp-connections.js"),
    import("../capability-sources/generic-oauth.js"),
    import("../env.js"),
    import("../read-routing.js"),
    import("../tool-permissions/evaluate.js"),
    import("../tool-permissions/approvals.js"),
    import("./cloud-mcp-writes.js"),
    import("./cloud-actor.js"),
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
    mayDiscover: async ({ organizationId, member, connectionId, toolName, write }) => {
      const rules = await permissions.loadApplicableToolPermissionRules({ mode: "ordinary", organizationId,
        memberId: member.orgMembershipId, teamIds: member.teamIds, connectionId, toolName })
      const access = permissions.evaluateToolPermission(rules.map(({ rule }) => rule), { kind: "ordinary" })
      if (access === "block") return false
      if (!write || access === "allow") return true
      return approvals.hasUnclaimedToolApproval({ organizationId, memberId: member.orgMembershipId, connectionId, toolName,
        context: { kind: "chat", id: null, label: null, runId: null } })
    },
    execute: external.executeExternalCapability,
    writes: {
      actorIsCurrent: async (actor) => {
        const resolved = await resolveCloudActor(actor.organizationId, actor.userId, false)
        return "actor" in resolved && resolved.actor.memberId === actor.memberId
      },
      call: writes.cloudConnectorWrite, discover: writes.discoverCloudWrite, digest: writes.cloudWriteTargetDigest,
    },
    native: { search: searchCloudNativeReads, call: callCloudNativeRead },
    redirectUriBase: (request) => resolvePublicOrigin(request, env.apiPublicUrl),
  })
  return withPrimaryReads(() => handler(actor, request))
}
