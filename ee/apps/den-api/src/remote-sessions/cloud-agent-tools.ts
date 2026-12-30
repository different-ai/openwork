import { createHash } from "node:crypto"
import { isDenTypeId } from "@openwork-ee/utils/typeid"
import { anthropicSafeToolSchema } from "@openwork/agent-rules/models/anthropic-tool-schema"
import { providerSafeToolSchema, providerSchemaProblems } from "@openwork/agent-rules/models/provider-safe-tool-schema"
import { mcpAppIdSchema, mcpAppRevisionIdSchema } from "@openwork/types/mcp-app"
import { skillCreatedPayloadSchema } from "@openwork/types/skill-created-app"
import { isDraining } from "../drain-state.js"
import { z } from "zod"
import { MARKETPLACE_CAPABILITY_PREFIX } from "../mcp/marketplace-capability-name.js"
import { DEN_MCP_READ_SCOPE, DEN_MCP_WRITE_SCOPE, type DenMcpTokenScope } from "../mcp/scopes.js"
import { appLogger } from "../observability/logger.js"
import type { CloudActor } from "./cloud-actor.js"
import type { CloudAgentToolPolicy } from "./cloud-agent-policy.js"

const toolName = z.string().regex(/^[a-z][a-z0-9_]{0,63}$/)
const jsonObject = z.record(z.string(), z.unknown())
export const cloudAgentToolCallSchema = z.strictObject({
  name: toolName,
  arguments: jsonObject,
  agent: z.enum(["build", "plan"]),
  idempotencyKey: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  approval: z.unknown().optional(),
})
const approvalSchema = z.strictObject({
  requestId: z.string().startsWith("per").max(128),
  approvedAt: z.iso.datetime({ offset: true }),
})

const mcpToolSchema = z.object({
  name: toolName,
  title: z.string().optional(),
  description: z.string().optional(),
  inputSchema: jsonObject,
})
const mcpListSchema = z.object({ tools: z.array(z.unknown()), nextCursor: z.string().min(1).optional() })
const mcpCallSchema = z.object({
  content: z.array(z.object({ type: z.string(), text: z.string().optional() })),
  isError: z.boolean().optional(),
  structuredContent: z.unknown().optional(),
  _meta: z.unknown().optional(),
})
const searchResultsSchema = z.object({ matches: z.array(z.unknown()) })
const searchMatchSchema = z.object({
  name: z.string(),
  kind: z.enum(["workflow", "mcp_app"]),
  summary: z.string(),
  mcpApp: z.object({ resourceUri: z.string() }).optional(),
})
const editableArtifactSchema = z.object({
  app: z.object({ appId: mcpAppIdSchema, revisionId: mcpAppRevisionIdSchema }),
})
const artifactPublicationSchema = z.object({
  public: z.literal(true).optional(),
  site: z.literal(true).optional(),
  tools: z.array(z.object({ loadOnOpen: z.boolean().optional() })),
})
const appLaunchMetaSchema = z.object({
  "openwork/mcpApp": z.object({
    connectionId: z.string().min(1),
    toolName: z.literal("open_app"),
    resourceUri: z.string().startsWith("ui://"),
    arguments: z.object({ input: jsonObject }),
  }),
})
const rpcResultSchema = z.object({ jsonrpc: z.literal("2.0"), id: z.literal(1), result: z.unknown(), error: z.never().optional() })

const artifactTools = new Set(["prepare_app", "create_app", "update_app", "read_app", "read_app_data", "write_app_data"])
const driveTool = "use_personal_drive"
const maxTools = 24
const maxText = 48_000
const launchUnavailable = Symbol("cloud artifact launch unavailable")
export const cloudAgentToolsUnavailable = {
  status: 503,
  body: { error: "cloud_agent_tools_unavailable", message: "Couldn’t reach the Cloud chat agent tools. Try again.", retryable: true },
} as const
const toolNotAvailable = { status: 403, body: { error: "tool_not_available" } } as const
const capabilityNotAvailable = {
  status: 403,
  body: { ...toolNotAvailable.body, message: "Use cloud_connector_search, cloud_connector_read or cloud_connector_act for connected accounts." },
} as const

