import {
  CONFIG_APPLY_RUN_STATUSES,
  CONFIG_BLOB_MAX_BYTES,
  CONFIG_CHANGE_REQUEST_SOURCES,
  CONFIG_CHANGE_REQUEST_STATUSES,
  CONFIG_IMPORT_MODES,
  CONFIG_PLAN_OPS,
  CONFIG_SKILL_FILE_MAX_BYTES,
  approveConfigChangeRequestSchema,
  configAreaKeySchema,
  configBlobSettingsPatchSchema,
  configDecisionsFileSchema,
  configDecisionsSchema,
  configDeploymentSchema,
  configSecretInputsSchema,
  configSkillFilesCheckRequestSchema,
  configSkillFilesCheckResponseSchema,
  createConfigChangeRequestSchema,
} from "@openwork/types/den/config-blobs"
import type { PermissionKey } from "@openwork/types/den/permissions"
import type { Hono, MiddlewareHandler } from "hono"
import { bodyLimit } from "hono/body-limit"
import { describeRoute } from "hono-openapi"
import { z } from "zod"
import type { DenApiKeySession } from "../../api-keys.js"
import {
  ConfigBlobError,
  approveChangeRequest,
  cancelChangeRequest,
  checkConfigSkillFiles,
  describeAreas,
  downloadBeforeSnapshot,
  dryRunChangeRequest,
  exportConfigDownload,
  getApplyRunDetail,
  getChangeRequestDetail,
  getChangeRequestPlan,
  getConfigBlobSettings,
  listChangeRequestSummaries,
  parseAreaList,
  requestApply,
  revertChangeRequest,
  submitChangeRequest,
  updateConfigBlobSettings,
  uploadConfigSkillFile,
  getDecisionsFile,
  replayDecisionsFile,
  updateDecisions,
  updateInputs,
  type ConfigCaller,
  type ConfigOrganization,
} from "../../config-blobs/service.js"
import type { ConfigDownloadPayload } from "../../config-blobs/archive.js"
import { configBlobJsonSchema } from "../../config-blobs/json-schema.js"
import { allowConfigTokenSecrets, apiKeyHasConfigScope, getConfigTokenAreas, requireConfigScope } from "../../config-blobs/token.js"
import { jsonValidator, orgMemberRoute, paramValidator, publicRoute, queryValidator, requireOrgPermission } from "../../middleware/index.js"
import { refuseMachineSecrets } from "../../middleware/refuse-machine-secrets.js"
import { checkFreshPrivilegedSession, organizationPrivilegedSessionMaxAgeMs } from "../../privileged-session.js"
import { primaryReadsMiddleware } from "../../read-routing.js"
import { denTypeIdSchema, forbiddenSchema, invalidRequestSchema, jsonResponse, unauthorizedSchema } from "../../openapi.js"
import type { AuthContextVariables } from "../../session.js"
import {
  idParamSchema,
  memberPermissionsForRequest,
  orgAccessFailureStatus,
  permissionFailureHeaders,
  requirePermission,
  type OrgRouteVariables,
  type PermissionRouteContext,
} from "./shared.js"

const BASE = "/v1/config-blobs"
const TAGS = ["Config blobs"]

const errorSchema = z.object({ error: z.string(), message: z.string().optional() }).passthrough().meta({ ref: "ConfigBlobError" })
const notFoundSchema = z.object({ error: z.string() }).meta({ ref: "ConfigBlobNotFound" })

const planSummarySchema = z.object(Object.fromEntries([...CONFIG_PLAN_OPS, "blocking"].map((key) => [key, z.number().int()]))).meta({ ref: "ConfigPlanSummary" })

const changeRequestSchema = z.object({
  id: z.string(),
  status: z.enum(CONFIG_CHANGE_REQUEST_STATUSES),
  title: z.string().nullable(),
  mode: z.enum(CONFIG_IMPORT_MODES),
  source: z.enum(CONFIG_CHANGE_REQUEST_SOURCES),
  sourceOrganization: z.object({ id: z.string(), slug: z.string(), name: z.string() }).nullable(),
  sourceDeployment: configDeploymentSchema.nullable(),
  areas: z.array(configAreaKeySchema),
  summary: planSummarySchema.nullable(),
  planHash: z.string().nullable(),
  approvals: z.array(z.object({ memberId: z.string(), name: z.string().nullable(), at: z.string().datetime() })),
  autoApply: z.boolean(),
  createdBy: z.object({ memberId: z.string().nullable(), name: z.string().nullable(), apiKeyName: z.string().nullable() }),
  revertsChangeRequestId: z.string().nullable(),
  revertedByChangeRequestId: z.string().nullable(),
  errors: z.array(z.string()),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  appliedAt: z.string().datetime().nullable(),
}).meta({ ref: "ConfigChangeRequest" })

