import { normalizeDenTypeId, type DenTypeId } from "@openwork-ee/utils/typeid"
import {
  AGENT_PRIVATE_VALUES_CAPABILITY_HEADER,
  AGENT_PRIVATE_VALUE_PERMISSION_KEYS,
  AGENT_PERMISSION_EVERYONE,
  AGENT_MCP_SKILLS_CAPABILITY_HEADER,
  AGENT_SANDBOX_MODES_CAPABILITY_HEADER,
  AGENT_SANDBOX_ONLY_CAPABILITY_HEADER,
  agentPermissionSettingsSchema,
  type AgentPermissionKey,
  type AgentPermissionSettings,
} from "@openwork/types/den/agent-permissions"
import { PRIVATE_VALUE_LAYERS_CAPABILITY_HEADER, privateValueRulesSchema, type PrivateValueRule } from "@openwork/types/den/private-value-layers"
import type { Hono } from "hono"
import { describeRoute } from "hono-openapi"
import { z } from "zod"
import {
  findOrganizationTeam,
  listAgentPermissionPolicies,
  saveAgentPermissionPolicy,
  type AgentPermissionPolicyChange,
} from "../../agent-permissions.js"
import { agentPermissionPolicyChangedEvent, type AgentPermissionAuditScope } from "../../audit/domain/agent-permissions.js"
import { appendDomainChanges } from "../../audit/domain/legacy.js"
import { organizationFeatureEnabled } from "../../features.js"
import { auditChangeCapture, type AuditChangeCapture } from "../../audit/request-capture.js"
import { jsonValidator, orgMemberRoute, paramValidator, requireOrgPermission } from "../../middleware/index.js"
import {
  emptyResponse,
  forbiddenSchema,
  invalidRequestSchema,
  jsonResponse,
  notFoundSchema,
  unauthorizedSchema,
} from "../../openapi.js"
import { isDuplicateEntry, type ResourceActionContext, type ResourceOrganizationContext } from "./declarative.js"
import type { OrgRouteVariables } from "./shared.js"
import { hasPermission, idParamSchema, orgAccessFailureStatus, permissionFailureHeaders, requirePermission } from "./shared.js"

const agentPermissionPolicySchema = z.object({
  teamId: z.string().nullable(),
  name: z.string(),
  memberCount: z.number().int().nullable(),
  settings: agentPermissionSettingsSchema,
  privateValueRules: privateValueRulesSchema.optional(),
  updatedAt: z.string().datetime().nullable(),
}).meta({ ref: "AgentPermissionPolicy" })

const agentPermissionPolicyListSchema = z.object({
  everyone: agentPermissionPolicySchema,
  teams: z.array(agentPermissionPolicySchema),
  canEdit: z.boolean(),
}).meta({ ref: "AgentPermissionPolicyList" })

const agentPermissionPolicyWriteSchema = z.object({
  settings: agentPermissionSettingsSchema,
  privateValueRules: privateValueRulesSchema.optional(),
}).strict().meta({ ref: "AgentPermissionPolicyWrite" })

const agentPermissionPolicyResponseSchema = z.object({
  policy: agentPermissionPolicySchema,
}).meta({ ref: "AgentPermissionPolicyResponse" })

const teamParamsSchema = idParamSchema("teamId", "team")
const layersCapability = " Private-value rules are visible and editable only when private values are enabled and both X-OpenWork-Private-Value-Permissions: 1 and X-OpenWork-Private-Value-Layers: 1 are sent; other clients preserve them."

function serializeDate(value: Date | null) {
  return value ? value.toISOString() : null
}

function auditPolicyChange(capture: AuditChangeCapture | null, organizationId: string, scope: AgentPermissionAuditScope): AgentPermissionPolicyChange {
  return (tx, { before, after }) => appendDomainChanges(tx, capture, [agentPermissionPolicyChangedEvent(organizationId, scope, before, after)])
}

