import { normalizeDenTypeId, type DenTypeId } from "@openwork-ee/utils/typeid"
import {
  defaultModelOptionsSchema,
  defaultModelSettingsSchema,
  defaultModelWriteSchema,
  sameDefaultModel,
  type DefaultModelChoice,
} from "@openwork/types/den/default-model"
import type { Hono } from "hono"
import { describeRoute } from "hono-openapi"
import { z } from "zod"
import {
  checkDefaultModelChoice,
  findOrganizationTeamForDefaultModel,
  listDefaultModelOptions,
  listDefaultModelSettings,
  saveDefaultModel,
} from "../../default-model.js"
import { jsonValidator, orgMemberRoute, paramValidator, requireOrgPermission } from "../../middleware/index.js"
import { forbiddenSchema, invalidRequestSchema, jsonResponse, notFoundSchema, unauthorizedSchema } from "../../openapi.js"
import { isDuplicateEntry, type ResourceActionContext } from "./declarative.js"
import { auditChangeCapture, type AuditChangeCapture } from "../../audit/request-capture.js"
import type { OrgRouteVariables } from "./shared.js"
import { hasPermission, idParamSchema, type PermissionRouteContext } from "./shared.js"

const unknownModelSchema = z
  .object({ error: z.literal("unknown_model"), message: z.string() })
  .meta({ ref: "DefaultModelUnknownModelError" })
const sourceUnavailableSchema = z
  .object({ error: z.literal("model_source_unavailable"), message: z.string() })
  .meta({ ref: "DefaultModelSourceUnavailableError" })

export const UNKNOWN_DEFAULT_MODEL_MESSAGE = "That model isn't one your organization has. Choose one from the list."
export const DEFAULT_MODEL_SOURCE_UNAVAILABLE_MESSAGE = "That model's provider can't be checked right now. Try again in a minute."

const notFound = jsonResponse("The organization or team was not found, or the organization default model is off.", notFoundSchema)
const teamParamsSchema = idParamSchema("teamId", "team")

type SaveContext = ResourceActionContext & PermissionRouteContext

async function settingsView(c: SaveContext, organizationId: DenTypeId<"organization">) {
  return { ...await listDefaultModelSettings(organizationId), canEdit: await hasPermission(c, "inference.manage") }
}

async function save(c: SaveContext, input: { teamId: DenTypeId<"team"> | null; model: DefaultModelChoice | null; locked?: boolean }, capture: AuditChangeCapture | null) {
  const payload = c.get("organizationContext")
  if (!payload) return c.json({ error: "organization_not_found" }, 404)
  const organizationId = payload.organization.id
  if (input.locked !== undefined && (input.teamId || (!input.model && input.locked))) return c.json({ error: "invalid_request" }, 400)
  if (input.locked !== undefined && !payload.features.chatModelDefaults) return c.json({ error: "feature_disabled" }, 404)
  if (input.teamId && !await findOrganizationTeamForDefaultModel(organizationId, input.teamId)) {
    return c.json({ error: "team_not_found" }, 404)
  }
  const unlock = input.locked === false && sameDefaultModel(input.model, (await listDefaultModelSettings(organizationId)).everyone)
  if (input.model && !unlock) {
    const check = checkDefaultModelChoice(input.model, await listDefaultModelOptions(organizationId))
    if (check === "unknown_model") return c.json({ error: "unknown_model" as const, message: UNKNOWN_DEFAULT_MODEL_MESSAGE }, 400)
    if (check === "source_unavailable") return c.json({ error: "model_source_unavailable" as const, message: DEFAULT_MODEL_SOURCE_UNAVAILABLE_MESSAGE }, 503)
  }
  const write = () => saveDefaultModel({ organizationId, ...input, capture, updatedByOrgMemberId: payload.currentMember.id })
  try {
    await write()
  } catch (error) {
    if (!isDuplicateEntry(error)) throw error
    await write()
  }
  return c.json(await settingsView(c, organizationId))
}

