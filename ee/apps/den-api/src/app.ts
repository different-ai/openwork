import { registerMcpEventRoutes } from "./mcp-events/routes.js"
import { registerListenerRoutes } from "./listeners/routes.js"
import { registerNotificationRoutes } from "./notifications/routes.js"
import "./load-env.js"
import { registerTeamsBot } from "./teams-assistant/index.js"
import { registerSlackAssistantRoutes } from "./slack-assistant/routes.js"
import { registerWorkbotRoutes } from "./workbot/routes.js"
import { registerHeadlessRunnerRoutes } from "./headless-runner/routes.js"
import { createDenTypeId, normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { swaggerUI } from "@hono/swagger-ui"
import { and, eq, isNull, sql } from "@openwork-ee/den-db/drizzle"
import { MemberTable } from "@openwork-ee/den-db/schema"
import { PRIVATE_VALUE_LAYERS_CAPABILITY_HEADER } from "@openwork/types/den/private-value-layers"
import { AGENT_MCP_SKILLS_CAPABILITY_HEADER, AGENT_PRIVATE_VALUES_CAPABILITY_HEADER, AGENT_SANDBOX_MODES_CAPABILITY_HEADER, AGENT_SANDBOX_ONLY_CAPABILITY_HEADER } from "@openwork/types/den/agent-permissions"
import { cors } from "hono/cors"
import { Hono } from "hono"
import type { RequestIdVariables } from "hono/request-id"
import { requestId } from "hono/request-id"
import { describeRoute, generateSpecs, resolver } from "hono-openapi"
import { z } from "zod"
import { db } from "./db.js"
import { env } from "./env.js"
import { cachedOrganizationFeatureContext } from "./features.js"
import { publicRoute } from "./middleware/index.js"
import { registerAdminMcpRoutes } from "./mcp/admin.js"
import { registerAgentChatMcpRoutes } from "./mcp/agent-chat.js"
import { registerAgentMcpRoutes } from "./mcp/agent.js"
import { registerLibraryMcpRoutes } from "./mcp/library/route.js"
import { registerExternalConnectionProxyRoutes } from "./mcp/external-connection-proxy.js"
import { registerPublicMcpAppRoutes } from "./mcp/public-app-server.js"
import { registerMcpRoutes } from "./mcp/index.js"
import { registerPoppyRoutes } from "./poppy/index.js"
import type { MemberTeamsContext, OrganizationContextVariables, UserOrganizationsContext } from "./middleware/index.js"
import { buildOperationId, htmlResponse, jsonResponse } from "./openapi.js"
import { publicOpenApiDocument } from "./openapi-public.js"
import { appLogger } from "./observability/logger.js"
import { isWebOriginApprovedByAnyOrganization } from "./organization-web-origins.js"
import { createRequestAccessLogMiddleware, createTelemetryErrorSanitizerMiddleware, registerAppErrorHandler, registerObservabilityMiddleware } from "./observability/hono.js"
import { registerAdminRoutes } from "./routes/admin/index.js"
import { registerAuthRoutes } from "./routes/auth/index.js"
import { registerBootstrapRoutes } from "./routes/bootstrap/index.js"
import { registerEmailRoutes } from "./routes/email/index.js"
import { registerCloudRoutes } from "./routes/cloud/index.js"
import { registerDeprecatedMemoryRoutes } from "./routes/deprecated-memory.js"
import { registerDeprecatedSkillHubRoutes } from "./routes/deprecated-skill-hubs.js"
import { registerDevRoutes } from "./routes/dev/index.js"
import { registerInternalRoutes } from "./routes/internal/index.js"
import { registerMcpTokenRoutes } from "./routes/mcp/index.js"
import { registerAutomationRoutes } from "./routes/automations/index.js"
import { registerToolPermissionRoutes } from "./routes/tool-permissions/index.js"
import { registerPersonalAgentRoutes } from "./routes/personal-agents/index.js"
import { registerRecordPermissionRoutes } from "./routes/record-permissions/index.js"
import { registerComputerRunnerRoutes } from "./routes/computer-runners/index.js"
import { computerServiceExchangePath, registerComputerServiceRoutes } from "./routes/computer-services.js"
import { registerDesktopComputerSourceRoutes } from "./routes/computer-sources/index.js"
import { computerTerminalResponses, registerComputerTerminalRoutes } from "./routes/computer-terminals.js"
import { registerSessionRunnerRoutes } from "./routes/session-runners/index.js"
import { registerRemoteSessionRoutes } from "./routes/remote-sessions/index.js"
import { automationService, configureCloudAgentExecutor, configureCloudWorkflowExecutor, configureHeadlessAgentExecutor } from "./automations/service.js"
import { cloudAgentRuntimeAvailable, executeCloudAgent } from "./automations/cloud-agent-executor.js"
import { executeHeadlessAgent } from "./automations/headless-agent-executor.js"
import { getCatalog } from "./mcp/index.js"
import { buildCapabilityToolTree, createCapabilityRegistryContext } from "./mcp/capability-registry.js"
import { executeMarketplaceCapability } from "./mcp/marketplace-capabilities.js"
import { resolveMcpMemberIdentity } from "./mcp/external-capabilities.js"
import { automationRunScope } from "./mcp/workbot-turn-limits.js"
import { DEN_MCP_REQUESTED_SCOPES } from "./mcp/scopes.js"
import { registerMeRoutes } from "./routes/me/index.js"
import { registerOrgRoutes } from "./routes/org/index.js"
import { registerTelemetryRoutes } from "./routes/telemetry/index.js"
import { registerVersionRoutes } from "./routes/version/index.js"
import { registerDownloadLinkRoutes } from "./routes/download-link/index.js"
import { registerFeatureRoutes } from "./routes/features/index.js"
import { registerFaviconRoutes } from "./routes/favicon/index.js"
import { registerHostVerificationRoutes } from "./routes/host-verification/index.js"
import { registerWebhookRoutes } from "./routes/webhooks/index.js"
import { registerWorkerRoutes } from "./routes/workers/index.js"
import { registerCloudCodingHelperRoute } from "./routes/cloud-coding-gateway/helper.js"
import { registerCloudCodingGatewayRoutes } from "./routes/cloud-coding-gateway/index.js"
import type { AuthContextVariables } from "./session.js"
import { sessionMiddleware } from "./session.js"
import { inventoryRevisionMiddleware } from "./middleware/inventory-revision.js"
import { preclaimScopeMiddleware } from "./middleware/preclaim-scope.js"
import { auditRequestMiddleware } from "./audit/request-capture.js"
import { confineConfigTokens } from "./config-blobs/token.js"
import { isOperationalErrorPath, normalizeOperationalErrorResponse, operationalErrorResponse } from "./operational-errors.js"
import { noIndex, sanitizePublicResponseHeaders } from "./public-response-headers.js"
import { isDraining } from "./drain-state.js"
import { AUTOMATION_MODEL_ATTENTION_CAPABILITY_HEADER, AUTOMATION_SCHEDULE_KINDS_HEADER } from "@openwork/types/automations"

type AppVariables = RequestIdVariables & AuthContextVariables & Partial<UserOrganizationsContext> & Partial<OrganizationContextVariables> & Partial<MemberTeamsContext>

const healthResponseSchema = z.object({
  ok: z.literal(true),
  service: z.literal("den-api"),
  version: z.string(),
}).meta({ ref: "DenApiHealthResponse" })

const readinessResponseSchema = z.object({
  ok: z.boolean(),
  service: z.literal("den-api"),
  checks: z.object({
    database: z.enum(["ok", "error"]),
  }),
  draining: z.boolean().optional().meta({ description: "True while this instance shuts down and finishes its in-flight requests." }),
}).meta({ ref: "DenApiReadinessResponse" })

const openApiDocumentSchema = z.object({
  openapi: z.string(),
  info: z.object({
    title: z.string(),
    version: z.string(),
  }).passthrough(),
  paths: z.record(z.string(), z.unknown()),
  components: z.object({}).passthrough().optional(),
}).passthrough().meta({ ref: "OpenApiDocument" })

const app = new Hono<{ Variables: AppVariables }>()
const strictTransportSecurityHeader = "max-age=31536000; includeSubDomains"

const defaultOperationSecurity: Array<Record<string, string[]>> = [{ denApiKey: [] }, { bearerAuth: [] }]
const openApiOperationMethods = ["get", "post", "put", "patch", "delete", "head", "options", "trace"] as const

type OpenApiDocument = Awaited<ReturnType<typeof generateSpecs>>

function withExplicitOperationSecurity(document: OpenApiDocument): OpenApiDocument {
  for (const pathItem of Object.values(document.paths ?? {})) {
    if (!pathItem) continue
    for (const method of openApiOperationMethods) {
      const operation = pathItem[method]
      if (operation && operation.security === undefined) {
        operation.security = defaultOperationSecurity
      }
    }
  }
  return document
}

registerObservabilityMiddleware(app)
app.use("*", requestId({
  headerName: "",
  generator: () => createDenTypeId("request"),
}))
app.use("*", async (c, next) => {
  await next()
  sanitizePublicResponseHeaders(c.res.headers, c.req.path, c.res.status)
})
app.use("*", async (c, next) => {
  await next()
  c.header("X-Content-Type-Options", "nosniff")
  c.header("Strict-Transport-Security", strictTransportSecurityHeader)
})
app.use("*", noIndex)
app.use("*", computerTerminalResponses)
app.use("*", createTelemetryErrorSanitizerMiddleware())
app.use("*", async (c, next) => {
  await next()
  c.res = await normalizeOperationalErrorResponse(c.req.path, c.res, c.get("requestId"))
})
app.use("*", createRequestAccessLogMiddleware())
app.use("*", inventoryRevisionMiddleware)
registerAppErrorHandler(app, (error, c, requestId) => {
  if (!isOperationalErrorPath(c.req.path)) {
    return undefined
  }
  return operationalErrorResponse(error, c, requestId)
})

if (!env.corsHandledByEdge) {
  app.use(
    "/v1/auth/desktop-handoff/exchange",
    cors({
      origin: (origin) => origin,
      credentials: true,
      allowHeaders: ["Content-Type", "Authorization", "X-Request-Id"],
      allowMethods: ["POST", "OPTIONS"],
      maxAge: 600,
    }),
  )
}

const corsLogger = appLogger.child({ component: "cors" })
const WEB_ORIGIN_LOOKUP_FAILURE_LOG_INTERVAL_MS = 60_000
let lastWebOriginLookupFailureLoggedAt = 0

async function resolveStrictCorsOrigin(origin: string) {
  if (!origin) return null
  if (env.corsOrigins.includes(origin)) return origin
  try {
    return await isWebOriginApprovedByAnyOrganization(origin) ? origin : null
  } catch (error) {
    const now = Date.now()
    if (now - lastWebOriginLookupFailureLoggedAt >= WEB_ORIGIN_LOOKUP_FAILURE_LOG_INTERVAL_MS) {
      lastWebOriginLookupFailureLoggedAt = now
      corsLogger.warn("approved web origin lookup failed; denying CORS", {
        error_name: error instanceof Error ? error.name : typeof error,
      })
    }
    return null
  }
}

if (!env.corsHandledByEdge) {
  app.use(
    "*",
    cors({
      origin: resolveStrictCorsOrigin,
      credentials: true,
      allowHeaders: ["Content-Type", "Authorization", "X-Api-Key", "X-Request-Id", "X-OpenWork-Legacy-Org-Id", "X-OpenWork-Org-Id", "X-OpenWork-Audit-Correlation", "X-OpenWork-Browser-Upload-Permissions", "X-OpenWork-File-Send-Permissions", AGENT_SANDBOX_ONLY_CAPABILITY_HEADER, AGENT_SANDBOX_MODES_CAPABILITY_HEADER, AGENT_MCP_SKILLS_CAPABILITY_HEADER, AGENT_PRIVATE_VALUES_CAPABILITY_HEADER, PRIVATE_VALUE_LAYERS_CAPABILITY_HEADER, AUTOMATION_MODEL_ATTENTION_CAPABILITY_HEADER, AUTOMATION_SCHEDULE_KINDS_HEADER],
      allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      exposeHeaders: ["Content-Length", "Content-Disposition", "Retry-After", "X-Config-Automations-Omitted", "X-Audit-Next-Cursor", "X-Audit-Snapshot-Sequence", "X-Audit-Resource-Scope"],
      maxAge: 600,
    }),
  )
}

if (process.env.OPENWORK_RESTRICTED_ORGANIZATION_ID) {
  app.use("*", async (c, next) => {
    const { permitsRestrictedApiPath } = await import("@openwork/types/den/managed-models-policy")
    if (!permitsRestrictedApiPath(c.req.path, c.req.method)) return c.json({ error: "restricted_processing" }, 403)
    await next()
  })
}
registerComputerServiceRoutes(app)
app.use("*", sessionMiddleware)
app.use("*", auditRequestMiddleware)
app.use("*", confineConfigTokens)
app.use("/v1/*", preclaimScopeMiddleware)

app.get(
  "/",
  describeRoute({
    tags: ["System"],
    security: [],
    hide: true,
    summary: "Check API origin reachability",
    description: "Returns a lightweight public service payload directly so MCP hosts can verify the API origin without following a cross-origin redirect.",
    responses: {
      200: jsonResponse("API root service payload.", healthResponseSchema),
    },
  }),
  publicRoute,
  (c) => {
    return c.json({ ok: true, service: "den-api", version: env.serviceVersion })
  },
)

app.get(
  "/health",
  describeRoute({
    "x-mcp": false,
    tags: ["System"],
    security: [],
    summary: "Check den-api health",
    description: "Returns a lightweight health payload for den-api.",
    responses: {
      200: {
        description: "den-api is reachable",
        content: {
          "application/json": {
            schema: resolver(healthResponseSchema),
          },
        },
      },
    },
  }),
  publicRoute,
  (c) => {
    return c.json({ ok: true, service: "den-api", version: env.serviceVersion })
  },
)

app.get(
  "/ready",
  describeRoute({
    "x-mcp": false,
    tags: ["System"],
    security: [],
    summary: "Check den-api readiness",
    description: "Verifies den-api can reach its database dependency and is not shutting down.",
    responses: {
      200: jsonResponse("den-api is ready to serve traffic.", readinessResponseSchema),
      503: jsonResponse("den-api is not ready to serve traffic.", readinessResponseSchema),
    },
  }),
  publicRoute,
  async (c) => {
    let database: "ok" | "error" = "ok"
    try {
      await db.execute(sql`select 1`)
    } catch (error) {
      appLogger.error("readiness database check failed", { component: "readiness", error })
      database = "error"
    }
    if (isDraining()) return c.json({ ok: false, service: "den-api", checks: { database }, draining: true }, 503)
    if (database === "error") return c.json({ ok: false, service: "den-api", checks: { database } }, 503)
    return c.json({ ok: true, service: "den-api", checks: { database } })
  },
)

registerAdminRoutes(app)
registerAuthRoutes(app)
registerBootstrapRoutes(app)
registerEmailRoutes(app)
registerCloudRoutes(app)
registerDeprecatedMemoryRoutes(app)
registerDeprecatedSkillHubRoutes(app)
registerDevRoutes(app)
registerMeRoutes(app)
registerSessionRunnerRoutes(app, { automationService: env.automations.runtimeEnabled ? automationService : undefined })
registerComputerRunnerRoutes(app)
registerDesktopComputerSourceRoutes(app)
registerComputerTerminalRoutes(app)
registerAutomationRoutes(app, { enabled: env.automations.runtimeEnabled, sessionRunners: false })
if (env.automations.runtimeEnabled) {
  registerPersonalAgentRoutes(app)
  registerRecordPermissionRoutes(app)
}
registerToolPermissionRoutes(app)
registerRemoteSessionRoutes(app)
registerOrgRoutes(app)
registerSlackAssistantRoutes(app)
registerTeamsBot(app)
registerWorkbotRoutes(app)
registerMcpEventRoutes(app)
registerListenerRoutes(app)
registerNotificationRoutes(app)
registerHeadlessRunnerRoutes(app)
registerVersionRoutes(app)
registerFeatureRoutes(app)
registerFaviconRoutes(app)
registerHostVerificationRoutes(app)
registerDownloadLinkRoutes(app)
registerWebhookRoutes(app)
registerInternalRoutes(app)
registerWorkerRoutes(app)
registerCloudCodingHelperRoute(app)
registerCloudCodingGatewayRoutes(app)
registerMcpTokenRoutes(app)
registerMcpRoutes(app)
registerPoppyRoutes(app)
registerAgentMcpRoutes(app)
registerLibraryMcpRoutes(app)
registerAgentChatMcpRoutes(app)
registerExternalConnectionProxyRoutes(app)
registerPublicMcpAppRoutes(app)
registerAdminMcpRoutes(app)
registerTelemetryRoutes(app)

configureCloudAgentExecutor({ execute: executeCloudAgent, runtimeAvailable: cloudAgentRuntimeAvailable })
configureHeadlessAgentExecutor((input) => executeHeadlessAgent(input))

configureCloudWorkflowExecutor(async ({ organizationId, ownerMemberId, automationRunId, action }) => {
  const normalizedOrganizationId = normalizeDenTypeId("organization", organizationId)
  const normalizedOwnerMemberId = normalizeDenTypeId("member", ownerMemberId)
  const members = await db.select({ userId: MemberTable.userId }).from(MemberTable).where(and(
    eq(MemberTable.id, normalizedOwnerMemberId),
    eq(MemberTable.organizationId, normalizedOrganizationId),
    isNull(MemberTable.removedAt),
  )).limit(1)
  const userId = members[0]?.userId
  if (!userId) return { ok: false, message: "The Automation owner is no longer active.", retryable: false }
  const { features: organizationFeatures } = await cachedOrganizationFeatureContext(normalizedOrganizationId, userId)
  const member = await resolveMcpMemberIdentity({ userId, organizationId })
  if (!member) return { ok: false, message: "The Automation owner is no longer active.", retryable: false }
  const catalog = await getCatalog(app as unknown as Hono, undefined)
  const scopes = new Set<string>(DEN_MCP_REQUESTED_SCOPES)
  if (env.features.deployment === "cloud") scopes.add(automationRunScope(automationRunId))
  const principal = { userId, organizationId, scopes, payload: {} }
  const capabilityContext = createCapabilityRegistryContext({
    app: app as unknown as Hono,
    env: undefined,
    catalog,
    principal,
    organizationId: normalizedOrganizationId,
    member,
    redirectUriBase: env.apiPublicUrl ?? "http://127.0.0.1",
    generatedArtifactViewsEnabled: env.generatedArtifactViewsEnabled,
    organizationFeatures,
    usageSource: "automation",
  })
  const result = await executeMarketplaceCapability({
    organizationId,
    member,
    pluginId: action.script.pluginId,
    configObjectId: action.script.configObjectId,
    configObjectVersionId: action.script.configObjectVersionId,
    automationRunId: normalizeDenTypeId("automationRun", automationRunId),
    body: action.input,
    validateScriptOutput: true,
    buildTools: (required) => buildCapabilityToolTree(capabilityContext, required),
  })
  if (!result.ok) return {
    ok: false,
    message: result.message,
    retryable: false,
    ...("receiptId" in result ? { receiptId: result.receiptId ?? null } : {}),
  }
  if (result.result.status !== "executed") {
    return { ok: false, message: result.result.hint ?? "The Workflow could not execute.", retryable: false }
  }
  if (!result.result.receiptId) {
    return { ok: false, message: "The Workflow ran, but its durable artifact receipt could not be recorded.", retryable: true }
  }
  return {
    ok: true,
    value: result.result.value,
    canonicalResult: result.result.canonicalResult ?? JSON.stringify(result.result.value),
    receiptId: result.result.receiptId,
  }
})

let openApiDocument: OpenApiDocument | undefined
let publishedOpenApiDocument: Record<string, unknown> | undefined
const openApiOptions: Parameters<typeof generateSpecs>[1] = {
  documentation: {
    openapi: "3.1.0",
    info: {
      title: "Den API",
      version: env.serviceVersion,
      contact: {
        name: "OpenWork",
        url: "https://openworklabs.com",
        email: "team@openworklabs.com",
      },
      license: {
        name: "OpenWork Enterprise Edition License",
        url: "https://github.com/different-ai/openwork/blob/dev/ee/LICENSE",
      },
      description: [
        "OpenAPI spec for the Den control plane API.",
        "",
        "Authentication:",
        "- API keys (they start with `den_`) go in the `x-api-key` header as the raw value. Do not send them as `Authorization: Bearer`; that header only accepts Den session tokens, so an API key there returns 401.",
        "  Example: `curl https://api.openworklabs.com/v1/me -H \"x-api-key: den_...\"`.",
        "  API keys resolve to the issuing user and the organization member they were scoped to when created, so they can call ordinary user and organization routes without a separate signed-in session.",
        "- Use `Authorization: Bearer <session-token>` for user-authenticated routes that require a Den session.",
        "- Session-only flows still require a signed-in user session, including organization creation, invitation acceptance, active-organization switching, and MCP token minting.",
        "- Public routes like health and documentation do not require authentication.",
        "",
        "Swagger tip: use the security schemes in the Authorize dialog to set `denApiKey` (your API key) or `bearerAuth` (a session token) before trying protected endpoints.",
      ].join("\n"),
    },
    servers: env.apiPublicUrl ? [{ url: env.apiPublicUrl }] : [],
    security: defaultOperationSecurity,
    tags: [
      { name: "System", description: "Service health, readiness, API documentation, and desktop version metadata." },
      { name: "Authentication", description: "Sign-in discovery, administrator bootstrap, OAuth provider connections, and MCP token minting." },
      { name: "OAuth", description: "OAuth 2.0 / OpenID Connect authorization-server and protected-resource metadata and dynamic client registration (RFC 8414, RFC 9728, RFC 7591), used by MCP clients." },
      { name: "SCIM", description: "SCIM 2.0 provisioning endpoints for identity providers (RFC 7644) and the organization SCIM connector management routes." },
      { name: "SSO", description: "Organization single sign-on connector management routes." },
      { name: "Bootstrap", description: "Agent-first provisional workspace setup routes." },
      { name: "Users", description: "Current user and membership routes." },
      { name: "Organizations", description: "Organization creation, context, brand assets, and install links." },
      { name: "Invitations", description: "Invitation preview, acceptance, creation, and cancellation routes." },
      { name: "Sandbox organizations", description: "Preview and join a sandbox organization with its shareable join link." },
      { name: "Members", description: "Organization member management routes." },
      { name: "Teams", description: "Organization team management routes." },
      { name: "Permissions", description: "Organization permissions: the permission catalog, Member, Admin and team permission sets, their history, and each member's effective permissions." },
      { name: "API Keys", description: "Organization API key management routes." },
      { name: "Desktop Policies", description: "Desktop app policies applied to the organization, members, or teams." },
      { name: "Config blobs", description: "Export the organization's configuration as JSON and import it through reviewed change requests: plan, decisions, secret inputs, approval, apply and revert." },
      { name: "Agent Permissions", description: "What agents may do on members' computers, set for everyone and per team." },
      { name: "LLM Providers", description: "Organization LLM provider catalog, configuration, and access routes." },
      { name: "Inference", description: "Organization inference settings." },
      { name: "Inference Providers", description: "Organization inference Gateway providers, model groups, credential sets, access grants, member connections, and usage." },
      { name: "Gateway Usage Limits", description: "Estimated-cost policies, independent member calendar buckets, assignments, and audited usage-extension requests." },
      { name: "Cloud", description: "Organization Cloud instance lifecycle and browser gateway resolution." },
      { name: "Workers", description: "List and delete the organization's workers, including OpenWork Web instances." },
      { name: "Worker Activity", description: "Worker heartbeat and activity reporting routes." },
      { name: "Managed deployments", description: "OpenWork installations in an organization's own cloud account: launch approval, installer milestones and health reports." },
      { name: "Automations", description: "Scheduled Automations, their runs, and desktop runner presence." },
      { name: "Tool permissions", description: "Organization rules and member approvals for external connector tools." },
      { name: "Record permissions", description: "Rows that say who has read or write access to which record, and whether an agent asks a person first." },
      { name: "Agents", description: "A member's own agents: a Markdown brief, a tool policy, and routines that run as Cloud Automations." },
      { name: "Notifications", description: "Messages a member sends themselves from a run, or that someone with the Notify members permission sends to other members: each person's notification list, and desktop banners claimed by one computer." },
      { name: "Devices", description: "Personal and shared computers, plus permission-gated team computer inventory for the current organization, including registered OpenWork instances. Inventory grants no control or access to private content." },
      { name: "Documents", description: "Connected Drive and OneDrive documents: listings, metadata and read-only previews." },
      { name: "Workbot", description: "The signed-in member's single Workbot conversation." },
      { name: "Workflows", description: "Saved Workflows (Code Mode scripts), their versions, snapshots, and views." },
      { name: "Workflow Runs", description: "Durable Workflow run history." },
      { name: "Codemode Runs", description: "Generated Artifact views produced by Code Mode runs." },
      { name: "Artifacts", description: "Reusable interactive views, including saved Workflow views, and their sharing." },
      { name: "Config Objects", description: "Versioned configuration objects (skills, workflows, and other plugin content)." },
      { name: "Plugins", description: "Plugin packages, access grants, and imports." },
      { name: "Marketplaces", description: "Marketplaces that distribute plugins to members and teams." },
      { name: "Resources", description: "Aggregated snapshot of the resources and marketplace capabilities available to the caller." },
      { name: "Capability Sources", description: "Native provider capabilities (Google Workspace, Microsoft 365) and external MCP connections executed as the calling member." },
      { name: "Direct uploads", description: "Multipart uploads that stream workspace files straight to a provider." },
      { name: "Connectors", description: "Connector accounts and instances (GitHub and other sources) and their sync state." },
      { name: "GitHub", description: "GitHub App installation, repository discovery, and plugin import from GitHub." },
      { name: "Diagnostics", description: "Settings › Diagnostics: desktop app startups, model providers, connectors and installation services." },
      { name: "Telemetry", description: "Telemetry event ingestion and adoption analytics." },
      { name: "Listeners", description: "Member-owned signed webhooks that run a Cloud Automation." },
      { name: "Secrets", description: "Write-only organization secrets locked to a type, target, and execution boundary, plus blind-use permissions and rules." },
      { name: "Webhooks", description: "Signed inbound webhooks from third-party providers." },
      { name: "Admin", description: "Platform administration routes for allowlisted OpenWork administrators." },
      { name: "Deprecated", description: "Removed features that answer with 410 or an empty result for old clients." },
      { name: "Internal", description: "Runner, scheduled-maintenance and development-only routes; excluded from the published document." },
    ],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "session-token",
          description: "Den session token passed as `Authorization: Bearer <session-token>` for user-authenticated Den routes. Not for API keys: send `den_` keys in the `x-api-key` header instead.",
        },
        denApiKey: {
          type: "apiKey",
          in: "header",
          name: "x-api-key",
          description: "Organization API key passed as the `x-api-key` header. The raw key is the header value; do not prefix it with `Bearer`.",
        },
        mcpAccessToken: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "JWT",
          description: "MCP access token issued by the Den OAuth authorization server, passed as `Authorization: Bearer <token>`. Used by MCP transports and the direct-upload routes they call.",
        },
        scimBearerToken: {
          type: "http",
          scheme: "bearer",
          description: "SCIM provisioning token issued from `POST /v1/scim/token`, passed by the identity provider as `Authorization: Bearer <token>`.",
        },
        automationRunnerToken: {
          type: "http",
          scheme: "bearer",
          description: "Short-lived Automation runner token issued when a desktop runner registers, passed as `Authorization: Bearer <token>`.",
        },
        maintenanceToken: {
          type: "http",
          scheme: "bearer",
          description: "Deployment maintenance token (DEN_MAINTENANCE_TOKEN) used by scheduled jobs, passed as `Authorization: Bearer <token>`.",
        },
        headlessRunnerCallbackToken: {
          type: "http",
          scheme: "bearer",
          description: "Headless runner callback token (DEN_HEADLESS_RUNNER_CALLBACK_TOKEN) the runner presents to exchange a turn's resume grant, passed as `Authorization: Bearer <token>`.",
        },
        workerHeartbeatToken: {
          type: "http",
          scheme: "bearer",
          description: "Per-worker heartbeat token passed as `Authorization: Bearer <token>` (or the `x-den-worker-heartbeat-token` header).",
        },
      },
    },
  },
  includeEmptyPaths: true,
  exclude: ["/docs", "/openapi.json", computerServiceExchangePath],
  excludeMethods: ["OPTIONS"],
  defaultOptions: {
    ALL: {
      operationId: (route) => buildOperationId(route.method, route.path),
    },
  },
}