const invalidAgentToolRequest = { status: 400, body: { error: "invalid_agent_tool_request" } } as const
const needsApproval = { status: 403, body: { error: "needs_approval", message: "This change needs your approval first." } } as const
const notAllowed = (message: string) => ({ status: 403, body: { error: "not_allowed", message } }) as const
const artifactAutoLoadNotAllowed = notAllowed("Artifacts made in a Cloud chat cannot load tools without a click yet.")
const artifactPublicNotAllowed = notAllowed("This artifact is public. Change it from the Artifacts page.")
const staleArtifact = { status: 200, body: { isError: true, text: JSON.stringify({
  error: "mcp_app_revision_conflict", message: "This artifact has changed. Read it again before updating.",
}) } } as const

const descriptionOverrides = new Map([
  ["search_capabilities", "Find existing artifacts and saved Workflows only. Find connected-account tools with cloud_connector_search."],
  ["execute_capability", "Open an existing artifact by the exact name returned by search_capabilities, with an optional launch input object."],
  ["create_skill", "Save one private Library skill in a new plugin in Build, after one-time approval. Use complete SKILL.md with name and description frontmatter, instructions and optional supporting files. Keep the whole request under 256 KiB. Returns the skill ID for future edits. Never retry a denied or unconfirmed save."],
  ["update_skill", "Publish a new version immediately for everyone with access. Requires editor access, Build and one-time approval. Find the skill with cloud_skill_list and read it with cloud_skill_get. Use the cob_… suffix of the exact plugin capability as skillId. Supply the complete replacement SKILL.md. Omit files to keep them, provide the complete list to replace them, or [] to remove all. Keep the whole request under 256 KiB. Never retry a denied or unconfirmed save."],
])

type Effect = "read" | "write"
type Rpc = { method: "tools/list"; params: { cursor?: string } } | { method: "tools/call"; params: { name: string; arguments: Record<string, unknown> } }
type Dispatch = (actor: CloudActor, rpc: Rpc, scopes: readonly DenMcpTokenScope[], artifactCapability?: string, signal?: AbortSignal) => Promise<unknown>
type Dependencies = {
  drive?: typeof import("../drives/cloud-chat.js").cloudDrive
  classify: (name: string) => CloudAgentToolPolicy
  appMcpServersEnabled: boolean
  dispatch: Dispatch
  memberIsCurrent: (actor: CloudActor) => Promise<boolean>
  readArtifactPublication: (actor: CloudActor, appId: string, revisionId: string) => Promise<z.infer<typeof artifactPublicationSchema>>
  now?: () => number
}

function artifactCapabilityName(name: unknown): name is string {
  if (typeof name !== "string" || !name.startsWith(MARKETPLACE_CAPABILITY_PREFIX)) return false
  const [plugin, app, ...extra] = name.slice(MARKETPLACE_CAPABILITY_PREFIX.length).split(":")
  return !extra.length && isDenTypeId("plugin", plugin) && mcpAppIdSchema.safeParse(app).success
}

function canonicalJson(value: unknown) {
  return JSON.stringify(value, (_key, item: unknown) => {
    if (typeof item !== "object" || item === null || Array.isArray(item)) return item
    return Object.fromEntries(Object.entries(item).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0))
  })
}

function readMcpCall(result: unknown) {
  const parsed = mcpCallSchema.safeParse(result)
  if (!parsed.success) throw new Error("Invalid Agent MCP tool result")
  return parsed.data
}

function parseMcpText(text: string): unknown {
  try { return JSON.parse(text) } catch { return null }
}