const writeResponses = {
  200: jsonResponse("Default models saved.", defaultModelSettingsSchema),
  400: jsonResponse("The model is not one the organization has, or the request was invalid.", z.union([unknownModelSchema, invalidRequestSchema])),
  401: jsonResponse("Authentication required.", unauthorizedSchema),
  403: jsonResponse("The caller lacks the Manage OpenWork Models permission or needs to sign in again.", forbiddenSchema),
  404: notFound,
  503: jsonResponse("The model's provider could not be read to check the model.", sourceUnavailableSchema),
}

export function registerOrgDefaultModelRoutes<T extends { Variables: OrgRouteVariables }>(app: Hono<T>) {
  app.get(
    "/v1/org/default-model",
    describeRoute({
      "x-mcp": true,
      tags: ["Organizations"],
      summary: "Get default models",
      description:
        "Returns the model new desktop chats start with on the OpenCode v2 engine: the organization default (null for none) and each team's override (null when the team uses the organization default), teams by name. A member on several teams whose overrides differ starts on the organization default; conflictingMemberCount counts them per team. Members can still change the model in each chat. Requires the View OpenWork Models settings permission and the Organization default model feature.",
      responses: {
        200: jsonResponse("Default models returned.", defaultModelSettingsSchema),
        401: jsonResponse("Authentication required.", unauthorizedSchema),
        403: jsonResponse("The caller lacks the View OpenWork Models settings permission.", forbiddenSchema),
        404: notFound,
      },
    }),
    orgMemberRoute(),
    requireOrgPermission("inference.view"),
    async (c) => {
      c.header("Cache-Control", "no-store")
      return c.json(await settingsView(c, c.get("organizationContext").organization.id))
    },
  )

  app.get(
    "/v1/org/default-model/options",
    describeRoute({
      "x-mcp": true,
      tags: ["Organizations"],
      summary: "List models for the default model",
      description:
        "Lists every model the organization can choose as a default, read live from what it has set up: OpenWork Models, the AI Gateway's providers and models, and the organization's own providers. A source that cannot be read is named in unavailableSources and its models are left out. Requires the View OpenWork Models settings permission and the Organization default model feature.",
      responses: {
        200: jsonResponse("Models returned.", defaultModelOptionsSchema),
        401: jsonResponse("Authentication required.", unauthorizedSchema),
        403: jsonResponse("The caller lacks the View OpenWork Models settings permission.", forbiddenSchema),
        404: notFound,
      },
    }),
    orgMemberRoute(),
    requireOrgPermission("inference.view"),
    async (c) => {
      c.header("Cache-Control", "no-store")
      return c.json(await listDefaultModelOptions(c.get("organizationContext").organization.id))
    },
  )

  app.put(
    "/v1/org/default-model/everyone",
    describeRoute({
      "x-mcp": true,
      tags: ["Organizations"],
      summary: "Set the organization default model",
      description:
        "Sets Everyone's default for new chats. With chat model defaults enabled, locked takes priority over team, personal, workspace and project defaults. Members may still change the model in a chat. A null model clears the default and lock. Requires the Manage OpenWork Models permission and a recent sign-in.",
      responses: writeResponses,
    }),
    orgMemberRoute(),
    requireOrgPermission("inference.manage"),
    jsonValidator(defaultModelWriteSchema),
    async (c) => save(c, { teamId: null, ...c.req.valid("json") }, auditChangeCapture(c)),
  )

  app.put(
    "/v1/org/default-model/teams/:teamId",
    describeRoute({
      "x-mcp": true,
      tags: ["Organizations"],
      summary: "Set a team's default model",
      description:
        "Overrides the model new desktop chats start with for one team's members; null makes the team use the organization default again. A member on several teams whose overrides differ starts on the organization default. Only models the organization has are accepted. Requires the Manage OpenWork Models permission, a recent sign-in and the Organization default model feature.",
      responses: writeResponses,
    }),
    orgMemberRoute(),
    requireOrgPermission("inference.manage"),
    paramValidator(teamParamsSchema),
    jsonValidator(defaultModelWriteSchema),
    async (c) => save(c, { teamId: normalizeDenTypeId("team", c.req.valid("param").teamId), ...c.req.valid("json") }, auditChangeCapture(c)),
  )
}
