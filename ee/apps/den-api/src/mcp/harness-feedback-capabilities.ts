import { and, eq, isNull } from "@openwork-ee/den-db/drizzle"
import { HARNESS_FEEDBACK_THEMES, MemberTable } from "@openwork-ee/den-db/schema"
import { isDenTypeId, normalizeDenTypeId, type DenTypeId } from "@openwork-ee/utils/typeid"
import { Tool, toolError } from "@openwork/codemode"
import { Effect } from "effect"
import { z } from "zod"
import { db } from "../db.js"
import { isHarnessFeedbackOrganization } from "../harness-feedback/access.js"
import { HARNESS_FEEDBACK_ISSUE_STATES, listHarnessFeedback, readHarnessFeedbackGroup, reopenHarnessFeedbackGroup, resolveHarnessFeedbackGroup } from "../harness-feedback/repository.js"
import { isPlatformAdminUserId } from "../middleware/admin.js"
import { organizationRoleValueSatisfies } from "../organization-role-hierarchy.js"
import { resolveOrganizationMemberAuthority } from "../organization-team-roles.js"
import { readToolOutcomes } from "../capability-usage.js"
import { HARNESS_FEEDBACK_AGENT_TOOLS, OPENWORK_CONNECTION_ID, OPENWORK_CONNECTION_NAME, SUPPORT_TRIAGE_AGENT_TOOLS, TOOL_OUTCOME_AGENT_TOOLS } from "../personal-agents/connector-access.js"
import { supportTriageCategory } from "../support-triage/classifier.js"
import { listTriageThreads } from "../support-triage/repository.js"
import { toolPermissionRefusal } from "../tool-permissions/dispatch.js"
import type { CapabilityLeaf, CapabilityRegistryContext, CapabilitySource, ExecuteCapabilityToolResult, ParsedCapability } from "./capability-registry.js"
import { codemodeScriptPath } from "./codemode-namespaces.js"
import { DEN_MCP_WRITE_SCOPE } from "./scopes.js"
import { scoreText, tokenize, type CapabilityMatch } from "./search.js"
import { LIMITED_AGENT_RUN_MESSAGE } from "./workbot-turn-limits.js"

const issuesArgs = z.strictObject({
  theme: z.enum(HARNESS_FEEDBACK_THEMES).optional().describe("Optional theme filter, such as sessions, connections, secrets, automations or computer_use."),
  category: z.string().trim().min(1).max(64).optional().describe("Optional category filter, such as tool_error, tool_confusing, instructions_wrong or missing_capability."),
  state: z.enum(HARNESS_FEEDBACK_ISSUE_STATES).optional().describe("Optional state filter: open (no fix recorded), watching (fix recorded, no report since, under 7 days), resolved (no report for 7 days after the fix), came_back (reported again after the fix)."),
  limit: z.number().int().min(1).max(100).default(50).optional().describe("Maximum issues to return (1-100, default 50)."),
})

const issueArgs = z.strictObject({
  groupId: z.string().trim().min(1).max(64).describe("Harness issue group id (hfg_...) from harness-feedback:issues."),
})

const groupId = z.string().trim().min(1).max(64).describe("Harness issue group id (hfg_...) from harness-feedback:issues.")
const resolveArgs = z.strictObject({
  groupId,
  pullRequest: z.number().int().positive().describe("Number of the merged pull request on different-ai/openwork that fixes the issue."),
  commit: z.string().regex(/^[0-9a-f]{7,40}$/u).optional().describe("Merge commit SHA of the fix, when known."),
  effectiveAt: z.iso.datetime().optional().describe("When the fix reached users, such as the production deploy or desktop release time. Reports made after this count as the issue coming back. Defaults to now."),
})
const reopenArgs = z.strictObject({ groupId })