const planSchema = z.object({
  planHash: z.string(),
  mode: z.enum(CONFIG_IMPORT_MODES),
  summary: planSummarySchema,
  areas: z.array(z.object({ area: configAreaKeySchema, label: z.string(), items: z.array(z.record(z.string(), z.unknown())), reviewNote: z.string().optional() })),
  issues: z.array(z.object({ level: z.enum(["error", "warning", "info"]), message: z.string(), area: configAreaKeySchema.optional() })),
  refTargets: z.array(z.object({ area: configAreaKeySchema, items: z.array(z.object({ id: z.string(), name: z.string() })) })).optional(),
}).meta({ ref: "ConfigPlan" })

const applyStepSchema = z.object({
  action: z.enum(["create", "update", "delete", "add", "remove", "set", "keep"]),
  target: z.string(),
  detail: z.string().optional(),
}).meta({ ref: "ConfigApplyStep" })

const applyFailureSchema = z.object({
  code: z.string(),
  message: z.string(),
  field: z.string().optional(),
  step: applyStepSchema.optional(),
  status: z.number().int().optional(),
}).meta({ ref: "ConfigApplyFailure" })

const applyItemStatuses = ["applied", "noop", "failed", "not_reached", "skipped"] as const

const reportSchema = z.object({
  runId: z.string(),
  attempt: z.number().int(),
  status: z.enum(CONFIG_APPLY_RUN_STATUSES),
  startedAt: z.string().datetime(),
  finishedAt: z.string().datetime().nullable(),
  requestedBy: z.object({ memberId: z.string().nullable(), name: z.string().nullable(), apiKeyName: z.string().nullable() }).nullable(),
  runsAs: z.object({ memberId: z.string(), name: z.string().nullable() }).nullable(),
  counts: z.object(Object.fromEntries(applyItemStatuses.map((key) => [key, z.number().int()]))),
  failure: z.object({ area: configAreaKeySchema, ref: z.string(), name: z.string(), failure: applyFailureSchema }).nullable(),
  items: z.array(z.object({
    area: configAreaKeySchema, ref: z.string(), name: z.string(), op: z.enum(CONFIG_PLAN_OPS), localId: z.string().nullable(),
    status: z.enum(applyItemStatuses), steps: z.array(applyStepSchema), warnings: z.array(z.string()),
    failure: applyFailureSchema.optional(), irreversible: z.array(z.string()),
    startedAt: z.string().datetime().nullable(), durationMs: z.number().int().nullable(), error: z.string().optional(),
  })),
  warnings: z.array(z.string()),
  afterRevs: z.record(z.string(), z.string()).optional(),
  automationReviewSkips: z.array(z.object({ reason: z.string(), count: z.number().int(), alreadyImported: z.boolean() })).optional(),
}).meta({ ref: "ConfigApplyReport" })

const blobSchema = z.object({
  $schema: z.string().optional(),
  format: z.literal("openwork.config-blob"),
  formatVersion: z.literal(1),
  exportedAt: z.string().datetime().optional(),
  source: z.object({
    deployment: configDeploymentSchema,
    instanceId: z.string(),
    appVersion: z.string(),
    organization: z.object({ id: z.string(), slug: z.string(), name: z.string() }),
  }).optional(),
  scope: z.array(configAreaKeySchema),
  baseHash: z.string().optional(),
  areas: z.record(z.string(), z.unknown()),
  secrets: z.array(z.object({ path: z.string(), area: configAreaKeySchema, itemId: z.string().optional(), itemName: z.string(), field: z.string(), set: z.boolean() })).optional(),
  omitted: z.array(z.object({ area: configAreaKeySchema, reason: z.string() })).optional(),
}).meta({ ref: "ConfigBlob" })

const areasResponseSchema = z.object({
  areas: z.array(z.object({
    key: configAreaKeySchema,
    label: z.string(),
    path: z.array(z.string()),
    specVersion: z.number().int(),
    supported: z.boolean(),
    unsupportedReason: z.string().optional(),
    canExport: z.boolean(),
    canImport: z.boolean(),
    containsConfidentialContent: z.boolean(),
    secretFields: z.array(z.string()),
  })),
  deployment: configDeploymentSchema,
  allowEnvSecrets: z.boolean(),
}).meta({ ref: "ConfigAreasResponse" })