app.get(
  "/openapi.json",
  describeRoute({
    tags: ["System"],
    security: [],
    summary: "Get OpenAPI document",
    description: "Returns the machine-readable OpenAPI 3.1 document for the Den API. Use ?public=1 for the normalized public documentation contract.",
    responses: {
      200: jsonResponse("OpenAPI document returned successfully.", openApiDocumentSchema),
    },
  }),
  publicRoute,
  async (c) => {
    openApiDocument ??= withExplicitOperationSecurity(await generateSpecs(app, openApiOptions, c))
    if (c.req.query("public") === "1") {
      publishedOpenApiDocument ??= publicOpenApiDocument(openApiDocument).document
      return c.json(publishedOpenApiDocument)
    }
    return c.json(openApiDocument)
  },
)

app.get(
  "/docs",
  describeRoute({
    tags: ["System"],
    security: [],
    summary: "Serve Swagger UI",
    description: "Serves Swagger UI so developers can browse and try the Den API from a browser.",
    responses: {
      200: htmlResponse("Swagger UI page returned successfully."),
    },
  }),
  publicRoute,
  swaggerUI({
    url: "/openapi.json",
    persistAuthorization: true,
    displayOperationId: true,
    defaultModelsExpandDepth: 1,
  }),
)

app.notFound((c) => {
  return c.json({ error: "not_found" }, 404)
})

export default app