const TOOL_OUTCOME_MAX_DAYS = 90
const toolOutcomesArgs = z.strictObject({
  since: z.iso.datetime().describe("Start of the window. Older than two days, counts are whole UTC days, so the window starts at midnight UTC of this date."),
  until: z.iso.datetime().optional().describe("End of the window (exclusive). Defaults to now. Compare the same length of window before and after a fix."),
  tool: z.string().trim().min(1).max(128).optional().describe("Only this tool, by the exact name Den records, such as list_issues or getCapabilitiesGoogleWorkspaceDriveFiles."),
  limit: z.number().int().min(1).max(100).default(30).optional().describe("Most tools to return, highest failure count first (1-100, default 30)."),
})

const threadsArgs = z.strictObject({
  category: supportTriageCategory.optional().describe("Optional category filter: bug, enterprise, job_ask, pitch, needs_review or other."),
  limit: z.number().int().min(1).max(100).default(25).optional().describe("Maximum threads to return (1-100, default 25)."),
  offset: z.number().int().min(0).max(1_000_000).default(0).optional().describe("Threads to skip, for paging."),
})

const actionSchema = z.enum(["harness-feedback:issues", "harness-feedback:issue", "harness-feedback:resolve", "harness-feedback:reopen", "harness-feedback:tool-outcomes", "support-triage:threads"])
export type HarnessFeedbackAction = z.infer<typeof actionSchema>
type ReadContext = Pick<CapabilityRegistryContext, "organizationId" | "member" | "principal" | "resolvePlatformAdmin">

const definitions = {
  "harness-feedback:issues": {
    args: issuesArgs,
    readable: contextCanReadHarnessFeedback,
    tool: HARNESS_FEEDBACK_AGENT_TOOLS[0],
    summary: "List classified OpenWork harness feedback issue groups for this organization, with decrypted titles, counts, themes, categories and whether each is open, watching a fix, resolved or came back after a fix.",
    aliases: "harness feedback issues bugs bumps stumbles groups resolved fixed",
    readOnly: true,
  },
  "harness-feedback:issue": {
    args: issueArgs,
    readable: contextCanReadHarnessFeedback,
    tool: HARNESS_FEEDBACK_AGENT_TOOLS[1],
    summary: "Read one OpenWork harness feedback issue group and its decrypted symptom and workaround reports for this organization.",
    aliases: "harness feedback issue group symptom workaround report details",
    readOnly: true,
  },
  "harness-feedback:resolve": {
    args: resolveArgs,
    readable: contextCanReadHarnessFeedback,
    tool: HARNESS_FEEDBACK_AGENT_TOOLS[2],
    summary: "Mark an OpenWork harness feedback issue as fixed by a merged pull request. Reports made after effectiveAt mark it as came back; with none for 7 days it counts as resolved.",
    aliases: "harness feedback resolve fixed close issue pull request",
    readOnly: false,
  },
  "harness-feedback:reopen": {
    args: reopenArgs,
    readable: contextCanReadHarnessFeedback,
    tool: HARNESS_FEEDBACK_AGENT_TOOLS[3],
    summary: "Clear the recorded fix on an OpenWork harness feedback issue so it is open again.",
    aliases: "harness feedback reopen unresolve issue",
    readOnly: false,
  },
  "harness-feedback:tool-outcomes": {
    args: toolOutcomesArgs,
    readable: contextCanReadSupportTriage,
    tool: TOOL_OUTCOME_AGENT_TOOLS[0],
    summary: "Read how often each connector tool called through OpenWork failed in a time window, across all organizations: calls, failures, failure rate in percent and failure reasons. Use it to measure a harness fix before and after it went live.",
    aliases: "harness tool failure rate outcomes errors calls measure fix before after",
    readOnly: true,
  },
  "support-triage:threads": {
    args: threadsArgs,
    readable: contextCanReadSupportTriage,
    tool: SUPPORT_TRIAGE_AGENT_TOOLS[0],
    summary: "List OpenWork's own Plain support threads that support triage classified (bug, enterprise lead, job ask, pitch, needs review, other), newest first, with a link to each thread in Plain.",
    aliases: "support triage plain threads inbox bugs enterprise leads customers",
    readOnly: true,
  },
} as const

