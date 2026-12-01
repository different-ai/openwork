import {
  MANAGED_OPENCODE_CONFIG_MAX_BYTES,
  MANAGED_OPENCODE_CONFIG_MAX_PER_ORGANIZATION,
  MANAGED_OPENCODE_CONFIG_REPLACED_PERMISSIONS,
  managedOpencodeConfigAssignmentSchema,
  managedOpencodeConfigMemberStatusSchema,
  managedOpencodeConfigNameSchema,
  managedOpencodeConfigRecordSchema,
} from "@openwork/types/den/managed-opencode-config"
import type { Hono } from "hono"
import { bodyLimit } from "hono/body-limit"
import { describeRoute } from "hono-openapi"
import { z } from "zod"
import { addAuditRequestResource } from "../../audit/request-capture.js"
import { requireFeature } from "../../features.js"
import {
  assignManagedOpencodeConfig,
  listManagedOpencodeConfigs,
  managedOpencodeConfigStatus,
  publishManagedOpencodeConfig,
  readManagedOpencodeConfig,
  removeManagedOpencodeConfig,
  unassignManagedOpencodeConfig,
} from "../../managed-opencode-configs.js"
import { jsonValidator, orgMemberRoute, paramValidator, queryValidator, requireOrgPermission } from "../../middleware/index.js"
import { denTypeIdSchema, forbiddenSchema, jsonResponse, notFoundSchema, unauthorizedSchema } from "../../openapi.js"
import type { OrgRouteVariables } from "./shared.js"

const base = "/v1/org/opencode-configs"
const assignmentsBase = "/v1/org/opencode-config-assignments"
const statusPath = "/v1/org/opencode-config-status"
const OFF = "Managed OpenCode config is not turned on for this organization."
const REQUEST_LIMIT = MANAGED_OPENCODE_CONFIG_MAX_BYTES * 2

const errorSchema = z.object({ error: z.string(), message: z.string() })
const issueSchema = z.object({ path: z.string(), message: z.string() })
const invalidConfigSchema = z.object({ error: z.literal("invalid_config"), message: z.string(), issues: z.array(issueSchema) }).meta({ ref: "ManagedOpencodeConfigInvalid" })

const nameParamsSchema = z.object({ name: managedOpencodeConfigNameSchema })
const targetSchema = z.union([
  z.strictObject({ everyone: z.literal(true) }),
  z.strictObject({ teamId: denTypeIdSchema("team") }),
  z.strictObject({ memberId: denTypeIdSchema("member") }),
])
const publishBodySchema = z.strictObject({
  config: z.record(z.string(), z.unknown()),
}).meta({ ref: "ManagedOpencodeConfigPublishRequest" })
const assignBodySchema = z.strictObject({
  config: managedOpencodeConfigNameSchema,
  target: targetSchema,
  lock: z.boolean().optional(),
}).meta({ ref: "ManagedOpencodeConfigAssignRequest" })
const unassignBodySchema = z.strictObject({ target: targetSchema }).meta({ ref: "ManagedOpencodeConfigUnassignRequest" })
const statusQuerySchema = z.object({ config: managedOpencodeConfigNameSchema.optional() })

const listResponseSchema = z.object({
  configs: z.array(managedOpencodeConfigRecordSchema),
  assignments: z.array(managedOpencodeConfigAssignmentSchema),
  replaces: z.array(z.string()),
}).meta({ ref: "ManagedOpencodeConfigListResponse" })
const publishResponseSchema = z.object({
  result: z.enum(["created", "updated", "unchanged"]),
  config: managedOpencodeConfigRecordSchema,
}).meta({ ref: "ManagedOpencodeConfigPublishResponse" })
const readResponseSchema = z.object({
  config: managedOpencodeConfigRecordSchema,
  content: z.record(z.string(), z.unknown()),
  assignments: z.array(managedOpencodeConfigAssignmentSchema),
}).meta({ ref: "ManagedOpencodeConfigReadResponse" })
const removeResponseSchema = z.object({ result: z.enum(["removed", "not_found"]) }).meta({ ref: "ManagedOpencodeConfigRemoveResponse" })
const assignResponseSchema = z.object({
  result: z.enum(["assigned", "replaced", "updated", "exists"]),
  replaced: z.string().nullable(),
  assignment: managedOpencodeConfigAssignmentSchema,
}).meta({ ref: "ManagedOpencodeConfigAssignResponse" })
const unassignResponseSchema = z.object({
  result: z.enum(["unassigned", "not_assigned"]),
  config: z.string().nullable(),
}).meta({ ref: "ManagedOpencodeConfigUnassignResponse" })
const statusResponseSchema = z.object({ members: z.array(managedOpencodeConfigMemberStatusSchema) }).meta({ ref: "ManagedOpencodeConfigStatusResponse" })