function searchResponse(result: ReturnType<typeof readMcpCall>, text: string) {
  let parsed = searchResultsSchema.safeParse(result.structuredContent)
  if (!parsed.success) parsed = searchResultsSchema.safeParse(parseMcpText(text))
  const matches = (parsed.success && result.isError !== true ? parsed.data.matches : []).flatMap(entry => {
    const match = searchMatchSchema.safeParse(entry)
    if (!match.success) return []
    return [{ ...match.data, summary: match.data.summary.slice(0, 500) }]
  }).slice(0, 10)
  let projected = JSON.stringify({ matches })
  const truncated = projected.length > maxText
  while (projected.length > maxText) {
    matches.pop()
    projected = JSON.stringify({ matches })
  }
  return { status: 200, body: {
    text: projected, ...(truncated ? { truncated: true } : {}), ...(result.isError !== undefined ? { isError: result.isError } : {}),
  } } as const
}

export function createCloudAgentTools(deps: Dependencies) {
  function effectOf(name: string): Effect | null {
    if (name === driveTool) return deps.drive ? "write" : null
    if (!deps.appMcpServersEnabled && artifactTools.has(name)) return null
    const policy = deps.classify(name)
    return policy.exposure === "shared" && (policy.effect === "read" || policy.effect === "write") ? policy.effect : null
  }

  return {
    async manifest(actor: CloudActor, signal?: AbortSignal) {
      type Tool = { name: string; title: string; description: string; inputSchema: Record<string, unknown>; effect: Effect; approval?: "always" }
      const found = new Map<string, Tool>()
      const cursors = new Set<string>()
      let cursor: string | undefined
      do {
        const result = mcpListSchema.parse(await deps.dispatch(actor, { method: "tools/list", params: cursor ? { cursor } : {} }, [DEN_MCP_READ_SCOPE], undefined, signal))
        for (const item of result.tools) {
          const tool = mcpToolSchema.safeParse(item)
          if (!tool.success || tool.data.name === driveTool) continue
          const { name, title, description, inputSchema } = tool.data
          const effect = effectOf(name)
          if (!effect) continue
          const providerSchema = providerSafeToolSchema(anthropicSafeToolSchema(inputSchema))
          const problems = providerSchemaProblems(providerSchema)
          if (problems.length) {
            appLogger.warn("cloud_agent_tool_schema_rejected", { tool_name: name, problems })
            continue
          }
          found.set(name, {
            name, title: title ?? name, description: descriptionOverrides.get(name) ?? (description ?? "").slice(0, 6000), inputSchema: providerSchema, effect,
            ...(effect === "write" ? { approval: "always" } : {}),
          })
        }
        cursor = result.nextCursor
        if (cursor) {
          if (cursors.size >= 24 || cursors.has(cursor)) throw new Error("Invalid MCP tool pagination")
          cursors.add(cursor)
        }
      } while (cursor)
      if (deps.drive && await deps.drive.enabled(actor)) {
        const inputSchema = providerSafeToolSchema(anthropicSafeToolSchema(deps.drive.inputSchema))
        if (!providerSchemaProblems(inputSchema).length) found.set(driveTool, {
          name: driveTool, title: "My Drive", effect: "write", approval: "always", inputSchema,
          description: "Ask once per operation in Build to list a My Drive folder, create a folder, read a file or save a file up to 32 KiB. List first for the exact file id to download or replace. Use content for text or contentBase64 for binary. Never retry a denied or uncertain operation.",
        })
      }
      const tools = [...found.values()].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0).slice(0, maxTools)
      return { version: `sha256:${createHash("sha256").update(canonicalJson(tools)).digest("hex")}`, tools }
    },

    async call(actor: CloudActor, input: z.infer<typeof cloudAgentToolCallSchema>, signal?: AbortSignal) {
      const { name, arguments: args, agent } = input
      const effect = effectOf(name)
      if (!effect) return toolNotAvailable
      if (agent === "plan" && effect === "write") return { status: 403, body: { error: "plan_read_only" } } as const
      if (effect === "write") {
        const approval = approvalSchema.safeParse(input.approval)
        if (!approval.success) return needsApproval
        const age = (deps.now?.() ?? Date.now()) - Date.parse(approval.data.approvedAt)
        if (!Number.isFinite(age) || age < -60_000 || age > 10 * 60_000) return needsApproval
        if (!input.idempotencyKey) return invalidAgentToolRequest
        if (name === driveTool) {
          if (!deps.drive || !await deps.memberIsCurrent(actor) || !await deps.drive.enabled(actor)) return toolNotAvailable
          signal?.throwIfAborted()
          return deps.drive.execute(actor, args, { requestId: approval.data.requestId, idempotencyKey: input.idempotencyKey })
        }
      }
      if (name === "create_app" || name === "update_app") {
        if (args.public === true || args.site === true || Object.hasOwn(args, "publicName")) {
          return notAllowed("Make an artifact public from the Artifacts page.")
        }
        if (Array.isArray(args.tools) && args.tools.some(tool => tool?.loadOnOpen === true)) return artifactAutoLoadNotAllowed
      }
      if (name === "update_app") {
        const appId = mcpAppIdSchema.safeParse(args.appId)
        const expected = mcpAppRevisionIdSchema.safeParse(args.expectedRevisionId)
        if (!appId.success || !expected.success) return invalidAgentToolRequest
        const read = readMcpCall(await deps.dispatch(actor, {
          method: "tools/call", params: { name: "read_app", arguments: { appId: appId.data } },
        }, [DEN_MCP_READ_SCOPE], undefined, signal))
        if (read.isError) return toolNotAvailable
        const editable = editableArtifactSchema.safeParse(read.structuredContent)
        if (!editable.success || editable.data.app.appId !== appId.data) throw new Error("Invalid editable artifact result")
        const revisionId = editable.data.app.revisionId
        signal?.throwIfAborted()
        const state = await deps.readArtifactPublication(actor, appId.data, revisionId)
        if (state.public || state.site) return artifactPublicNotAllowed
        if (revisionId !== expected.data) return staleArtifact
        if (args.tools === undefined && state.tools.some(tool => tool.loadOnOpen === true)) return artifactAutoLoadNotAllowed
      }
      let artifactCapability: string | undefined
      if (name === "execute_capability") {
        if (!deps.appMcpServersEnabled || !artifactCapabilityName(args.name)) return capabilityNotAvailable
        artifactCapability = args.name
      }
      const writeScope = effect === "write" || name === "prepare_app"
      signal?.throwIfAborted()
      if (writeScope && !await deps.memberIsCurrent(actor)) return toolNotAvailable
      const scopes = writeScope ? [DEN_MCP_READ_SCOPE, DEN_MCP_WRITE_SCOPE] as const : [DEN_MCP_READ_SCOPE] as const
      const wireArgs = name === "search_capabilities" ? {
        query: args.query, intent: "discover", type: "marketplace",
        limit: typeof args.limit === "number" && Number.isFinite(args.limit) ? Math.min(10, args.limit) : 5,
      } : args
      const response = await deps.dispatch(actor, { method: "tools/call", params: { name, arguments: wireArgs } }, scopes, artifactCapability, signal)
      if (response === launchUnavailable) return capabilityNotAvailable
      const result = readMcpCall(response)
      const skillSave = name === "create_skill" || name === "update_skill"
      const text = skillSave && !result.isError
        ? JSON.stringify(skillCreatedPayloadSchema.parse(result.structuredContent))
        : result.content.flatMap(part => part.type === "text" && typeof part.text === "string" ? [part.text] : []).join("\n")
      if (name === "search_capabilities") return searchResponse(result, text)
      const meta = appLaunchMetaSchema.safeParse(result._meta)
      return { status: 200, body: {
        text: text.slice(0, maxText),
        ...(text.length > maxText ? { truncated: true } : {}),
        ...(result.isError !== undefined ? { isError: result.isError } : {}),
        ...(!skillSave && meta.success ? { meta: meta.data } : {}),
      } } as const
    },
  }
}