function isToolJsonSchema(value: unknown): value is Tool.JsonSchema {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function output(payload: Record<string, unknown>, isError = false): ExecuteCapabilityToolResult {
  return {
    ...(isError ? { isError: true } : {}),
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
  }
}

function unknownCapability(name: string): ExecuteCapabilityToolResult {
  return output({
    error: "unknown_capability",
    message: `No capability named "${name}". Call search_capabilities to find a valid name.`,
  }, true)
}

export async function harnessFeedbackReadAvailableForMember(input: {
  organizationId: string
  memberId: string
  userId?: string
  resolvePlatformAdmin?: () => Promise<boolean>
}): Promise<boolean> {
  const organizationId = normalizeDenTypeId("organization", input.organizationId)
  if (!await isHarnessFeedbackOrganization(organizationId)) return false
  const authority = await resolveOrganizationMemberAuthority({
    organizationId,
    memberId: normalizeDenTypeId("member", input.memberId),
  })
  if (!authority) return false
  if (organizationRoleValueSatisfies({ roleValue: authority.role, requiredRole: "admin" })) return true
  if (input.resolvePlatformAdmin) return input.resolvePlatformAdmin()
  return input.userId ? isPlatformAdminUserId(input.userId) : false
}

async function contextCanReadHarnessFeedback(ctx: ReadContext): Promise<boolean> {
  if (!ctx.member) return false
  return harnessFeedbackReadAvailableForMember({
    organizationId: ctx.organizationId,
    memberId: ctx.member.orgMembershipId,
    userId: ctx.principal.userId,
    resolvePlatformAdmin: ctx.resolvePlatformAdmin,
  })
}

export async function supportTriageReadAvailableForMember(input: {
  organizationId: string
  memberId: string
  userId?: string
  resolvePlatformAdmin?: () => Promise<boolean>
}): Promise<boolean> {
  if (input.resolvePlatformAdmin) return input.resolvePlatformAdmin()
  if (input.userId) return isPlatformAdminUserId(input.userId)
  const [member] = await db.select({ userId: MemberTable.userId }).from(MemberTable).where(and(
    eq(MemberTable.id, normalizeDenTypeId("member", input.memberId)),
    eq(MemberTable.organizationId, normalizeDenTypeId("organization", input.organizationId)),
    isNull(MemberTable.removedAt),
  )).limit(1)
  return member?.userId ? isPlatformAdminUserId(member.userId) : false
}

async function contextCanReadSupportTriage(ctx: ReadContext): Promise<boolean> {
  if (!ctx.member) return false
  return supportTriageReadAvailableForMember({
    organizationId: ctx.organizationId,
    memberId: ctx.member.orgMembershipId,
    userId: ctx.principal.userId,
    resolvePlatformAdmin: ctx.resolvePlatformAdmin,
  })
}

export function parseHarnessFeedbackCapabilityName(name: string): HarnessFeedbackAction | null {
  const parsed = actionSchema.safeParse(name)
  return parsed.success ? parsed.data : null
}

async function runAction(organizationId: DenTypeId<"organization">, action: HarnessFeedbackAction, rawBody: unknown): Promise<ExecuteCapabilityToolResult> {
  if (action === "support-triage:threads") {
    const parsed = threadsArgs.safeParse(rawBody ?? {})
    if (!parsed.success) {
      return output({ error: "invalid_capability_arguments", message: parsed.error.issues[0]?.message ?? "Invalid support-triage:threads arguments." }, true)
    }
    const { category, limit = 25, offset = 0 } = parsed.data
    return output(await listTriageThreads({ category, limit, offset }))
  }

  if (action === "harness-feedback:tool-outcomes") {
    const parsed = toolOutcomesArgs.safeParse(rawBody ?? {})
    if (!parsed.success) {
      return output({ error: "invalid_capability_arguments", message: parsed.error.issues[0]?.message ?? "Invalid harness-feedback:tool-outcomes arguments." }, true)
    }
    const from = new Date(parsed.data.since)
    const to = parsed.data.until ? new Date(parsed.data.until) : new Date()
    if (from >= to || to.getTime() - from.getTime() > TOOL_OUTCOME_MAX_DAYS * 86_400_000) {
      return output({ error: "invalid_capability_arguments", message: `since must be before until, and the window at most ${TOOL_OUTCOME_MAX_DAYS} days.` }, true)
    }
    const tools = await readToolOutcomes({ from, to, tool: parsed.data.tool, limit: parsed.data.limit ?? 30 })
    return output({ since: from.toISOString(), until: to.toISOString(), source: "Den connector calls across all organizations", tools })
  }

  if (action === "harness-feedback:resolve" || action === "harness-feedback:reopen") {
    const parsed = (action === "harness-feedback:resolve" ? resolveArgs : reopenArgs).safeParse(rawBody ?? {})
    if (!parsed.success || !isDenTypeId("harnessFeedbackGroup", parsed.data.groupId)) {
      return output({ error: "invalid_capability_arguments", message: parsed.success ? "Pass a valid groupId (hfg_...) from harness-feedback:issues." : parsed.error.issues[0]?.message ?? `Invalid ${action} arguments.` }, true)
    }
    const target = normalizeDenTypeId("harnessFeedbackGroup", parsed.data.groupId)
    const notFound = output({ error: "group_not_found", message: "No harness feedback issue with that groupId exists in this organization." }, true)
    if (action === "harness-feedback:reopen") return await reopenHarnessFeedbackGroup(organizationId, target) ? output({ groupId: target, state: "open" }) : notFound
    const body = resolveArgs.parse(parsed.data)
    const effectiveAt = body.effectiveAt ? new Date(body.effectiveAt) : undefined
    if (effectiveAt && effectiveAt.getTime() > Date.now() + 86_400_000) {
      return output({ error: "invalid_capability_arguments", message: "effectiveAt can't be more than a day in the future." }, true)
    }
    const resolved = await resolveHarnessFeedbackGroup(organizationId, target, { pullRequest: body.pullRequest, commit: body.commit, effectiveAt })
    return resolved ? output({ groupId: target, ...resolved }) : notFound
  }

  if (action === "harness-feedback:issues") {
    const parsed = issuesArgs.safeParse(rawBody ?? {})
    if (!parsed.success) {
      return output({ error: "invalid_capability_arguments", message: parsed.error.issues[0]?.message ?? "Invalid harness-feedback:issues arguments." }, true)
    }
    const { theme, category, state, limit = 50 } = parsed.data
    const listed = await listHarnessFeedback([organizationId], undefined, theme)
    const now = Date.now()
    const filtered = listed.groups
      .filter((group) => (!category || group.category === category) && (!state || group.state === state))
      .slice(0, limit)
      .map((group) => ({
        ...group,
        daysQuiet: Math.max(0, Math.floor((now - Date.parse(group.lastSeenAt)) / 86_400_000)),
      }))
    return output({
      summary: listed.summary,
      themes: listed.themes,
      groups: filtered,
    })
  }

  const parsed = issueArgs.safeParse(rawBody ?? {})
  if (!parsed.success || !isDenTypeId("harnessFeedbackGroup", parsed.data.groupId)) {
    return output({ error: "invalid_capability_arguments", message: "Pass a valid groupId (hfg_...) from harness-feedback:issues." }, true)
  }
  const groupId = normalizeDenTypeId("harnessFeedbackGroup", parsed.data.groupId)
  const [listed, detail] = await Promise.all([
    listHarnessFeedback([organizationId], groupId),
    readHarnessFeedbackGroup(organizationId, groupId),
  ])
  const group = listed.groups.find((entry) => entry.id === groupId)
  if (!detail || !group) {
    return output({ error: "group_not_found", message: "No harness feedback issue with that groupId exists in this organization." }, true)
  }
  return output({
    group,
    reports: detail.reports,
  })
}

async function actionAvailable(ctx: ReadContext, name: HarnessFeedbackAction) {
  const { readable, readOnly } = definitions[name]
  return (readOnly || ctx.principal.scopes.has(DEN_MCP_WRITE_SCOPE)) && await readable(ctx)
}

async function readableActions(ctx: ReadContext) {
  const allowed = await Promise.all(actionSchema.options.map(async (name) => await actionAvailable(ctx, name) ? [name] : []))
  return allowed.flat()
}

export const harnessFeedbackSource: CapabilitySource = {
  kind: "harnessFeedback",
  parseName: (name): ParsedCapability | null => {
    const action = parseHarnessFeedbackCapabilityName(name)
    return action ? { kind: "harnessFeedback", name, action } : null
  },
  search: async (ctx, query, limit) => {
    const tokens = tokenize(query)
    if (!ctx.sourceFilter.api || tokens.length === 0) return []
    const readable = await readableActions(ctx)
    if (!readable.length) return []
    const visible = await ctx.agentToolFilter(OPENWORK_CONNECTION_ID)
    if (!visible) return []
    return readable.flatMap((name): CapabilityMatch[] => {
      const { args, summary, aliases, readOnly } = definitions[name]
      if (!visible(name)) return []
      const score = scoreText(tokenize(`${name} ${aliases}`), tokenize(summary), tokens)
        + (query.trim().toLowerCase() === name ? 100 : 0)
      if (score <= 0) return []
      return [{
        name,
        method: "MCP",
        path: name,
        pathParams: [],
        queryParams: [],
        hasBody: true,
        summary,
        score,
        argumentsSchema: z.toJSONSchema(args, { io: "input" }),
        invocation: { argumentsField: "body" },
        readOnly,
        kind: name.startsWith("support-triage:") ? "support_triage" : "harness_feedback",
        scriptPath: codemodeScriptPath("den", name),
      }]
    }).sort((a, b) => b.score - a.score).slice(0, limit)
  },
  enumerate: async (ctx): Promise<CapabilityLeaf[]> => {
    const readable = await readableActions(ctx)
    if (!readable.length) return []
    const visible = await ctx.agentToolFilter(OPENWORK_CONNECTION_ID)
    if (!visible) return []
    return readable.flatMap((name): CapabilityLeaf[] => {
      const { args, summary, readOnly } = definitions[name]
      if (!visible(name)) return []
      const inputSchema = z.toJSONSchema(args, { io: "input" })
      return [{
        namespace: "den",
        toolName: name,
        capabilityName: name,
        scriptPath: codemodeScriptPath("den", name),
        readOnly,
        authority: "den",
        definition: Tool.make({
          description: summary,
          input: isToolJsonSchema(inputSchema) ? inputSchema : { type: "object" },
          run: (body) => Effect.promise(async () => {
            const result = await harnessFeedbackSource.execute(ctx, { kind: "harnessFeedback", name, action: name }, { name, body })
            if (result.isError) throw toolError(result.structuredContent ? JSON.stringify(result.structuredContent) : "Read failed.")
            return result.structuredContent ?? null
          }),
        }),
      }]
    })
  },
  execute: async (ctx, parsed, input) => {
    if (parsed.kind !== "harnessFeedback" || !ctx.member || !await actionAvailable(ctx, parsed.action)) {
      return unknownCapability(input.name)
    }
    if (ctx.agentExecution) {
      const refusal = await toolPermissionRefusal({
        scopes: ctx.principal.scopes,
        connection: { id: OPENWORK_CONNECTION_ID, name: OPENWORK_CONNECTION_NAME, organizationId: ctx.organizationId },
        tool: definitions[parsed.action].tool,
        actingMemberId: ctx.member.orgMembershipId,
        teamIds: ctx.member.teamIds,
        toolPermissionsEnabled: ctx.toolPermissionsEnabled,
      })
      if (refusal) return output(refusal, true)
    } else if (ctx.limitedAgentRun) {
      return output({ error: "policy_blocked", message: LIMITED_AGENT_RUN_MESSAGE }, true)
    }
    return runAction(ctx.organizationId, parsed.action, input.body)
  },
}