type EditorSupport = { browserUploads: boolean; fileSends: boolean; sandboxOnly: boolean; sandboxModes: boolean; privateValues: boolean; privateValueLayers: boolean; mcpSkills: boolean }
async function editorSupport(c: { req: { header(name: string): string | undefined } }, payload: ResourceOrganizationContext): Promise<EditorSupport> {
  const privateValues = c.req.header(AGENT_PRIVATE_VALUES_CAPABILITY_HEADER) === "1"
    && await organizationFeatureEnabled(payload.organization.id, "privateValues", { userId: payload.currentMember.userId })
  return {
    browserUploads: c.req.header("X-OpenWork-Browser-Upload-Permissions") === "1",
    fileSends: c.req.header("X-OpenWork-File-Send-Permissions") === "1",
    sandboxOnly: c.req.header(AGENT_SANDBOX_ONLY_CAPABILITY_HEADER) === "1",
    sandboxModes: c.req.header(AGENT_SANDBOX_MODES_CAPABILITY_HEADER) === "1",
    mcpSkills: c.req.header(AGENT_MCP_SKILLS_CAPABILITY_HEADER) === "1",
    privateValues,
    privateValueLayers: privateValues && c.req.header(PRIVATE_VALUE_LAYERS_CAPABILITY_HEADER) === "1",
  }
}

function policyVisibility(supports: EditorSupport) {
  const preserveKeys: AgentPermissionKey[] = []
  if (!supports.browserUploads) preserveKeys.push("browserUploads")
  if (!supports.fileSends) preserveKeys.push("fileSends")
  if (!supports.sandboxOnly) preserveKeys.push("hostExecution")
  if (!supports.sandboxModes) preserveKeys.push("sandboxOptOut")
  if (!supports.mcpSkills) preserveKeys.push("mcpServerSkills")
  if (!supports.privateValues) preserveKeys.push(...AGENT_PRIVATE_VALUE_PERMISSION_KEYS)
  return {
    preserveKeys,
    preserveRules: !supports.privateValueLayers,
    visiblePolicy({ settings, privateValueRules }: { settings: AgentPermissionSettings; privateValueRules: PrivateValueRule[] }) {
      const visible = { ...settings }
      for (const key of preserveKeys) delete visible[key]
      return { settings: visible, ...(supports.privateValueLayers ? { privateValueRules } : {}) }
    },
  }
}

async function savePolicy(
  c: ResourceActionContext,
  payload: ResourceOrganizationContext,
  input: { teamId: DenTypeId<"team"> | null; settings: AgentPermissionSettings; privateValueRules?: PrivateValueRule[]; capture: AuditChangeCapture | null; supports: EditorSupport },
) {
  const permission = await requirePermission(c, "agent_permissions.manage")
  if (!permission.ok) return c.json(permission.response, orgAccessFailureStatus(permission.response), permissionFailureHeaders(permission.response))

  const team = input.teamId ? await findOrganizationTeam(payload.organization.id, input.teamId) : null
  if (input.teamId && !team) return c.json({ error: "team_not_found" }, 404)

  const visibility = policyVisibility(input.supports)
  const save = () => saveAgentPermissionPolicy({
    organizationId: payload.organization.id,
    teamId: input.teamId,
    settings: input.settings,
    privateValueRules: input.privateValueRules,
    preserveKeys: visibility.preserveKeys,
    preserveRules: visibility.preserveRules,
    updatedByOrgMemberId: payload.currentMember.id,
    onChange: auditPolicyChange(input.capture, payload.organization.id, team ? { kind: "team", teamId: team.id, teamName: team.name } : { kind: "everyone" }),
  })
  let saved: Awaited<ReturnType<typeof save>>
  try {
    saved = await save()
  } catch (error) {
    if (!isDuplicateEntry(error)) throw error
    saved = await save()
  }

  return c.json({
    policy: {
      teamId: team?.id ?? null,
      name: team?.name ?? AGENT_PERMISSION_EVERYONE,
      memberCount: team?.memberCount ?? null,
      ...visibility.visiblePolicy(saved),
      updatedAt: serializeDate(saved.updatedAt),
    },
  })
}

