import { createHash } from "node:crypto"
import { z } from "zod"
import type { NativeProviderConnectionEntry } from "../capability-sources/native-provider-connections.js"
import type { McpToolOperation } from "../mcp/catalog.js"
import type { McpMemberIdentity } from "../mcp/external-capabilities.js"
import type { ToolPermissionRefusal } from "../tool-permissions/dispatch.js"
import type { CloudActor } from "./cloud-actor.js"

const provider = "google-workspace"
const namePattern = /^native:[\w-]{1,128}:[\w.-]{1,128}$/
const maxTextChars = 24_000
const dayMs = 24 * 60 * 60 * 1000
const timestamp = z.iso.datetime({ offset: true })
type Operation = "calendar" | "mail"
const operations: readonly Operation[] = ["calendar", "mail"]

const reads = {
  calendar: {
    path: `/v1/capabilities/${provider}/calendar-events`,
    features: ["calendarRead", "calendarWrite"],
    summary: "List Google Calendar events on the member's primary calendar in a range of up to 31 days.",
    arguments: z.strictObject({ timeMin: timestamp, timeMax: timestamp }),
  },
  mail: {
    path: `/v1/capabilities/${provider}/gmail-messages`,
    features: ["gmailRead", "gmailManage"],
    summary: "List recent Gmail arrivals with sender, subject, snippet and labels, not full bodies. The start time must be in the past 7 days.",
    arguments: z.strictObject({ since: timestamp, limit: z.number().int().min(1).max(25) }),
  },
}
type Connection = Pick<NativeProviderConnectionEntry, "id" | "name" | "nativeProviderKey" | "connectedForMe" | "credentialMode" | "authType" | "grantedScopes">
type Target = { actor: CloudActor; member: McpMemberIdentity; connection: Connection; toolName: string; operation: Operation }
type ReadInput = { name: string; schemaDigest: string; arguments: Record<string, unknown> }
type Call = { operation: "calendar"; args: z.infer<typeof reads.calendar.arguments> }
  | { operation: "mail"; args: { since: number; limit: number } }
type ReadResult = { kind: "ok"; data: unknown } | { kind: "needs_connection" | "policy_blocked" | "missing_scope" | "google_api_error" }

function match(target: Target) {
  const { connection, operation, toolName } = target
  const name = `native:${connection.id}:${toolName}`
  const { summary, path } = reads[operation]
  const argumentsSchema = z.toJSONSchema(reads[operation].arguments)
  const schemaDigest = `sha256:${createHash("sha256").update(JSON.stringify([name, path, summary, argumentsSchema])).digest("hex")}`
  return { name, schemaDigest, summary: `[${connection.name}] ${summary}`.slice(0, 500), argumentsSchema, readOnly: true }
}

function parseCall(operation: Operation, input: unknown, now: number): Call | null {
  if (operation === "calendar") {
    const parsed = reads.calendar.arguments.safeParse(input)
    if (!parsed.success) return null
    const span = Date.parse(parsed.data.timeMax) - Date.parse(parsed.data.timeMin)
    return span > 0 && span <= 31 * dayMs ? { operation, args: parsed.data } : null
  }
  const parsed = reads.mail.arguments.safeParse(input)
  if (!parsed.success) return null
  const since = Date.parse(parsed.data.since)
  return since >= now - 7 * dayMs && since < now ? { operation, args: { since, limit: parsed.data.limit } } : null
}

function json(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { "cache-control": "no-store" } })
}