const changeRequestResponseSchema = z.object({ changeRequest: changeRequestSchema }).meta({ ref: "ConfigChangeRequestResponse" })
const changeRequestListSchema = z.object({ changeRequests: z.array(changeRequestSchema) }).meta({ ref: "ConfigChangeRequestListResponse" })
const changeRequestDetailSchema = z.object({ changeRequest: changeRequestSchema, report: reportSchema.nullable(), runs: z.array(reportSchema) }).meta({ ref: "ConfigChangeRequestDetailResponse" })
const applyRunResponseSchema = z.object({ run: reportSchema }).meta({ ref: "ConfigApplyRunResponse" })
const planResponseSchema = z.object({ plan: planSchema.nullable(), decisions: configDecisionsSchema }).meta({ ref: "ConfigChangeRequestPlanResponse" })
const planUpdateResponseSchema = z.object({ changeRequest: changeRequestSchema, plan: planSchema.nullable() }).meta({ ref: "ConfigChangeRequestPlanUpdateResponse" })
const dryRunResponseSchema = z.object({
  dryRun: z.literal(true),
  plan: planSchema.nullable(),
  errors: z.array(z.string()),
}).meta({ ref: "ConfigChangeRequestDryRunResponse" })
const jsonSchemaDocumentSchema = z.record(z.string(), z.unknown()).meta({ ref: "ConfigBlobJsonSchema" })
const settingsResponseSchema = z.object({ settings: z.object({ requireSecondApprover: z.boolean() }) }).meta({ ref: "ConfigBlobSettingsResponse" })

const changeRequestParams = idParamSchema("changeRequestId", "configChangeRequest")
const applyRunParams = z.object({ changeRequestId: denTypeIdSchema("configChangeRequest"), runId: denTypeIdSchema("configApplyRun") })
const listQuerySchema = z.object({ state: z.enum(["open", "closed"]).default("open") })
const submitQuerySchema = z.object({ dryRun: z.enum(["true", "false"]).optional() })
const schemaParamsSchema = z.object({ formatVersion: z.string().max(10) })
const exportFormatSchema = z.enum(["auto", "zip"]).default("auto")
const exportQuerySchema = z.object({ areas: z.string().max(2000).optional(), format: exportFormatSchema.optional() })
const snapshotQuerySchema = z.object({ format: exportFormatSchema.optional() })
const skillFileParamsSchema = z.object({ sha256: z.string().regex(/^[a-f0-9]{64}$/) })
const skillFileUploadResponseSchema = z.object({ sha256: z.string(), size: z.number().int().min(0) }).meta({ ref: "ConfigSkillFileUploadResponse" })
const applyBodySchema = z.object({ planHash: z.string().optional() }).strict()

const commonErrors = {
  401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
  403: jsonResponse("The caller lacks the area's permission, or the config token lacks the scope.", forbiddenSchema),
  404: jsonResponse("The organization or change request was not found.", notFoundSchema),
}

function describe(summary: string, description: string, ok: { status: 200 | 201 | 202; schema: z.ZodType; description: string }, extra: Record<number, ReturnType<typeof jsonResponse>> = {}) {
  return describeRoute({
    "x-mcp": false,
    tags: TAGS,
    summary,
    description,
    responses: { [ok.status]: jsonResponse(ok.description, ok.schema), ...commonErrors, ...extra },
  })
}

type ConfigTokenVariables = { Variables: Partial<AuthContextVariables> }

const requireAnyConfigScope: MiddlewareHandler<ConfigTokenVariables> = async (c, next) => {
  const apiKey: DenApiKeySession | null | undefined = c.get("apiKey")
  if (!apiKey) return next()
  if (apiKeyHasConfigScope(apiKey, "config:export") || apiKeyHasConfigScope(apiKey, "config:submit") || apiKeyHasConfigScope(apiKey, "config:apply")) return next()
  return c.json({ error: "config_scope_required", scope: "config:export" }, 403)
}

const refuseApiKeys: MiddlewareHandler<ConfigTokenVariables> = async (c, next) => {
  if (c.get("apiKey")) return c.json({ error: "forbidden", message: "Config settings can only be changed by a signed-in person." }, 403)
  return next()
}