const readErrors = {
  401: jsonResponse("Sign in required.", unauthorizedSchema),
  403: jsonResponse("The caller needs the agent_permissions.view permission.", forbiddenSchema),
  404: jsonResponse("Managed OpenCode config is off, or there is no config with this name in this organization.", notFoundSchema),
}
const changeErrors = {
  401: jsonResponse("Sign in required.", unauthorizedSchema),
  403: jsonResponse("The caller needs the agent_permissions.manage permission and a recent sign-in.", forbiddenSchema),
  404: jsonResponse("Managed OpenCode config is off, or the config, team or member is not in this organization.", notFoundSchema),
}
const assignRefusals = {
  config_not_found: { status: 404, error: "config_not_found", message: "There is no config with this name. Publish it first." },
  team_not_found: { status: 404, error: "team_not_found", message: "Team not found in this organization." },
  member_not_found: { status: 404, error: "member_not_found", message: "Member not found in this organization." },
  member_not_joined: { status: 409, error: "member_not_joined", message: "This person has not accepted their invitation yet. Assign the config after they join." },
} as const

function unlocked<T extends { locked: boolean }>(rows: readonly T[], lockEnabled: boolean): T[] {
  return lockEnabled ? [...rows] : rows.map((row) => ({ ...row, locked: false }))
}

function targetOf(target: z.infer<typeof targetSchema>) {
  if ("teamId" in target) return { teamId: target.teamId }
  if ("memberId" in target) return { memberId: target.memberId }
  return { everyone: true as const }
}