type Transport = {
  origin: string
  mint: (actor: CloudActor, scopes: readonly DenMcpTokenScope[]) => Promise<{ token: string; tokenId: string }>
  revoke: (tokenId: string) => Promise<void>
  dispatch: (request: Request, actor: CloudActor, artifactCapability?: string) => Promise<Response>
  draining?: () => boolean
}

export function createCloudAgentMcpDispatcher(transport: Transport): Dispatch {
  const draining = transport.draining ?? isDraining
  return async (actor, rpc, scopes, artifactCapability, signal) => {
    const admit = () => {
      signal?.throwIfAborted()
      if (draining()) throw new Error("Agent MCP is draining")
    }
    try {
      admit()
      const { token, tokenId } = await transport.mint(actor, scopes)
      try {
        admit()
        const request = new Request(new URL("/mcp/agent", transport.origin), {
          method: "POST",
          signal,
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, ...rpc }),
        })
        const response = await transport.dispatch(request, actor, artifactCapability)
        if (signal?.aborted) {
          void response.body?.cancel().catch(() => undefined)
          signal.throwIfAborted()
        }
        if (!response.ok) {
          await response.body?.cancel()
          if (response.status === 403 && artifactCapability !== undefined) return launchUnavailable
          throw new Error("MCP transport failed")
        }
        const body = await response.text()
        signal?.throwIfAborted()
        if (body.includes(token)) throw new Error("Unexpected credential in MCP result")
        const payload = response.headers.get("content-type")?.startsWith("text/event-stream")
          ? body.split(/\r?\n/).find(line => line.startsWith("data:"))?.slice(5) ?? ""
          : body
        const result = rpcResultSchema.parse(JSON.parse(payload))
        if (result.result === undefined) throw new Error("Missing MCP result")
        return result.result
      } finally {
        await transport.revoke(tokenId).catch(() => undefined)
      }
    } catch {
      throw new Error("Cloud agent MCP dispatch failed")
    }
  }
}