export function createCloudNativeReads(deps: {
  resolveMember: (actor: CloudActor) => Promise<McpMemberIdentity | null>
  listConnections: (input: { organizationId: CloudActor["organizationId"]; orgMembershipId: CloudActor["memberId"]; teamIds: McpMemberIdentity["teamIds"] }) => Promise<Connection[]>
  catalog: () => Promise<readonly Pick<McpToolOperation, "name" | "path" | "method">[]>
  featureGranted: (target: Target) => Promise<boolean>
  discoveryAllowed: (target: Target) => Promise<boolean>
  permissionRefusal: (target: Target) => Promise<ToolPermissionRefusal | null>
  read: (target: Target, call: Call) => Promise<ReadResult>
  now: () => number
}) {
  async function targets(actor: CloudActor, input?: { connectionId: string; toolName: string }): Promise<Target[]> {
    const member = await deps.resolveMember(actor)
    if (!member || member.orgMembershipId !== actor.memberId || member.userId !== actor.userId) return []
    const entries = await deps.listConnections({ organizationId: actor.organizationId, orgMembershipId: member.orgMembershipId, teamIds: member.teamIds })
    const connections = entries.filter((entry) => entry.nativeProviderKey === provider && entry.connectedForMe &&
      entry.authType === "oauth" && entry.credentialMode === "per_member" && !member.withheldConnectionIds?.has(entry.id) &&
      (!input || entry.id === input.connectionId))
    if (!connections.length) return []
    const catalog = await deps.catalog()
    return connections.flatMap((connection) => operations.flatMap((operation) => {
      const tool = catalog.find(({ path, method }) => path === reads[operation].path && method === "GET")
      if (!tool || (input && tool.name !== input.toolName) || member.withheldTools?.get(connection.id)?.has(tool.name) ||
          !namePattern.test(`native:${connection.id}:${tool.name}`)) return []
      return [{ actor, member, connection, toolName: tool.name, operation }]
    }))
  }

  return {
    async search(actor: CloudActor, query: string, signal: AbortSignal) {
      const words = query.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []
      if (!words.length) return []
      signal.throwIfAborted()
      const candidates = (await targets(actor)).filter((target) => {
        const text = `${target.connection.name} ${target.toolName} ${reads[target.operation].summary} ${target.operation === "mail" ? "email inbox" : "meetings schedule"}`.toLowerCase()
        return words.some((word) => text.includes(word))
      })
      const visible = await Promise.all(candidates.map(async (target) =>
        await deps.discoveryAllowed(target) && await deps.featureGranted(target) ? match(target) : null))
      return visible.filter((entry) => entry !== null).slice(0, 10)
    },
    async call(actor: CloudActor, input: ReadInput, signal: AbortSignal): Promise<Response> {
      if (!namePattern.test(input.name)) return json({ error: "invalid_connector_request" }, 400)
      signal.throwIfAborted()
      const [, connectionId, toolName] = input.name.split(":")
      const [target] = await targets(actor, { connectionId, toolName })
      if (!target) return json({ error: "connector_access_denied" }, 403)
      if (input.schemaDigest !== match(target).schemaDigest) return json({ error: "schema_changed" }, 409)
      const parsed = parseCall(target.operation, input.arguments, deps.now())
      if (!parsed) return json({ error: "invalid_connector_arguments" }, 400)
      if (!await deps.featureGranted(target)) return json({ error: "needs_connection" }, 409)
      signal.throwIfAborted()
      const refusal = await deps.permissionRefusal(target)
      if (refusal) return json(refusal, 403)
      signal.throwIfAborted()
      const result = await deps.read(target, parsed)
      if (result.kind === "policy_blocked") return json({ error: "policy_blocked" }, 403)
      if (result.kind === "needs_connection" || result.kind === "missing_scope") return json({ error: "needs_connection" }, 409)
      if (result.kind !== "ok") return json({ error: "connector_tool_failed" }, 502)
      const text = JSON.stringify(result.data)
      return json({ text: text.slice(0, maxTextChars), truncated: text.length > maxTextChars })
    },
  }
}

