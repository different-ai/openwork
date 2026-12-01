import { HARNESS_FEEDBACK_THEMES } from "@openwork-ee/den-db/schema"
import { isDenTypeId, normalizeDenTypeId, type DenTypeId } from "@openwork-ee/utils/typeid"
import { Tool, toolError } from "@openwork/codemode"
import { Effect } from "effect"
import { z } from "zod"
import { isHarnessFeedbackOrganization } from "../harness-feedback/access.js"
import { listHarnessFeedback, readHarnessFeedbackGroup } from "../harness-feedback/repository.js"
import { isPlatformAdminUserId } from "../middleware/admin.js"
import { organizationRoleValueSatisfies } from "../organization-role-hierarchy.js"
import { resolveOrganizationMemberAuthority } from "../organization-team-roles.js"
import { HARNESS_FEEDBACK_AGENT_TOOLS, OPENWORK_CONNECTION_ID, OPENWORK_CONNECTION_NAME } from "../personal-agents/connector-access.js"
import { toolPermissionRefusal } from "../tool-permissions/dispatch.js"
import type { CapabilityLeaf, CapabilityRegistryContext, CapabilitySource, ExecuteCapabilityToolResult, ParsedCapability } from "./capability-registry.js"
import { codemodeScriptPath } from "./codemode-namespaces.js"
import { scoreText, tokenize, type CapabilityMatch } from "./search.js"
import { LIMITED_AGENT_RUN_MESSAGE } from "./workbot-turn-limits.js"

const issuesArgs = z.strictObject({
  theme: z.enum(HARNESS_FEEDBACK_THEMES).optional().describe("Optional theme filter, such as sessions, connections, secrets, automations or computer_use."),
  category: z.string().trim().min(1).max(64).optional().describe("Optional category filter, such as tool_error, tool_confusing, instructions_wrong or missing_capability."),
  unlinkedOnly: z.boolean().optional().describe("When true, only return issue groups that do not have a Linear issue yet."),
  limit: z.number().int().min(1).max(100).default(50).optional().describe("Maximum issues to return (1-100, default 50)."),
})

const issueArgs = z.strictObject({
  groupId: z.string().trim().min(1).max(64).describe("Harness issue group id (hfg_...) from harness-feedback:issues."),
})

const actionSchema = z.enum(["issues", "issue"])
export type HarnessFeedbackAction = z.infer<typeof actionSchema>

const definitions = {
  issues: {
    args: issuesArgs,
    tool: HARNESS_FEEDBACK_AGENT_TOOLS[0],
    summary: "List classified OpenWork harness feedback issue groups for this organization, with decrypted titles, counts, themes, categories and Linear links.",
    aliases: "harness feedback issues bugs bumps stumbles groups linear",
  },
  issue: {
    args: issueArgs,
    tool: HARNESS_FEEDBACK_AGENT_TOOLS[1],
    summary: "Read one OpenWork harness feedback issue group and its decrypted symptom and workaround reports for this organization.",
    aliases: "harness feedback issue group symptom workaround report details",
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

async function contextCanReadHarnessFeedback(ctx: Pick<CapabilityRegistryContext, "organizationId" | "member" | "principal" | "resolvePlatformAdmin">): Promise<boolean> {
  if (!ctx.member) return false
  return harnessFeedbackReadAvailableForMember({
    organizationId: ctx.organizationId,
    memberId: ctx.member.orgMembershipId,
    userId: ctx.principal.userId,
    resolvePlatformAdmin: ctx.resolvePlatformAdmin,
  })
}

export function parseHarnessFeedbackCapabilityName(name: string): HarnessFeedbackAction | null {
  if (!name.startsWith("harness-feedback:")) return null
  const parsed = actionSchema.safeParse(name.slice("harness-feedback:".length))
  return parsed.success ? parsed.data : null
}

async function runAction(organizationId: DenTypeId<"organization">, action: HarnessFeedbackAction, rawBody: unknown): Promise<ExecuteCapabilityToolResult> {
  if (action === "issues") {
    const parsed = issuesArgs.safeParse(rawBody ?? {})
    if (!parsed.success) {
      return output({ error: "invalid_capability_arguments", message: parsed.error.issues[0]?.message ?? "Invalid harness-feedback:issues arguments." }, true)
    }
    const { theme, category, unlinkedOnly, limit = 50 } = parsed.data
    const listed = await listHarnessFeedback([organizationId], undefined, theme)
    const now = Date.now()
    const filtered = listed.groups
      .filter((group) => (!category || group.category === category) && (!unlinkedOnly || (!group.linearIssueUrl && !group.linearIssueIdentifier)))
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
    linearIssueIdentifier: detail.linearIssueIdentifier,
    linearIssueUrl: detail.linearIssueUrl,
    reports: detail.reports,
  })
}

export const harnessFeedbackSource: CapabilitySource = {
  kind: "harnessFeedback",
  parseName: (name): ParsedCapability | null => {
    const action = parseHarnessFeedbackCapabilityName(name)
    return action ? { kind: "harnessFeedback", name, action } : null
  },
  search: async (ctx, query, limit) => {
    const tokens = tokenize(query)
    if (!ctx.sourceFilter.api || tokens.length === 0 || !await contextCanReadHarnessFeedback(ctx)) return []
    const visible = await ctx.agentToolFilter(OPENWORK_CONNECTION_ID)
    if (!visible) return []
    return actionSchema.options.flatMap((action): CapabilityMatch[] => {
      const { args, summary, aliases } = definitions[action]
      const name = `harness-feedback:${action}`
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
        readOnly: true,
        kind: "harness_feedback",
        scriptPath: codemodeScriptPath("den", name),
      }]
    }).sort((a, b) => b.score - a.score).slice(0, limit)
  },
  enumerate: async (ctx): Promise<CapabilityLeaf[]> => {
    if (!await contextCanReadHarnessFeedback(ctx)) return []
    const visible = await ctx.agentToolFilter(OPENWORK_CONNECTION_ID)
    if (!visible) return []
    return actionSchema.options.flatMap((action): CapabilityLeaf[] => {
      const { args, summary } = definitions[action]
      const name = `harness-feedback:${action}`
      if (!visible(name)) return []
      const inputSchema = z.toJSONSchema(args, { io: "input" })
      return [{
        namespace: "den",
        toolName: name,
        capabilityName: name,
        scriptPath: codemodeScriptPath("den", name),
        readOnly: true,
        authority: "den",
        definition: Tool.make({
          description: summary,
          input: isToolJsonSchema(inputSchema) ? inputSchema : { type: "object" },
          run: (body) => Effect.promise(async () => {
            const result = await harnessFeedbackSource.execute(ctx, { kind: "harnessFeedback", name, action }, { name, body })
            if (result.isError) throw toolError(result.structuredContent ? JSON.stringify(result.structuredContent) : "Harness feedback read failed.")
            return result.structuredContent ?? null
          }),
        }),
      }]
    })
  },
  execute: async (ctx, parsed, input) => {
    if (parsed.kind !== "harnessFeedback" || !ctx.member || !await contextCanReadHarnessFeedback(ctx)) {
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
