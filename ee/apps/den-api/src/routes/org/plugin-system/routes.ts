import { GithubInstallationApprovalError } from "./github-installation-policy.js"
import { declarativeDeleteSchema, declarativeResponses, externalKeyParamsSchema, isDuplicateEntry } from "../declarative.js"
import { findMarketplaceByExternalKey } from "./store.js"
import type { Context, Hono } from "hono"
import { describeRoute } from "hono-openapi"
import { bodyLimit } from "hono/body-limit"
import { z } from "zod"
import { credentialPromptResponseFields, pluginConnectionKeyPrompt } from "../../../credential-prompt.js"
import { SECURE_ENTRY_REQUIRED, refuseMachineSecrets } from "../../../middleware/refuse-machine-secrets.js"
import { ANTHROPIC_SKILLS_MAX, AnthropicSkillsError, downloadAnthropicSkill, listAnthropicCustomSkills } from "../../../anthropic-skills-import.js"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { queryValidator, jsonValidator, orgMemberRoute, paramValidator, resolveMemberTeamsMiddleware } from "../../../middleware/index.js"
import { binaryResponse, emptyResponse, forbiddenSchema, invalidRequestSchema, jsonResponse, notFoundSchema, unauthorizedSchema } from "../../../openapi.js"
import { readSkillFileBytes } from "../../../skill-file-blobs.js"
import { skillFilesFromPayload, type SkillFileBody } from "../../../skill-files.js"
import { SKILL_ZIP_MAX_BYTES, SkillZipError, readSkillZip, writeSkillZip } from "../../../skill-zip.js"
import { createSkillZipTicket, SKILL_ZIP_TICKET_TTL_SECONDS, SKILL_ZIP_UPLOAD_PATH, skillZipDownloadPath, type SkillZipTicket } from "../../../skill-zip-ticket.js"
import { env } from "../../../env.js"
import type { PermissionKey } from "@openwork/types/den/permissions"
import type { OrgRouteVariables } from "../shared.js"
import {
  accessGrantListResponseSchema,
  accessGrantMutationResponseSchema,
  configObjectAccessGrantParamsSchema,
  configObjectCreateSchema,
  configObjectCreateVersionSchema,
  configObjectDetailResponseSchema,
  configObjectListQuerySchema,
  configObjectListResponseSchema,
  configObjectMutationResponseSchema,
  configObjectParamsSchema,
  configObjectPluginAttachSchema,
  configObjectVersionDetailResponseSchema,
  configObjectVersionListQuerySchema,
  configObjectVersionListResponseSchema,
  configObjectVersionParamsSchema,
  connectorAccountCreateSchema,
  connectorAccountDetailResponseSchema,
  connectorAccountDisconnectSchema,
  connectorAccountListQuerySchema,
  connectorAccountListResponseSchema,
  connectorAccountDisconnectResponseSchema,
  connectorAccountMutationResponseSchema,
  connectorInstanceAutoImportSchema,
  connectorInstanceConfigurationResponseSchema,
  connectorInstanceRemoveResponseSchema,
  connectorAccountParamsSchema,
  connectorAccountRepositoryParamsSchema,
  connectorInstanceAccessGrantParamsSchema,
  connectorInstanceCreateSchema,
  githubConnectorDiscoveryResponseSchema,
  githubDiscoveryApplyResponseSchema,
  githubDiscoveryApplySchema,
  githubPluginMcpImportPreviewResponseSchema,
  githubPluginMcpImportPreviewSchema,
  githubPluginMcpImportResponseSchema,
  githubPluginMcpImportSchema,
  githubDiscoveryTreeQuerySchema,
  githubDiscoveryTreeResponseSchema,
  connectorInstanceDetailResponseSchema,
  connectorInstanceListQuerySchema,
  connectorInstanceListResponseSchema,
  connectorInstanceMutationResponseSchema,
  connectorInstanceSyncNowResponseSchema,
  connectorInstanceParamsSchema,
  connectorInstanceUpdateSchema,
  connectorMappingCreateSchema,
  connectorMappingListQuerySchema,
  connectorMappingListResponseSchema,
  connectorMappingMutationResponseSchema,
  connectorMappingParamsSchema,
  connectorMappingUpdateSchema,
  connectorSyncAsyncResponseSchema,
  connectorSyncEventDetailResponseSchema,
  connectorSyncEventListQuerySchema,
  connectorSyncEventListResponseSchema,
  connectorSyncEventParamsSchema,
  connectorTargetCreateSchema,
  connectorTargetDetailResponseSchema,
  connectorTargetListQuerySchema,
  connectorTargetListResponseSchema,
  connectorTargetMutationResponseSchema,
  connectorTargetParamsSchema,
  connectorTargetUpdateSchema,
  githubConnectorAccountCreateSchema,
  githubInstallCompleteResponseSchema,
  githubInstallCompleteSchema,
  githubInstallStartResponseSchema,
  githubInstallStartSchema,
  githubRepositoryListQuerySchema,
  githubRepositoryListResponseSchema,
  githubSetupResponseSchema,
  githubConnectorSetupSchema,
  githubValidateTargetResponseSchema,
  githubValidateTargetSchema,
  marketplaceAccessGrantParamsSchema,
  marketplaceCreateSchema,
  marketplaceDetailResponseSchema,
  marketplaceListQuerySchema,
  marketplaceListResponseSchema,
  marketplaceMutationResponseSchema,
  marketplaceParamsSchema,
  marketplacePluginListResponseSchema,
  marketplaceResolvedResponseSchema,
  marketplacePluginMutationResponseSchema,
  marketplacePluginParamsSchema,
  marketplacePluginWriteSchema,
  marketplaceUpdateSchema,
  meLibraryListResponseSchema,
  mePluginAccessListResponseSchema,
  pluginAccessGrantParamsSchema,
  pluginCreateSchema,
  pluginDetailResponseSchema,
  pluginListQuerySchema,
  pluginListResponseSchema,
  pluginMcpRequirementConfigureResponseSchema,
  pluginMcpRequirementConfigureSchema,
  pluginMembershipListResponseSchema,
  pluginMembershipMutationResponseSchema,
  pluginMembershipWriteSchema,
  pluginMutationResponseSchema,
  pluginParamsSchema,
  pluginUpdateSchema,
  configObjectExternalKeySchema,
  resolvedPluginsQuerySchema,
  resolvedPluginsResponseSchema,
  resourceAccessGrantWriteSchema,
  teamParamsSchema,
  teamPluginAccessListResponseSchema,
} from "./schemas.js"
import { pluginArchHasPermission, requirePluginArchCapability, type PluginArchActorContext, PluginArchAuthorizationError } from "./access.js"
import { pluginArchRoutePaths } from "./contracts.js"
import { orgAccessFailureStatus, permissionFailureHeaders, requirePermission } from "../shared.js"
import { ensureFreshPrivilegedSession } from "../../../privileged-session.js"
import { primaryReadsMiddleware } from "../../../read-routing.js"
import { isAgentOAuthClientConnection, listMemberUsableConnectionFacts } from "../mcp-connections.js"
import { listWorkflowLibraryItems } from "../../../workflow-library.js"
import {
  PluginArchRouteFailure,
  addPluginMembership,
  attachConfigObjectToPlugin,
  createConfigObject,
  createConfigObjectVersion,
  createConnectorAccount,
  createConnectorInstance,
  createConnectorMapping,
  createGithubConnectorAccount,
  createMarketplace,
  createPluginBundle,
  configureMarketplacePluginMcpRequirement,
  createResourceAccessGrant,
  createConnectorTarget,
  deleteConnectorMapping,
  deleteResourceAccessGrant,
  disconnectConnectorAccount,
  getConfigObjectDetail,
  getConfigObjectVersion,
  getConnectorAccountDetail,
  getConnectorInstanceDetail,
  getConnectorSyncEventDetail,
  getConnectorTargetDetail,
  getLatestConfigObjectVersion,
  getMarketplaceDetail,
  getMarketplaceResolved,
  getPluginDetail,
  githubSetup,
  listConfigObjectPlugins,
  listConfigObjectVersions,
  listConfigObjects,
  listConnectorAccounts,
  listConnectorInstances,
  listConnectorMappings,
  listConnectorSyncEvents,
  listConnectorTargets,
  listGithubRepositories,
  listMarketplaceMemberships,
  listMarketplaces,
  listMeLibraryConnectionItems,
  listMeLibraryPluginItems,
  listMeEffectivePluginAccess,
  listPluginMemberships,
  listResolvedPlugins,
  listPlugins,
  listResourceAccess,
  listTeamEffectivePluginAccess,
  attachPluginToMarketplace,
  completeGithubConnectorInstall,
  applyGithubConnectorDiscovery,
  getConnectorInstanceConfiguration,
  getGithubConnectorDiscovery,
  getGithubConnectorDiscoveryTree,
  importGithubPluginMcps,
  previewGithubPluginMcpImport,
  removeConnectorInstance,
  setConnectorInstanceAutoImport,
  queueConnectorTargetResync,
  removeConfigObjectFromPlugin,
  removePluginFromMarketplace,
  removePluginMembership,
  retryConnectorSyncEvent,
  syncConnectorInstanceNow,
  setConfigObjectExternalKey,
  setConfigObjectLifecycle,
  setConnectorInstanceLifecycle,
  setMarketplaceLifecycle,
  setPluginLifecycle,
  startGithubConnectorInstall,
  updateConnectorInstance,
  updateConnectorMapping,
  updateConnectorTarget,
  updateMarketplace,
  updatePlugin,
  validateGithubTarget,
} from "./store.js"

type OrgContext = Context<{ Variables: OrgRouteVariables }>
type PluginCreateBody = z.infer<typeof pluginCreateSchema>

const externalKeyConflictSchema = z.object({
  error: z.string(),
  message: z.string().optional(),
}).meta({ ref: "PluginArchExternalKeyConflictError" })

const sourceManagedConflictSchema = z.object({
  error: z.literal("source_managed"),
  message: z.string().optional(),
}).meta({ ref: "PluginArchSourceManagedError" })

const marketplaceConflictSchema = z.object({
  error: z.string(),
  message: z.string().optional(),
}).meta({ ref: "PluginArchMarketplaceConflictError" })

function validRequestPart<T>(c: OrgContext, target: "json" | "param" | "query") {
  return (c.req as unknown as { valid: (part: typeof target) => unknown }).valid(target) as T
}

function validJson<T>(c: OrgContext) {
  return validRequestPart<T>(c, "json")
}

function validParam<T>(c: OrgContext) {
  return validRequestPart<T>(c, "param")
}

function validQuery<T>(c: OrgContext) {
  return validRequestPart<T>(c, "query")
}

function actorContext(c: OrgContext): PluginArchActorContext {
  const organizationContext = c.get("organizationContext")
  if (!organizationContext) {
    throw new PluginArchRouteFailure(404, "organization_not_found", "Organization context not found.")
  }

  const memberPermissions = c.get("memberPermissions")
  return {
    ...(c.get("apiKey") ? { apiKey: true } : {}),
    ...(memberPermissions ? { memberPermissions } : {}),
    memberTeams: c.get("memberTeams") ?? [],
    organizationContext,
    session: c.get("session"),
  }
}

async function requirePermissionWithFreshSession(c: OrgContext, key: PermissionKey) {
  const permission = await requirePermission(c, key)
  if (!permission.ok) return c.json(permission.response, orgAccessFailureStatus(permission.response), permissionFailureHeaders(permission.response))
  const fresh = ensureFreshPrivilegedSession(c)
  if (!fresh.ok) return c.json(fresh.response, 403)
  return null
}

function routeErrorResponse(c: OrgContext, error: unknown) {
  if (error instanceof GithubInstallationApprovalError) {
    return c.json({ error: "github_installation_not_approved", message: error.message }, 403)
  }
  if (error instanceof PluginArchAuthorizationError) {
    const authorizationError = error as PluginArchAuthorizationError
    return c.json({ error: authorizationError.error, reason: authorizationError.reason, message: authorizationError.message }, 403)
  }
  if (error instanceof PluginArchRouteFailure) {
    const failure = error as PluginArchRouteFailure
    return c.json({ error: failure.error, message: failure.message }, failure.status)
  }
  throw error
}

async function configurePluginMcpConnectionResponse(c: OrgContext) {
  try {
    const params = validParam<z.infer<typeof pluginParamsSchema>>(c)
    const body = validJson<z.infer<typeof pluginMcpRequirementConfigureSchema>>(c)
    if (isAgentPluginMcpSecretSetup({ apiKey: body.apiKey, oauthClient: body.oauthClient, sessionId: c.get("session")?.id })) {
      return c.json({ error: "invalid_request", message: "Plugin MCP credentials cannot be set from the agent. Add them in the OpenWork Cloud dashboard under Connections." }, 400)
    }
    const denied = await requirePermissionWithFreshSession(c, "connections.manage")
    if (denied) return denied
    if (c.get("apiKey") && body.apiKey) return c.json(SECURE_ENTRY_REQUIRED, 400)
    const { awaitingKey, connectionRow, ...item } = await configureMarketplacePluginMcpRequirement({
      awaitKey: true,
      authType: body.authType,
      apiKey: body.apiKey,
      configObjectId: body.configObjectId,
      context: actorContext(c),
      credentialMode: body.credentialMode ?? (body.authType === "oauth" ? "per_member" : "shared"),
      oauthClient: body.oauthClient,
      pluginId: normalizeDenTypeId("plugin", params.pluginId),
      serverName: body.serverName,
    })
    const prompt = awaitingKey ? pluginConnectionKeyPrompt({ pluginId: item.binding.pluginId, configObjectId: item.binding.configObjectId, serverName: item.binding.serverName, connection: connectionRow }) : null
    return c.json({ ok: true, item, ...(prompt ? credentialPromptResponseFields(prompt) : {}) })
  } catch (error) {
    return routeErrorResponse(c, error)
  }
}