async function configCaller(c: PermissionRouteContext, tokenAreas: string[] | null): Promise<{ org: ConfigOrganization; caller: ConfigCaller }> {
  const payload = c.get("organizationContext")
  const permissions = await memberPermissionsForRequest(c)
  if (!payload || !permissions) throw new ConfigBlobError(404, { error: "organization_not_found" })
  const apiKey = c.get("apiKey")
  return {
    org: { id: payload.organization.id, slug: payload.organization.slug, name: payload.organization.name, features: payload.features },
    caller: {
      userId: payload.currentMember.userId,
      memberId: payload.currentMember.id,
      apiKeyId: apiKey?.id ?? null,
      can: (key) => permissions.has(key),
      tokenAreas,
      authorize: async (keys: readonly PermissionKey[]) => {
        for (const key of keys) {
          const check = await requirePermission(c, key)
          if (!check.ok) throw new ConfigBlobError(orgAccessFailureStatus(check.response), check.response, permissionFailureHeaders(check.response))
        }
      },
      requireApprovalStepUp: () => requireApprovalStepUp(c),
    },
  }
}

function requireApprovalStepUp(c: PermissionRouteContext): void {
  if (c.get("apiKey")) return
  const session = c.get("session")
  if (!session || session.id === MCP_INTERNAL_SESSION_ID) {
    throw new ConfigBlobError(403, { error: "forbidden", message: "Config changes are approved by a signed-in person or a config token." })
  }
  const fresh = checkFreshPrivilegedSession({ apiKey: null, session }, organizationPrivilegedSessionMaxAgeMs(c.get("organizationContext")))
  if (!fresh.ok) throw new ConfigBlobError(403, fresh.response)
}

const MCP_INTERNAL_SESSION_ID = "mcp_internal"

const requireRecentSignInForDownload: MiddlewareHandler<{ Variables: OrgRouteVariables }> = async (c, next) => {
  const fresh = checkFreshPrivilegedSession({ apiKey: c.get("apiKey"), session: c.get("session") }, organizationPrivilegedSessionMaxAgeMs(c.get("organizationContext")))
  if (!fresh.ok) return c.json({ ...fresh.response, message: "For security, confirm it's you before downloading configuration." }, 403)
  return next()
}

function refusal(error: unknown): Response {
  if (error instanceof ConfigBlobError) {
    return new Response(JSON.stringify(error.body), { status: error.status, headers: { "Content-Type": "application/json", ...error.headers } })
  }
  throw error
}