export function registerOrgOpencodeConfigRoutes<T extends { Variables: OrgRouteVariables }>(app: Hono<T>) {
  app.get(base, describeRoute({
    tags: ["Agent Permissions"], operationId: "listManagedOpencodeConfigs",
    summary: "List managed OpenCode configs",
    description: "The OpenCode config files this organization has published and who each is assigned to. File contents are not included. Requires Managed OpenCode config and agent_permissions.view.",
    responses: { 200: jsonResponse("Configs and assignments returned.", listResponseSchema), ...readErrors },
  }), orgMemberRoute(), requireFeature("managedOpencodeConfig", OFF), requireOrgPermission("agent_permissions.view"), async (c) => {
    c.header("Cache-Control", "no-store")
    const context = c.get("organizationContext")
    if (!context) return c.json({ error: "organization_not_found" }, 404)
    const listed = await listManagedOpencodeConfigs(context.organization.id)
    return c.json({ ...listed, assignments: unlocked(listed.assignments, context.features.managedOpencodeConfigLock === true), replaces: [...MANAGED_OPENCODE_CONFIG_REPLACED_PERMISSIONS] })
  })

  app.get(statusPath, describeRoute({
    tags: ["Agent Permissions"], operationId: "getManagedOpencodeConfigStatus",
    summary: "See which members have a managed OpenCode config applied",
    description: "One row per current member a managed config applies to: the config, how it reached them (their own assignment, a team or everyone), and whether their desktop app has applied the current version (applied), received it without confirming (delivered), last received an older version or another config (outdated), or has not asked yet (waiting). Status is per member, from the desktop that asked most recently. Requires Managed OpenCode config and agent_permissions.view.",
    responses: { 200: jsonResponse("Member status returned.", statusResponseSchema), ...readErrors },
  }), orgMemberRoute(), requireFeature("managedOpencodeConfig", OFF), requireOrgPermission("agent_permissions.view"), queryValidator(statusQuerySchema), async (c) => {
    c.header("Cache-Control", "no-store")
    const context = c.get("organizationContext")
    if (!context) return c.json({ error: "organization_not_found" }, 404)
    return c.json({ members: unlocked(await managedOpencodeConfigStatus(context.organization.id, c.req.valid("query").config), context.features.managedOpencodeConfigLock === true) })
  })

  app.post(assignmentsBase, describeRoute({
    tags: ["Agent Permissions"], operationId: "assignManagedOpencodeConfig",
    summary: "Assign a managed OpenCode config",
    description: "Assigns one published config to everyone, one team or one current member. Each of those has at most one config, so assigning another replaces it. A member's own assignment wins over a team's, and a team's over everyone's. For the members it reaches, the file replaces the command, file edit, outside folder, web search and local skill rules of Agent permissions. Requires Managed OpenCode config and agent_permissions.manage with a recent sign-in.",
    responses: {
      200: jsonResponse("Assigned, replaced, or already assigned.", assignResponseSchema),
      ...changeErrors,
      409: jsonResponse("The member has not joined yet.", errorSchema),
    },
  }), orgMemberRoute(), requireFeature("managedOpencodeConfig", OFF), requireOrgPermission("agent_permissions.manage"), jsonValidator(assignBodySchema), async (c) => {
    c.header("Cache-Control", "no-store")
    const context = c.get("organizationContext")
    if (!context) return c.json({ error: "organization_not_found" }, 404)
    const body = c.req.valid("json")
    const lockEnabled = context.features.managedOpencodeConfigLock === true
    if (body.lock === true && !lockEnabled) {
      return c.json({ error: "feature_disabled", feature: "managedOpencodeConfigLock", message: "Locking a managed OpenCode config is not turned on for this organization. Nothing was assigned." }, 404)
    }
    const outcome = await assignManagedOpencodeConfig({
      organizationId: context.organization.id,
      name: body.config,
      target: targetOf(body.target),
      actorMemberId: context.currentMember.id,
      ...(lockEnabled && body.lock !== undefined ? { lock: body.lock } : {}),
    })
    if (!outcome.ok) {
      const refusal = assignRefusals[outcome.reason]
      return c.json({ error: refusal.error, message: refusal.message }, refusal.status)
    }
    if (outcome.assignment.teamId) addAuditRequestResource(c, { type: "team", id: outcome.assignment.teamId })
    if (outcome.assignment.memberId) addAuditRequestResource(c, { type: "member", id: outcome.assignment.memberId })
    return c.json({ result: outcome.result, replaced: outcome.replaced, assignment: { ...outcome.assignment, locked: lockEnabled && outcome.assignment.locked } })
  })

  app.post(`${assignmentsBase}/remove`, describeRoute({
    tags: ["Agent Permissions"], operationId: "unassignManagedOpencodeConfig",
    summary: "Unassign a managed OpenCode config",
    description: "Removes the config assigned to everyone, one team or one member. Members it no longer reaches go back to Agent permissions in full the next time their desktop app checks in. Removing an assignment that is not there answers not_assigned. Requires Managed OpenCode config and agent_permissions.manage with a recent sign-in.",
    responses: { 200: jsonResponse("Unassigned, or nothing was assigned.", unassignResponseSchema), ...changeErrors },
  }), orgMemberRoute(), requireFeature("managedOpencodeConfig", OFF), requireOrgPermission("agent_permissions.manage"), jsonValidator(unassignBodySchema), async (c) => {
    c.header("Cache-Control", "no-store")
    const context = c.get("organizationContext")
    if (!context) return c.json({ error: "organization_not_found" }, 404)
    const target = targetOf(c.req.valid("json").target)
    const outcome = await unassignManagedOpencodeConfig({ organizationId: context.organization.id, target })
    if (outcome.result === "unassigned") {
      if ("teamId" in target) addAuditRequestResource(c, { type: "team", id: target.teamId })
      if ("memberId" in target) addAuditRequestResource(c, { type: "member", id: target.memberId })
      addAuditRequestResource(c, { type: "managed_opencode_config", id: outcome.configId })
    }
    return c.json({ result: outcome.result, config: outcome.config })
  })

  app.put(`${base}/:name`, describeRoute({
    tags: ["Agent Permissions"], operationId: "publishManagedOpencodeConfig",
    summary: "Publish a managed OpenCode config",
    description: `Stores an OpenCode config file under a name, or replaces the one already stored under it. Publishing the same content again changes nothing and answers unchanged; new content raises the version and reaches assigned members the next time their desktop app checks in. The file uses the current OpenCode format and may hold any of its keys. Provider ids and MCP server names that OpenWork uses itself are refused, and so are the OpenCode v1 key names. Up to ${MANAGED_OPENCODE_CONFIG_MAX_BYTES} bytes and ${MANAGED_OPENCODE_CONFIG_MAX_PER_ORGANIZATION} configs per organization. Requires Managed OpenCode config and agent_permissions.manage with a recent sign-in.`,
    responses: {
      200: jsonResponse("Created, updated, or unchanged.", publishResponseSchema),
      400: jsonResponse("The file is not a valid managed config. Nothing was stored.", invalidConfigSchema),
      ...changeErrors,
      409: jsonResponse("The organization already has the most configs it can hold.", errorSchema),
      413: jsonResponse("The request is too large.", errorSchema),
    },
  }), orgMemberRoute(), requireFeature("managedOpencodeConfig", OFF), requireOrgPermission("agent_permissions.manage"),
  bodyLimit({ maxSize: REQUEST_LIMIT, onError: (c) => c.json({ error: "too_large", message: `The file is larger than ${MANAGED_OPENCODE_CONFIG_MAX_BYTES} bytes.` }, 413) }),
  paramValidator(nameParamsSchema), jsonValidator(publishBodySchema), async (c) => {
    c.header("Cache-Control", "no-store")
    const context = c.get("organizationContext")
    if (!context) return c.json({ error: "organization_not_found" }, 404)
    const outcome = await publishManagedOpencodeConfig({
      organizationId: context.organization.id,
      name: c.req.valid("param").name,
      document: c.req.valid("json").config,
      actorMemberId: context.currentMember.id,
    })
    if (!outcome.ok) {
      if (outcome.reason === "too_many") {
        return c.json({ error: "too_many_configs", message: `An organization can hold ${MANAGED_OPENCODE_CONFIG_MAX_PER_ORGANIZATION} configs. Remove one first.` }, 409)
      }
      return c.json({ error: "invalid_config" as const, message: "The file is not a valid managed config. Nothing was stored.", issues: outcome.issues }, 400)
    }
    addAuditRequestResource(c, { type: "managed_opencode_config", id: outcome.config.id, relationship: "target" })
    return c.json({ result: outcome.result, config: outcome.config })
  })

  app.get(`${base}/:name`, describeRoute({
    tags: ["Agent Permissions"], operationId: "getManagedOpencodeConfig",
    summary: "Read a managed OpenCode config",
    description: "One published config with its file contents and who it is assigned to. Requires Managed OpenCode config and agent_permissions.view.",
    responses: { 200: jsonResponse("Config returned.", readResponseSchema), ...readErrors },
  }), orgMemberRoute(), requireFeature("managedOpencodeConfig", OFF), requireOrgPermission("agent_permissions.view"), paramValidator(nameParamsSchema), async (c) => {
    c.header("Cache-Control", "no-store")
    const context = c.get("organizationContext")
    if (!context) return c.json({ error: "organization_not_found" }, 404)
    const found = await readManagedOpencodeConfig(context.organization.id, c.req.valid("param").name)
    if (!found) return c.json({ error: "config_not_found", message: "There is no config with this name." }, 404)
    addAuditRequestResource(c, { type: "managed_opencode_config", id: found.config.id, relationship: "target" })
    return c.json({ ...found, assignments: unlocked(found.assignments, context.features.managedOpencodeConfigLock === true) })
  })

  app.delete(`${base}/:name`, describeRoute({
    tags: ["Agent Permissions"], operationId: "removeManagedOpencodeConfig",
    summary: "Remove a managed OpenCode config",
    description: "Deletes a published config that is assigned to nobody. A config that is still assigned is refused, so no member loses their rules by accident: unassign it first. Removing a name that is not there answers not_found. Requires Managed OpenCode config and agent_permissions.manage with a recent sign-in.",
    responses: {
      200: jsonResponse("Removed, or was not there.", removeResponseSchema),
      ...changeErrors,
      409: jsonResponse("The config is still assigned. Nothing was removed.", errorSchema),
    },
  }), orgMemberRoute(), requireFeature("managedOpencodeConfig", OFF), requireOrgPermission("agent_permissions.manage"), paramValidator(nameParamsSchema), async (c) => {
    c.header("Cache-Control", "no-store")
    const context = c.get("organizationContext")
    if (!context) return c.json({ error: "organization_not_found" }, 404)
    const outcome = await removeManagedOpencodeConfig(context.organization.id, c.req.valid("param").name)
    if (!outcome.ok) {
      return c.json({ error: "still_assigned", message: `This config is still assigned in ${outcome.assignments} ${outcome.assignments === 1 ? "place" : "places"}. Unassign it first. Nothing was removed.` }, 409)
    }
    if (outcome.configId) addAuditRequestResource(c, { type: "managed_opencode_config", id: outcome.configId, relationship: "target" })
    return c.json({ result: outcome.result })
  })
}