export function isAgentPluginMcpSecretSetup(input: { apiKey?: string | null; oauthClient?: unknown; sessionId?: string | null }) {
  return isAgentOAuthClientConnection(input) || (input.sessionId === "mcp_internal" && Boolean(input.apiKey?.trim()))
}

export function isAgentPluginMcpOAuthClientSetup(input: { apiKey?: string | null; oauthClient?: unknown; sessionId?: string | null }) {
  return isAgentPluginMcpSecretSetup(input)
}

function skillNameFromMarkdown(markdown: string): string | null {
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(markdown)?.[1] ?? ""
  return /^name:\s*["']?([a-z0-9-]{1,64})["']?\s*$/m.exec(frontmatter)?.[1] ?? null
}

async function uploadedSkillZip(c: OrgContext): Promise<{ skillMarkdown: string; files: SkillFileBody[]; pluginName: string | null }> {
  if (!c.req.header("content-type")?.toLowerCase().startsWith("multipart/form-data")) {
    throw new PluginArchRouteFailure(400, "invalid_skill_zip", "Upload the skill as multipart form data, with the .zip in a field named file.")
  }
  const body = await c.req.parseBody()
  const file = body.file instanceof File ? body.file : null
  if (!file) throw new PluginArchRouteFailure(400, "invalid_skill_zip", "Choose a .zip file of the skill.")
  try {
    const read = readSkillZip(Buffer.from(await file.arrayBuffer()))
    const pluginName = typeof body.pluginName === "string" ? body.pluginName.trim().slice(0, 255) : ""
    return { skillMarkdown: read.skillMarkdown, files: read.files, pluginName: pluginName || null }
  } catch (error) {
    if (error instanceof SkillZipError) throw new PluginArchRouteFailure(400, "invalid_skill_zip", error.message)
    throw error
  }
}

const anthropicApiKeySchema = z.string().trim().min(1).max(512).describe("An Anthropic API key from the workspace that holds the skills. Used for this request only; never stored.")
const anthropicSkillsPreviewSchema = z.object({ apiKey: anthropicApiKeySchema }).strict()
const anthropicSkillsImportSchema = z.object({
  apiKey: anthropicApiKeySchema,
  skillIds: z.array(z.string().regex(/^[A-Za-z0-9_-]{1,128}$/)).min(1).max(ANTHROPIC_SKILLS_MAX).describe("Custom skill ids from the preview."),
}).strict()
const anthropicSkillsPreviewResponseSchema = z.object({
  skills: z.array(z.object({ id: z.string(), displayName: z.string(), latestVersionId: z.string(), updatedAt: z.string().datetime({ offset: true }) })),
  truncated: z.boolean().describe(`True when the workspace has more than ${ANTHROPIC_SKILLS_MAX} custom skills; only the first are listed.`),
}).meta({ ref: "AnthropicSkillsPreviewResponse" })
const anthropicSkillsImportResponseSchema = z.object({
  results: z.array(z.union([
    z.object({ skillId: z.string(), name: z.string(), ok: z.literal(true), pluginId: z.string() }),
    z.object({ skillId: z.string(), name: z.string().nullable(), ok: z.literal(false), error: z.string(), message: z.string() }),
  ])),
}).meta({ ref: "AnthropicSkillsImportResponse" })

function anthropicFailure(error: unknown): unknown {
  return error instanceof AnthropicSkillsError ? new PluginArchRouteFailure(error.status, error.code, error.message) : error
}

const skillZipUploadTicketResponseSchema = z.object({
  ticket: z.string().describe("Send as `Authorization: Bearer <ticket>` with the archive. Works once."),
  uploadUrl: z.string().url().nullable().describe("Where to send the archive: den-api's public POST /v1/plugins/skill-zip. Null when this deployment has no public API address; upload through the usual route then."),
  expiresAt: z.string().datetime({ offset: true }),
}).meta({ ref: "SkillZipUploadTicketResponse" })

const skillZipDownloadTicketResponseSchema = z.object({
  ticket: z.string().describe("Send as `Authorization: Bearer <ticket>` to `downloadUrl`. Works once."),
  downloadUrl: z.string().url().nullable().describe("Where to download the archive: den-api's public GET /v1/config-objects/{configObjectId}/skill-zip. Null when this deployment has no public API address; download through the usual route then."),
  expiresAt: z.string().datetime({ offset: true }),
}).meta({ ref: "SkillZipDownloadTicketResponse" })

function issueSkillZipTicket(c: OrgContext, route: { method: SkillZipTicket["method"]; path: string }) {
  const signInSessionId = c.get("signInSessionId")
  const user = c.get("user")
  if (!signInSessionId || !user || c.get("apiKey") || !c.get("session")?.token) {
    throw new PluginArchAuthorizationError(403, "forbidden", `Tickets are for members signed in to the web app. Call ${route.method} ${route.path} directly.`, "browser_session_required")
  }
  const issued = createSkillZipTicket({
    sessionId: signInSessionId,
    userId: user.id,
    organizationId: actorContext(c).organizationContext.organization.id,
    method: route.method,
    path: route.path,
  }, { secret: env.betterAuthSecret })
  return {
    ticket: issued.ticket,
    url: env.apiPublicUrl ? `${env.apiPublicUrl.replace(/\/+$/, "")}${route.path}` : null,
    expiresAt: issued.expiresAt.toISOString(),
  }
}

const skillZipBodyLimit = bodyLimit({
  maxSize: SKILL_ZIP_MAX_BYTES + 64 * 1024,
  onError: (c) => c.json({ error: "invalid_skill_zip", message: `A skill archive can be at most ${SKILL_ZIP_MAX_BYTES / (1024 * 1024)} MB.` }, 413),
})

function withPluginArchOrgContext(app: Hono<any>, method: "delete" | "get" | "patch" | "post" | "put", path: string, ...handlers: unknown[]) {
  const routeHandler = handlers.pop() as unknown
  const routeMiddlewares = handlers as unknown[]
  const routeApp = app as unknown as Record<string, (...args: unknown[]) => unknown>
  const readScope = method === "get" ? [] : [primaryReadsMiddleware]
  routeApp[method](path, orgMemberRoute(), ...readScope, ...routeMiddlewares, resolveMemberTeamsMiddleware, routeHandler)
}

export function registerPluginArchRoutes<T extends { Variables: OrgRouteVariables }>(app: Hono<T>) {
  withPluginArchOrgContext(
    app,
    "post",
    pluginArchRoutePaths.githubInstallStart,
    jsonValidator(githubInstallStartSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["GitHub"],
      summary: "Start GitHub install",
      description: "Builds a GitHub App install redirect URL for the current organization.",
      responses: {
        200: jsonResponse("GitHub install redirect returned successfully.", githubInstallStartResponseSchema),
        400: jsonResponse("The GitHub install request was invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to connect GitHub.", unauthorizedSchema),
        403: jsonResponse("The caller lacks permission to connect GitHub.", forbiddenSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const context = actorContext(c)
        await requirePluginArchCapability(context, "connector_account.create")
        const body = validJson<any>(c)
        return c.json({ ok: true, item: await startGithubConnectorInstall({ context, returnPath: body.returnPath }) })
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    },
  )

  withPluginArchOrgContext(
    app,
    "post",
    pluginArchRoutePaths.githubInstallComplete,
    jsonValidator(githubInstallCompleteSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["GitHub"],
      summary: "Complete GitHub install",
      description: "Completes a GitHub App installation for the current organization and returns visible repositories.",
      responses: {
        200: jsonResponse("GitHub installation completed successfully.", githubInstallCompleteResponseSchema),
        400: jsonResponse("The GitHub install completion request was invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to complete GitHub connection.", unauthorizedSchema),
        403: jsonResponse("The caller lacks permission to complete GitHub connection.", forbiddenSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const context = actorContext(c)
        await requirePluginArchCapability(context, "connector_account.create")
        const body = validJson<any>(c)
        return c.json({ ok: true, item: await completeGithubConnectorInstall({ context, installationId: body.installationId, state: body.state }) })
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    },
  )

  withPluginArchOrgContext(
    app,
    "get",
    pluginArchRoutePaths.configObjects,
    queryValidator(configObjectListQuerySchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Config Objects"],
      summary: "List config objects",
      description: "Lists current config object projections visible to the current organization member.",
      responses: {
        200: jsonResponse("Config objects returned successfully.", configObjectListResponseSchema),
        400: jsonResponse("The config object query parameters were invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to list config objects.", unauthorizedSchema),
        403: jsonResponse("The caller lacks permission to view the requested connector instance or plugin.", forbiddenSchema),
        404: jsonResponse("The requested connector instance or plugin could not be found.", notFoundSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const query = validQuery<z.infer<typeof configObjectListQuerySchema>>(c)
        return c.json(await listConfigObjects({
          connectorInstanceId: query.connectorInstanceId,
          context: actorContext(c),
          cursor: query.cursor,
          includeDeleted: query.includeDeleted,
          limit: query.limit,
          pluginId: query.pluginId,
          q: query.q,
          sourceMode: query.sourceMode,
          status: query.status,
          type: query.type,
        }))
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    },
  )

  withPluginArchOrgContext(
    app,
    "post",
    pluginArchRoutePaths.configObjects,
    jsonValidator(configObjectCreateSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Config Objects"],
      summary: "Create a skill, agent, or other config object; optionally add it to an existing plugin",
      description: "Creates a config object and initial immutable version. Pass pluginIds to add the new component to existing plugins without creating a duplicate plugin; omit pluginIds for a private standalone object. Skills require complete SKILL.md in input.rawSourceText.",
      ...{ "x-mcp-search-aliases": ["add skill to existing plugin", "create skill in plugin", "add component to plugin"] },
      responses: {
        201: jsonResponse("Config object created successfully.", configObjectMutationResponseSchema),
        400: jsonResponse("The config object creation request was invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to create config objects.", unauthorizedSchema),
        403: jsonResponse("The caller lacks permission to create config objects.", forbiddenSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const context = actorContext(c)
        await requirePluginArchCapability(context, "config_object.create")
        const body = validJson<any>(c)
        const item = await createConfigObject({
          context,
          objectType: body.type,
          pluginIds: body.pluginIds,
          sourceMode: body.sourceMode,
          value: body.input,
        })
        return c.json({ ok: true, item }, 201)
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    },
  )

  withPluginArchOrgContext(app, "get", pluginArchRoutePaths.configObject,
    paramValidator(configObjectParamsSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Config Objects"],
      summary: "Get config object",
      description: "Returns one config object detail when the caller can view it.",
      responses: {
        200: jsonResponse("Config object returned successfully.", configObjectDetailResponseSchema),
        400: jsonResponse("The config object path parameters were invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to view config objects.", unauthorizedSchema),
        404: jsonResponse("The config object could not be found.", notFoundSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const params = validParam<any>(c)
        return c.json({ item: await getConfigObjectDetail(actorContext(c), params.configObjectId) })
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "post", pluginArchRoutePaths.configObjectVersions,
    paramValidator(configObjectParamsSchema),
    jsonValidator(configObjectCreateVersionSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Config Objects"],
      summary: "Update config object with new version",
      description: "Updates an existing config object, including a Cloud skill, by creating a new immutable version without creating a duplicate.",
      responses: {
        201: jsonResponse("Config object version created successfully.", configObjectMutationResponseSchema),
        400: jsonResponse("The config object version request was invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to create config object versions.", unauthorizedSchema),
        403: jsonResponse("The caller lacks permission to edit this config object.", forbiddenSchema),
        404: jsonResponse("The config object could not be found.", notFoundSchema),
        409: jsonResponse("The config object is synced from a connected source and is read-only (source_managed). Change it in the source repository.", sourceManagedConflictSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const params = validParam<any>(c)
        const body = validJson<any>(c) as any
        return c.json({ ok: true, item: await createConfigObjectVersion({ configObjectId: params.configObjectId, context: actorContext(c), reason: body.reason, value: body.input }) }, 201)
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "post", pluginArchRoutePaths.configObjectSkillZip,
    paramValidator(configObjectParamsSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Config Objects"],
      summary: "Update a skill from a ZIP archive",
      description: "Publishes a new immutable version of an existing skill from a .zip in the layout Anthropic's Agent Skills use: SKILL.md at the root, or in one folder named after the skill. Send multipart form data with the archive in `file`. The archive's supporting files replace the skill's current ones. Up to 40 MB per archive, 500 files, 10 MB per file and 30 MB of supporting files.",
      responses: {
        201: jsonResponse("Skill version created from the archive.", configObjectMutationResponseSchema),
        400: jsonResponse("The archive or the skill in it was invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to update skills.", unauthorizedSchema),
        403: jsonResponse("The caller lacks permission to edit this skill.", forbiddenSchema),
        404: jsonResponse("The skill could not be found.", notFoundSchema),
        409: jsonResponse("The skill is synced from a connected source and is read-only (source_managed). Change it in the source repository.", sourceManagedConflictSchema),
        413: jsonResponse("The archive is larger than 40 MB.", invalidRequestSchema),
      },
    }),
    skillZipBodyLimit,
    async (c: OrgContext) => {
      try {
        const params = validParam<any>(c)
        const context = actorContext(c)
        const existing = await getConfigObjectDetail(context, params.configObjectId)
        if (existing.objectType !== "skill") throw new PluginArchRouteFailure(400, "not_a_skill", "Only a skill can be updated from a ZIP archive.")
        const upload = await uploadedSkillZip(c)
        return c.json({
          ok: true,
          item: await createConfigObjectVersion({
            configObjectId: params.configObjectId,
            context,
            reason: "Uploaded as a ZIP archive",
            value: { rawSourceText: upload.skillMarkdown, normalizedPayloadJson: { files: upload.files } },
          }),
        }, 201)
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "post", pluginArchRoutePaths.configObjectSkillZipDownloadTicket,
    paramValidator(configObjectParamsSchema),
    describeRoute({
      "x-mcp": false,
      "x-mcp-reason": "browser_session_only",
      tags: ["Config Objects"],
      summary: "Get a ticket to download a skill ZIP directly",
      description: `Signs a ticket that stands in for the caller's sign-in session on GET /v1/config-objects/{configObjectId}/skill-zip for this skill only, so a browser can download a large archive straight from den-api instead of through the web app's proxy. Send it as \`Authorization: Bearer <ticket>\` to \`downloadUrl\`. It works once and expires after ${SKILL_ZIP_TICKET_TTL_SECONDS} seconds. Only a signed-in member who can view the skill gets one; API keys and agent tokens download directly instead.`,
      responses: {
        201: jsonResponse("Download ticket issued.", skillZipDownloadTicketResponseSchema),
        400: jsonResponse("The config object is not a skill.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to download skills.", unauthorizedSchema),
        403: jsonResponse("The caller cannot view this skill, or did not sign in with a browser session.", forbiddenSchema),
        404: jsonResponse("The skill could not be found.", notFoundSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const params = validParam<z.infer<typeof configObjectParamsSchema>>(c)
        const detail = await getConfigObjectDetail(actorContext(c), normalizeDenTypeId("configObject", params.configObjectId))
        if (detail.objectType !== "skill") throw new PluginArchRouteFailure(400, "not_a_skill", "Only a skill can be downloaded as a ZIP archive.")
        const issued = issueSkillZipTicket(c, { method: "GET", path: skillZipDownloadPath(detail.id) })
        return c.json({ ticket: issued.ticket, downloadUrl: issued.url, expiresAt: issued.expiresAt }, 201)
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "get", pluginArchRoutePaths.configObjectSkillZip,
    paramValidator(configObjectParamsSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Config Objects"],
      summary: "Download a skill as a ZIP archive",
      description: "Returns the skill's latest version as a .zip: one folder named after the skill, holding SKILL.md and every supporting file. The layout uploads to Claude and back to OpenWork as it is.",
      responses: {
        200: binaryResponse("The skill as a ZIP archive, served as an attachment named after the skill.", ["application/zip"]),
        400: jsonResponse("The config object is not a skill.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to download skills.", unauthorizedSchema),
        403: jsonResponse("The caller cannot view this skill.", forbiddenSchema),
        404: jsonResponse("The skill could not be found.", notFoundSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const params = validParam<any>(c)
        const detail = await getConfigObjectDetail(actorContext(c), params.configObjectId)
        const version = detail.latestVersion
        if (detail.objectType !== "skill" || !version?.rawSourceText) throw new PluginArchRouteFailure(400, "not_a_skill", "Only a skill can be downloaded as a ZIP archive.")
        const files: SkillFileBody[] = []
        for (const entry of skillFilesFromPayload(version.normalizedPayloadJson)) {
          const bytes = await readSkillFileBytes(detail.organizationId, entry)
          if (!bytes) throw new PluginArchRouteFailure(502, "skill_file_unavailable", `The file ${entry.path} could not be read. Try again.`)
          files.push({ path: entry.path, bytes })
        }
        const folder = skillNameFromMarkdown(version.rawSourceText) ?? "skill"
        const zip = writeSkillZip({ folder, skillMarkdown: version.rawSourceText, files })
        return new Response(new Uint8Array(zip), {
          headers: {
            "Content-Type": "application/zip",
            "Content-Disposition": `attachment; filename="${folder}.zip"`,
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
          },
        })
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "get", pluginArchRoutePaths.configObjectVersions,
    paramValidator(configObjectParamsSchema),
    queryValidator(configObjectVersionListQuerySchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Config Objects"],
      summary: "List config object versions",
      description: "Returns immutable versions for one config object.",
      responses: {
        200: jsonResponse("Config object versions returned successfully.", configObjectVersionListResponseSchema),
        400: jsonResponse("The version list request was invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to view config object versions.", unauthorizedSchema),
        404: jsonResponse("The config object could not be found.", notFoundSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const params = validParam<any>(c)
        const query = validQuery<any>(c)
        return c.json(await listConfigObjectVersions({ configObjectId: params.configObjectId, context: actorContext(c), cursor: query.cursor, includeDeleted: query.includeDeleted, limit: query.limit }))
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "get", pluginArchRoutePaths.configObjectLatestVersion,
    paramValidator(configObjectParamsSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Config Objects"],
      summary: "Get latest config object version",
      description: "Returns the latest config object version by created_at and id ordering.",
      responses: {
        200: jsonResponse("Latest config object version returned successfully.", configObjectVersionDetailResponseSchema),
        400: jsonResponse("The latest-version path parameters were invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to view config object versions.", unauthorizedSchema),
        404: jsonResponse("The config object version could not be found.", notFoundSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const params = validParam<any>(c)
        return c.json({ item: await getLatestConfigObjectVersion({ configObjectId: params.configObjectId, context: actorContext(c) }) })
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "get", pluginArchRoutePaths.configObjectVersion,
    paramValidator(configObjectVersionParamsSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Config Objects"],
      summary: "Get config object version",
      description: "Returns one immutable config object version.",
      responses: {
        200: jsonResponse("Config object version returned successfully.", configObjectVersionDetailResponseSchema),
        400: jsonResponse("The version path parameters were invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to view config object versions.", unauthorizedSchema),
        404: jsonResponse("The config object version could not be found.", notFoundSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const params = validParam<any>(c)
        return c.json({ item: await getConfigObjectVersion({ configObjectId: params.configObjectId, context: actorContext(c), versionId: params.versionId }) })
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "put", pluginArchRoutePaths.configObjectKey,
    paramValidator(configObjectParamsSchema),
    jsonValidator(configObjectExternalKeySchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Config Objects"],
      summary: "Set config object key",
      description: "Sets or clears the stable key a configuration import finds this config object by. The key is unique per organization and never follows the title.",
      responses: {
        200: jsonResponse("Config object key updated successfully.", configObjectMutationResponseSchema),
        400: jsonResponse("The key was invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to manage config objects.", unauthorizedSchema),
        403: jsonResponse("The caller lacks permission to manage this config object.", forbiddenSchema),
        404: jsonResponse("The config object could not be found.", notFoundSchema),
        409: jsonResponse("Another config object in the organization already has this key (external_key_taken).", externalKeyConflictSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const params = validParam<any>(c)
        const body = validJson<any>(c)
        return c.json({ ok: true, item: await setConfigObjectExternalKey({ configObjectId: params.configObjectId, context: actorContext(c), externalKey: body.externalKey }) })
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  for (const [path, action] of [[pluginArchRoutePaths.configObjectArchive, "archive"], [pluginArchRoutePaths.configObjectDelete, "delete"], [pluginArchRoutePaths.configObjectRestore, "restore"]] as const) {
    withPluginArchOrgContext(app, "post", path,
      paramValidator(configObjectParamsSchema),
      describeRoute({
        "x-mcp": true,
        tags: ["Config Objects"],
        summary: `${action} config object`,
        description: `${action} a config object without removing its history.`,
        responses: {
          200: jsonResponse("Config object lifecycle updated successfully.", configObjectMutationResponseSchema),
          400: jsonResponse("The lifecycle path parameters were invalid.", invalidRequestSchema),
          401: jsonResponse("The caller must be signed in to manage config objects.", unauthorizedSchema),
          403: jsonResponse("The caller lacks permission to manage this config object.", forbiddenSchema),
          404: jsonResponse("The config object could not be found.", notFoundSchema),
        },
      }),
      async (c: OrgContext) => {
        try {
          const params = validParam<any>(c)
          return c.json({ ok: true, item: await setConfigObjectLifecycle({ action, configObjectId: params.configObjectId, context: actorContext(c) }) })
        } catch (error) {
          return routeErrorResponse(c, error)
        }
      })
  }

  withPluginArchOrgContext(app, "get", pluginArchRoutePaths.configObjectPlugins,
    paramValidator(configObjectParamsSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Config Objects"],
      summary: "List config object plugins",
      description: "Lists plugins that currently include the config object.",
      responses: {
        200: jsonResponse("Config object plugins returned successfully.", pluginMembershipListResponseSchema),
        400: jsonResponse("The config object plugin path parameters were invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to view config object plugins.", unauthorizedSchema),
        404: jsonResponse("The config object could not be found.", notFoundSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const params = validParam<any>(c)
        return c.json(await listConfigObjectPlugins({ configObjectId: params.configObjectId, context: actorContext(c) }))
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "post", pluginArchRoutePaths.configObjectPlugins,
    paramValidator(configObjectParamsSchema),
    jsonValidator(configObjectPluginAttachSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Config Objects"],
      summary: "Attach config object to plugin",
      description: "Adds a config object to a plugin when the caller can edit the target plugin.",
      responses: {
        201: jsonResponse("Plugin membership created successfully.", pluginMembershipMutationResponseSchema),
        400: jsonResponse("The plugin membership request was invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to manage plugin membership.", unauthorizedSchema),
        403: jsonResponse("The caller lacks permission to edit the target plugin.", forbiddenSchema),
        404: jsonResponse("The config object or plugin could not be found.", notFoundSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const params = validParam<any>(c)
        const body = validJson<any>(c)
        return c.json({ ok: true, item: await attachConfigObjectToPlugin({ configObjectId: params.configObjectId, context: actorContext(c), membershipSource: body.membershipSource, pluginId: body.pluginId }) }, 201)
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "delete", pluginArchRoutePaths.configObjectPlugin,
    paramValidator(configObjectParamsSchema.extend(pluginParamsSchema.pick({ pluginId: true }).shape)),
    describeRoute({
      "x-mcp": true,
      tags: ["Config Objects"],
      summary: "Remove config object from plugin",
      description: "Removes one active plugin membership from a config object.",
      responses: {
        204: emptyResponse("Plugin membership removed successfully."),
        400: jsonResponse("The plugin membership path parameters were invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to manage plugin membership.", unauthorizedSchema),
        403: jsonResponse("The caller lacks permission to edit the target plugin.", forbiddenSchema),
        404: jsonResponse("The plugin membership could not be found.", notFoundSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const params = validParam<any>(c)
        await removeConfigObjectFromPlugin({ configObjectId: params.configObjectId, context: actorContext(c), pluginId: params.pluginId })
        return c.body(null, 204)
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "get", pluginArchRoutePaths.configObjectAccess,
    paramValidator(configObjectParamsSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Config Objects"],
      summary: "List config object access grants",
      description: "Lists direct, team, and org-wide grants for one config object.",
      responses: {
        200: jsonResponse("Config object access grants returned successfully.", accessGrantListResponseSchema),
        400: jsonResponse("The access path parameters were invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to manage config object access.", unauthorizedSchema),
        403: jsonResponse("The caller lacks permission to manage config object access.", forbiddenSchema),
        404: jsonResponse("The config object could not be found.", notFoundSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const params = validParam<any>(c)
        return c.json(await listResourceAccess({ context: actorContext(c), resourceId: params.configObjectId, resourceKind: "config_object" }))
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "post", pluginArchRoutePaths.configObjectAccess,
    paramValidator(configObjectParamsSchema),
    jsonValidator(resourceAccessGrantWriteSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Config Objects"],
      summary: "Grant config object access",
      description: "Creates or reactivates one access grant for a config object.",
      responses: {
        201: jsonResponse("Config object access grant created successfully.", accessGrantMutationResponseSchema),
        400: jsonResponse("The access grant request was invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to manage config object access.", unauthorizedSchema),
        403: jsonResponse("The caller lacks permission to manage config object access.", forbiddenSchema),
        404: jsonResponse("The config object could not be found.", notFoundSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const params = validParam<any>(c)
        const body = validJson<any>(c)
        return c.json({ ok: true, item: await createResourceAccessGrant({ context: actorContext(c), resourceId: params.configObjectId, resourceKind: "config_object", value: body }) }, 201)
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "delete", pluginArchRoutePaths.configObjectAccessGrant,
    paramValidator(configObjectAccessGrantParamsSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Config Objects"],
      summary: "Revoke config object access",
      description: "Soft-revokes one config object access grant.",
      responses: {
        204: emptyResponse("Config object access revoked successfully."),
        400: jsonResponse("The access grant path parameters were invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to manage config object access.", unauthorizedSchema),
        403: jsonResponse("The caller lacks permission to manage config object access.", forbiddenSchema),
        404: jsonResponse("The access grant could not be found.", notFoundSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const params = validParam<any>(c)
        await deleteResourceAccessGrant({ context: actorContext(c), grantId: params.grantId, resourceId: params.configObjectId, resourceKind: "config_object" })
        return c.body(null, 204)
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "get", pluginArchRoutePaths.plugins,
    queryValidator(pluginListQuerySchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Plugins"],
      summary: "List plugins",
      description: "Lists plugins visible to the current organization member.",
      responses: {
        200: jsonResponse("Plugins returned successfully.", pluginListResponseSchema),
        400: jsonResponse("The plugin query parameters were invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to list plugins.", unauthorizedSchema),
      },
    }),
    async (c: OrgContext) => {
      const query = validQuery<any>(c)
      return c.json(await listPlugins({ context: actorContext(c), cursor: query.cursor, includeAccess: query.includeAccess, includeTotal: query.includeTotal, includeFacets: query.includeFacets, limit: query.limit, q: query.q, name: query.name, status: query.status, teamId: query.teamId, memberId: query.memberId, ownerId: query.ownerId }))
    })

  withPluginArchOrgContext(app, "post", pluginArchRoutePaths.plugins,
    jsonValidator(pluginCreateSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Plugins"],
      summary: "Create plugin",
      description: "Creates a plugin and can also create components, share org-wide, and publish to a marketplace in one request. An mcp component may carry the same connection setup as the Connections page (authentication, credential mode, API key, OAuth app), or instead reference an existing organization connection by connectionId, so its server is configured immediately. Connection setup is for owners and admins; other members may reference only a connection they added themselves.",
      responses: {
        201: jsonResponse("Plugin created successfully.", pluginMutationResponseSchema),
        400: jsonResponse("The plugin creation request was invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to create plugins.", unauthorizedSchema),
        403: jsonResponse("The caller lacks permission to create plugins.", forbiddenSchema),
        404: jsonResponse("The marketplace could not be found.", notFoundSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const context = actorContext(c)
        const body = validJson<PluginCreateBody>(c)
        await requirePluginArchCapability(context, "plugin.create")
        if (body.orgWide === true && !(await pluginArchHasPermission(context, "sharing.share_org_wide"))) {
          throw new PluginArchAuthorizationError(403, "forbidden", "Only organization owners and admins can create org-wide plugins.")
        }
        if ((body.components?.length ?? 0) > 0) {
          await requirePluginArchCapability(context, "config_object.create")
        }
        const sessionId = c.get("session")?.id
        if (body.components?.some((component) => component.connection && isAgentPluginMcpSecretSetup({
          apiKey: component.connection.apiKey,
          oauthClient: component.connection.oauthClient,
          sessionId,
        }))) {
          return c.json({ error: "invalid_request", message: "Plugin MCP credentials cannot be set from the agent. Add them in the OpenWork Cloud dashboard under Connections." }, 400)
        }
        return c.json({
          ok: true,
          item: await createPluginBundle({
            components: body.components?.map((component) => ({ connection: component.connection, connectionId: component.connectionId, type: component.type, value: component.input })),
            context,
            description: body.description,
            marketplaceId: body.marketplaceId,
            name: body.name,
            orgWide: body.orgWide,
            sourceRepositoryUrl: body.sourceRepositoryUrl,
          }),
        }, 201)
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "post", pluginArchRoutePaths.pluginSkillZipUploadTicket,
    describeRoute({
      "x-mcp": false,
      "x-mcp-reason": "browser_session_only",
      tags: ["Plugins"],
      summary: "Get a ticket to upload a skill ZIP directly",
      description: `Signs a ticket that stands in for the caller's sign-in session on POST /v1/plugins/skill-zip only, so a browser can send a large archive straight to den-api instead of through the web app's proxy. Send it as \`Authorization: Bearer <ticket>\` to \`uploadUrl\`. It works once and expires after ${SKILL_ZIP_TICKET_TTL_SECONDS} seconds. Only a signed-in member who may create plugins gets one; API keys and agent tokens upload directly instead.`,
      responses: {
        201: jsonResponse("Upload ticket issued.", skillZipUploadTicketResponseSchema),
        401: jsonResponse("The caller must be signed in to import skills.", unauthorizedSchema),
        403: jsonResponse("The caller lacks permission to create plugins, or did not sign in with a browser session.", forbiddenSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const context = actorContext(c)
        await requirePluginArchCapability(context, "plugin.create")
        await requirePluginArchCapability(context, "config_object.create")
        const issued = issueSkillZipTicket(c, { method: "POST", path: SKILL_ZIP_UPLOAD_PATH })
        return c.json({ ticket: issued.ticket, uploadUrl: issued.url, expiresAt: issued.expiresAt }, 201)
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "post", pluginArchRoutePaths.pluginSkillZip,
    describeRoute({
      "x-mcp": true,
      tags: ["Plugins"],
      summary: "Import a skill from a ZIP archive",
      description: "Creates a private plugin holding one skill from a .zip in the layout Anthropic's Agent Skills use (and Claude exports): SKILL.md at the root, or in one folder named after the skill, with any supporting files beside it. Send multipart form data with the archive in `file` and an optional `pluginName` (the skill name by default). Files of any type; up to 40 MB per archive, 500 files, 10 MB per file and 30 MB of supporting files. The skill is available to its creator at once and is not shared.",
      responses: {
        201: jsonResponse("Plugin and skill created from the archive.", pluginMutationResponseSchema),
        400: jsonResponse("The archive or the skill in it was invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to import skills.", unauthorizedSchema),
        403: jsonResponse("The caller lacks permission to create plugins.", forbiddenSchema),
        413: jsonResponse("The archive is larger than 40 MB.", invalidRequestSchema),
      },
    }),
    skillZipBodyLimit,
    async (c: OrgContext) => {
      try {
        const context = actorContext(c)
        await requirePluginArchCapability(context, "plugin.create")
        await requirePluginArchCapability(context, "config_object.create")
        const upload = await uploadedSkillZip(c)
        return c.json({
          ok: true,
          item: await createPluginBundle({
            context,
            name: upload.pluginName ?? skillNameFromMarkdown(upload.skillMarkdown) ?? "Imported skill",
            components: [{ type: "skill", value: { rawSourceText: upload.skillMarkdown, normalizedPayloadJson: { files: upload.files } } }],
          }),
        }, 201)
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "post", pluginArchRoutePaths.anthropicSkillsPreview,
    refuseMachineSecrets(["apiKey"]),
    jsonValidator(anthropicSkillsPreviewSchema),
    describeRoute({
      "x-mcp": false,
      "x-mcp-reason": "requires_private_secret",
      tags: ["Plugins"],
      summary: "List a workspace's custom skills on Anthropic",
      description: `Lists the custom Agent Skills in the Anthropic workspace of the API key a person enters, so they can choose which to bring to OpenWork. The key is used for this request only and is never stored; the agent and API keys cannot send it. Lists at most ${ANTHROPIC_SKILLS_MAX} skills.`,
      responses: {
        200: jsonResponse("The workspace's custom skills.", anthropicSkillsPreviewResponseSchema),
        400: jsonResponse("The key was missing, not accepted, or sent by the agent.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
        403: jsonResponse("The caller lacks permission to create plugins.", forbiddenSchema),
        502: jsonResponse("Anthropic could not be reached or answered with an error.", invalidRequestSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const context = actorContext(c)
        await requirePluginArchCapability(context, "plugin.create")
        await requirePluginArchCapability(context, "config_object.create")
        const body = validJson<z.infer<typeof anthropicSkillsPreviewSchema>>(c)
        return c.json(await listAnthropicCustomSkills(body.apiKey))
      } catch (error) {
        return routeErrorResponse(c, anthropicFailure(error))
      }
    })

  withPluginArchOrgContext(app, "post", pluginArchRoutePaths.anthropicSkillsImport,
    refuseMachineSecrets(["apiKey"]),
    jsonValidator(anthropicSkillsImportSchema),
    describeRoute({
      "x-mcp": false,
      "x-mcp-reason": "requires_private_secret",
      tags: ["Plugins"],
      summary: "Import custom skills from Anthropic",
      description: "Downloads each chosen custom skill's latest version from Anthropic with the API key a person enters, and creates one private plugin per skill holding it with all its files, like a ZIP import. The key is used for this request only and is never stored; the agent and API keys cannot send it. Each skill succeeds or fails on its own; the results say which and why.",
      responses: {
        200: jsonResponse("Each chosen skill's outcome.", anthropicSkillsImportResponseSchema),
        400: jsonResponse("The request was invalid or the key was sent by the agent.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in.", unauthorizedSchema),
        403: jsonResponse("The caller lacks permission to create plugins.", forbiddenSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const context = actorContext(c)
        await requirePluginArchCapability(context, "plugin.create")
        await requirePluginArchCapability(context, "config_object.create")
        const body = validJson<z.infer<typeof anthropicSkillsImportSchema>>(c)
        const results: z.infer<typeof anthropicSkillsImportResponseSchema>["results"] = []
        for (const skillId of [...new Set(body.skillIds)]) {
          let name: string | null = null
          try {
            const downloaded = await downloadAnthropicSkill(body.apiKey, skillId)
            name = downloaded.displayName
            const skill = readSkillZip(downloaded.zip)
            const plugin = await createPluginBundle({
              context,
              name: downloaded.displayName || skillNameFromMarkdown(skill.skillMarkdown) || "Imported skill",
              components: [{ type: "skill", value: { rawSourceText: skill.skillMarkdown, normalizedPayloadJson: { files: skill.files } } }],
            })
            results.push({ skillId, name, ok: true, pluginId: plugin.id })
          } catch (error) {
            const failure = error instanceof SkillZipError
              ? new PluginArchRouteFailure(400, "invalid_skill_zip", error.message)
              : anthropicFailure(error)
            if (!(failure instanceof PluginArchRouteFailure)) throw failure
            results.push({ skillId, name, ok: false, error: failure.error, message: failure.message })
          }
        }
        return c.json({ results })
      } catch (error) {
        return routeErrorResponse(c, anthropicFailure(error))
      }
    })

  withPluginArchOrgContext(app, "get", pluginArchRoutePaths.plugin,
    paramValidator(pluginParamsSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Plugins"],
      summary: "Get plugin",
      description: "Returns one plugin detail when the caller can view it.",
      responses: {
        200: jsonResponse("Plugin returned successfully.", pluginDetailResponseSchema),
        400: jsonResponse("The plugin path parameters were invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to view plugins.", unauthorizedSchema),
        404: jsonResponse("The plugin could not be found.", notFoundSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const params = validParam<any>(c)
        return c.json({ item: await getPluginDetail(actorContext(c), params.pluginId) })
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "patch", pluginArchRoutePaths.plugin,
    paramValidator(pluginParamsSchema),
    jsonValidator(pluginUpdateSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Plugins"],
      summary: "Update plugin",
      description: "Updates plugin metadata.",
      responses: {
        200: jsonResponse("Plugin updated successfully.", pluginMutationResponseSchema),
        400: jsonResponse("The plugin update request was invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to update plugins.", unauthorizedSchema),
        403: jsonResponse("The caller lacks permission to edit this plugin.", forbiddenSchema),
        404: jsonResponse("The plugin could not be found.", notFoundSchema),
        409: jsonResponse("Another plugin in the organization already has this key (external_key_taken).", externalKeyConflictSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const params = validParam<any>(c)
        const body = validJson<any>(c)
        return c.json({ ok: true, item: await updatePlugin({ context: actorContext(c), description: body.description, externalKey: body.externalKey, name: body.name, pluginId: params.pluginId }) })
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  for (const [path, action] of [[pluginArchRoutePaths.pluginArchive, "archive"], [pluginArchRoutePaths.pluginRestore, "restore"]] as const) {
    withPluginArchOrgContext(app, "post", path,
      paramValidator(pluginParamsSchema),
      describeRoute({
        "x-mcp": true,
        tags: ["Plugins"],
        summary: `${action} plugin`,
        description: `${action} a plugin without touching its historical memberships.`,
        responses: {
          200: jsonResponse("Plugin lifecycle updated successfully.", pluginMutationResponseSchema),
          400: jsonResponse("The plugin lifecycle path parameters were invalid.", invalidRequestSchema),
          401: jsonResponse("The caller must be signed in to manage plugins.", unauthorizedSchema),
          403: jsonResponse("The caller lacks permission to manage this plugin.", forbiddenSchema),
          404: jsonResponse("The plugin could not be found.", notFoundSchema),
        },
      }),
      async (c: OrgContext) => {
        try {
          const params = validParam<any>(c)
          return c.json({ ok: true, item: await setPluginLifecycle({ action, context: actorContext(c), pluginId: params.pluginId }) })
        } catch (error) {
          return routeErrorResponse(c, error)
        }
      })
  }

  withPluginArchOrgContext(app, "get", pluginArchRoutePaths.pluginConfigObjects,
    paramValidator(pluginParamsSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Plugins"],
      summary: "List plugin config objects",
      description: "Lists plugin memberships and resolved config object projections.",
      responses: {
        200: jsonResponse("Plugin memberships returned successfully.", pluginMembershipListResponseSchema),
        400: jsonResponse("The plugin membership path parameters were invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to view plugin memberships.", unauthorizedSchema),
        404: jsonResponse("The plugin could not be found.", notFoundSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const params = validParam<any>(c)
        return c.json(await listPluginMemberships({ context: actorContext(c), includeConfigObjects: true, onlyActive: false, pluginId: params.pluginId }))
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "post", pluginArchRoutePaths.pluginConfigObjects,
    paramValidator(pluginParamsSchema),
    jsonValidator(pluginMembershipWriteSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Plugins"],
      summary: "Add plugin config object",
      description: "Adds a config object to a plugin. Workflows require manager access because this can expand their audience through Plugin and Marketplace grants.",
      responses: {
        201: jsonResponse("Plugin membership created successfully.", pluginMembershipMutationResponseSchema),
        400: jsonResponse("The plugin membership request was invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to manage plugin memberships.", unauthorizedSchema),
        403: jsonResponse("The caller lacks permission to edit this plugin.", forbiddenSchema),
        404: jsonResponse("The plugin or config object could not be found.", notFoundSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const params = validParam<any>(c)
        const body = validJson<any>(c)
        return c.json({ ok: true, item: await addPluginMembership({ configObjectId: body.configObjectId, context: actorContext(c), membershipSource: body.membershipSource, pluginId: params.pluginId }) }, 201)
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "delete", pluginArchRoutePaths.pluginConfigObject,
    paramValidator(pluginParamsSchema.extend(configObjectParamsSchema.pick({ configObjectId: true }).shape)),
    describeRoute({
      "x-mcp": true,
      tags: ["Plugins"],
      summary: "Remove plugin config object",
      description: "Removes one config object from a plugin. Workflows require manager access because this revokes inherited Plugin or Marketplace access.",
      responses: {
        204: emptyResponse("Plugin membership removed successfully."),
        400: jsonResponse("The plugin membership path parameters were invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to manage plugin memberships.", unauthorizedSchema),
        403: jsonResponse("The caller lacks permission to edit this plugin.", forbiddenSchema),
        404: jsonResponse("The plugin membership could not be found.", notFoundSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const params = validParam<any>(c)
        await removePluginMembership({ configObjectId: params.configObjectId, context: actorContext(c), pluginId: params.pluginId })
        return c.body(null, 204)
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "get", pluginArchRoutePaths.pluginResolved,
    paramValidator(pluginParamsSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Plugins"],
      summary: "Get resolved plugin",
      description: "Lists active plugin memberships with the current config object projection for each item. Not recorded in organization audit logs: clients call it once per plugin on every load and sync, so it is excluded from audit capture as a high-volume read.",
      responses: {
        200: jsonResponse("Resolved plugin returned successfully.", pluginMembershipListResponseSchema),
        400: jsonResponse("The plugin path parameters were invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to view resolved plugins.", unauthorizedSchema),
        404: jsonResponse("The plugin could not be found.", notFoundSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const params = validParam<any>(c)
        return c.json(await listPluginMemberships({
          context: actorContext(c),
          includeConfigObjects: true,
          legacyWorkflowObjectType: true,
          onlyActive: true,
          pluginId: params.pluginId,
        }))
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "get", pluginArchRoutePaths.resolvedPlugins,
    queryValidator(resolvedPluginsQuerySchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Plugins"],
      summary: "Get resolved plugins",
      description: "Returns GET /v1/plugins/:pluginId/resolved for up to 100 plugins in one request, so a client loading every plugin's contents makes one call instead of one per plugin. Each visible plugin's body is the one the single-plugin route returns; plugins the caller cannot view or that do not exist are listed under failures with that route's error. Not recorded in organization audit logs, like the single-plugin route.",
      responses: {
        200: jsonResponse("Resolved plugins returned successfully.", resolvedPluginsResponseSchema),
        400: jsonResponse("The plugin ids were invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to view resolved plugins.", unauthorizedSchema),
      },
    }),
    async (c: OrgContext) => {
      const query = validQuery<z.infer<typeof resolvedPluginsQuerySchema>>(c)
      return c.json(await listResolvedPlugins({ context: actorContext(c), pluginIds: query.pluginIds }))
    })

  withPluginArchOrgContext(app, "post", pluginArchRoutePaths.pluginMcpConnections,
    paramValidator(pluginParamsSchema),
    jsonValidator(pluginMcpRequirementConfigureSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Plugins"],
      summary: "Configure plugin MCP requirement",
      description: "Admin-only privileged setup for one declared remote MCP server. The server name and URL are derived from the active plugin config object; the request never supplies a URL and does not start OAuth.",
      responses: {
        200: jsonResponse("Plugin MCP requirement configured successfully.", pluginMcpRequirementConfigureResponseSchema),
        400: jsonResponse("The plugin MCP requirement request was invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to configure plugin MCP requirements.", unauthorizedSchema),
        403: jsonResponse("Only workspace owners and admins can configure plugin MCP requirements.", forbiddenSchema),
        404: jsonResponse("The plugin MCP requirement could not be found.", notFoundSchema),
      },
    }),
    configurePluginMcpConnectionResponse)

  withPluginArchOrgContext(app, "post", pluginArchRoutePaths.pluginGithubMcpImportPreview,
    jsonValidator(githubPluginMcpImportPreviewSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["GitHub"],
      summary: "Preview GitHub plugin marketplace import",
      description: "Reads a public GitHub plugin URL and returns skills and remote MCP servers that can be imported into an organization marketplace.",
      responses: {
        200: jsonResponse("GitHub plugin MCP import preview returned successfully.", githubPluginMcpImportPreviewResponseSchema),
        400: jsonResponse("The GitHub plugin MCP import preview request was invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to preview plugin MCP imports.", unauthorizedSchema),
        404: jsonResponse("The GitHub plugin path could not be found.", notFoundSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const body = validJson<{
          githubUrl: string
        }>(c)
        return c.json({ ok: true, item: await previewGithubPluginMcpImport({ context: actorContext(c), githubUrl: body.githubUrl }) })
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "post", pluginArchRoutePaths.pluginGithubMcpImport,
    jsonValidator(githubPluginMcpImportSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["GitHub"],
      summary: "Create a plugin from GitHub",
      description: "Creates one plugin from selected skills and remote MCP servers in a public GitHub plugin URL, applies the requested access grants (private to the creator when access is omitted), and optionally publishes it into an organization marketplace. Declared and known-server authentication requirements take precedence over the request-wide auth fallback.",
      responses: {
        200: jsonResponse("GitHub plugin MCPs imported successfully.", githubPluginMcpImportResponseSchema),
        400: jsonResponse("The GitHub plugin MCP import request was invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to import plugin MCPs.", unauthorizedSchema),
        403: jsonResponse("The caller lacks permission to import plugin MCPs.", forbiddenSchema),
        404: jsonResponse("The GitHub plugin path or marketplace could not be found.", notFoundSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const context = actorContext(c)
        await requirePluginArchCapability(context, "plugin.create")
        const body = validJson<z.infer<typeof githubPluginMcpImportSchema>>(c)
        return c.json({ ok: true, item: await importGithubPluginMcps({
          access: body.access,
          authType: body.authType,
          context,
          credentialMode: body.credentialMode,
          description: body.description,
          githubUrl: body.githubUrl,
          marketplaceId: body.marketplaceId,
          name: body.name,
          selectedSkillKeys: body.selectedSkillKeys,
          selectedServerKeys: body.selectedServerKeys,
          selectedServerNames: body.selectedServerNames,
        }) })
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "get", pluginArchRoutePaths.pluginAccess,
    paramValidator(pluginParamsSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Plugins"],
      summary: "List plugin access grants",
      description: "Lists direct, team, and org-wide grants for a plugin.",
      responses: {
        200: jsonResponse("Plugin access grants returned successfully.", accessGrantListResponseSchema),
        400: jsonResponse("The plugin access path parameters were invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to manage plugin access.", unauthorizedSchema),
        403: jsonResponse("The caller lacks permission to manage plugin access.", forbiddenSchema),
        404: jsonResponse("The plugin could not be found.", notFoundSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const params = validParam<any>(c)
        return c.json(await listResourceAccess({ context: actorContext(c), resourceId: params.pluginId, resourceKind: "plugin" }))
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "get", pluginArchRoutePaths.mePluginAccess,
    describeRoute({
      "x-mcp": true,
      tags: ["Plugins"],
      summary: "List my effective plugin access",
      description: "Lists active plugins in the caller's organization library and every access edge that applies to the caller.",
      responses: {
        200: jsonResponse("Effective member plugin access returned successfully.", mePluginAccessListResponseSchema),
        401: jsonResponse("The caller must be signed in to view plugin access.", unauthorizedSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        return c.json(await listMeEffectivePluginAccess({ context: actorContext(c) }))
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "get", pluginArchRoutePaths.meLibrary,
    describeRoute({
      "x-mcp": true,
      tags: ["Plugins"],
      summary: "List my library",
      description: "Lists the Workflows, Remote MCP Apps, plugins, and connections the caller can use, with every applicable access edge. Workflows and Remote MCP Apps remain config objects contained by their parent OpenWork Connect Plugin.",
      responses: {
        200: jsonResponse("Effective member library returned successfully.", meLibraryListResponseSchema),
        401: jsonResponse("The caller must be signed in to view their library.", unauthorizedSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const context = actorContext(c)
        const [pluginItems, connections, workflowItems] = await Promise.all([
          listMeLibraryPluginItems({ context }),
          listMemberUsableConnectionFacts({ context }),
          listWorkflowLibraryItems({ context }),
        ])
        const connectionItems = await listMeLibraryConnectionItems({ connections, context })
        const items = [...pluginItems, ...connectionItems, ...workflowItems]
        items.sort((left, right) => {
          const byName = left.name.localeCompare(right.name)
          return byName !== 0 ? byName : left.id.localeCompare(right.id)
        })
        return c.json({ items })
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "get", pluginArchRoutePaths.teamPluginAccess,
    paramValidator(teamParamsSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Plugins"],
      summary: "List effective team plugin access",
      description: "Lists plugins available to a team through direct grants, marketplace grants, and organization-wide grants.",
      responses: {
        200: jsonResponse("Effective team plugin access returned successfully.", teamPluginAccessListResponseSchema),
        400: jsonResponse("The team access path parameters were invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to view team plugin access.", unauthorizedSchema),
        403: jsonResponse("The caller lacks permission to view this team's plugin access.", forbiddenSchema),
        404: jsonResponse("The team could not be found.", notFoundSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const params = validParam<z.infer<typeof teamParamsSchema>>(c)
        return c.json(await listTeamEffectivePluginAccess({
          context: actorContext(c),
          teamId: normalizeDenTypeId("team", params.teamId),
        }))
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "post", pluginArchRoutePaths.pluginAccess,
    paramValidator(pluginParamsSchema),
    jsonValidator(resourceAccessGrantWriteSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Plugins"],
      summary: "Grant plugin access",
      description: "Creates or reactivates one access grant for a plugin.",
      responses: {
        201: jsonResponse("Plugin access grant created successfully.", accessGrantMutationResponseSchema),
        400: jsonResponse("The plugin access request was invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to manage plugin access.", unauthorizedSchema),
        403: jsonResponse("The caller lacks permission to manage plugin access.", forbiddenSchema),
        404: jsonResponse("The plugin could not be found.", notFoundSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const params = validParam<any>(c)
        return c.json({ ok: true, item: await createResourceAccessGrant({ context: actorContext(c), resourceId: params.pluginId, resourceKind: "plugin", value: validJson<any>(c) }) }, 201)
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "delete", pluginArchRoutePaths.pluginAccessGrant,
    paramValidator(pluginAccessGrantParamsSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Plugins"],
      summary: "Revoke plugin access",
      description: "Soft-revokes one plugin access grant.",
      responses: {
        204: emptyResponse("Plugin access revoked successfully."),
        400: jsonResponse("The plugin access path parameters were invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to manage plugin access.", unauthorizedSchema),
        403: jsonResponse("The caller lacks permission to manage plugin access.", forbiddenSchema),
        404: jsonResponse("The access grant could not be found.", notFoundSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const params = validParam<any>(c)
        await deleteResourceAccessGrant({ context: actorContext(c), grantId: params.grantId, resourceId: params.pluginId, resourceKind: "plugin" })
        return c.body(null, 204)
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "get", "/v1/marketplaces/by-key/:externalKey",
    paramValidator(externalKeyParamsSchema),
    describeRoute({ "x-mcp": true, tags: ["Marketplaces"], summary: "Read marketplace by stable key",
      description: "Reads the marketplace identified by the stable externalKey assigned through declarative provisioning.",
      responses: { 200: jsonResponse("Marketplace configuration.", marketplaceDetailResponseSchema), 404: jsonResponse("Resource not found.", notFoundSchema) } }),
    async (c: OrgContext) => {
      try {
        const context = actorContext(c)
        const { externalKey } = validParam<z.infer<typeof externalKeyParamsSchema>>(c)
        const row = await findMarketplaceByExternalKey(context, externalKey)
        if (!row) return c.json({ error: "marketplace_not_found" }, 404)
        return c.json({ item: await getMarketplaceDetail(context, row.id) })
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "put", "/v1/marketplaces/by-key/:externalKey",
    paramValidator(externalKeyParamsSchema),
    jsonValidator(marketplaceCreateSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Marketplaces"],
      summary: "Apply marketplace by stable key",
      description: "Creates or replaces marketplace metadata. Omitted description and logo are cleared. Memberships and access grants are managed separately. Archived marketplaces must be explicitly restored before applying.",
      responses: declarativeResponses(marketplaceMutationResponseSchema),
    }),
    async (c: OrgContext) => {
      try {
        const denied = await requirePermissionWithFreshSession(c, "marketplaces.manage")
        if (denied) return denied
        if (c.req.header("If-Match") || c.req.header("If-None-Match")) return c.json({ error: "unsupported_precondition" }, 400)
        const context = actorContext(c)
        const { externalKey } = validParam<z.infer<typeof externalKeyParamsSchema>>(c)
        const body = validJson<z.infer<typeof marketplaceCreateSchema>>(c)
        const input = { context, name: body.name, description: body.description ?? null, logoUrl: body.logoUrl ?? null }
        const replace = async (row: NonNullable<Awaited<ReturnType<typeof findMarketplaceByExternalKey>>>) => {
          if (row.status !== "active") return c.json({ error: "marketplace_inactive", message: "Restore this marketplace before applying its configuration." }, 409)
          return c.json({ ok: true, item: await updateMarketplace({ ...input, marketplaceId: row.id }) })
        }
        const existing = await findMarketplaceByExternalKey(context, externalKey)
        if (existing) return replace(existing)
        await requirePluginArchCapability(context, "marketplace.create")
        try {
          return c.json({ ok: true, item: await createMarketplace({ ...input, externalKey }) }, 201)
        } catch (error) {
          if (!isDuplicateEntry(error)) throw error
          const winner = await findMarketplaceByExternalKey(context, externalKey)
          if (!winner) throw error
          return replace(winner)
        }
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "delete", "/v1/marketplaces/by-key/:externalKey",
    paramValidator(externalKeyParamsSchema),
    describeRoute({ "x-mcp": true, tags: ["Marketplaces"], summary: "Delete marketplace by stable key",
      description: "Deletes the marketplace identified by its stable externalKey. Idempotent: deleting a key that does not exist is reported as already removed.",
      responses: { 200: jsonResponse("Idempotent deletion result.", declarativeDeleteSchema) } }),
    async (c: OrgContext) => {
      try {
        const denied = await requirePermissionWithFreshSession(c, "marketplaces.manage")
        if (denied) return denied
        const context = actorContext(c)
        const { externalKey } = validParam<z.infer<typeof externalKeyParamsSchema>>(c)
        const existing = await findMarketplaceByExternalKey(context, externalKey)
        if (!existing) return c.json({ ok: true, deleted: false })
        await setMarketplaceLifecycle({ context, marketplaceId: existing.id, action: "delete" })
        return c.json({ ok: true, deleted: true })
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "get", pluginArchRoutePaths.marketplaces,
    queryValidator(marketplaceListQuerySchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Marketplaces"],
      summary: "List marketplaces",
      description: "Lists marketplaces visible to the current organization member.",
      responses: {
        200: jsonResponse("Marketplaces returned successfully.", marketplaceListResponseSchema),
        400: jsonResponse("The marketplace query parameters were invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to list marketplaces.", unauthorizedSchema),
      },
    }),
    async (c: OrgContext) => {
      const query = validQuery<any>(c)
      return c.json(await listMarketplaces({ context: actorContext(c), cursor: query.cursor, limit: query.limit, q: query.q, status: query.status }))
    })

  withPluginArchOrgContext(app, "post", pluginArchRoutePaths.marketplaces,
    jsonValidator(marketplaceCreateSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Marketplaces"],
      summary: "Create marketplace",
      description: "Creates a new private marketplace and grants the creator manager access.",
      responses: {
        201: jsonResponse("Marketplace created successfully.", marketplaceMutationResponseSchema),
        400: jsonResponse("The marketplace creation request was invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to create marketplaces.", unauthorizedSchema),
        403: jsonResponse("The caller lacks permission to create marketplaces.", forbiddenSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const context = actorContext(c)
        await requirePluginArchCapability(context, "marketplace.create")
        const body = validJson<any>(c)
        return c.json({ ok: true, item: await createMarketplace({ context, description: body.description, logoUrl: body.logoUrl, name: body.name }) }, 201)
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "get", pluginArchRoutePaths.marketplace,
    paramValidator(marketplaceParamsSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Marketplaces"],
      summary: "Get marketplace",
      description: "Returns one marketplace detail when the caller can view it.",
      responses: {
        200: jsonResponse("Marketplace returned successfully.", marketplaceDetailResponseSchema),
        400: jsonResponse("The marketplace path parameters were invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to view marketplaces.", unauthorizedSchema),
        404: jsonResponse("The marketplace could not be found.", notFoundSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const params = validParam<any>(c)
        return c.json({ item: await getMarketplaceDetail(actorContext(c), params.marketplaceId) })
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "patch", pluginArchRoutePaths.marketplace,
    paramValidator(marketplaceParamsSchema),
    jsonValidator(marketplaceUpdateSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Marketplaces"],
      summary: "Update marketplace",
      description: "Updates marketplace metadata.",
      responses: {
        200: jsonResponse("Marketplace updated successfully.", marketplaceMutationResponseSchema),
        400: jsonResponse("The marketplace update request was invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to update marketplaces.", unauthorizedSchema),
        403: jsonResponse("The caller lacks permission to edit this marketplace.", forbiddenSchema),
        404: jsonResponse("The marketplace could not be found.", notFoundSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const params = validParam<any>(c)
        const body = validJson<any>(c)
        return c.json({ ok: true, item: await updateMarketplace({ context: actorContext(c), description: body.description, logoUrl: body.logoUrl, marketplaceId: params.marketplaceId, name: body.name }) })
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  for (const [path, action] of [
    [pluginArchRoutePaths.marketplaceArchive, "archive"],
    [pluginArchRoutePaths.marketplaceDelete, "delete"],
    [pluginArchRoutePaths.marketplaceRestore, "restore"],
  ] as const) {
    withPluginArchOrgContext(app, "post", path,
      paramValidator(marketplaceParamsSchema),
      describeRoute({
        "x-mcp": true,
        tags: ["Marketplaces"],
        summary: `${action} marketplace`,
        description: action === "delete"
          ? "Permanently deletes a custom marketplace and its relationships."
          : `${action} a marketplace without deleting its plugins.`,
        responses: {
          200: jsonResponse("Marketplace lifecycle updated successfully.", marketplaceMutationResponseSchema),
          400: jsonResponse("The marketplace lifecycle path parameters were invalid.", invalidRequestSchema),
          401: jsonResponse("The caller must be signed in to manage marketplaces.", unauthorizedSchema),
          403: jsonResponse("The caller lacks permission to manage this marketplace.", forbiddenSchema),
          404: jsonResponse("The marketplace could not be found.", notFoundSchema),
          ...(action === "delete" ? {
            409: jsonResponse("A built-in or connector-managed marketplace cannot be deleted.", marketplaceConflictSchema),
          } : {}),
        },
      }),
      async (c: OrgContext) => {
        try {
          const params = validParam<any>(c)
          return c.json({ ok: true, item: await setMarketplaceLifecycle({ action, context: actorContext(c), marketplaceId: params.marketplaceId }) })
        } catch (error) {
          return routeErrorResponse(c, error)
        }
      })
  }

  withPluginArchOrgContext(app, "get", pluginArchRoutePaths.marketplacePlugins,
    paramValidator(marketplaceParamsSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Marketplaces"],
      summary: "List marketplace plugins",
      description: "Lists marketplace memberships and resolved plugin projections.",
      responses: {
        200: jsonResponse("Marketplace memberships returned successfully.", marketplacePluginListResponseSchema),
        400: jsonResponse("The marketplace membership path parameters were invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to view marketplace memberships.", unauthorizedSchema),
        404: jsonResponse("The marketplace could not be found.", notFoundSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const params = validParam<any>(c)
        return c.json(await listMarketplaceMemberships({ context: actorContext(c), includePlugins: true, marketplaceId: params.marketplaceId, onlyActive: false }))
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "get", pluginArchRoutePaths.marketplaceResolved,
    paramValidator(marketplaceParamsSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Marketplaces"],
      summary: "Get resolved marketplace plugin readiness",
      description: "Returns marketplace detail with plugins, derived source info, and each plugin's cloud readiness or required setup state.",
      responses: {
        200: jsonResponse("Marketplace resolved detail returned successfully.", marketplaceResolvedResponseSchema),
        400: jsonResponse("The marketplace path parameters were invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to view marketplaces.", unauthorizedSchema),
        404: jsonResponse("The marketplace could not be found.", notFoundSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const params = validParam<any>(c)
        return c.json({ ok: true, item: await getMarketplaceResolved({ context: actorContext(c), marketplaceId: params.marketplaceId }) })
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "post", pluginArchRoutePaths.marketplacePlugins,
    paramValidator(marketplaceParamsSchema),
    jsonValidator(marketplacePluginWriteSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Marketplaces"],
      summary: "Add marketplace plugin",
      description: "Adds a plugin to a marketplace.",
      responses: {
        201: jsonResponse("Marketplace membership created successfully.", marketplacePluginMutationResponseSchema),
        400: jsonResponse("The marketplace membership request was invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to manage marketplace memberships.", unauthorizedSchema),
        403: jsonResponse("The caller lacks permission to edit this marketplace.", forbiddenSchema),
        404: jsonResponse("The marketplace or plugin could not be found.", notFoundSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const params = validParam<any>(c)
        const body = validJson<any>(c)
        return c.json({ ok: true, item: await attachPluginToMarketplace({ context: actorContext(c), marketplaceId: params.marketplaceId, membershipSource: body.membershipSource, pluginId: body.pluginId }) }, 201)
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "delete", pluginArchRoutePaths.marketplacePlugin,
    paramValidator(marketplacePluginParamsSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Marketplaces"],
      summary: "Remove marketplace plugin",
      description: "Removes one plugin from a marketplace.",
      responses: {
        204: emptyResponse("Marketplace membership removed successfully."),
        400: jsonResponse("The marketplace membership path parameters were invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to manage marketplace memberships.", unauthorizedSchema),
        403: jsonResponse("The caller lacks permission to edit this marketplace.", forbiddenSchema),
        404: jsonResponse("The marketplace membership could not be found.", notFoundSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const params = validParam<any>(c)
        await removePluginFromMarketplace({ context: actorContext(c), marketplaceId: params.marketplaceId, pluginId: params.pluginId })
        return c.body(null, 204)
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "get", pluginArchRoutePaths.marketplaceAccess,
    paramValidator(marketplaceParamsSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Marketplaces"],
      summary: "List marketplace access grants",
      description: "Lists direct, team, and org-wide grants for a marketplace.",
      responses: {
        200: jsonResponse("Marketplace access grants returned successfully.", accessGrantListResponseSchema),
        400: jsonResponse("The marketplace access path parameters were invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to manage marketplace access.", unauthorizedSchema),
        403: jsonResponse("The caller lacks permission to manage marketplace access.", forbiddenSchema),
        404: jsonResponse("The marketplace could not be found.", notFoundSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const params = validParam<any>(c)
        return c.json(await listResourceAccess({ context: actorContext(c), resourceId: params.marketplaceId, resourceKind: "marketplace" }))
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "post", pluginArchRoutePaths.marketplaceAccess,
    paramValidator(marketplaceParamsSchema),
    jsonValidator(resourceAccessGrantWriteSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Marketplaces"],
      summary: "Grant marketplace access",
      description: "Creates or reactivates one access grant for a marketplace.",
      responses: {
        201: jsonResponse("Marketplace access grant created successfully.", accessGrantMutationResponseSchema),
        400: jsonResponse("The marketplace access request was invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to manage marketplace access.", unauthorizedSchema),
        403: jsonResponse("The caller lacks permission to manage marketplace access.", forbiddenSchema),
        404: jsonResponse("The marketplace could not be found.", notFoundSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const params = validParam<any>(c)
        return c.json({ ok: true, item: await createResourceAccessGrant({ context: actorContext(c), resourceId: params.marketplaceId, resourceKind: "marketplace", value: validJson<any>(c) }) }, 201)
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "delete", pluginArchRoutePaths.marketplaceAccessGrant,
    paramValidator(marketplaceAccessGrantParamsSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Marketplaces"],
      summary: "Revoke marketplace access",
      description: "Soft-revokes one marketplace access grant.",
      responses: {
        204: emptyResponse("Marketplace access revoked successfully."),
        400: jsonResponse("The marketplace access path parameters were invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to manage marketplace access.", unauthorizedSchema),
        403: jsonResponse("The caller lacks permission to manage marketplace access.", forbiddenSchema),
        404: jsonResponse("The access grant could not be found.", notFoundSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const params = validParam<any>(c)
        await deleteResourceAccessGrant({ context: actorContext(c), grantId: params.grantId, resourceId: params.marketplaceId, resourceKind: "marketplace" })
        return c.body(null, 204)
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "get", pluginArchRoutePaths.connectorAccounts,
    queryValidator(connectorAccountListQuerySchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Connectors"],
      summary: "List connector accounts",
      description: "Lists connector accounts for the organization.",
      responses: {
        200: jsonResponse("Connector accounts returned successfully.", connectorAccountListResponseSchema),
        400: jsonResponse("The connector account query parameters were invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to list connector accounts.", unauthorizedSchema),
      },
    }),
    async (c: OrgContext) => {
      const query = validQuery<any>(c)
      return c.json(await listConnectorAccounts({ connectorType: query.connectorType, context: actorContext(c), cursor: query.cursor, limit: query.limit, q: query.q, status: query.status }))
    })

  withPluginArchOrgContext(app, "post", pluginArchRoutePaths.connectorAccounts,
    jsonValidator(connectorAccountCreateSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Connectors"],
      summary: "Create connector account",
      description: "Creates a connector account such as a GitHub App installation binding.",
      responses: {
        201: jsonResponse("Connector account created successfully.", connectorAccountMutationResponseSchema),
        400: jsonResponse("The connector account creation request was invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to create connector accounts.", unauthorizedSchema),
        403: jsonResponse("The caller lacks permission to create connector accounts.", forbiddenSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const context = actorContext(c)
        await requirePluginArchCapability(context, "connector_account.create")
        const body = validJson<any>(c)
        return c.json({ ok: true, item: await createConnectorAccount({ connectorType: body.connectorType, context, displayName: body.displayName, externalAccountRef: body.externalAccountRef, metadata: body.metadata, remoteId: body.remoteId }) }, 201)
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "get", pluginArchRoutePaths.connectorAccount,
    paramValidator(connectorAccountParamsSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Connectors"],
      summary: "Get connector account",
      description: "Returns one connector account detail.",
      responses: {
        200: jsonResponse("Connector account returned successfully.", connectorAccountDetailResponseSchema),
        400: jsonResponse("The connector account path parameters were invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to view connector accounts.", unauthorizedSchema),
        404: jsonResponse("The connector account could not be found.", notFoundSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        return c.json({ item: await getConnectorAccountDetail(actorContext(c), validParam<any>(c).connectorAccountId) })
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "post", pluginArchRoutePaths.connectorAccountDisconnect,
    paramValidator(connectorAccountParamsSchema),
    jsonValidator(connectorAccountDisconnectSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Connectors"],
      summary: "Disconnect connector account",
      description: "Disconnects a connector account and cleans up all associated connector-managed records.",
      responses: {
        200: jsonResponse("Connector account disconnected and cleaned up successfully.", connectorAccountDisconnectResponseSchema),
        400: jsonResponse("The connector account disconnect request was invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to manage connector accounts.", unauthorizedSchema),
        403: jsonResponse("The caller lacks permission to manage connector accounts.", forbiddenSchema),
        404: jsonResponse("The connector account could not be found.", notFoundSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const context = actorContext(c)
        await requirePluginArchCapability(context, "connector_account.create")
        const params = validParam<any>(c)
        const body = validJson<any>(c)
        return c.json({ ok: true, item: await disconnectConnectorAccount({ connectorAccountId: params.connectorAccountId, context, reason: body?.reason }) })
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "get", pluginArchRoutePaths.connectorInstances,
    queryValidator(connectorInstanceListQuerySchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Connectors"],
      summary: "List connector instances",
      description: "Lists connector instances visible to the current member.",
      responses: {
        200: jsonResponse("Connector instances returned successfully.", connectorInstanceListResponseSchema),
        400: jsonResponse("The connector instance query parameters were invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to list connector instances.", unauthorizedSchema),
      },
    }),
    async (c: OrgContext) => {
      const query = validQuery<any>(c)
      return c.json(await listConnectorInstances({ connectorAccountId: query.connectorAccountId, context: actorContext(c), cursor: query.cursor, limit: query.limit, pluginId: query.pluginId, q: query.q, status: query.status }))
    })

  withPluginArchOrgContext(app, "post", pluginArchRoutePaths.connectorInstances,
    jsonValidator(connectorInstanceCreateSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Connectors"],
      summary: "Create connector instance",
      description: "Creates a new connector instance.",
      responses: {
        201: jsonResponse("Connector instance created successfully.", connectorInstanceMutationResponseSchema),
        400: jsonResponse("The connector instance creation request was invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to create connector instances.", unauthorizedSchema),
        403: jsonResponse("The caller lacks permission to create connector instances.", forbiddenSchema),
        404: jsonResponse("The connector account could not be found.", notFoundSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const context = actorContext(c)
        await requirePluginArchCapability(context, "connector_instance.create")
        const body = validJson<any>(c)
        return c.json({ ok: true, item: await createConnectorInstance({ connectorAccountId: body.connectorAccountId, connectorType: body.connectorType, config: body.config, context, name: body.name, remoteId: body.remoteId }) }, 201)
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "get", pluginArchRoutePaths.connectorInstance,
    paramValidator(connectorInstanceParamsSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Connectors"],
      summary: "Get connector instance",
      description: "Returns one connector instance detail.",
      responses: {
        200: jsonResponse("Connector instance returned successfully.", connectorInstanceDetailResponseSchema),
        400: jsonResponse("The connector instance path parameters were invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to view connector instances.", unauthorizedSchema),
        404: jsonResponse("The connector instance could not be found.", notFoundSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        return c.json({ item: await getConnectorInstanceDetail(actorContext(c), validParam<any>(c).connectorInstanceId) })
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "patch", pluginArchRoutePaths.connectorInstance,
    paramValidator(connectorInstanceParamsSchema),
    jsonValidator(connectorInstanceUpdateSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Connectors"],
      summary: "Update connector instance",
      description: "Updates one connector instance.",
      responses: {
        200: jsonResponse("Connector instance updated successfully.", connectorInstanceMutationResponseSchema),
        400: jsonResponse("The connector instance update request was invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to update connector instances.", unauthorizedSchema),
        403: jsonResponse("The caller lacks permission to edit this connector instance.", forbiddenSchema),
        404: jsonResponse("The connector instance could not be found.", notFoundSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const params = validParam<any>(c)
        const body = validJson<any>(c)
        return c.json({ ok: true, item: await updateConnectorInstance({ connectorInstanceId: params.connectorInstanceId, config: body.config, context: actorContext(c), name: body.name, remoteId: body.remoteId, status: body.status }) })
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  for (const [path, action] of [[pluginArchRoutePaths.connectorInstanceArchive, "archive"], [pluginArchRoutePaths.connectorInstanceDisable, "disable"], [pluginArchRoutePaths.connectorInstanceEnable, "enable"]] as const) {
    withPluginArchOrgContext(app, "post", path,
      paramValidator(connectorInstanceParamsSchema),
      describeRoute({
        "x-mcp": true,
        tags: ["Connectors"],
        summary: `${action} connector instance`,
        description: `${action} a connector instance.`,
        responses: {
          200: jsonResponse("Connector instance updated successfully.", connectorInstanceMutationResponseSchema),
          400: jsonResponse("The connector instance path parameters were invalid.", invalidRequestSchema),
          401: jsonResponse("The caller must be signed in to manage connector instances.", unauthorizedSchema),
          403: jsonResponse("The caller lacks permission to manage this connector instance.", forbiddenSchema),
          404: jsonResponse("The connector instance could not be found.", notFoundSchema),
        },
      }),
      async (c: OrgContext) => {
        try {
          const params = validParam<any>(c)
          return c.json({ ok: true, item: await setConnectorInstanceLifecycle({ action, connectorInstanceId: params.connectorInstanceId, context: actorContext(c) }) })
        } catch (error) {
          return routeErrorResponse(c, error)
        }
      })
  }

  withPluginArchOrgContext(app, "get", pluginArchRoutePaths.connectorInstanceConfiguration,
    paramValidator(connectorInstanceParamsSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Connectors"],
      summary: "Get connector instance configuration",
      description: "Returns the currently configured plugins and import stats for a connector instance.",
      responses: {
        200: jsonResponse("Connector instance configuration returned successfully.", connectorInstanceConfigurationResponseSchema),
        400: jsonResponse("The connector instance path parameters were invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to inspect connector instances.", unauthorizedSchema),
        404: jsonResponse("The connector instance could not be found.", notFoundSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        return c.json({ ok: true, item: await getConnectorInstanceConfiguration({ connectorInstanceId: validParam<any>(c).connectorInstanceId, context: actorContext(c) }) })
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "post", pluginArchRoutePaths.connectorInstanceRemove,
    paramValidator(connectorInstanceParamsSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Connectors"],
      summary: "Remove connector instance",
      description: "Removes a connector instance and deletes the plugins, mappings, config objects, and bindings associated with it.",
      responses: {
        200: jsonResponse("Connector instance removed and cleaned up successfully.", connectorInstanceRemoveResponseSchema),
        400: jsonResponse("The connector instance path parameters were invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to remove connector instances.", unauthorizedSchema),
        403: jsonResponse("The caller lacks permission to remove this connector instance.", forbiddenSchema),
        404: jsonResponse("The connector instance could not be found.", notFoundSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const context = actorContext(c)
        return c.json({ ok: true, item: await removeConnectorInstance({ connectorInstanceId: validParam<any>(c).connectorInstanceId, context }) })
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "post", pluginArchRoutePaths.connectorInstanceAutoImport,
    paramValidator(connectorInstanceParamsSchema),
    jsonValidator(connectorInstanceAutoImportSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Connectors"],
      summary: "Set connector instance auto-import",
      description: "Enables or disables auto-import of new plugins on future push webhooks for a connector instance.",
      responses: {
        200: jsonResponse("Connector instance auto-import updated successfully.", connectorInstanceConfigurationResponseSchema),
        400: jsonResponse("The auto-import request was invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to configure connector instances.", unauthorizedSchema),
        403: jsonResponse("The caller lacks permission to configure this connector instance.", forbiddenSchema),
        404: jsonResponse("The connector instance could not be found.", notFoundSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const context = actorContext(c)
        const params = validParam<any>(c)
        const body = validJson<any>(c)
        return c.json({ ok: true, item: await setConnectorInstanceAutoImport({ autoImportNewPlugins: Boolean(body.autoImportNewPlugins), connectorInstanceId: params.connectorInstanceId, context }) })
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "post", pluginArchRoutePaths.connectorInstanceSyncNow,
    paramValidator(connectorInstanceParamsSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Connectors"],
      summary: "Sync connector instance now",
      description: "Queues sync work for each connector target without sync work already queued or running.",
      responses: {
        200: jsonResponse("Connector instance sync queued successfully.", connectorInstanceSyncNowResponseSchema),
        400: jsonResponse("The connector instance path parameters were invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to sync connector instances.", unauthorizedSchema),
        403: jsonResponse("The caller lacks permission to edit this connector instance.", forbiddenSchema),
        404: jsonResponse("The connector instance could not be found.", notFoundSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const item = await syncConnectorInstanceNow({
          connectorInstanceId: normalizeDenTypeId(
            "connectorInstance",
            validParam<z.infer<typeof connectorInstanceParamsSchema>>(c).connectorInstanceId,
          ),
          context: actorContext(c),
        })
        return c.json({ ok: true, item }, 200)
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "get", pluginArchRoutePaths.connectorInstanceDiscovery,
    paramValidator(connectorInstanceParamsSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["GitHub"],
      summary: "Get GitHub connector discovery",
      description: "Analyzes a GitHub connector target and returns discovered plugin candidates.",
      responses: {
        200: jsonResponse("GitHub connector discovery returned successfully.", githubConnectorDiscoveryResponseSchema),
        400: jsonResponse("The connector instance path parameters were invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to inspect GitHub discovery.", unauthorizedSchema),
        404: jsonResponse("The connector instance could not be found.", notFoundSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        return c.json({ ok: true, item: await getGithubConnectorDiscovery({ connectorInstanceId: validParam<any>(c).connectorInstanceId, context: actorContext(c) }) })
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "get", pluginArchRoutePaths.connectorInstanceDiscoveryTree,
    paramValidator(connectorInstanceParamsSchema),
    queryValidator(githubDiscoveryTreeQuerySchema),
    describeRoute({
      "x-mcp": true,
      tags: ["GitHub"],
      summary: "List GitHub discovery tree entries",
      description: "Pages through the normalized GitHub repository tree used during discovery.",
      responses: {
        200: jsonResponse("GitHub discovery tree returned successfully.", githubDiscoveryTreeResponseSchema),
        400: jsonResponse("The discovery tree request was invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to inspect GitHub discovery tree entries.", unauthorizedSchema),
        404: jsonResponse("The connector instance could not be found.", notFoundSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const params = validParam<any>(c)
        const query = validQuery<any>(c)
        return c.json(await getGithubConnectorDiscoveryTree({ connectorInstanceId: params.connectorInstanceId, context: actorContext(c), cursor: query.cursor, limit: query.limit, prefix: query.prefix }))
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "post", pluginArchRoutePaths.connectorInstanceDiscoveryApply,
    paramValidator(connectorInstanceParamsSchema),
    jsonValidator(githubDiscoveryApplySchema),
    describeRoute({
      "x-mcp": true,
      tags: ["GitHub"],
      summary: "Apply GitHub discovery selection",
      description: "Creates OpenWork plugins and connector mappings from selected discovery candidates.",
      responses: {
        200: jsonResponse("GitHub discovery selection applied successfully.", githubDiscoveryApplyResponseSchema),
        400: jsonResponse("The discovery apply request was invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to apply discovery selections.", unauthorizedSchema),
        403: jsonResponse("The caller lacks permission to edit this connector instance.", forbiddenSchema),
        404: jsonResponse("The connector instance could not be found.", notFoundSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const params = validParam<any>(c)
        const body = validJson<any>(c)
        const context = actorContext(c)
        if (Array.isArray(body.selectedKeys) && body.selectedKeys.length > 0) {
          await requirePluginArchCapability(context, "plugin.create")
        }
        return c.json({ ok: true, item: await applyGithubConnectorDiscovery({ autoImportNewPlugins: Boolean(body.autoImportNewPlugins), connectorInstanceId: params.connectorInstanceId, context, selectedKeys: body.selectedKeys }) })
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "get", pluginArchRoutePaths.connectorInstanceAccess,
    paramValidator(connectorInstanceParamsSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Connectors"],
      summary: "List connector instance access grants",
      description: "Lists direct, team, and org-wide grants for a connector instance.",
      responses: {
        200: jsonResponse("Connector instance access grants returned successfully.", accessGrantListResponseSchema),
        400: jsonResponse("The connector instance access path parameters were invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to manage connector instance access.", unauthorizedSchema),
        403: jsonResponse("The caller lacks permission to manage connector instance access.", forbiddenSchema),
        404: jsonResponse("The connector instance could not be found.", notFoundSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const params = validParam<any>(c)
        return c.json(await listResourceAccess({ context: actorContext(c), resourceId: params.connectorInstanceId, resourceKind: "connector_instance" }))
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "post", pluginArchRoutePaths.connectorInstanceAccess,
    paramValidator(connectorInstanceParamsSchema),
    jsonValidator(resourceAccessGrantWriteSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Connectors"],
      summary: "Grant connector instance access",
      description: "Creates or reactivates one access grant for a connector instance.",
      responses: {
        201: jsonResponse("Connector instance access grant created successfully.", accessGrantMutationResponseSchema),
        400: jsonResponse("The connector instance access request was invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to manage connector instance access.", unauthorizedSchema),
        403: jsonResponse("The caller lacks permission to manage connector instance access.", forbiddenSchema),
        404: jsonResponse("The connector instance could not be found.", notFoundSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const params = validParam<any>(c)
        return c.json({ ok: true, item: await createResourceAccessGrant({ context: actorContext(c), resourceId: params.connectorInstanceId, resourceKind: "connector_instance", value: validJson<any>(c) }) }, 201)
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "delete", pluginArchRoutePaths.connectorInstanceAccessGrant,
    paramValidator(connectorInstanceAccessGrantParamsSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Connectors"],
      summary: "Revoke connector instance access",
      description: "Soft-revokes one connector instance access grant.",
      responses: {
        204: emptyResponse("Connector instance access revoked successfully."),
        400: jsonResponse("The connector instance access path parameters were invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to manage connector instance access.", unauthorizedSchema),
        403: jsonResponse("The caller lacks permission to manage connector instance access.", forbiddenSchema),
        404: jsonResponse("The access grant could not be found.", notFoundSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const params = validParam<any>(c)
        await deleteResourceAccessGrant({ context: actorContext(c), grantId: params.grantId, resourceId: params.connectorInstanceId, resourceKind: "connector_instance" })
        return c.body(null, 204)
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "get", pluginArchRoutePaths.connectorTargets,
    paramValidator(connectorInstanceParamsSchema),
    queryValidator(connectorTargetListQuerySchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Connectors"],
      summary: "List connector targets",
      description: "Lists connector targets for one connector instance.",
      responses: {
        200: jsonResponse("Connector targets returned successfully.", connectorTargetListResponseSchema),
        400: jsonResponse("The connector target query parameters were invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to list connector targets.", unauthorizedSchema),
        404: jsonResponse("The connector instance could not be found.", notFoundSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const params = validParam<any>(c)
        const query = validQuery<any>(c)
        return c.json(await listConnectorTargets({ connectorInstanceId: params.connectorInstanceId, context: actorContext(c), cursor: query.cursor, limit: query.limit, q: query.q, targetKind: query.targetKind }))
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "post", pluginArchRoutePaths.connectorTargets,
    paramValidator(connectorInstanceParamsSchema),
    jsonValidator(connectorTargetCreateSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Connectors"],
      summary: "Create connector target",
      description: "Creates a connector target under a connector instance.",
      responses: {
        201: jsonResponse("Connector target created successfully.", connectorTargetMutationResponseSchema),
        400: jsonResponse("The connector target creation request was invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to create connector targets.", unauthorizedSchema),
        403: jsonResponse("The caller lacks permission to edit this connector instance.", forbiddenSchema),
        404: jsonResponse("The connector instance could not be found.", notFoundSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const params = validParam<any>(c)
        const body = validJson<any>(c)
        return c.json({ ok: true, item: await createConnectorTarget({ config: body.config, connectorInstanceId: params.connectorInstanceId, connectorType: body.connectorType, context: actorContext(c), externalTargetRef: body.externalTargetRef, remoteId: body.remoteId, targetKind: body.targetKind }) }, 201)
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "get", pluginArchRoutePaths.connectorTarget,
    paramValidator(connectorTargetParamsSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Connectors"],
      summary: "Get connector target",
      description: "Returns one connector target detail.",
      responses: {
        200: jsonResponse("Connector target returned successfully.", connectorTargetDetailResponseSchema),
        400: jsonResponse("The connector target path parameters were invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to view connector targets.", unauthorizedSchema),
        404: jsonResponse("The connector target could not be found.", notFoundSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        return c.json({ item: await getConnectorTargetDetail(actorContext(c), validParam<any>(c).connectorTargetId) })
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "patch", pluginArchRoutePaths.connectorTarget,
    paramValidator(connectorTargetParamsSchema),
    jsonValidator(connectorTargetUpdateSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Connectors"],
      summary: "Update connector target",
      description: "Updates one connector target.",
      responses: {
        200: jsonResponse("Connector target updated successfully.", connectorTargetMutationResponseSchema),
        400: jsonResponse("The connector target update request was invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to update connector targets.", unauthorizedSchema),
        403: jsonResponse("The caller lacks permission to edit this connector instance.", forbiddenSchema),
        404: jsonResponse("The connector target could not be found.", notFoundSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const params = validParam<any>(c)
        const body = validJson<any>(c)
        return c.json({ ok: true, item: await updateConnectorTarget({ config: body.config, connectorTargetId: params.connectorTargetId, context: actorContext(c), externalTargetRef: body.externalTargetRef, remoteId: body.remoteId }) })
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "post", pluginArchRoutePaths.connectorTargetResync,
    paramValidator(connectorTargetParamsSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Connectors"],
      summary: "Resync connector target",
      description: "Queues a manual resync for a connector target.",
      responses: {
        202: jsonResponse("Connector target resync queued successfully.", connectorSyncAsyncResponseSchema),
        400: jsonResponse("The connector target path parameters were invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to resync connector targets.", unauthorizedSchema),
        403: jsonResponse("The caller lacks permission to edit this connector instance.", forbiddenSchema),
        404: jsonResponse("The connector target could not be found.", notFoundSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const job = await queueConnectorTargetResync({ connectorTargetId: validParam<any>(c).connectorTargetId, context: actorContext(c) })
        return c.json({ ok: true, queued: true, job }, 202)
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "get", pluginArchRoutePaths.connectorTargetMappings,
    paramValidator(connectorTargetParamsSchema),
    queryValidator(connectorMappingListQuerySchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Connectors"],
      summary: "List connector mappings",
      description: "Lists mappings under a connector target.",
      responses: {
        200: jsonResponse("Connector mappings returned successfully.", connectorMappingListResponseSchema),
        400: jsonResponse("The connector mapping query parameters were invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to list connector mappings.", unauthorizedSchema),
        404: jsonResponse("The connector target could not be found.", notFoundSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const params = validParam<any>(c)
        const query = validQuery<any>(c)
        return c.json(await listConnectorMappings({ connectorTargetId: params.connectorTargetId, context: actorContext(c), cursor: query.cursor, limit: query.limit, mappingKind: query.mappingKind, objectType: query.objectType, pluginId: query.pluginId, q: query.q }))
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "post", pluginArchRoutePaths.connectorTargetMappings,
    paramValidator(connectorTargetParamsSchema),
    jsonValidator(connectorMappingCreateSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Connectors"],
      summary: "Create connector mapping",
      description: "Creates a connector mapping.",
      responses: {
        201: jsonResponse("Connector mapping created successfully.", connectorMappingMutationResponseSchema),
        400: jsonResponse("The connector mapping creation request was invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to create connector mappings.", unauthorizedSchema),
        403: jsonResponse("The caller lacks permission to edit this connector instance or target plugin.", forbiddenSchema),
        404: jsonResponse("The connector target could not be found.", notFoundSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const params = validParam<any>(c)
        const body = validJson<any>(c)
        return c.json({ ok: true, item: await createConnectorMapping({ autoAddToPlugin: body.autoAddToPlugin, config: body.config, connectorTargetId: params.connectorTargetId, context: actorContext(c), mappingKind: body.mappingKind, objectType: body.objectType, pluginId: body.pluginId, selector: body.selector }) }, 201)
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "patch", pluginArchRoutePaths.connectorMapping,
    paramValidator(connectorMappingParamsSchema),
    jsonValidator(connectorMappingUpdateSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Connectors"],
      summary: "Update connector mapping",
      description: "Updates one connector mapping.",
      responses: {
        200: jsonResponse("Connector mapping updated successfully.", connectorMappingMutationResponseSchema),
        400: jsonResponse("The connector mapping update request was invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to update connector mappings.", unauthorizedSchema),
        403: jsonResponse("The caller lacks permission to edit this connector instance or target plugin.", forbiddenSchema),
        404: jsonResponse("The connector mapping could not be found.", notFoundSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const params = validParam<any>(c)
        const body = validJson<any>(c)
        return c.json({ ok: true, item: await updateConnectorMapping({ autoAddToPlugin: body.autoAddToPlugin, config: body.config, connectorMappingId: params.connectorMappingId, context: actorContext(c), objectType: body.objectType, pluginId: body.pluginId, selector: body.selector }) })
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "delete", pluginArchRoutePaths.connectorMapping,
    paramValidator(connectorMappingParamsSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Connectors"],
      summary: "Delete connector mapping",
      description: "Deletes one connector mapping.",
      responses: {
        204: emptyResponse("Connector mapping deleted successfully."),
        400: jsonResponse("The connector mapping path parameters were invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to delete connector mappings.", unauthorizedSchema),
        403: jsonResponse("The caller lacks permission to edit this connector instance.", forbiddenSchema),
        404: jsonResponse("The connector mapping could not be found.", notFoundSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        await deleteConnectorMapping({ connectorMappingId: validParam<any>(c).connectorMappingId, context: actorContext(c) })
        return c.body(null, 204)
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "get", pluginArchRoutePaths.connectorSyncEvents,
    queryValidator(connectorSyncEventListQuerySchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Connectors"],
      summary: "List connector sync events",
      description: "Lists connector sync events visible to the current member.",
      responses: {
        200: jsonResponse("Connector sync events returned successfully.", connectorSyncEventListResponseSchema),
        400: jsonResponse("The connector sync event query parameters were invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to list connector sync events.", unauthorizedSchema),
      },
    }),
    async (c: OrgContext) => {
      const query = validQuery<any>(c)
      return c.json(await listConnectorSyncEvents({ connectorInstanceId: query.connectorInstanceId, connectorTargetId: query.connectorTargetId, context: actorContext(c), cursor: query.cursor, eventType: query.eventType, limit: query.limit, q: query.q, status: query.status }))
    })

  withPluginArchOrgContext(app, "get", pluginArchRoutePaths.connectorSyncEvent,
    paramValidator(connectorSyncEventParamsSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Connectors"],
      summary: "Get connector sync event",
      description: "Returns one connector sync event detail.",
      responses: {
        200: jsonResponse("Connector sync event returned successfully.", connectorSyncEventDetailResponseSchema),
        400: jsonResponse("The connector sync event path parameters were invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to view connector sync events.", unauthorizedSchema),
        404: jsonResponse("The connector sync event could not be found.", notFoundSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        return c.json({ item: await getConnectorSyncEventDetail(actorContext(c), validParam<any>(c).connectorSyncEventId) })
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "post", pluginArchRoutePaths.connectorSyncEventRetry,
    paramValidator(connectorSyncEventParamsSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["Connectors"],
      summary: "Retry connector sync event",
      description: "Re-queues one connector sync event.",
      responses: {
        202: jsonResponse("Connector sync event retried successfully.", connectorSyncAsyncResponseSchema),
        400: jsonResponse("The connector sync event path parameters were invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to retry connector sync events.", unauthorizedSchema),
        403: jsonResponse("The caller lacks permission to edit this connector instance.", forbiddenSchema),
        404: jsonResponse("The connector sync event could not be found.", notFoundSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const job = await retryConnectorSyncEvent({ connectorSyncEventId: validParam<any>(c).connectorSyncEventId, context: actorContext(c) })
        return c.json({ ok: true, queued: true, job }, 202)
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "post", pluginArchRoutePaths.githubAccounts,
    jsonValidator(githubConnectorAccountCreateSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["GitHub"],
      summary: "Create GitHub connector account",
      description: "Persists one GitHub App installation as a connector account.",
      responses: {
        201: jsonResponse("GitHub connector account created successfully.", connectorAccountMutationResponseSchema),
        400: jsonResponse("The GitHub account creation request was invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to create GitHub connector accounts.", unauthorizedSchema),
        403: jsonResponse("The caller lacks permission to create GitHub connector accounts.", forbiddenSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const context = actorContext(c)
        await requirePluginArchCapability(context, "connector_account.create")
        const body = validJson<any>(c)
        return c.json({ ok: true, item: await createGithubConnectorAccount({ context, installationId: body.installationId }) }, 201)
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "post", pluginArchRoutePaths.githubSetup,
    jsonValidator(githubConnectorSetupSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["GitHub"],
      summary: "Setup GitHub connector",
      description: "Creates a GitHub connector account, instance, target, and initial mappings in one flow.",
      responses: {
        201: jsonResponse("GitHub connector setup created successfully.", githubSetupResponseSchema),
        400: jsonResponse("The GitHub setup request was invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to setup GitHub connectors.", unauthorizedSchema),
        403: jsonResponse("The caller lacks permission to setup GitHub connectors.", forbiddenSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const context = actorContext(c)
        await requirePluginArchCapability(context, "connector_instance.create")
        const body = validJson<any>(c)
        return c.json({ ok: true, item: await githubSetup({ branch: body.branch, connectorAccountId: body.connectorAccountId, connectorInstanceName: body.connectorInstanceName, context, installationId: body.installationId, mappings: body.mappings, ref: body.ref, repositoryFullName: body.repositoryFullName, repositoryId: body.repositoryId }) }, 201)
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "get", pluginArchRoutePaths.githubAccountRepositories,
    paramValidator(connectorAccountRepositoryParamsSchema),
    queryValidator(githubRepositoryListQuerySchema),
    describeRoute({
      "x-mcp": true,
      tags: ["GitHub"],
      summary: "List GitHub repositories",
      description: "Lists repositories visible to one GitHub connector account.",
      responses: {
        200: jsonResponse("GitHub repositories returned successfully.", githubRepositoryListResponseSchema),
        400: jsonResponse("The GitHub repository query parameters were invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to list GitHub repositories.", unauthorizedSchema),
        404: jsonResponse("The connector account could not be found.", notFoundSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const params = validParam<any>(c)
        const query = validQuery<any>(c)
        return c.json(await listGithubRepositories({ connectorAccountId: params.connectorAccountId, context: actorContext(c), cursor: query.cursor, limit: query.limit, q: query.q }))
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })

  withPluginArchOrgContext(app, "post", pluginArchRoutePaths.githubValidateTarget,
    jsonValidator(githubValidateTargetSchema),
    describeRoute({
      "x-mcp": true,
      tags: ["GitHub"],
      summary: "Validate GitHub target",
      description: "Validates one repository-branch target before persisting it.",
      responses: {
        200: jsonResponse("GitHub target validated successfully.", githubValidateTargetResponseSchema),
        400: jsonResponse("The GitHub target validation request was invalid.", invalidRequestSchema),
        401: jsonResponse("The caller must be signed in to validate GitHub targets.", unauthorizedSchema),
        403: jsonResponse("The caller or installation is not authorized for this organization.", forbiddenSchema),
      },
    }),
    async (c: OrgContext) => {
      try {
        const context = actorContext(c)
        await requirePluginArchCapability(context, "connector_instance.create")
        const body = validJson<z.infer<typeof githubValidateTargetSchema>>(c)
        return c.json({ ok: true, item: await validateGithubTarget({ ...body, organizationId: context.organizationContext.organization.id }) })
      } catch (error) {
        return routeErrorResponse(c, error)
      }
    })
}