function attachment(body: unknown, fileName: string): Response {
  return new Response(JSON.stringify(body, null, 2), {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="${fileName.replace(/[^A-Za-z0-9._-]/g, "-")}"`,
      "Cache-Control": "no-store",
    },
  })
}

function downloadAttachment(payload: ConfigDownloadPayload, baseName: string): Response {
  const safeBase = baseName.replace(/[^A-Za-z0-9._-]/g, "-")
  if (payload.kind === "json") {
    return new Response(payload.json, {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="${safeBase}.json"`,
        "Cache-Control": "no-store",
      },
    })
  }
  return new Response(payload.stream, {
    status: 200,
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${safeBase}.zip"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  })
}

function today(): string {
  return new Date().toISOString().slice(0, 10)
}

export function registerOrgConfigBlobRoutes<T extends { Variables: OrgRouteVariables }>(app: Hono<T>) {
  app.get(
    `${BASE}/schema/:formatVersion`,
    describeRoute({
      "x-mcp": false,
      tags: TAGS,
      security: [],
      summary: "Get the config blob JSON Schema",
      description: "The JSON Schema (draft 2020-12) of a config blob in this format version: the envelope and every area's item spec. Exports point their `$schema` here. Public, no authentication.",
      responses: {
        200: jsonResponse("The JSON Schema.", jsonSchemaDocumentSchema),
        404: jsonResponse("Unknown format version.", errorSchema),
      },
    }),
    publicRoute,
    paramValidator(schemaParamsSchema),
    (c) => {
      const version = c.req.valid("param").formatVersion
      const schema = /^\d+$/.test(version) ? configBlobJsonSchema(Number(version)) : null
      if (!schema) return c.json({ error: "unknown_format_version", message: `No config blob format version ${version} on this server.` }, 404)
      c.header("Cache-Control", "public, max-age=3600")
      return c.json(schema)
    },
  )

  app.get(
    `${BASE}/areas`,
    describe("List config areas", "The config areas of this server: label, sidebar path, spec version, whether each is supported here, and whether the caller may export or import it.", { status: 200, schema: areasResponseSchema, description: "Config areas returned." }),
    orgMemberRoute(),
    requireAnyConfigScope,
    async (c) => {
      try {
        const { org, caller } = await configCaller(c, getConfigTokenAreas(c))
        return c.json(describeAreas(org, caller))
      } catch (error) {
        return refusal(error)
      }
    },
  )

  app.get(
    `${BASE}/export`,
    describe("Export configuration", "Downloads the organization's configuration as JSON, or as a `.zip` archive (`blob.json` + deduplicated `assets/<sha256>`) when skill supporting files exceed the 5 MB inline JSON limit or `format=zip` is requested. Areas the caller can't view are left out and listed in `omitted`. Secrets are never exported; they appear as `$secret` placeholders. A signed-in person needs a recent sign-in (the organization's fresh admin session window); otherwise the answer is `403 { error: \"reauth\", reason: \"fresh_auth_required\" }`. Config tokens are exempt.", { status: 200, schema: blobSchema, description: "The config blob (JSON) or config archive (ZIP)." }, { 400: jsonResponse("Unknown area.", errorSchema) }),
    orgMemberRoute(),
    primaryReadsMiddleware,
    requireConfigScope("config:export"),
    requireRecentSignInForDownload,
    queryValidator(exportQuerySchema),
    async (c) => {
      try {
        const { org, caller } = await configCaller(c, getConfigTokenAreas(c))
        const query = c.req.valid("query")
        const payload = await exportConfigDownload(org, caller, parseAreaList(query.areas), query.format ?? "auto")
        const response = downloadAttachment(payload, `openwork-config-${org.slug}-${today()}`)
        if (payload.automationOmission) response.headers.set("X-Config-Automations-Omitted", payload.automationOmission)
        return response
      } catch (error) {
        return refusal(error)
      }
    },
  )

  app.post(
    `${BASE}/skill-files/check`,
    describe("Check skill supporting files before config import", "Checks which content-addressed skill supporting files (`sha256` and exact byte `size`) are already stored in the target organization before uploading a config archive.", { status: 200, schema: configSkillFilesCheckResponseSchema, description: "Present and missing file digests." }, {
      400: jsonResponse("Invalid request body.", invalidRequestSchema),
    }),
    orgMemberRoute(),
    primaryReadsMiddleware,
    requireConfigScope("config:submit"),
    jsonValidator(configSkillFilesCheckRequestSchema),
    async (c) => {
      try {
        const { org, caller } = await configCaller(c, getConfigTokenAreas(c))
        return c.json(await checkConfigSkillFiles(org, caller, c.req.valid("json").files))
      } catch (error) {
        return refusal(error)
      }
    },
  )

  app.put(
    `${BASE}/skill-files/:sha256`,
    describe("Upload one skill supporting file for config import", "Uploads raw bytes (`application/octet-stream`, up to 10 MiB) of one skill supporting file referenced by a config archive, verified against its SHA-256 digest and stored in the organization's content-addressed skill file store.", { status: 200, schema: skillFileUploadResponseSchema, description: "File verified and stored." }, {
      400: jsonResponse("Digest mismatch or invalid SHA-256 parameter.", errorSchema),
      413: jsonResponse("The skill supporting file is larger than 10 MiB.", errorSchema),
    }),
    orgMemberRoute(),
    primaryReadsMiddleware,
    requireConfigScope("config:submit"),
    paramValidator(skillFileParamsSchema),
    bodyLimit({
      maxSize: CONFIG_SKILL_FILE_MAX_BYTES,
      onError: (c) => c.json({ error: "skill_file_too_large", message: `A skill supporting file can be at most ${CONFIG_SKILL_FILE_MAX_BYTES / (1024 * 1024)} MiB.` }, 413),
    }),
    async (c) => {
      try {
        const { org, caller } = await configCaller(c, getConfigTokenAreas(c))
        const bytes = new Uint8Array(await c.req.arrayBuffer())
        return c.json(await uploadConfigSkillFile(org, caller, c.req.valid("param").sha256, bytes))
      } catch (error) {
        return refusal(error)
      }
    },
  )

  app.post(
    `${BASE}/change-requests`,
    describe("Upload a config change request", "Uploads a config blob as a change request. It is analyzed in the background: poll the request until it is `needs_review`, then read its plan. With `?dryRun=true` the blob is analyzed at once and nothing is stored (no change request, nothing superseded): the response is `200 { dryRun, plan, errors }`, for CI checks. `errors` are what would make the request `invalid`; `plan.summary.blocking` counts items that would need a decision.", { status: 202, schema: changeRequestResponseSchema, description: "Stored; analysis is queued." }, {
      200: jsonResponse("Dry run: the plan the upload would produce. Nothing was stored.", dryRunResponseSchema),
      400: jsonResponse("Not a valid config blob.", errorSchema),
      413: jsonResponse("The blob is larger than the limit.", errorSchema),
    }),
    orgMemberRoute(),
    primaryReadsMiddleware,
    requireConfigScope("config:submit"),
    queryValidator(submitQuerySchema),
    bodyLimit({ maxSize: CONFIG_BLOB_MAX_BYTES + 64 * 1024, onError: (c) => c.json({ error: "blob_too_large", message: `Config files are limited to ${CONFIG_BLOB_MAX_BYTES / (1024 * 1024)} MB.` }, 413) }),
    jsonValidator(createConfigChangeRequestSchema),
    async (c) => {
      try {
        const { org, caller } = await configCaller(c, getConfigTokenAreas(c))
        const body = c.req.valid("json")
        if (c.req.valid("query").dryRun === "true") {
          return c.json({ dryRun: true, ...await dryRunChangeRequest(org, caller, { blob: body.blob, mode: body.mode }) }, 200)
        }
        const changeRequest = await submitChangeRequest(org, caller, { blob: body.blob, mode: body.mode, autoApply: body.autoApply, ...(body.title ? { title: body.title } : {}) })
        return c.json({ changeRequest }, 202)
      } catch (error) {
        return refusal(error)
      }
    },
  )

  app.get(
    `${BASE}/change-requests`,
    describe("List config change requests", "Open (`state=open`, default) or closed change requests whose areas the caller can view, newest first.", { status: 200, schema: changeRequestListSchema, description: "Change requests returned." }),
    orgMemberRoute(),
    primaryReadsMiddleware,
    requireConfigScope("config:submit"),
    queryValidator(listQuerySchema),
    async (c) => {
      try {
        const { org, caller } = await configCaller(c, getConfigTokenAreas(c))
        return c.json({ changeRequests: await listChangeRequestSummaries(org.id, caller, c.req.valid("query").state) })
      } catch (error) {
        return refusal(error)
      }
    },
  )

  app.get(
    `${BASE}/change-requests/:changeRequestId`,
    describe("Get a config change request", "Status, summary, approvals, the latest apply report (`report`) and every apply attempt, newest first (`runs`).", { status: 200, schema: changeRequestDetailSchema, description: "The change request." }),
    orgMemberRoute(),
    primaryReadsMiddleware,
    requireConfigScope("config:submit"),
    paramValidator(changeRequestParams),
    async (c) => {
      try {
        const { org, caller } = await configCaller(c, getConfigTokenAreas(c))
        return c.json(await getChangeRequestDetail(org.id, c.req.valid("param").changeRequestId, caller))
      } catch (error) {
        return refusal(error)
      }
    },
  )

  app.get(
    `${BASE}/change-requests/:changeRequestId/runs/:runId`,
    describe("Get one apply run of a config change request", "One apply attempt: who requested it and who it ran as, and per item its status, the writes done, and where and why it failed.", { status: 200, schema: applyRunResponseSchema, description: "The apply run." }),
    orgMemberRoute(),
    primaryReadsMiddleware,
    requireConfigScope("config:submit"),
    paramValidator(applyRunParams),
    async (c) => {
      try {
        const { org, caller } = await configCaller(c, getConfigTokenAreas(c))
        const params = c.req.valid("param")
        return c.json(await getApplyRunDetail(org.id, params.changeRequestId, params.runId, caller))
      } catch (error) {
        return refusal(error)
      }
    },
  )

  app.get(
    `${BASE}/change-requests/:changeRequestId/plan`,
    describe("Get a config change request's plan", "The full plan (matches, field diffs, references, secret decisions, blocking flags) and the saved decisions. Never secret values.", { status: 200, schema: planResponseSchema, description: "The plan." }),
    orgMemberRoute(),
    primaryReadsMiddleware,
    requireConfigScope("config:submit"),
    paramValidator(changeRequestParams),
    async (c) => {
      try {
        const { org, caller } = await configCaller(c, getConfigTokenAreas(c))
        return c.json(await getChangeRequestPlan(org.id, c.req.valid("param").changeRequestId, caller))
      } catch (error) {
        return refusal(error)
      }
    },
  )

  app.get(
    `${BASE}/change-requests/:changeRequestId/before-snapshot`,
    describe("Download a change request's before-snapshot", "The items the apply wrote, as they were just before it (JSON attachment, or `.zip` archive when skill supporting files exceed the inline JSON limit): the source of \"Restore previous config\". Like an export, a signed-in person needs a recent sign-in (`403 { error: \"reauth\" }` otherwise); config tokens are exempt.", { status: 200, schema: blobSchema, description: "The before-snapshot blob or archive." }),
    orgMemberRoute(),
    primaryReadsMiddleware,
    requireConfigScope("config:export"),
    requireRecentSignInForDownload,
    paramValidator(changeRequestParams),
    queryValidator(snapshotQuerySchema),
    async (c) => {
      try {
        const { org, caller } = await configCaller(c, getConfigTokenAreas(c))
        const id = c.req.valid("param").changeRequestId
        const payload = await downloadBeforeSnapshot(org.id, id, caller, c.req.valid("query").format ?? "auto")
        return downloadAttachment(payload, `openwork-config-${org.slug}-before-${id}`)
      } catch (error) {
        return refusal(error)
      }
    },
  )

  app.get(
    `${BASE}/change-requests/:changeRequestId/decisions`,
    describe("Download a change request's answers", "The answers given on this request (what was matched, pointed elsewhere, left out and renamed) as a file to keep next to the export. Send it as the body of `PUT …/decisions` on a later import of the same source into this organization to give the same answers again.", { status: 200, schema: configDecisionsFileSchema, description: "The answers file." }, {
      404: jsonResponse("The request doesn't exist.", errorSchema),
    }),
    orgMemberRoute(),
    primaryReadsMiddleware,
    requireConfigScope("config:submit"),
    paramValidator(changeRequestParams),
    async (c) => {
      try {
        const { org, caller } = await configCaller(c, getConfigTokenAreas(c))
        const id = c.req.valid("param").changeRequestId
        return attachment(await getDecisionsFile(org.id, id, caller), `openwork-config-${org.slug}-answers-${id}.json`)
      } catch (error) {
        return refusal(error)
      }
    },
  )

  app.put(
    `${BASE}/change-requests/:changeRequestId/decisions`,
    describe("Save config change decisions", "Replaces the request's decisions (matches, references, deletes, overrides, skips, renames, invitation emails) and re-plans at once. A different plan hash drops approvals.", { status: 200, schema: planUpdateResponseSchema, description: "Decisions saved; the new plan." }, {
      400: jsonResponse("Invalid decisions.", invalidRequestSchema),
      409: jsonResponse("The request can't be edited now.", errorSchema),
    }),
    orgMemberRoute(),
    primaryReadsMiddleware,
    requireConfigScope("config:submit"),
    paramValidator(changeRequestParams),
    jsonValidator(z.union([configDecisionsFileSchema, configDecisionsSchema])),
    async (c) => {
      try {
        const { org, caller } = await configCaller(c, getConfigTokenAreas(c))
        const body = c.req.valid("json")
        const id = c.req.valid("param").changeRequestId
        if (!("format" in body)) return c.json(await updateDecisions(org.id, id, caller, body))
        return c.json(await replayDecisionsFile(org.id, id, caller, body))
      } catch (error) {
        return refusal(error)
      }
    },
  )

  app.put(
    `${BASE}/change-requests/:changeRequestId/inputs`,
    describe("Save config change secret inputs", "Sets secret decisions by placeholder path: keep, unset, an environment variable (self-hosted, operator allowlist) or a value. Values are write-only: stored encrypted on the request, used once at apply and deleted. Entering a value drops approvals. API keys may send values only as config tokens with config:submit.", { status: 200, schema: planUpdateResponseSchema, description: "Inputs saved; the new plan." }, {
      400: jsonResponse("Unknown placeholder or a decision this server refuses.", errorSchema),
      409: jsonResponse("The request can't be edited now.", errorSchema),
    }),
    orgMemberRoute(),
    primaryReadsMiddleware,
    requireConfigScope("config:submit"),
    refuseMachineSecrets(["inputs"], { allowApiKeys: allowConfigTokenSecrets }),
    paramValidator(changeRequestParams),
    jsonValidator(configSecretInputsSchema),
    async (c) => {
      try {
        const { org, caller } = await configCaller(c, getConfigTokenAreas(c))
        return c.json(await updateInputs(org.id, c.req.valid("param").changeRequestId, caller, c.req.valid("json").inputs))
      } catch (error) {
        return refusal(error)
      }
    },
  )

  app.post(
    `${BASE}/change-requests/:changeRequestId/approve`,
    describe("Approve a config change request", "Approves the plan with this `planHash`. Refused while blocking flags remain or when the plan changed. With auto-apply on, a fully approved request is queued at once.", { status: 200, schema: changeRequestResponseSchema, description: "Approved." }, {
      400: jsonResponse("Invalid body.", invalidRequestSchema),
      409: jsonResponse("Plan changed, blocked, or already approved by the caller.", errorSchema),
    }),
    orgMemberRoute(),
    primaryReadsMiddleware,
    requireConfigScope("config:apply"),
    paramValidator(changeRequestParams),
    jsonValidator(approveConfigChangeRequestSchema),
    async (c) => {
      try {
        const { org, caller } = await configCaller(c, getConfigTokenAreas(c))
        return c.json({ changeRequest: await approveChangeRequest(org.id, c.req.valid("param").changeRequestId, caller, c.req.valid("json").planHash) })
      } catch (error) {
        return refusal(error)
      }
    },
  )

  app.post(
    `${BASE}/change-requests/:changeRequestId/apply`,
    describe("Apply a config change request", "Queues an approved request for the organization's apply queue. With `planHash`, a request in review is approved and queued in one call.", { status: 200, schema: changeRequestResponseSchema, description: "Queued." }, {
      400: jsonResponse("Invalid body.", invalidRequestSchema),
      409: jsonResponse("Not approved, or the plan changed.", errorSchema),
    }),
    orgMemberRoute(),
    primaryReadsMiddleware,
    requireConfigScope("config:apply"),
    paramValidator(changeRequestParams),
    jsonValidator(applyBodySchema),
    async (c) => {
      try {
        const { org, caller } = await configCaller(c, getConfigTokenAreas(c))
        return c.json({ changeRequest: await requestApply(org.id, c.req.valid("param").changeRequestId, caller, c.req.valid("json").planHash) })
      } catch (error) {
        return refusal(error)
      }
    },
  )

  app.post(
    `${BASE}/change-requests/:changeRequestId/cancel`,
    describe("Cancel a config change request", "Withdraws an open request (not while it is being applied) and deletes its secret inputs. Its creator, or anyone who may import its areas.", { status: 200, schema: changeRequestResponseSchema, description: "Cancelled." }, { 409: jsonResponse("Already closed or being applied.", errorSchema) }),
    orgMemberRoute(),
    primaryReadsMiddleware,
    requireConfigScope("config:submit"),
    paramValidator(changeRequestParams),
    async (c) => {
      try {
        const { org, caller } = await configCaller(c, getConfigTokenAreas(c))
        return c.json({ changeRequest: await cancelChangeRequest(org.id, c.req.valid("param").changeRequestId, caller) })
      } catch (error) {
        return refusal(error)
      }
    },
  )

  app.post(
    `${BASE}/change-requests/:changeRequestId/revert`,
    describe("Restore the config before a change request", "\"Restore previous config\": creates a new change request (source `revert`) from the applied request's before-snapshot, in mirror mode with the deletes of the items it created already ticked. It is reviewed and applied like any other. It restores configuration only: its plan lists what the original apply did that can't be undone (emails sent, sign-ins revoked, credentials replaced or deleted).", { status: 201, schema: changeRequestResponseSchema, description: "The revert change request." }, { 409: jsonResponse("Not applied, or a revert is already open.", errorSchema) }),
    orgMemberRoute(),
    primaryReadsMiddleware,
    requireConfigScope("config:apply"),
    paramValidator(changeRequestParams),
    async (c) => {
      try {
        const { org, caller } = await configCaller(c, getConfigTokenAreas(c))
        return c.json({ changeRequest: await revertChangeRequest(org, c.req.valid("param").changeRequestId, caller) }, 201)
      } catch (error) {
        return refusal(error)
      }
    },
  )

  app.get(
    `${BASE}/settings`,
    describe("Get config change settings", "Organization settings for config change requests: whether a second approver is required.", { status: 200, schema: settingsResponseSchema, description: "Settings returned." }),
    orgMemberRoute(),
    primaryReadsMiddleware,
    requireAnyConfigScope,
    async (c) => {
      const payload = c.get("organizationContext")
      return c.json({ settings: await getConfigBlobSettings(payload.organization.id) })
    },
  )

  app.patch(
    `${BASE}/settings`,
    describe("Update config change settings", "Turns the second-approver rule on or off. Signed-in people with Edit organization settings only; never an API key.", { status: 200, schema: settingsResponseSchema, description: "Settings saved." }, { 400: jsonResponse("Invalid body.", invalidRequestSchema) }),
    orgMemberRoute(),
    primaryReadsMiddleware,
    refuseApiKeys,
    requireOrgPermission("organization.update"),
    jsonValidator(configBlobSettingsPatchSchema),
    async (c) => {
      const payload = c.get("organizationContext")
      return c.json({ settings: await updateConfigBlobSettings(payload.organization.id, c.req.valid("json")) })
    },
  )
}