export async function denCloudAgentTools(fetch: (request: Request) => Response | Promise<Response>, drivePrompts = false) {
  const [{ classifyCloudAgentTool }, { env }, { resolveCloudActor }, { mintHeadlessRunMcpToken, revokeHeadlessRunMcpToken }, { dispatchCloudAgentMcpRequest }, { withPrimaryReads }] = await Promise.all([
    import("./cloud-agent-policy.js"), import("../env.js"), import("./cloud-actor.js"), import("../mcp/headless-run-token-mint.js"), import("../mcp/agent.js"), import("../read-routing.js"),
  ])
  return createCloudAgentTools({
    drive: drivePrompts ? (await import("../drives/cloud-chat.js")).cloudDrive : undefined,
    classify: classifyCloudAgentTool,
    appMcpServersEnabled: env.appMcpServersEnabled,
    memberIsCurrent: async actor => {
      const current = await resolveCloudActor(actor.organizationId, actor.userId, false)
      return "actor" in current && current.actor.memberId === actor.memberId
    },
    readArtifactPublication: async (actor, appId, revisionId) => {
      const [{ db }, { ConfigObjectVersionTable: version }, { and, eq }, { normalizeDenTypeId }] = await Promise.all([
        import("../db.js"), import("@openwork-ee/den-db/schema"), import("@openwork-ee/den-db/drizzle"), import("@openwork-ee/utils/typeid"),
      ])
      const [row] = await db.$primary.select({ payload: version.normalizedPayloadJson })
        .from(version).where(and(
          eq(version.organizationId, actor.organizationId),
          eq(version.configObjectId, normalizeDenTypeId("configObject", appId)),
          eq(version.id, normalizeDenTypeId("configObjectVersion", revisionId)),
          eq(version.isDeletedVersion, false),
        )).limit(1)
      const state = artifactPublicationSchema.safeParse(row?.payload)
      if (!state.success) throw new Error("Could not verify artifact publication state")
      return state.data
    },
    dispatch: createCloudAgentMcpDispatcher({
      origin: env.apiPublicUrl ?? env.webUrl,
      mint: (actor, scopes) => mintHeadlessRunMcpToken({
        organizationId: actor.organizationId,
        userId: actor.userId,
        ttlMs: 60_000,
        readOnly: !scopes.includes(DEN_MCP_WRITE_SCOPE),
      }),
      revoke: revokeHeadlessRunMcpToken,
      dispatch: (request, actor, artifactCapability) => withPrimaryReads(async () =>
        dispatchCloudAgentMcpRequest(request, actor, artifactCapability, fetch)),
    }),
  })
}
