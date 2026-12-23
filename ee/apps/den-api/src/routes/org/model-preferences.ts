import { and, eq, inArray } from "@openwork-ee/den-db/drizzle"
import { TeamTable } from "@openwork-ee/den-db/schema"
import { isDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import {
  experienceSchema,
  preferenceChangeSchema,
  preferenceReportSchema,
  preferenceRuleSchema,
  type Experience,
  type PreferenceChange,
  type PreferenceChoice,
} from "@openwork/types/den/model-preferences"
import type { Context, Hono } from "hono"
import { describeRoute } from "hono-openapi"
import { z } from "zod"
import { db } from "../../db.js"
import { requireFeature } from "../../features.js"
import { jsonValidator, orgMemberRoute, paramValidator, queryValidator, requireOrgPermission } from "../../middleware/index.js"
import { resolveChoices } from "../../model-preferences/catalog.js"
import { preferenceReport } from "../../model-preferences/report.js"
import { readRules, saveRules } from "../../model-preferences/store.js"
import { forbiddenSchema, invalidRequestSchema, jsonResponse, notFoundSchema, ssoRequiredSchema, unauthorizedSchema } from "../../openapi.js"
import { idParamSchema, orgAccessFailureStatus, permissionFailureHeaders, requirePermission, type OrgRouteVariables, type PermissionRouteContext } from "./shared.js"

const changeSchema = preferenceChangeSchema.refine(
  ({ teamIds }) => teamIds.every((id) => isDenTypeId("team", id)),
  { path: ["teamIds"], message: "Use organization team IDs." },
)
const reportQuerySchema = z.strictObject({ experience: experienceSchema.optional() })
const memberParamsSchema = idParamSchema("memberId", "member")
const rulesSchema = z.object({ rules: z.array(preferenceRuleSchema) })
const blockedMembersSchema = z.object({ error: z.literal("blocked_members"), report: preferenceReportSchema })
const modelInputErrorSchema = z.object({ error: z.enum(["unknown_model", "ambiguous_model"]) })
const modelSourceErrorSchema = z.object({ error: z.literal("model_source_unavailable") })
const featureDisabledSchema = z.object({ error: z.literal("feature_disabled"), feature: z.literal("experienceModelPreferences") })

const commonResponses = {
  400: jsonResponse("Invalid request.", invalidRequestSchema),
  401: jsonResponse("Authentication required.", unauthorizedSchema),
  403: jsonResponse("Permission or sign-in requirements were not met.", z.union([forbiddenSchema, ssoRequiredSchema])),
  404: jsonResponse("The organization, team or member was not found, or experience model preferences are off.", z.union([notFoundSchema, featureDisabledSchema])),
}
const changeResponses = {
  ...commonResponses,
  400: jsonResponse("Invalid request, unknown model or ambiguous model.", z.union([invalidRequestSchema, modelInputErrorSchema])),
  503: jsonResponse("The organization model catalog could not be verified.", modelSourceErrorSchema),
}

const featureGuard = requireFeature("experienceModelPreferences")
const requirePreferences: typeof featureGuard = (c, next) => {
  c.header("Cache-Control", "private, no-store")
  return featureGuard(c, next)
}

const reportAccess = [
  orgMemberRoute(),
  requireOrgPermission("inference.manage"),
  requireOrgPermission("teams.view"),
  requireOrgPermission("gateway_usage.view"),
  requireOrgPermission("gateway_limits.view"),
  requirePreferences,
] as const

type RouteContext = Pick<Context, "json"> & PermissionRouteContext

async function checkSlackVisibility(c: RouteContext, experience?: Experience) {
  if (experience !== undefined && experience !== "slack") return
  const result = await requirePermission(c, "connections.view")
  if (!result.ok) return c.json(result.response, orgAccessFailureStatus(result.response), permissionFailureHeaders(result.response))
}

async function changePreferences(c: RouteContext, change: PreferenceChange, save: boolean) {
  const denied = await checkSlackVisibility(c, change.experience)
  if (denied) return denied
  const context = c.get("organizationContext")
  if (!context) return c.json({ error: "organization_not_found" }, 404)
  const organizationId = context.organization.id

  if (change.teamIds.length > 0) {
    const teamIds = change.teamIds.map((id) => normalizeDenTypeId("team", id))
    const teams = await db.$primary.select({ id: TeamTable.id }).from(TeamTable).where(and(
      eq(TeamTable.organizationId, organizationId),
      inArray(TeamTable.id, teamIds),
    ))
    if (teams.length !== teamIds.length) return c.json({ error: "team_not_found" }, 404)
  }

  let models: PreferenceChoice[]
  try {
    models = change.models.length === 0 ? [] : await resolveChoices(organizationId, change.models)
  } catch (error) {
    if (error instanceof Error) {
      if (error.message === "unknown_model" || error.message === "ambiguous_model") return c.json({ error: error.message }, 400)
      if (error.message === "model_source_unavailable") return c.json({ error: error.message }, 503)
    }
    throw error
  }
  if (new Set(models.map(({ providerId, modelId }) => JSON.stringify([providerId, modelId]))).size !== models.length) {
    return c.json({ error: "invalid_request", message: "Choose each model only once.", details: [{ path: ["models"], message: "Choose each model only once." }] }, 400)
  }

  const report = { ...await preferenceReport(organizationId, { experience: change.experience, change, models }), saved: false }
  if (!save) return c.json(report)
  const blocked = report.members.some(({ decisions }) => decisions.some(({ status }) => status === "blocked" || status === "unverified"))
  if (blocked && change.allowBlocked !== true) return c.json({ error: "blocked_members", report }, 409)

  try {
    await saveRules(organizationId, change, models)
  } catch (error) {
    if (error instanceof Error && error.message === "team_not_found") return c.json({ error: "team_not_found" }, 404)
    throw error
  }
  return c.json({ ...report, saved: true })
}

export function registerOrgModelPreferenceRoutes<T extends { Variables: OrgRouteVariables }>(app: Hono<T>) {
  app.get(
    "/v1/org/model-preferences",
    describeRoute({
      "x-mcp": false,
      tags: ["Organizations"],
      summary: "List experience model preference rules",
      description: "Returns the organization's ordered Gateway model lists, including team overrides. A missing rule means the scope inherits its default.",
      responses: { 200: jsonResponse("Model preference rules returned.", rulesSchema), ...commonResponses },
    }),
    orgMemberRoute(),
    requireOrgPermission("inference.view"),
    requirePreferences,
    async (c) => c.json({ rules: await readRules(c.get("organizationContext").organization.id) }),
  )

  app.post(
    "/v1/org/model-preferences/preview",
    describeRoute({
      "x-mcp": false,
      tags: ["Organizations"],
      summary: "Preview experience model preferences for affected organization members",
      description: "Checks a proposed change without saving it. An empty list of teams selects the organization baseline. An empty list of models removes the rule.",
      responses: { 200: jsonResponse("Proposed model preferences evaluated.", preferenceReportSchema), ...changeResponses },
    }),
    ...reportAccess,
    jsonValidator(changeSchema),
    async (c) => changePreferences(c, c.req.valid("json"), false),
  )

  app.put(
    "/v1/org/model-preferences",
    describeRoute({
      "x-mcp": false,
      tags: ["Organizations"],
      summary: "Save experience model preferences",
      description: "Requires a recent sign-in. Rechecks the proposed change before saving. If it leaves members blocked or unverified, set allowBlocked to acknowledge the impact. Saving does not grant model access.",
      responses: {
        200: jsonResponse("Model preference rules saved and their effect returned.", preferenceReportSchema),
        ...changeResponses,
        409: jsonResponse("Members would be blocked or unverified. The rules were not saved.", blockedMembersSchema),
      },
    }),
    ...reportAccess,
    jsonValidator(changeSchema),
    async (c) => changePreferences(c, c.req.valid("json"), true),
  )

  app.get(
    "/v1/org/model-preferences/members/:memberId",
    describeRoute({
      "x-mcp": false,
      tags: ["Organizations"],
      summary: "Explain effective model preferences for an organization member",
      description: "Shows the effective list source, skipped candidates, eligibility and applicable spending limits. Filter by experience to inspect one default.",
      responses: { 200: jsonResponse("Member model preferences evaluated.", preferenceReportSchema), ...commonResponses },
    }),
    ...reportAccess,
    paramValidator(memberParamsSchema),
    queryValidator(reportQuerySchema),
    async (c) => {
      const { experience } = c.req.valid("query")
      const denied = await checkSlackVisibility(c, experience)
      if (denied) return denied
      const memberId = normalizeDenTypeId("member", c.req.valid("param").memberId)
      const report = await preferenceReport(c.get("organizationContext").organization.id, { memberId, experience })
      if (report.members.length === 0) return c.json({ error: "member_not_found" }, 404)
      return c.json(report)
    },
  )

  app.get(
    "/v1/org/model-preferences/validate",
    describeRoute({
      "x-mcp": false,
      tags: ["Organizations"],
      summary: "Validate effective model preferences for organization members",
      description: "Evaluates active members against their current teams, grants, credentials and spending limits. Omit experience to check all five defaults.",
      responses: { 200: jsonResponse("Organization model preferences evaluated.", preferenceReportSchema), ...commonResponses },
    }),
    ...reportAccess,
    queryValidator(reportQuerySchema),
    async (c) => {
      const { experience } = c.req.valid("query")
      const denied = await checkSlackVisibility(c, experience)
      if (denied) return denied
      return c.json(await preferenceReport(c.get("organizationContext").organization.id, { experience }))
    },
  )
}