export function registerOrgAgentPermissionRoutes<T extends { Variables: OrgRouteVariables }>(app: Hono<T>) {
  app.get(
    "/v1/agent-permissions",
    describeRoute({
      "x-mcp": false,
      tags: ["Agent Permissions"],
      summary: "List agent permissions",
      description: "Returns what agents may do on members' computers: everyone's settings and each team's overrides, every team listed by name. A permission a team leaves out inherits everyone's. Members who can view desktop policies can read; canEdit says whether the caller can change them. Browser upload settings require X-OpenWork-Browser-Upload-Permissions: 1 from clients that understand them." + layersCapability,
      responses: {
        200: jsonResponse("Agent permissions returned successfully.", agentPermissionPolicyListSchema),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
        403: jsonResponse("The caller needs the agent_permissions.view permission.", forbiddenSchema),
        404: jsonResponse("Agent permissions are not turned on for this organization.", notFoundSchema),
      },
    }),
    orgMemberRoute(),
    requireOrgPermission("agent_permissions.view"),
    async (c) => {
      const payload = c.get("organizationContext")
      if (!payload) return c.json({ error: "organization_not_found" }, 404)
      const supports = await editorSupport(c, payload)
      const visibility = policyVisibility(supports)
      const policies = await listAgentPermissionPolicies(payload.organization.id, supports.privateValueLayers)
      return c.json({
        everyone: {
          teamId: null,
          name: AGENT_PERMISSION_EVERYONE,
          memberCount: null,
          ...visibility.visiblePolicy(policies.everyone),
          updatedAt: serializeDate(policies.everyone.updatedAt),
        },
        teams: policies.teams.map((team) => ({
          teamId: team.teamId,
          name: team.teamName,
          memberCount: team.memberCount,
          ...visibility.visiblePolicy(team),
          updatedAt: serializeDate(team.updatedAt),
        })),
        canEdit: await hasPermission(c, "agent_permissions.manage"),
      })
    },
  )

  app.put(
    "/v1/agent-permissions/everyone",
    describeRoute({
      "x-mcp": false,
      tags: ["Agent Permissions"],
      summary: "Set everyone's agent permissions",
      description: "Replaces the agent permissions that apply to every member. A permission left out uses its default: Allow for existing permissions, Ask first without administrator authority for browser uploads and files sent to connected accounts. Members' apps pick up the change the next time they refresh their organization's settings. Requires the agent_permissions.manage permission with a recent sign-in. Browser upload settings are ignored and preserved unless the client sends X-OpenWork-Browser-Upload-Permissions: 1. The same rule applies to files sent to connected accounts (X-OpenWork-File-Send-Permissions: 1), Force OpenWork Sandbox (X-OpenWork-Sandbox-Only: 1), and Use OpenWork Sandbox (X-OpenWork-Sandbox-Modes: 1). While the sandbox rollout is off, new sandbox requirements are ignored and stored settings kept; removing a requirement is always accepted. Omitting privateValueRules from a capable client's replacement clears the list." + layersCapability,
      responses: {
        200: jsonResponse("Everyone's agent permissions saved.", agentPermissionPolicyResponseSchema),
        400: jsonResponse("A permission or pattern was not valid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
        403: jsonResponse("The caller needs the agent_permissions.manage permission and a recent sign-in.", forbiddenSchema),
        404: jsonResponse("Agent permissions are not turned on for this organization.", notFoundSchema),
      },
    }),
    orgMemberRoute(),
    requireOrgPermission("agent_permissions.manage"),
    jsonValidator(agentPermissionPolicyWriteSchema),
    async (c) => {
      const payload = c.get("organizationContext")
      if (!payload) return c.json({ error: "organization_not_found" }, 404)
      return savePolicy(c, payload, { teamId: null, ...c.req.valid("json"), capture: auditChangeCapture(c), supports: await editorSupport(c, payload) })
    },
  )

  app.put(
    "/v1/agent-permissions/teams/:teamId",
    describeRoute({
      "x-mcp": false,
      tags: ["Agent Permissions"],
      summary: "Set a team's agent permissions",
      description: "Replaces one team's overrides. A team's decision replaces everyone's for its members (the strictest wins when a member is in several teams that set one), and its allowed and blocked patterns add to everyone's. A permission left out inherits everyone's; saving no permissions removes the team's overrides. Requires the agent_permissions.manage permission with a recent sign-in. Browser upload settings are ignored and preserved unless the client sends X-OpenWork-Browser-Upload-Permissions: 1. Force OpenWork Sandbox requires X-OpenWork-Sandbox-Only: 1 and Use OpenWork Sandbox requires X-OpenWork-Sandbox-Modes: 1. New sandbox requirements are ignored while the sandbox rollout is off. Omitting privateValueRules from a capable client's replacement clears the list." + layersCapability,
      responses: {
        200: jsonResponse("The team's agent permissions saved.", agentPermissionPolicyResponseSchema),
        400: jsonResponse("A permission or pattern was not valid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
        403: jsonResponse("The caller needs the agent_permissions.manage permission and a recent sign-in.", forbiddenSchema),
        404: jsonResponse("The team was not found, or agent permissions are not turned on for this organization.", notFoundSchema),
      },
    }),
    orgMemberRoute(),
    requireOrgPermission("agent_permissions.manage"),
    paramValidator(teamParamsSchema),
    jsonValidator(agentPermissionPolicyWriteSchema),
    async (c) => {
      const payload = c.get("organizationContext")
      if (!payload) return c.json({ error: "organization_not_found" }, 404)
      const teamId = normalizeDenTypeId("team", c.req.valid("param").teamId)
      return savePolicy(c, payload, { teamId, ...c.req.valid("json"), capture: auditChangeCapture(c), supports: await editorSupport(c, payload) })
    },
  )

  app.delete(
    "/v1/agent-permissions/teams/:teamId",
    describeRoute({
      "x-mcp": false,
      tags: ["Agent Permissions"],
      summary: "Remove a team's agent permissions",
      description: "Removes one team's overrides, so its members get everyone's agent permissions. Idempotent. Requires the agent_permissions.manage permission with a recent sign-in. Browser upload overrides are preserved unless the client sends X-OpenWork-Browser-Upload-Permissions: 1. Force and Use requirements are preserved without their respective sandbox capability headers. A capable client's delete also clears this team's private-value rules." + layersCapability,
      responses: {
        204: emptyResponse("The team's overrides were removed."),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
        403: jsonResponse("The caller needs the agent_permissions.manage permission and a recent sign-in.", forbiddenSchema),
        404: jsonResponse("The team was not found, or agent permissions are not turned on for this organization.", notFoundSchema),
      },
    }),
    orgMemberRoute(),
    requireOrgPermission("agent_permissions.manage"),
    paramValidator(teamParamsSchema),
    async (c) => {
      const payload = c.get("organizationContext")
      if (!payload) return c.json({ error: "organization_not_found" }, 404)
      const permission = await requirePermission(c, "agent_permissions.manage")
      if (!permission.ok) return c.json(permission.response, orgAccessFailureStatus(permission.response), permissionFailureHeaders(permission.response))
      const team = await findOrganizationTeam(payload.organization.id, normalizeDenTypeId("team", c.req.valid("param").teamId))
      if (!team) return c.json({ error: "team_not_found" }, 404)
      const visibility = policyVisibility(await editorSupport(c, payload))
      await saveAgentPermissionPolicy({
        organizationId: payload.organization.id,
        teamId: team.id,
        settings: {},
        preserveKeys: visibility.preserveKeys,
        preserveRules: visibility.preserveRules,
        updatedByOrgMemberId: payload.currentMember.id,
        onChange: auditPolicyChange(auditChangeCapture(c), payload.organization.id, { kind: "team", teamId: team.id, teamName: team.name }),
      })
      return c.body(null, 204)
    },
  )
}