async function production() {
  const [{ default: app }, { getCatalog }, { resolveMcpMemberIdentity }, { listNativeProviderUsableEntries }, { getOrgOAuthClientFromPrimary }, registry,
    permission, dispatch, google, { extractCalendarEvents }, { observeConnectorCall }, { env }] = await Promise.all([
    import("../app.js"), import("../mcp/index.js"), import("../mcp/external-capabilities.js"),
    import("../capability-sources/native-provider-connections.js"), import("../capability-sources/oauth-credentials.js"),
    import("../capability-sources/provider-registry.js"), import("../tool-permissions/evaluate.js"), import("../tool-permissions/dispatch.js"),
    import("../routes/org/google-workspace.js"), import("../capability-sources/google-workspace-api.js"), import("../capability-usage.js"), import("../env.js"),
  ])
  const scope = ({ actor, member, connection, toolName }: Target) => ({ organizationId: actor.organizationId,
    memberId: member.orgMembershipId, teamIds: member.teamIds, connectionId: connection.id, toolName })
  return createCloudNativeReads({
    resolveMember: resolveMcpMemberIdentity,
    listConnections: listNativeProviderUsableEntries,
    catalog: () => getCatalog(app, undefined),
    featureGranted: async ({ actor, connection, operation }) => {
      if (env.features.deployment !== "cloud") return false
      const config = registry.getNativeOAuthProvider(provider)
      const client = await getOrgOAuthClientFromPrimary(actor.organizationId, connection.id)
      if (!config || !client) return false
      const enabled = registry.clientSelectedFeatures(config, client.extra)
      return reads[operation].features.some((feature) => {
        const scopes = config.optionalFeatures?.[feature]
        return enabled.includes(feature) && !!scopes?.length && scopes.every((required) =>
          registry.providerScopesSatisfy(config, connection.grantedScopes ?? null, required))
      })
    },
    discoveryAllowed: async (target) => {
      const rules = await permission.loadApplicableToolPermissionRules({ mode: "ordinary", ...scope(target) })
      return permission.evaluateToolPermission(rules.map(({ rule }) => rule), { kind: "ordinary" }) !== "block"
    },
    permissionRefusal: (target) => dispatch.toolPermissionRefusal({
      scopes: new Set(), actingMemberId: target.member.orgMembershipId, browserApprovalUserId: target.actor.userId,
      connection: { id: target.connection.id, name: target.connection.name, organizationId: target.actor.organizationId },
      tool: { name: target.toolName, title: reads[target.operation].summary, annotations: { readOnlyHint: true, destructiveHint: false } },
    }),
    read: ({ actor, member, connection, toolName }, call) => observeConnectorCall<ReadResult>({
      organizationId: actor.organizationId, orgMembershipId: member.orgMembershipId, connectionId: connection.id, toolName, source: "agent",
    }, "native", async () => {
      const identity = { organizationId: actor.organizationId, orgMembershipId: member.orgMembershipId, connectionId: connection.id }
      if (call.operation === "calendar") {
        const result = await google.readMemberGoogleCalendar({ ...identity, ...call.args })
        if (result.kind !== "ok") return result
        return { kind: "ok", data: { events: extractCalendarEvents(result.json).filter((event) => event.status !== "cancelled") } }
      }
      const result = await google.readMemberGmailArrivals({ ...identity, ...call.args })
      return result.kind === "ok" ? { kind: "ok", data: { messages: result.messages, more: result.more } } : result
    }, (result) => {
      if (result.kind === "ok") return null
      if (result.kind === "policy_blocked") return "policy_block"
      if (result.kind === "google_api_error") return "provider_error"
      return "needs_reauthorization"
    }),
    now: Date.now,
  })
}

export async function searchCloudNativeReads(actor: CloudActor, query: string, signal: AbortSignal) {
  const [{ withPrimaryReads }, adapter] = await Promise.all([import("../read-routing.js"), production()])
  return withPrimaryReads(() => adapter.search(actor, query, signal))
}

export async function callCloudNativeRead(actor: CloudActor, input: ReadInput, signal: AbortSignal) {
  const [{ withPrimaryReads }, adapter] = await Promise.all([import("../read-routing.js"), production()])
  return withPrimaryReads(() => adapter.call(actor, input, signal))
}
