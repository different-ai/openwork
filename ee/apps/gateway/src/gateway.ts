import { GATEWAY_EARLY_BUDGET_HEADER, PROVIDER_BUDGET_ERROR_CODE, PROVIDER_BUDGET_ERROR_MESSAGE, vertexScopeSetting } from "@openwork/types/den/inference"
import { applyFederatedAttribution } from "./credentials/federated-attribution.js"
import { requestOutcome } from "./request-outcome.js"
import { createGatewayAdmission, type GatewayAdmissionPolicy } from "./admission.js"
import { createGatewayModelAccess, type GatewayModelPolicy } from "./model-access.js"
import installed from "./mods/installed.js"
import { isDeepStrictEqual } from "node:util"
import { normalizeBedrockGuardrailResponse } from "@openwork-ee/gateway-protocols"
import { applyBedrockGuardrail, hasBedrockGuardrail, hasClientBedrockGuardrail } from "@openwork-ee/gateway-upstreams"
import { bedrockGuardrailsEnabled, vertexAiScopeEnabled } from "./features.js"
import { and, eq, sql } from "@openwork-ee/den-db/drizzle"
import { GatewayProviderModelTable, GatewayProviderTable } from "@openwork-ee/den-db"
import { isDenTypeId } from "@openwork-ee/utils/typeid"
import { validateInferenceUrl, createGcpServiceAccountTokenMinter, createAwsSsoRoleCredentialMinter, isAllowedRequestHeader, parseBedrockModelPath, parseGoogleModelPath, stripApiVersionPrefix, isAwsFamily, materializeAuth, resolveUpstream, type ResolvedUpstream } from "@openwork-ee/gateway-upstreams"
import { BEDROCK_MANTLE_DEFAULT_API_PATH, classifyLiteLlmAuthError, parseGatewayModelAlias, isLiteLlmProviderId, liteLlmEntraScope, liteLlmKeySource, liteLlmOidcSettings, liteLlmSpendTrackingEnabled, isTrueFoundryProviderId, trueFoundryTracksUsageCosts, trueFoundryBudgetAuthority, type LiteLlmAuthErrorReason, type LiteLlmKeySource } from "@openwork-ee/gateway-catalog"
import { isGatewayCustomProviderId } from "@openwork/types/den/gateway-custom-providers"
import { trueFoundryRequestPricing, type PricingCatalog } from "./pricing.js"
import { createGatewayPrices, type GatewayPriceBinding } from "./price-bindings.js"
import { createChatCodecs, decodeChat, encodeChat, type GatewayChatCodec } from "./chat-codecs.js"
import { createTranscriptions, transcript, transcriptionForm, transcriptionPath, transcriptionRoute, type GatewayTranscription } from "./transcription.js"
import { GATEWAY_REQUEST_MODEL_HEADER, GATEWAY_GRANT_HEADER, gatewayModelProfileError, gatewayModelProfileSchema, type GatewayRequestOutcome, type GatewayRequestProtocol } from "@openwork/types/den/gateway"
import { HEADLESS_SESSION_HEADER, parseHeadlessSessionHeader } from "@openwork/types/den/workbot-usage"
import type { Context, Hono } from "hono"
import { sanitizeIncomingHeaders } from "./inference-reporting.js"
import { authorizeModelProgram, MODEL_PROGRAM_PROOF } from "./model-program.js"
import type { InferenceReporter } from "./inference-reporting.js"
import type { GatewayContext } from "./middleware/gateway-auth.js"
import type { InferenceAuthVariables } from "./middleware/inference-auth.js"
import type { OrganizationVariables } from "./middleware/org-context.js"
import type { MintGcpAccessToken, MintAwsRoleCredentials, ProtocolFamily } from "@openwork-ee/gateway-upstreams"
import { createDbOauthRefreshStore, createOauthRefresher } from "./credentials/oauth-refresh.js"
import type { RefreshMemberToken } from "./credentials/oauth-refresh.js"
import { accessibleGatewayModels, listGatewayModels, loadGatewayAccessFromDb, loadMemberGatewayAccessFromDb, sameGatewaySelection, selectGatewayGrant } from "./provider-access.js"
import type { GatewayGrantSelection, LoadGatewayAccess, LoadMemberGatewayAccess } from "./provider-access.js"
import { hasAlternateModelSelection } from "./model-selection.js"
import { applyClaudePromptCache, createLearnedOutputLimits, fitOutputCap, knownOutputLimit, modelOutputLimit, rejectedOutputCap, relaxOutputCap, requestedOutputCap, createAnthropicMessagesSseUsageParser, parseAnthropicMessagesJsonUsage, createBedrockConverseEventStreamUsageParser, isAwsEventStreamContentType, parseBedrockConverseJsonUsage, createGoogleGenerateContentSseUsageParser, parseGoogleGenerateContentJsonUsage, createOpenAiChatSseUsageParser, parseOpenAiChatJsonUsage, createOpenAiResponsesSseUsageParser, parseOpenAiResponsesJsonUsage, createJsonBodyUsageParser, emptyUsage } from "@openwork-ee/gateway-protocols"
import { loadProviderCatalogFromFile } from "./provider-catalog.js"
import type { ProviderCatalog } from "@openwork-ee/gateway-catalog"
import { loadProviderCredentialFromDb, resolveUpstreamCredential } from "./provider-credentials.js"
import type { GatewayCredential, GatewayProvider, LoadProviderCredential } from "./provider-credentials.js"
import { GatewayUpstreamRejection, hasNoTransformCacheControl, isEventStreamContentType, isIdentityContentEncoding, isJsonContentType, responseTransformationError, rewrittenResponseHeaders, trackStream, readBoundedBody, RequestBodyLimitError, upstreamLifetime, describeUpstreamFetchFailure } from "./relay.js"
import { env } from "./env.js"
import { gatewayLog } from "./log.js"
import { respondBeforeUpstream } from "./early-response.js"
import type { EarlyStreamProtocol } from "./early-response.js"
import { createRequestLogRecorder, REQUEST_LOG_UNAVAILABLE_MESSAGE } from "./request-log.js"
import { checkGatewayUsage, isFreeTokenCount, type CheckGatewayUsage } from "./usage-limits.js"
import type { InsertRequestLog, RequestLogRecorder, RequestLogRecorderDependencies } from "./request-log.js"
import type { ParsedUsage, UsageParser, ReasoningStore } from "@openwork-ee/gateway-protocols"
import { autoRouterIdFromModel } from "@openwork/types/den/auto-router"
import type { FundedModelGuard } from "./funded-model-access.js"
import { loadAutoRouterConfigFromDb, loadMemberAutoRoutersFromDb, type LoadAutoRouterConfig, type LoadMemberAutoRouters } from "./auto-router/config.js"
import { createGatewayTranslatorRegistry, handleAutoRequest, type AutoRouterDependencies, type GatewayTranslatorBindingV1 } from "./auto-router/handler.js"
import { smartToolRouters, type SmartToolDependencies } from "./smart-tools.js"
import { createJevClient, type AskJev } from "./auto-router/jev.js"
import { createDbReasoningStore } from "./auto-router/reasoning-store.js"
import { createSmartSelectors, type SmartSelector } from "./auto-router/selector.js"
import { cursorApiPaths, cursorModels, cursorModelsPath, cursorPathPrefix, handleCursorChat, listCursorModels, type CursorApi, type CursorDependencies } from "./cursor.js"
import { codexModelsPath, codexPathPrefix, codexResponsesPath, handleCodexResponses, listCodexModels } from "./codex.js"
import { claudeCodeCountTokens, claudeCodeCountTokensPath, claudeCodeError, claudeCodeMessagesPath, claudeCodeModelsPath, claudeCodePathPrefix, handleClaudeCodeMessages, listClaudeCodeModels } from "./claude-code.js"

export type { GatewayCredential, GatewayProvider } from "./provider-credentials.js"

type GatewayEnv = { Variables: InferenceAuthVariables & OrganizationVariables }
type JsonObject = Record<string, unknown>

export type LoadGatewayProvider = (input: {
  inferenceProviderId: string
  organizationId: string
  consistency?: "primary"
}) => Promise<GatewayProvider | null>

type TrueFoundryEnforcement = { status: GatewayProvider["status"]; trackUsageCosts: boolean; budgetAuthority: "openwork" | "provider" }
type LoadTrueFoundryEnforcement = (input: { inferenceProviderId: GatewayProvider["id"]; organizationId: GatewayProvider["organization_id"] }) => Promise<TrueFoundryEnforcement | null>

const loadTrueFoundryEnforcementFromPrimary: LoadTrueFoundryEnforcement = async ({ inferenceProviderId, organizationId }) => {
  const { db } = await import("./db.js")
  const { settings, status, id, organization_id, provider_id } = GatewayProviderTable
  const [row] = await db.$primary.select({ status,
    trackUsageCosts: sql`json_unquote(json_extract(${settings}, '$.truefoundry.trackUsageCosts'))`,
    budgetAuthority: sql`json_unquote(json_extract(${settings}, '$.truefoundry.budgetAuthority'))`,
  }).from(GatewayProviderTable).where(and(eq(id, inferenceProviderId), eq(organization_id, organizationId), eq(provider_id, "truefoundry"))).limit(1)
  return row ? { status: row.status, trackUsageCosts: row.trackUsageCosts === "true", budgetAuthority: row.budgetAuthority === "provider" ? "provider" : "openwork" } : null
}

export type ContentEncodingConsistentFetch = typeof fetch

export type GatewayDependencies = {
  admissionPolicies?: readonly GatewayAdmissionPolicy[]
  priceBindings?: readonly GatewayPriceBinding[]
  chatCodecs?: readonly GatewayChatCodec[]
  transcriptions?: readonly GatewayTranscription[]
  modelAccessPolicies?: readonly GatewayModelPolicy[]
  smartSelectors?: readonly SmartSelector[]
  modelProgramGrants: ReadonlySet<string>
  modelProgramPublicKey?: string
  bedrockGuardrailsEnabled: (organizationId: string) => Promise<boolean>
  vertexAiScopeEnabled: (organizationId: string) => Promise<boolean>
  checkUsage: CheckGatewayUsage
  fetch: ContentEncodingConsistentFetch
  insertRequestLog: InsertRequestLog
  updateRequestLog?: RequestLogRecorderDependencies["updateRequestLog"]
  reporter: InferenceReporter
  sponsoredTrialEnded?: (organizationId: string, credentialSetId: string) => Promise<boolean>
  loadGatewayProvider: LoadGatewayProvider
  loadTrueFoundryEnforcement?: LoadTrueFoundryEnforcement
  loadGatewayAccess: LoadGatewayAccess
  loadMemberGatewayAccess: LoadMemberGatewayAccess
  resolveGatewayModelProvider: ResolveGatewayModelProvider
  loadProviderCredential: LoadProviderCredential
  refreshMemberToken: RefreshMemberToken
  mintGcpAccessToken: MintGcpAccessToken
  mintAwsRoleCredentials: MintAwsRoleCredentials
  catalog: ProviderCatalog
  translatorBindings?: readonly GatewayTranslatorBindingV1[]
  now: () => Date
  loadAutoRouterConfig: LoadAutoRouterConfig
  loadMemberAutoRouters: LoadMemberAutoRouters
  askJev: AskJev
  autoRouterReasoning: ReasoningStore
  autoRouterRoutingConfigured: boolean
  fundedModelGuard?: FundedModelGuard
  responseStartMs?: number
  responseHeartbeatMs?: number
  relayKeepaliveMs?: number
}

export type GatewayRouteDependencies =
  Pick<GatewayDependencies, "fetch" | "insertRequestLog" | "reporter">
  & Partial<GatewayDependencies>

type PreparedRequest = {
  body: string | Uint8Array<ArrayBuffer> | null
  requestedModel: string | null
  stream: boolean
  url: URL
  json: JsonObject | null
  pathModel: string | null
}

export const gatewayPathPrefix = "/api/v1/providers"
export const gatewayModelsPath = "/api/v1/models"

const droppedResponseHeaders = new Set(["content-length", "transfer-encoding", "connection"])
const vertexAnthropicVersion = "vertex-2023-10-16"

export const loadGatewayProviderFromDb: LoadGatewayProvider = async (input) => {
  if (!isDenTypeId("inferenceProvider", input.inferenceProviderId) || !isDenTypeId("organization", input.organizationId)) {
    return null
  }
  const { db } = await import("./db.js")
  const database = input.consistency === "primary" ? db.$primary : db
  const [row] = await database
    .select({
      id: GatewayProviderTable.id,
      organization_id: GatewayProviderTable.organization_id,
      provider_id: GatewayProviderTable.provider_id,
      provider_config: GatewayProviderTable.provider_config,
      settings: GatewayProviderTable.settings,
      status: GatewayProviderTable.status,
    })
    .from(GatewayProviderTable)
    .where(and(
      eq(GatewayProviderTable.id, input.inferenceProviderId),
      eq(GatewayProviderTable.organization_id, input.organizationId),
      eq(GatewayProviderTable.status, "active"),
    ))
    .limit(1)
  return row ?? null
}

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function usesLiteLlmTokenSignIn(provider: GatewayProvider) {
  const settings = provider.settings
  return isLiteLlmProviderId(provider.provider_id) && isJsonObject(settings)
    && isJsonObject(settings.litellm) && (settings.litellm.keySource === "entra" || settings.litellm.keySource === "oidc")
}

function liteLlmTokenSignInConfigured(provider: GatewayProvider) {
  return liteLlmEntraScope(provider) !== null || liteLlmOidcSettings(provider) !== null
}

function gatewayError(status: number, code: string, message: string, extra: JsonObject = {}) {
  return Response.json({ error: { message, type: status >= 500 ? "api_error" : "invalid_request_error", code, ...extra } }, { status })
}

function clientGuardrailRejection(request: Request, body: unknown): Response | null {
  return hasClientBedrockGuardrail(request.headers, body)
    ? gatewayError(400, "unsupported_gateway_resource", "Your organization's guardrail is managed by your administrator. Remove guardrail settings from the client request.")
    : null
}

export function genericProviderAuthError(input: {
  status: 401 | 403
  providerId: string
  providerName: string
  credentialMode: "org" | "member"
  requestId: string
}) {
  const denied = input.status === 403
  const message = input.credentialMode === "member"
    ? denied
      ? `${input.providerName} denied access for your credential. Ask your administrator to check provider permissions, or replace your credential if it has changed.`
      : `${input.providerName} rejected your credential. Sign in again or replace your credential in AI Gateway.`
    : denied
      ? `${input.providerName} denied access for your organization's provider credential. Ask your administrator to check the ${input.providerName} connection in AI Gateway.`
      : `${input.providerName} rejected your organization's API credential. Ask your administrator to check the ${input.providerName} connection in AI Gateway.`
  const errorCode = denied ? "provider_permission_denied" : "provider_authentication_failed"
  const response = Response.json({ error: {
    source: "openwork_gateway",
    message,
    type: "invalid_request_error",
    code: errorCode,
    provider_id: input.providerId,
  } }, { status: input.status })
  response.headers.set("x-openwork-request-id", input.requestId)
  return { response, errorCode }
}

export function liteLlmProviderAuthError(input: {
  status: 401 | 403
  providerId: string
  credentialMode: "org" | "member"
  keySource: LiteLlmKeySource | null
  modelId: string
  reason: LiteLlmAuthErrorReason
  requestId: string
}) {
  const denied = input.status === 403
  const model = input.modelId.trim() || "this model"
  let message: string
  if (input.credentialMode === "member" && (input.keySource === "entra" || input.keySource === "oidc")) {
    const brand = input.keySource === "oidc" ? "company" : "Microsoft"
    if (denied) {
      if (input.reason === "model_denied") {
        message = `LiteLLM denied access to ${model} for your ${brand} account. Ask your LiteLLM administrator to grant your user or team access to ${model}.`
      } else if (input.reason === "user_not_found") {
        message = `LiteLLM did not recognize your ${brand} account. Ask your LiteLLM administrator to add your user or enable user_id_upsert in LiteLLM.`
      } else if (input.reason === "budget_exceeded") {
        message = "LiteLLM blocked this request because your LiteLLM budget limit was reached. Ask your LiteLLM administrator to check your user or team budget."
      } else {
        message = `LiteLLM denied access to ${model} for your ${brand} sign-in. Ask your LiteLLM administrator to check your user or team permissions and budget in LiteLLM.`
      }
    } else if (input.reason === "jwt_mismatch") {
      message = input.keySource === "oidc"
        ? "LiteLLM rejected your company sign-in token. Ask your administrator to check the LiteLLM JWT issuer, audience and signing keys (JWT_PUBLIC_KEY_URL), then sign in again."
        : "LiteLLM rejected your Microsoft sign-in token. Ask your administrator to check the LiteLLM JWT issuer, audience, and v2 access token settings, then sign in again."
    } else if (input.reason === "user_not_found") {
      message = `LiteLLM did not recognize your ${brand} account. Ask your LiteLLM administrator to add your user or enable user_id_upsert in LiteLLM.`
    } else {
      message = `LiteLLM rejected your ${brand} sign-in. Sign in ${input.keySource === "oidc" ? "" : "with Microsoft "}again in OpenWork; if the problem persists, ask your administrator to check LiteLLM JWT settings.`
    }
  } else if (input.credentialMode === "org") {
    if (denied) {
      if (input.reason === "model_denied") {
        message = `LiteLLM denied access to ${model} for your organization's key. Ask your administrator to check the key's allowed models in LiteLLM and sync LiteLLM in AI Gateway.`
      } else if (input.reason === "budget_exceeded") {
        message = "LiteLLM blocked this request because your organization's LiteLLM budget limit was reached. Ask your administrator to check the key budget in LiteLLM."
      } else {
        message = `LiteLLM denied access to ${model} for your organization's key. Ask your administrator to check the key's permissions and budget in LiteLLM.`
      }
    } else {
      message = "LiteLLM rejected your organization's API key. Ask your administrator to check or replace the LiteLLM key in AI Gateway."
    }
  } else if (input.keySource === "issued") {
    if (denied) {
      if (input.reason === "model_denied") {
        message = `LiteLLM denied access to ${model} for your LiteLLM user or team. Ask your LiteLLM administrator to check your model access and sync LiteLLM in AI Gateway.`
      } else if (input.reason === "budget_exceeded") {
        message = "LiteLLM blocked this request because your LiteLLM budget limit was reached. Ask your LiteLLM administrator to check your user or team budget."
      } else {
        message = `LiteLLM denied access to ${model} for your LiteLLM account. Ask your LiteLLM administrator to check your user or team permissions and budget in LiteLLM.`
      }
    } else {
      message = "LiteLLM rejected your OpenWork-managed LiteLLM key. Ask your administrator to sync LiteLLM in AI Gateway."
    }
  } else if (denied) {
    if (input.reason === "model_denied") {
      message = `LiteLLM denied access to ${model} for your LiteLLM key. Ask your LiteLLM administrator to grant your key access to ${model}, or reconnect a key with access.`
    } else if (input.reason === "budget_exceeded") {
      message = "LiteLLM blocked this request because your LiteLLM key's budget limit was reached. Ask your LiteLLM administrator to check your budget."
    } else {
      message = `LiteLLM denied access to ${model} for your LiteLLM key. Ask your LiteLLM administrator to check your key's permissions and budget, or reconnect your key.`
    }
  } else {
    message = "LiteLLM rejected your LiteLLM key. Reconnect your LiteLLM key in OpenWork, or ask your LiteLLM administrator if it was revoked."
  }
  const errorCode = denied ? "provider_permission_denied" : "provider_authentication_failed"
  const response = Response.json({ error: {
    source: "openwork_gateway",
    message,
    type: "invalid_request_error",
    code: errorCode,
    provider_id: input.providerId,
  } }, { status: input.status })
  response.headers.set("x-openwork-request-id", input.requestId)
  return { response, errorCode }
}

function displayProviderName(providerId: string) {
  const knownNames: Record<string, string> = {
    openrouter: "OpenRouter",
    openai: "OpenAI",
    anthropic: "Anthropic",
    deepseek: "DeepSeek",
    google: "Google",
    mistral: "Mistral",
    litellm: "LiteLLM",
    truefoundry: "TrueFoundry",
  }
  return knownNames[providerId.toLowerCase()] ?? providerId.replace(/[-_]+/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase())
}

function providerDisplayName(provider: GatewayProvider) {
  const name = provider.provider_config.name
  if (isGatewayCustomProviderId(provider.provider_id) && typeof name === "string" && name.trim()) return name.trim()
  return displayProviderName(provider.provider_id)
}

function requestedModelFromPath(pathname: string) {
  const match = /\/(?:models|model|deployments)\/([^/]+?)(?::[a-zA-Z]+|\/[^/].*)?$/.exec(pathname)
  return match ? decodeURIComponent(match[1]) : null
}

function isStreamingPath(protocol: GatewayRequestProtocol, pathname: string) {
  if (protocol === "google_generate_content") return parseGoogleModelPath(pathname)?.operation === "streamGenerateContent"
  if (protocol === "bedrock_converse") return parseBedrockModelPath(pathname)?.stream === true
  return false
}

function isInlineResponseItem(item: JsonObject) {
  if (item.type === "function_call") return typeof item.call_id === "string" && typeof item.name === "string" && typeof item.arguments === "string"
  if (typeof item.id !== "string" || !item.id) return false
  if (item.type === "message") return item.role === "assistant" && Array.isArray(item.content) && item.content.length > 0
    && item.content.every((part) => isJsonObject(part) && (
      (part.type === "output_text" && typeof part.text === "string")
      || (part.type === "refusal" && typeof part.refusal === "string")
    ))
  return item.type === "reasoning" && typeof item.encrypted_content === "string" && item.encrypted_content.trim().length > 0
    && Array.isArray(item.summary) && item.summary.every((part) => isJsonObject(part) && part.type === "summary_text" && typeof part.text === "string")
}

function unsupportedGatewayPayload(body: JsonObject, family: ProtocolFamily, providerId: string): "resource" | "model" | null {
  const pending: unknown[] = [body]
  const resourceFields = new Set([
    "previousresponseid", "responseid", "conversation", "conversationid", "threadid", "assistantid",
    "fileid", "fileids", "fileuri", "fileurl", "vectorstoreid", "vectorstoreids", "container", "containerid",
    "cachedcontent", "cachename", "s3location", "s3uri", "gcsuri", "toolresources", "datasources",
    "mcpservers", "connectorid", "promptarn", "sessionid", "guardrailidentifier",
  ])
  while (pending.length) {
    const value = pending.pop()
    if (Array.isArray(value)) { for (const item of value) pending.push(item); continue }
    if (!isJsonObject(value)) continue
    if ((value !== body && Object.hasOwn(value, "model")) || hasAlternateModelSelection(value, providerId)) return "model"
    if (value.type === "item_reference") return "resource"
    for (const [key, child] of Object.entries(value)) {
      if (value !== body && ((value.type === "tool_use" && key === "input" && ["anthropic", "google_vertex_anthropic", "microsoft_foundry", "bedrock"].includes(family)) || (value.type === "function_call" && key === "arguments"))) continue
      if (resourceFields.has(key.replace(/_/g, "").toLowerCase())) return "resource"
      if (key === "prompt" && isJsonObject(child)) return "resource"
      if (key === "audio" && isJsonObject(child) && Object.hasOwn(child, "id")) return "resource"
      if (key === "input" && Array.isArray(child) && child.some((item) => isJsonObject(item) && Object.hasOwn(item, "id")
        && !isInlineResponseItem(item))) return "resource"
      if (key === "tool_choice" && isJsonObject(child) && (typeof child.type !== "string" || !["auto", "none", "required", "any", "tool", "function", "custom", "allowed_tools"].includes(child.type))) return "resource"
      if (key === "tools") {
        if (!Array.isArray(child)) return "resource"
        for (const tool of child) {
          if (!isJsonObject(tool)) return "resource"
          switch (family) {
            case "google":
            case "google_vertex":
              if (!Object.keys(tool).every((name) => name === "functionDeclarations" || name === "function_declarations")) return "resource"
              break
            case "bedrock":
              if (isJsonObject(tool.toolSpec) && Object.keys(tool).every((name) => name === "toolSpec")) break
            case "anthropic":
            case "google_vertex_anthropic":
            case "microsoft_foundry":
              if (tool.type !== undefined && tool.type !== "custom") return "resource"
              if (typeof tool.name !== "string" || !isJsonObject(tool.input_schema)) return "resource"
              break
            default:
              if (tool.type === "namespace" && Array.isArray(tool.tools) && tool.tools.every((inner) => isJsonObject(inner) && (inner.type === "function" || inner.type === "custom"))) break
              if (tool.type !== "function" && tool.type !== "custom") return "resource"
          }
        }
        continue
      }
      if (key === "functionResponse" || key === "function_response") {
        if (isJsonObject(child)) pending.push(child.parts)
        continue
      }
      if ([
        "metadata", "schema", "input_schema", "output_schema", "response_format",
        "responseSchema", "response_schema", "responseJsonSchema", "response_json_schema",
        "functions", "functionCall", "function_call", "tool_calls", "toolUse", "json",
      ].includes(key)) continue
      pending.push(child)
    }
  }
  return null
}

async function prepareRequest(request: Request, upstream: ResolvedUpstream, providerId: string, rest: string, maxBytes?: number): Promise<
  PreparedRequest | { cancelled: true } | { error: Response; errorCode: string; requestedModel: string | null; stream: boolean }
> {
  const url = new URL(upstream.url)
  let requestedModel: string | null = null
  let stream = false
  const invalid = (status: number, code: string, message: string) => ({ error: gatewayError(status, code, message), errorCode: code, requestedModel, stream })
  let pathModel: string | null
  try { pathModel = requestedModelFromPath(url.pathname) } catch { return invalid(400, "invalid_model_path", "Invalid model path encoding.") }
  requestedModel = pathModel
  stream = isStreamingPath(upstream.protocol, url.pathname)
  const operation = stripApiVersionPrefix(rest)
  const modelOperation = (() => {
    switch (upstream.family) {
      case "google":
      case "google_vertex":
        return /^models\/[^/]+:(?:generateContent|streamGenerateContent|embedContent|countTokens)$/.test(operation)
      case "bedrock":
        return /^model\/[^/]+\/(?:converse|converse-stream|invoke|invoke-with-response-stream)$/.test(operation)
      case "anthropic":
      case "microsoft_foundry":
        return /^messages(?:\/count_tokens)?$/.test(operation)
      case "google_vertex_anthropic":
        return operation === "messages"
      case "mistral":
        return /^(?:chat\/completions|embeddings)$/.test(operation)
      case "bedrock_mantle":
        return /^(?:chat\/completions|responses)$/.test(operation)
      case "openai":
      case "openai_compatible":
      case "azure":
        return /^(?:deployments\/[^/]+\/)?(?:chat\/completions|completions|responses|embeddings|rerank|moderations|images\/(?:generations|edits|variations)|audio\/(?:speech|transcriptions|translations))$/.test(operation)
    }
  })()
  if (request.method !== "POST" || !modelOperation) return invalid(400, "unsupported_gateway_operation", "Gateway grants allow only supported POST model invocations and local GET /models metadata, not provider account or file management.")
  if (["openai-organization", "openai-project", "x-amzn-bedrock-guardrailidentifier", "x-amzn-bedrock-guardrailversion"].some((name) => request.headers.has(name))) {
    return invalid(400, "unsupported_gateway_resource", "Caller-selected provider accounts and resources are not authorized by a Gateway model grant.")
  }
  if ([...new URL(request.url).searchParams.keys()].some((name) => name.toLowerCase() === GATEWAY_GRANT_HEADER || /model|deployment|preset|fallback|route/i.test(name))) {
    return invalid(400, "unsupported_model_selection", "Model selection in query parameters is not supported.")
  }
  let bytes: Uint8Array<ArrayBuffer>
  try { bytes = await readBoundedBody(request, maxBytes) } catch (error) {
    if (error instanceof RequestBodyLimitError) return invalid(413, "request_too_large", "Could not read the request body within gateway limits.")
    if (request.signal.aborted) return { cancelled: true }
    return invalid(400, "request_body_failed", "Could not read the request body within gateway limits.")
  }
  let json: unknown = null
  if (bytes.length && isJsonContentType(request.headers.get("content-type"))) {
    try {
      json = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes))
    } catch {
      return invalid(400, "invalid_json", "Invalid JSON request body.")
    }
  }
  if (!isJsonObject(json)) {
    return invalid(415, "unsupported_media_type", "Model invocation bodies must be JSON objects; multipart and file uploads are not supported.")
  }
  if (hasClientBedrockGuardrail(request.headers, json)) return invalid(400, "unsupported_gateway_resource", "Your organization's guardrail is managed by your administrator. Remove guardrail settings from the client request.")
  if (upstream.family === "openai" && (Object.hasOwn(json, "access_programs") || url.searchParams.has("access_programs"))) {
    return invalid(403, "managed_access_program", "Select an authorized model profile to use a provider access program.")
  }
  if (typeof json.model === "string" && json.model.length > 0 && json.model.length <= 255) requestedModel = json.model
  stream = json.stream === true || stream
  const unsupported = unsupportedGatewayPayload(json, upstream.family, providerId)
  if (unsupported === "model") return invalid(400, "unsupported_model_selection", "Alternate or nested model selection is not supported.")
  if (unsupported === "resource") return invalid(400, "unsupported_gateway_resource", "Provider-stored resources and hosted tools are not supported: Gateway model grants do not establish resource ownership. Send inline content and client-executed tools instead.")
  if (Object.hasOwn(json, "model") && (typeof json.model !== "string" || !json.model)) return invalid(400, "model_required", "model must be a nonempty string.")
  if (pathModel && typeof json.model === "string" && json.model !== pathModel) return invalid(400, "conflicting_model_selection", "Body and path must select the same model.")
  requestedModel = typeof json.model === "string" ? json.model : pathModel
  if (!requestedModel) return invalid(400, "model_required", "This operation requires a configured model.")
  return { body: bytes, json, pathModel, requestedModel, stream, url }
}

function rewriteSelectedModel(prepared: PreparedRequest, upstream: ResolvedUpstream, model: string | null) {
  const { json, url, stream } = prepared
  let modified = false
  if (model !== null && prepared.pathModel !== null) {
    url.pathname = url.pathname.replace(/(\/(?:models|model|deployments)\/)([^/]+?)(?=:[a-zA-Z]+(?:$|\/)|\/|$)/,
      (_match, prefix: string) => `${prefix}${encodeURIComponent(model)}`)
  }
  if (!json) return
  if (model !== null && typeof json.model === "string" && json.model !== model) {
    json.model = model
    modified = true
  }
  const claudeVersion = model?.match(/claude-[a-z]+-(\d+)(?:[.@-]|$)/i)
  if (upstream.protocol === "anthropic_messages" && claudeVersion && Number(claudeVersion[1]) >= 5
    && isJsonObject(json.thinking) && json.thinking.type === "enabled") {
    const { budget_tokens, ...thinking } = json.thinking
    json.thinking = { ...thinking, type: "adaptive" }
    const outputConfig = isJsonObject(json.output_config) ? json.output_config : {}
    json.output_config = {
      ...outputConfig,
      effort: outputConfig.effort ?? (typeof budget_tokens === "number" && budget_tokens > 16000 ? "max" : "high"),
    }
    modified = true
  }
  if (applyClaudePromptCache(json, upstream.protocol, model)) modified = true
  if (upstream.protocol === "openai_chat" && upstream.family !== "mistral" && json.stream === true) {
    json.stream_options = { ...(isJsonObject(json.stream_options) ? json.stream_options : {}), include_usage: true }
    modified = true
  }

  if (upstream.family === "google_vertex_anthropic" && upstream.protocol === "anthropic_messages") {
    if (model === null) throw new Error("Missing authorized Vertex model")
    delete json.model
    json.anthropic_version = vertexAnthropicVersion
    modified = true
    url.pathname = url.pathname.replace(/\/messages$/, `/models/${encodeURIComponent(model)}:${stream ? "streamRawPredict" : "rawPredict"}`)
  }

  if (modified) prepared.body = JSON.stringify(json)
}

function buildUpstreamHeaders(request: Request, family: ProtocolFamily, providerHeaders: readonly string[], openworkRequestId: string) {
  const headers = new Headers()
  request.headers.forEach((value, name) => {
    if (name === MODEL_PROGRAM_PROOF || name === GATEWAY_GRANT_HEADER || name === GATEWAY_REQUEST_MODEL_HEADER) return
    if (isAllowedRequestHeader(family, name, providerHeaders)) headers.set(name, value)
  })
  headers.set("x-openwork-request-id", openworkRequestId)
  return headers
}

function relayHeaders(upstream: Response, openworkRequestId: string) {
  const noTransform = hasNoTransformCacheControl(upstream.headers.get("cache-control"))
  const headers = new Headers()
  upstream.headers.forEach((value, name) => {
    if ((!droppedResponseHeaders.has(name) || (name === "content-length" && noTransform)) && !name.startsWith("x-openwork-")) headers.append(name, value)
  })
  headers.set("x-openwork-request-id", openworkRequestId)
  if (isEventStreamContentType(upstream.headers.get("content-type"))) {
    headers.set("x-accel-buffering", "no")
    if (!headers.get("cache-control")?.trim()) headers.set("cache-control", "no-cache")
  }
  return headers
}

function trueFoundryBudgetExceeded(body: unknown, headers: Headers): boolean {
  if (headers.has("retry-after")) return false
  const root = isJsonObject(body) ? body : {}
  const error = isJsonObject(root.error) ? root.error : {}
  const signals = [root, error]
  let rules: unknown
  try { rules = JSON.parse(headers.get("x-tfy-applied-rules") ?? "null") } catch { rules = null }
  if (isJsonObject(rules) && isJsonObject(rules.rate_limiting) && rules.rate_limiting.violated === true) return false
  if (signals.some((value) => [value.type, value.code, value.status].some((code) => code === "RateLimitError" || code === "ThroughputLimitError" || code === "rate_limit_exceeded" || code === "rate_limit_error" || code === "RESOURCE_EXHAUSTED") || value.error_origin_level === "rate_limit")) return false
  if (signals.some((value) => value.type === "BudgetLimitError" || value.code === "BudgetLimitError" || value.error_origin_level === "budget_limit")) return true
  return isJsonObject(rules) && isJsonObject(rules.budget_limiting) && rules.budget_limiting.violated === true
}

function upstreamTransformationErrorCode(upstream: Response) {
  return hasNoTransformCacheControl(upstream.headers.get("cache-control")) ? "upstream_no_transform" : "upstream_unsupported_encoding"
}

async function discardUpstreamResponse(
  upstream: Response,
  status: number,
  recorder: RequestLogRecorder,
  lifetime: ReturnType<typeof upstreamLifetime>,
  errorCode: string,
) {
  void recorder.finish({ status, outcome: "upstream_error", errorCode, upstreamRequestId: upstreamRequestId(upstream.headers) })
  lifetime.dispose()
  await upstream.body?.cancel().catch(() => {})
}

async function rejectUntransformableResponse(
  upstream: Response,
  status: number,
  requestId: string | null,
  recorder: RequestLogRecorder,
  lifetime: ReturnType<typeof upstreamLifetime>,
) {
  await discardUpstreamResponse(upstream, status, recorder, lifetime, upstreamTransformationErrorCode(upstream))
  const message = upstream.ok ? responseTransformationError(upstream.headers) ?? "The provider returned an unreadable response." : "The provider rejected this request."
  const response = gatewayError(status, "upstream_error", message)
  if (requestId) response.headers.set("x-openwork-request-id", requestId)
  const retryAfter = upstream.headers.get("retry-after")
  if (retryAfter && (/^\d+$/.test(retryAfter) || Number.isFinite(Date.parse(retryAfter)))) response.headers.set("retry-after", retryAfter)
  const shouldRetry = upstream.headers.get("x-should-retry")
  if (shouldRetry === "true" || shouldRetry === "false") response.headers.set("x-should-retry", shouldRetry)
  return response
}

async function rejectUnreadableResponse(upstream: Response, requestId: string, recorder: RequestLogRecorder, lifetime: ReturnType<typeof upstreamLifetime>) {
  await discardUpstreamResponse(upstream, 502, recorder, lifetime, "upstream_error_body_unavailable")
  const response = gatewayError(502, "upstream_error", "The provider returned an unreadable response.")
  response.headers.set("x-openwork-request-id", requestId)
  return response
}

async function relayErrorResponse(upstream: Response, protocol: GatewayRequestProtocol, headers: Headers, recorder: RequestLogRecorder, lifetime: ReturnType<typeof upstreamLifetime>, trueFoundry: boolean) {
  if (!isIdentityContentEncoding(upstream.headers.get("content-encoding"))) {
    return rejectUntransformableResponse(upstream, upstream.status, headers.get("x-openwork-request-id"), recorder, lifetime)
  }
  const noTransform = hasNoTransformCacheControl(upstream.headers.get("cache-control"))
  const freshError = () => {
    const response = gatewayError(upstream.status, "upstream_error", "The provider rejected this request.")
    const requestId = headers.get("x-openwork-request-id")
    if (requestId) response.headers.set("x-openwork-request-id", requestId)
    return response
  }
  try {
    const bytes = await readBoundedBody({ body: upstream.body, signal: lifetime.signal }, 1_048_576)
    let body: unknown
    let parsed = false
    try {
      body = JSON.parse(new TextDecoder().decode(bytes))
      parsed = true
    } catch { body = null }
    const usage = parseJsonUsage(protocol, body, trueFoundry)
    const resolvedModel = trueFoundry ? upstream.headers.get("x-tfy-resolved-model")?.trim() ?? null : null
    if (!noTransform && trueFoundry && upstream.status === 429 && trueFoundryBudgetExceeded(body, upstream.headers)) {
      const code = PROVIDER_BUDGET_ERROR_CODE
      if (usage) recordUsage(recorder, usage, "json")
      void recorder.finish({ status: 429, outcome: "upstream_error", errorCode: code, resolvedModel, reportedCostOnly: true, upstreamRequestId: upstreamRequestId(upstream.headers), responseBytes: bytes.length })
      const response = gatewayError(429, code, PROVIDER_BUDGET_ERROR_MESSAGE, { type: "usage_limit_error", source: "openwork_gateway" })
      response.headers.set("x-openwork-usage-state", "blocked")
      response.headers.set("x-should-retry", "false")
      response.headers.set("x-openwork-error-code", code)
      const requestId = headers.get("x-openwork-request-id")
      if (requestId) response.headers.set("x-openwork-request-id", requestId)
      return response
    }
    if (usage) recordUsage(recorder, usage, "json")
    const pending: unknown[] = [body]
    while (pending.length) {
      const value = pending.pop()
      if (Array.isArray(value)) {
        for (const child of value) pending.push(child)
        continue
      }
      if (!isJsonObject(value)) continue
      const reservedSource = value.source === "openwork_gateway"
      const reservedCode = typeof value.code === "string" && (value.code.startsWith("openwork_gateway_") || value.code === PROVIDER_BUDGET_ERROR_CODE)
      const reservedType = value.type === "usage_limit_error" || value.type === "accounting_unavailable_error"
      if (noTransform && (reservedSource || reservedCode || reservedType)) {
        void recorder.finish({ status: upstream.status, outcome: "upstream_error", errorCode: "upstream_no_transform", upstreamRequestId: upstreamRequestId(upstream.headers), responseBytes: bytes.length })
        return freshError()
      }
      if (reservedSource) delete value.source
      if (reservedCode) value.code = "upstream_error"
      if (reservedType) value.type = "upstream_error"
      for (const child of Object.values(value)) if (typeof child === "object" && child !== null) pending.push(child)
    }
    void recorder.finish({ status: upstream.status, outcome: "upstream_error", upstreamRequestId: upstreamRequestId(upstream.headers), responseBytes: bytes.length })
    const rewrite = parsed && !noTransform
    return new Response(rewrite ? JSON.stringify(body) : upstream.body ? bytes : null, { status: upstream.status, statusText: upstream.statusText, headers: rewrite ? rewrittenResponseHeaders(headers) : headers })
  } catch {
    void recorder.finish({ status: upstream.status, outcome: "upstream_error", errorCode: "upstream_error_body_unavailable" })
    void upstream.body?.cancel().catch(() => {})
    return freshError()
  } finally { lifetime.dispose() }
}

function earlyStreamProtocol(protocol: GatewayRequestProtocol, prepared: PreparedRequest): EarlyStreamProtocol | null {
  if (!prepared.stream) return null
  switch (protocol) {
    case "openai_chat":
    case "openai_responses":
    case "anthropic_messages":
      return protocol
    case "google_generate_content":
      return prepared.url.searchParams.get("alt") === "sse" ? protocol : null
    case "bedrock_converse":
    case "passthrough":
      return null
  }
}

function upstreamRequestId(headers: Headers) {
  return headers.get("x-request-id") ?? headers.get("request-id") ?? headers.get("x-goog-request-id") ?? headers.get("x-amzn-requestid")
}

function upstreamOutcome(upstream: Response): GatewayRequestOutcome {
  return upstream.ok ? "ok" : "upstream_error"
}

function parseJsonUsage(protocol: GatewayRequestProtocol, body: unknown, trueFoundry = false): ParsedUsage | null {
  switch (protocol) {
    case "openai_chat":
      return parseOpenAiChatJsonUsage(body, { trueFoundry })
    case "openai_responses":
      return parseOpenAiResponsesJsonUsage(body, { trueFoundry })
    case "anthropic_messages":
      return parseAnthropicMessagesJsonUsage(body, { trueFoundry })
    case "google_generate_content":
      return parseGoogleGenerateContentJsonUsage(body)
    case "bedrock_converse":
      return parseBedrockConverseJsonUsage(body)
    case "passthrough":
      return null
  }
}

function createStreamUsageParser(protocol: GatewayRequestProtocol, contentType: string | null, trueFoundry: boolean): UsageParser | null {
  if (protocol === "bedrock_converse" && isAwsEventStreamContentType(contentType)) {
    return createBedrockConverseEventStreamUsageParser()
  }
  if (isEventStreamContentType(contentType)) {
    switch (protocol) {
      case "openai_chat":
        return createOpenAiChatSseUsageParser({ trueFoundry })
      case "openai_responses":
        return createOpenAiResponsesSseUsageParser({ trueFoundry })
      case "anthropic_messages":
        return createAnthropicMessagesSseUsageParser({ trueFoundry })
      case "google_generate_content":
        return createGoogleGenerateContentSseUsageParser()
      case "passthrough":
      case "bedrock_converse":
        return null
    }
  }
  if (isJsonContentType(contentType) && parseJsonUsage(protocol, null)) {
    return createJsonBodyUsageParser((body) => parseJsonUsage(protocol, body, trueFoundry) ?? emptyUsage())
  }
  return null
}

function recordUsage(recorder: RequestLogRecorder, usage: ParsedUsage, source: "stream" | "json", complete = true) {
  recorder.setUsage({
    complete,
    usageSource: usage.found ? source : "missing",
    upstreamModel: usage.model,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    totalTokens: usage.totalTokens,
    cacheReadTokens: usage.cacheReadTokens,
    cacheWriteTokens: usage.cacheWriteTokens ?? null,
    reasoningTokens: usage.reasoningTokens,
    costUsd: usage.costUsd ?? null,
    upstreamRequestId: usage.upstreamRequestId,
    streamError: usage.streamError,
  })
}

function relayStreamResponse(
  upstream: Response,
  protocol: GatewayRequestProtocol,
  headers: Headers,
  recorder: RequestLogRecorder,
  lifetime: ReturnType<typeof upstreamLifetime>,
  options: { trueFoundry: boolean; sseKeepaliveMs: number; leadingHeartbeatEmitted: () => boolean },
) {
  const resolvedModel = options.trueFoundry ? upstream.headers.get("x-tfy-resolved-model")?.trim() ?? null : null
  if (!upstream.body) {
    lifetime.dispose()
    void recorder.finish({
      status: upstream.status,
      outcome: upstreamOutcome(upstream),
      upstreamRequestId: upstreamRequestId(upstream.headers),
      responseBytes: 0,
      resolvedModel,
    })
    return new Response(null, { status: upstream.status, statusText: upstream.statusText, headers })
  }

  const contentType = upstream.headers.get("content-type")
  const identityEncoding = isIdentityContentEncoding(upstream.headers.get("content-encoding"))
  const parser = identityEncoding ? createStreamUsageParser(protocol, contentType, options.trueFoundry) : null
  const decoder = parser && !parser.pushBytes ? new TextDecoder() : null
  let responseBytes = 0
  const finish = (status: number, outcome: GatewayRequestOutcome, errorCode?: string) => {
    try {
      if (parser) recordUsage(recorder, parser.result(), isJsonContentType(contentType) ? "json" : "stream", parser.complete?.() ?? false)
    } catch {}
    void recorder.finish({
      status,
      outcome,
      errorCode,
      upstreamRequestId: upstreamRequestId(upstream.headers),
      responseBytes,
      resolvedModel,
    })
  }
  const plaintextEventStream = identityEncoding && isEventStreamContentType(contentType)
    && !hasNoTransformCacheControl(upstream.headers.get("cache-control"))
  const body = trackStream(upstream.body, {
    chunk(value) {
      if (value.byteLength) recorder.markFirstByte()
      responseBytes += value.byteLength
      if (parser?.pushBytes) parser.pushBytes(value)
      else if (parser && decoder) parser.push(decoder.decode(value, { stream: true }))
    },
    done() {
      finish(upstream.status, upstreamOutcome(upstream))
    },
    fail(reason) {
      if (reason instanceof GatewayUpstreamRejection) {
        finish(reason.status, "upstream_error", reason.errorCode)
        return
      }
      const outcome = lifetime.signal.aborted && !lifetime.timedOut ? "client_aborted" : "upstream_error"
      if (outcome === "client_aborted") gatewayLog.debug("inference response cancelled", {
        component: "relay", request_id: headers.get("x-openwork-request-id") ?? undefined, http_status_code: upstream.status,
      })
      finish(upstream.status, outcome, lifetime.timedOut ? "upstream_timeout" : undefined)
    },
  }, lifetime, plaintextEventStream ? options : undefined)
  const mayRewrite = plaintextEventStream && (options.leadingHeartbeatEmitted()
    || (Number.isFinite(options.sseKeepaliveMs) && options.sseKeepaliveMs > 0))
  return new Response(body, { status: upstream.status, statusText: upstream.statusText, headers: mayRewrite ? rewrittenResponseHeaders(headers) : headers })
}

function refreshMemberTokenWithDb(): RefreshMemberToken {
  let refresher: Promise<RefreshMemberToken> | null = null
  return (input) => {
    refresher ??= import("./db.js").then(({ db }) => createOauthRefresher({ store: createDbOauthRefreshStore(db.$primary) }))
    return refresher.then((refresh) => refresh(input))
  }
}

export const gatewayModelEndpoints = {
  "/api/v1/messages": { rest: "messages", protocol: "anthropic_messages" },
  "/api/v1/chat/completions": { rest: "chat/completions", protocol: "openai_chat" },
  "/api/v1/responses": { rest: "responses", protocol: "openai_responses" },
} as const satisfies Record<string, { rest: string; protocol: GatewayRequestProtocol }>

type ModelRouteTarget = {
  checkSmartRoute?: (modelId: string | null) => Promise<boolean>
  inferenceProviderId: string
  family?: ProtocolFamily
  request: Request
  model: string
  rest: string
  search?: string
  protocol: GatewayRequestProtocol
}

export type ResolveGatewayModelProvider = (input: {
  organizationId: string
  gatewayProviderModelId: typeof GatewayProviderModelTable.$inferSelect.id
}) => Promise<string | null>

export const resolveGatewayModelProviderFromDb: ResolveGatewayModelProvider = async (input) => {
  if (!isDenTypeId("organization", input.organizationId)) return null
  const { db } = await import("./db.js")
  const [row] = await db
    .select({ id: GatewayProviderTable.id })
    .from(GatewayProviderModelTable)
    .innerJoin(GatewayProviderTable, eq(GatewayProviderTable.id, GatewayProviderModelTable.gateway_provider_id))
    .where(and(
      eq(GatewayProviderModelTable.id, input.gatewayProviderModelId),
      eq(GatewayProviderTable.organization_id, input.organizationId),
      eq(GatewayProviderTable.status, "active"),
    ))
    .limit(1)
  return row?.id ?? null
}

async function routeByModel(raw: Request, organizationId: string, resolveProvider: ResolveGatewayModelProvider): Promise<Omit<ModelRouteTarget, "rest" | "protocol"> | { error: Response }> {
  let bytes: Uint8Array<ArrayBuffer>
  try { bytes = await readBoundedBody(raw) } catch (error) {
    const limited = error instanceof RequestBodyLimitError
    return { error: gatewayError(limited ? 413 : 400, limited ? "request_too_large" : "request_body_failed", "Could not read the request body within gateway limits.") }
  }
  let model: unknown = null
  try {
    const body: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes))
    model = isJsonObject(body) ? body.model : null
  } catch {
    return { error: gatewayError(400, "invalid_json", "The request body must be JSON with a model field.") }
  }
  const alias = parseGatewayModelAlias(model)
  if (typeof model !== "string" || !alias) {
    return { error: gatewayError(400, "invalid_gateway_model", "model must be an OpenWork Gateway model id from GET /api/v1/models.") }
  }
  const inferenceProviderId = await resolveProvider({ organizationId, gatewayProviderModelId: alias.gatewayProviderModelId })
  if (!inferenceProviderId) return { error: gatewayError(404, "model_not_found", `Unknown OpenWork Gateway model: ${model}.`) }
  const request = new Request(raw.url, { method: raw.method, headers: raw.headers, body: bytes, signal: raw.signal })
  return { inferenceProviderId, request, model }
}

async function readAutoBody(raw: Request): Promise<{ request: Request; body: JsonObject | null; routerId: string | null } | { error: Response }> {
  let bytes: Uint8Array<ArrayBuffer>
  try { bytes = await readBoundedBody(raw) } catch (error) {
    const limited = error instanceof RequestBodyLimitError
    return { error: gatewayError(limited ? 413 : 400, limited ? "request_too_large" : "request_body_failed", "Could not read the request body within gateway limits.") }
  }
  const request = new Request(raw.url, { method: raw.method, headers: raw.headers, body: bytes, signal: raw.signal })
  let body: unknown = null
  try { body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) } catch { return { request, body: null, routerId: null } }
  const guardrailRejection = clientGuardrailRejection(raw, body)
  if (guardrailRejection) return { error: guardrailRejection }
  const routerId = isJsonObject(body) ? autoRouterIdFromModel(body.model) : null
  return isJsonObject(body) && routerId ? { request, body, routerId } : { request, body: null, routerId: null }
}

function restOfPath(pathname: string, inferenceProviderId: string) {
  const prefix = `${gatewayPathPrefix}/${inferenceProviderId}`
  return pathname.startsWith(`${prefix}/`) ? pathname.slice(prefix.length + 1) : ""
}

export function registerGatewayRoutes(api: Hono<GatewayEnv>, input: GatewayRouteDependencies) {
  const resolveTranslator = createGatewayTranslatorRegistry(installed.get("gateway.translator", input.translatorBindings))
  const resolvePrice = createGatewayPrices(installed.get("gateway.price", input.priceBindings))
  const resolveCodec = createChatCodecs(installed.get("gateway.chatCodec", input.chatCodecs))
  const resolveTranscription = createTranscriptions(installed.get("gateway.transcription", input.transcriptions))
  const learnedOutputLimits = createLearnedOutputLimits()
  const dependencies: GatewayDependencies = {
    modelProgramGrants: input.modelProgramGrants ?? env.modelProgramGrants,
    modelProgramPublicKey: input.modelProgramPublicKey ?? env.modelProgramPublicKey,
    bedrockGuardrailsEnabled: input.bedrockGuardrailsEnabled ?? bedrockGuardrailsEnabled,
    vertexAiScopeEnabled: input.vertexAiScopeEnabled ?? vertexAiScopeEnabled,
    checkUsage: input.checkUsage ?? checkGatewayUsage,
    fetch: input.fetch,
    insertRequestLog: input.insertRequestLog,
    updateRequestLog: input.updateRequestLog,
    reporter: input.reporter,
    loadGatewayProvider: input.loadGatewayProvider ?? loadGatewayProviderFromDb,
    loadGatewayAccess: input.loadGatewayAccess ?? loadGatewayAccessFromDb,
    loadMemberGatewayAccess: input.loadMemberGatewayAccess ?? loadMemberGatewayAccessFromDb,
    resolveGatewayModelProvider: input.resolveGatewayModelProvider ?? resolveGatewayModelProviderFromDb,
    loadProviderCredential: input.loadProviderCredential ?? loadProviderCredentialFromDb,
    refreshMemberToken: input.refreshMemberToken ?? refreshMemberTokenWithDb(),
    mintGcpAccessToken: input.mintGcpAccessToken ?? createGcpServiceAccountTokenMinter(),
    mintAwsRoleCredentials: input.mintAwsRoleCredentials ?? createAwsSsoRoleCredentialMinter(),
    catalog: input.catalog ?? loadProviderCatalogFromFile(),
    now: input.now ?? (() => new Date()),
    loadAutoRouterConfig: input.loadAutoRouterConfig ?? loadAutoRouterConfigFromDb,
    loadMemberAutoRouters: input.loadMemberAutoRouters ?? loadMemberAutoRoutersFromDb,
    askJev: input.askJev ?? createJevClient({
      apiKey: env.autoRouter.typesafeApiKey ?? null,
      baseUrl: env.autoRouter.typesafeBaseUrl,
      model: env.autoRouter.jevModel,
      timeoutMs: env.autoRouter.jevTimeoutMs,
      fetch: input.fetch,
    }),
    autoRouterReasoning: input.autoRouterReasoning ?? createDbReasoningStore(),
    autoRouterRoutingConfigured: input.autoRouterRoutingConfigured ?? Boolean(env.autoRouter.typesafeApiKey),
    responseStartMs: input.responseStartMs,
    responseHeartbeatMs: input.responseHeartbeatMs,
    relayKeepaliveMs: input.relayKeepaliveMs,
  }
  const admission = createGatewayAdmission(installed.get("gateway.admission", input.admissionPolicies))
  const modelAccess = createGatewayModelAccess(installed.get("gateway.modelAccess", input.modelAccessPolicies))
  const selectors = createSmartSelectors(installed.get("gateway.smartSelector", input.smartSelectors))
  const selectorFor = (identity: GatewayContext) => input.autoRouterRoutingConfigured === false ? undefined : selectors(identity.organizationId)

  async function visibleModels(c: Context<GatewayEnv>, identity: GatewayContext) {
    const rows = await dependencies.loadMemberGatewayAccess(identity)
    return modelAccess ? modelAccess.visible(identity, rows, c.req.raw.signal) : rows
  }

  async function handleGatewayRequest(c: Context<GatewayEnv>, target?: ModelRouteTarget) {
    const identity = c.get("inference")
    if (identity.kind !== "gateway") return gatewayError(401, "invalid_api_key", "An OpenWork Gateway key is required.")
    const inferenceProviderId = target?.inferenceProviderId ?? c.req.param("inferenceProviderId")
    if (!inferenceProviderId) {
      return gatewayError(404, "provider_not_found", "Missing inference provider id.")
    }
    const requestUrl = new URL(c.req.url)
    const openworkRequestId = c.get("openworkRequestId")
    const startedAt = dependencies.now()
    const method = c.req.method
    const request = target?.request ?? c.req.raw
    const incomingHeaders = sanitizeIncomingHeaders(request.headers)

    let provider = await dependencies.loadGatewayProvider({ inferenceProviderId, organizationId: identity.organizationId })
    if (!provider) {
      return gatewayError(404, "provider_not_found", `Unknown inference provider: ${inferenceProviderId}.`)
    }
    const entraMode = usesLiteLlmTokenSignIn(provider)
    if (entraMode) {
      const current = await dependencies.loadGatewayProvider({ inferenceProviderId, organizationId: identity.organizationId, consistency: "primary" })
      if (!current || !usesLiteLlmTokenSignIn(current) || !liteLlmTokenSignInConfigured(current) || liteLlmKeySource(current) !== liteLlmKeySource(provider)) {
        return gatewayError(503, "provider_configuration_changed", "The inference provider changed. Retry the same selection.")
      }
      provider = current
    }

    const catalog = dependencies.catalog.getCatalogProvider(provider.provider_id)
    const route = target?.rest ?? restOfPath(requestUrl.pathname, inferenceProviderId)
    const audio = !target && route === transcriptionRoute
    const rest = audio ? transcriptionPath : route
    const scope = { ...identity, gatewayProviderId: provider.id }
    const consistency = entraMode || target?.checkSmartRoute ? "primary" : undefined
    const accessRows = await dependencies.loadGatewayAccess(scope, consistency)
    if (method === "GET" && /^(?:v1(?:beta|alpha)?\/)?models\/?$/.test(rest)) {
      if (!accessRows.length) return gatewayError(403, "provider_access_denied", "No current Gateway access grants.")
      const grantId = c.req.header(GATEWAY_GRANT_HEADER)
      if (grantId !== undefined && (!isDenTypeId("inferenceProviderAccess", grantId) || !accessRows.some((row) => row.grant.id === grantId))) {
        return gatewayError(403, "invalid_gateway_selection", "The selected grant is not currently authorized.")
      }
      c.header("cache-control", "no-store")
      const rows = grantId === undefined ? accessRows : accessRows.filter(row => row.grant.id === grantId)
      const visible = modelAccess ? await modelAccess.visible(identity, rows, request.signal) : rows
      return c.json({ object: "list", data: accessibleGatewayModels(visible, provider.provider_id) })
    }
    const resolved = resolveUpstream(provider, catalog, rest, target?.search ?? requestUrl.search)
    const attribution = requestOutcome(c.req.raw)
    if (!("error" in resolved)) {
      attribution.routeFamily = resolved.family
      attribution.protocol = resolved.protocol
    }
    let selection: GatewayGrantSelection | null = null
    const headerModel = c.req.header(GATEWAY_REQUEST_MODEL_HEADER)
    const modelHint = parseGatewayModelAlias(headerModel) ? headerModel ?? null : null
    let gatewayUsage: import("@openwork-ee/den-db/gateway-usage-limits").GatewayUsageSnapshot | undefined
    let requestPricing: PricingCatalog | undefined
    let codec: GatewayChatCodec | undefined
    let transcription: GatewayTranscription | undefined
    let spendTracking = true
    let providerEnforcesBudget = false
    const recorder = createRequestLogRecorder({ insertRequestLog: dependencies.insertRequestLog, updateRequestLog: dependencies.updateRequestLog, reporter: dependencies.reporter, now: dependencies.now, request: c.req.raw })
    const startRecorder = (state: {
      protocol: GatewayRequestProtocol
      url: URL | null
      requestedModel: string | null
      stream: boolean
      credentialId?: GatewayCredential["id"] | null
      requestBytes?: number | null
    }) => {
      const requestedModel = state.requestedModel ?? modelHint
      const requestedSelection = requestedModel === null ? null : selectGatewayGrant(accessRows, requestedModel, c.req.header(GATEWAY_GRANT_HEADER) ?? null)
      const loggedSelection = selection ?? (requestedSelection?.kind === "selected" ? requestedSelection.selection : null)
      recorder.start({
        identity,
        openworkRequestId,
        route: "org_provider",
        protocol: state.protocol,
        upstreamProviderId: provider.provider_id,
        upstreamHost: state.url?.hostname ?? "",
        upstreamPath: state.url?.pathname ?? `/${rest}`,
        method,
        requestedModel,
        ...(requestedModel !== null ? { requestedModelSource: state.requestedModel !== null ? "request" : "header" } : {}),
        upstreamModel: loggedSelection?.upstreamModel ?? null,
        stream: state.stream,
        gatewayProviderId: provider.id,
        gatewayProviderCredentialId: state.credentialId ?? null,
        modelGroupId: loggedSelection?.row.group.id ?? null,
        credentialSetId: loggedSelection?.row.credentialSet.id ?? null,
        accessGrantId: loggedSelection?.row.grant.id ?? null,
        requestBytes: state.requestBytes,
        gatewayUsage,
        headlessSession: parseHeadlessSessionHeader(c.req.header(HEADLESS_SESSION_HEADER)),
        signal: request.signal,
        startedAt,
        pricing: requestPricing,
        chatCodecRevision: codec?.revision,
        transcription,
        spendTracking,
      })
    }
    const reject = (response: Response, errorCode: string, reason: string) => {
      console.error(`[gateway] ${reason}`, {
        openworkRequestId,
        organizationId: identity.organizationId,
        orgMembershipId: identity.orgMembershipId,
        inferenceProviderId: provider.id,
        upstreamProviderId: provider.provider_id,
        status: response.status,
      })
      dependencies.reporter.handledError({
        reason: errorCode,
        organizationId: identity.organizationId,
        orgMembershipId: identity.orgMembershipId,
        gatewayKeyId: identity.gatewayKeyId,
        openworkRequestId,
        route: c.req.path,
        method,
        headers: incomingHeaders,
        status: response.status,
      })
      void recorder.finish({ status: response.status, outcome: "rejected", errorCode })
      response.headers.set("x-openwork-request-id", openworkRequestId)
      return response
    }

    if ("error" in resolved) {
      startRecorder({ protocol: "passthrough", url: null, requestedModel: null, stream: false })
      return reject(gatewayError(502, "provider_misconfigured", resolved.error), "provider_misconfigured", "Misconfigured inference provider")
    }

    if (!accessRows.length) {
      startRecorder({ protocol: resolved.protocol, url: resolved.url, requestedModel: null, stream: false })
      return reject(
        gatewayError(403, "provider_access_denied", "You do not have access to this inference provider.", { provider_id: provider.id }),
        "provider_access_denied",
        "Inference provider access denied",
      )
    }

    if (target?.family && target.family !== resolved.family) {
      startRecorder({ protocol: resolved.protocol, url: resolved.url, requestedModel: target.model, stream: false })
      return reject(gatewayError(503, "provider_configuration_changed", "The inference provider changed. Retry the same selection."), "provider_configuration_changed", "Gateway provider family changed before dispatch")
    }
    if (target && (resolved.protocol === "passthrough" || resolved.protocol !== target.protocol)) {
      startRecorder({ protocol: resolved.protocol, url: resolved.url, requestedModel: target.model, stream: false })
      return reject(
        gatewayError(400, "unsupported_model_endpoint", `This model's provider does not accept ${method} ${c.req.path}. Call it through ${gatewayPathPrefix}/${provider.id}/ with its native API.`, { provider_id: provider.id }),
        "unsupported_model_endpoint",
        "Model does not support the provider-less endpoint",
      )
    }

    const cancelBeforeDispatch = () => {
      const failure = describeUpstreamFetchFailure(request.signal.reason, { clientAborted: true, timedOut: false, target: "the model provider" })
      attribution.outcome = failure.outcome
      attribution.errorCode = failure.code
      void recorder.finish({ status: failure.status, outcome: failure.outcome, errorCode: failure.code })
      const response = gatewayError(failure.status, failure.code, failure.message, { provider_id: provider.id })
      response.headers.set("x-openwork-request-id", openworkRequestId)
      return response
    }
    const prepared = await prepareRequest(request, resolved, provider.provider_id, rest, audio ? 2 * 1024 ** 2 : undefined)
    if ("cancelled" in prepared) return cancelBeforeDispatch()
    if ("error" in prepared) {
      startRecorder({ protocol: resolved.protocol, url: resolved.url, requestedModel: prepared.requestedModel, stream: prepared.stream })
      return reject(prepared.error, prepared.errorCode, "Unsupported or invalid gateway request")
    }
    if (target?.family && prepared.requestedModel !== target.model) {
      startRecorder({ protocol: resolved.protocol, url: resolved.url, requestedModel: target.model, stream: prepared.stream })
      return reject(gatewayError(400, "conflicting_model_selection", "The request must use the selected Gateway model."), "conflicting_model_selection", "Gateway model selection changed during translation")
    }
    if (process.env.OPENWORK_RESTRICTED_ORGANIZATION_ID) {
      const { permitsRestrictedUpstream } = await import("@openwork/types/den/managed-models-policy")
      if (!permitsRestrictedUpstream(prepared.url, process.env.OPENWORK_RESTRICTED_PROVIDER_ORIGIN)) {
        return gatewayError(403, "restricted_upstream", "This provider is not approved for restricted processing.")
      }
    }
    const selected = selectGatewayGrant(accessRows, prepared.requestedModel, c.req.header(GATEWAY_GRANT_HEADER) ?? null)
    if (selected.kind !== "selected") {
      startRecorder({ protocol: resolved.protocol, url: resolved.url, requestedModel: prepared.requestedModel, stream: prepared.stream })
      if (selected.kind === "conflict") return reject(Response.json(selected.conflict, { status: 409 }), "gateway_selection_required", "Gateway selection required")
      return reject(gatewayError(403, selected.code, "No current grant authorizes this model and selection."), selected.code, "Gateway model access denied")
    }
    selection = selected.selection
    if (selection.upstreamModel) {
      const model = { organizationId: identity.organizationId, inferenceProviderId: provider.id, modelId: selection.upstreamModel }
      transcription = resolveTranscription(model)
      codec = resolveCodec(model)
    }
    if (audio || transcription) {
      if (!audio || !transcription || codec || !isGatewayCustomProviderId(provider.provider_id)
        || resolved.family !== "openai_compatible" || resolved.protocol !== "passthrough" || prepared.stream
        || prepared.requestedModel !== transcription.modelId || prepared.pathModel || requestUrl.search
        || !isIdentityContentEncoding(request.headers.get("content-encoding"))) {
        startRecorder({ protocol: resolved.protocol, url: prepared.url, requestedModel: prepared.requestedModel, stream: prepared.stream })
        return reject(gatewayError(403, "transcription_unavailable", "Select a dedicated transcription model."), "transcription_unavailable", "Unavailable transcription selection")
      }
    }
    if (selection.row.credentialSet.credential_mode === "org") {
      const denied = await input.fundedModelGuard?.(identity, { kind: "sandbox", credentialSetId: selection.row.credentialSet.id })
      if (denied) return denied
    }
    if (isTrueFoundryProviderId(provider.provider_id)) {
      spendTracking = trueFoundryTracksUsageCosts(provider.settings)
      providerEnforcesBudget = trueFoundryBudgetAuthority(provider.settings) === "provider"
      if (selection.upstreamModel) {
        requestPricing = trueFoundryRequestPricing(provider.settings, selection.upstreamModel, selection.row.model?.model_config, dependencies.now().getTime())
      }
    } else if (isLiteLlmProviderId(provider.provider_id) || isGatewayCustomProviderId(provider.provider_id)) {
      spendTracking = !isLiteLlmProviderId(provider.provider_id) || liteLlmSpendTrackingEnabled(selection.row.credentialSet.credential_mode)
      if (selection.upstreamModel) {
        requestPricing = resolvePrice({
          organizationId: identity.organizationId, inferenceProviderId: provider.id,
          providerId: provider.provider_id, modelId: selection.upstreamModel,
        }, selection.row.model?.model_config)
      }
    }
    const profile = selection.row.group.profile
    if (profile != null) {
      const denyProfile = (code: string, message: string) => {
        startRecorder({ protocol: resolved.protocol, url: resolved.url, requestedModel: prepared.requestedModel, stream: prepared.stream })
        return reject(gatewayError(403, code, message), code, message)
      }
      const parsed = gatewayModelProfileSchema.safeParse(profile)
      if (!parsed.success || !prepared.json || resolved.family !== "openai" || resolved.protocol !== "openai_responses"
        || parsed.data.model !== selection.upstreamModel || gatewayModelProfileError(provider.provider_id, parsed.data, selection.row.model?.model_config)) {
        return denyProfile("unsupported_model_profile", "This model profile requires a supported OpenAI Responses request.")
      }
      const options = parsed.data.options
      const program = options.access_programs?.cyber
      if (program && !authorizeModelProgram({
        program, organizationId: identity.organizationId, orgMembershipId: identity.orgMembershipId, selection,
        url: prepared.url, body: prepared.body, proof: request.headers.get(MODEL_PROGRAM_PROOF),
        publicKey: dependencies.modelProgramPublicKey, grants: dependencies.modelProgramGrants, now: dependencies.now().getTime(),
      })) {
        return denyProfile("model_program_not_authorized", "This access program requires an authorized project, member and verified workspace scope.")
      }
      const body = prepared.json
      const reasoning = isJsonObject(body.reasoning) ? body.reasoning : {}
      Object.assign(body, options)
      if (options.reasoning) body.reasoning = { ...reasoning, ...options.reasoning }
      prepared.body = JSON.stringify(body)
    }
    rewriteSelectedModel(prepared, resolved, selection.upstreamModel)
    const outputLimitKey = selection.row.model ? `${selection.row.model.id}\u001f${selection.upstreamModel ?? ""}` : null
    const outputLimit = knownOutputLimit(modelOutputLimit(selection.row.model?.model_config), outputLimitKey ? learnedOutputLimits.get(outputLimitKey, dependencies.now().getTime()) : null)
    if (prepared.json && fitOutputCap(prepared.json, resolved.protocol, outputLimit)) prepared.body = JSON.stringify(prepared.json)
    if (resolved.family === "bedrock_mantle" && resolved.regionDerived) {
      const apiPath = (selection.upstreamModel === null ? undefined : catalog?.modelApiPaths?.get(selection.upstreamModel)) ?? BEDROCK_MANTLE_DEFAULT_API_PATH
      prepared.url.pathname = prepared.url.pathname.replace(/^\/v1(?=\/)/, apiPath)
    }

    let vertexAiScope = false
    if (resolved.family === "google_vertex" || resolved.family === "google_vertex_anthropic") {
      try { vertexAiScope = vertexScopeSetting(provider.settings) ?? await dependencies.vertexAiScopeEnabled(identity.organizationId) } catch {
        startRecorder({ protocol: resolved.protocol, url: resolved.url, requestedModel: prepared.requestedModel, stream: prepared.stream })
        return reject(gatewayError(503, "vertex_scope_unavailable", "Your organization's Google access scope could not be verified. Retry shortly or contact your administrator."), "vertex_scope_unavailable", "Vertex scope unavailable")
      }
    }
    if (vertexAiScope && prepared.url.pathname.endsWith(":countTokens")) {
      startRecorder({ protocol: resolved.protocol, url: resolved.url, requestedModel: prepared.requestedModel, stream: prepared.stream })
      return reject(
        gatewayError(400, "vertex_scope_unsupported", "This provider is limited to the Vertex AI scope, which Google does not accept for token counting. Ask your administrator to switch the provider to the Google Cloud scope.", { provider_id: provider.id }),
        "vertex_scope_unsupported",
        "Token counting needs the Google Cloud scope",
      )
    }

    const checkModel = modelAccess && (async (signal: AbortSignal, initial: boolean) => {
      const permitted = await modelAccess.permits(identity, provider.id, selection.upstreamModel, signal)
      if (signal.aborted) return cancelBeforeDispatch()
      if (permitted) return null
      if (initial) startRecorder({ protocol: resolved.protocol, url: prepared.url, requestedModel: prepared.requestedModel, stream: prepared.stream })
      const code = "openwork_gateway_model_denied"
      const response = gatewayError(403, code, "Your organization's Gateway policy blocked this model.", { source: "openwork_gateway" })
      response.headers.set("x-openwork-error-code", code)
      return reject(response, code, "Model access denied")
    })
    if (checkModel) {
      const refusal = await checkModel(request.signal, true)
      if (refusal) return refusal
    }
    const checkAdmission = admission && (async (signal: AbortSignal, retry: boolean) => {
      const refusal = await admission({
        organizationId: identity.organizationId,
        orgMembershipId: identity.orgMembershipId,
        gatewayProviderId: provider.id,
        providerId: provider.provider_id,
        modelId: selection.upstreamModel,
        accessGrantId: selection.row.grant.id,
        protocol: resolved.protocol,
        ...(transcription ? { operation: "transcription" } : {}),
        stream: prepared.stream,
        retry,
      }, signal)
      if (retry) signal.throwIfAborted()
      else if (signal.aborted) return cancelBeforeDispatch()
      if (!refusal) return null
      if (!retry) startRecorder({ protocol: resolved.protocol, url: prepared.url, requestedModel: prepared.requestedModel, stream: prepared.stream })
      const response = gatewayError(403, refusal.code, refusal.message, { source: "openwork_gateway" })
      response.headers.set("x-openwork-error-code", refusal.code)
      return reject(response, refusal.code, refusal.message)
    })
    if (checkAdmission) {
      const refusal = await checkAdmission(request.signal, false)
      if (refusal) return refusal
    }

    const clip = transcription && await transcriptionForm(transcription, prepared.json, prepared.url)
    if (transcription && !clip) {
      startRecorder({ protocol: resolved.protocol, url: prepared.url, requestedModel: prepared.requestedModel, stream: false })
      return reject(gatewayError(400, "invalid_audio", "Send one mono 16 kHz PCM16 WAV clip up to 30 seconds."), "invalid_audio", "Invalid audio request")
    }
    if (request.signal.aborted) return cancelBeforeDispatch()
    if (codec && (!isGatewayCustomProviderId(provider.provider_id) || resolved.protocol !== "openai_chat" || prepared.stream
      || stripApiVersionPrefix(rest) !== "chat/completions" || prepared.url.search || !requestPricing?.getModelPrice(provider.provider_id, codec.modelId))) {
      startRecorder({ protocol: resolved.protocol, url: prepared.url, requestedModel: prepared.requestedModel, stream: prepared.stream })
      return reject(gatewayError(400, "chat_codec_unsupported", "This adapter requires a priced custom model and a non-streaming chat request."), "chat_codec_unsupported", "Unsupported chat adapter selection")
    }
    const checkSmart = target?.checkSmartRoute && (async (initial: boolean) => {
      if (await target.checkSmartRoute?.(selection.upstreamModel)) return null
      if (initial) startRecorder({ protocol: resolved.protocol, url: prepared.url, requestedModel: prepared.requestedModel, stream: prepared.stream })
      return reject(gatewayError(403, "smart_route_revoked", "This Smart route is no longer available."), "smart_route_revoked", "Smart route revoked")
    })
    if (checkSmart) {
      const refusal = await checkSmart(true)
      if (refusal) return refusal
    }
    const credential = await resolveUpstreamCredential({
      provider,
      vertexAiScope,
      scope,
      selection,
      envNames: catalog?.env ?? [],
      loadProviderCredential: dependencies.loadProviderCredential,
      refreshMemberToken: dependencies.refreshMemberToken,
      mintGcpAccessToken: dependencies.mintGcpAccessToken,
      mintAwsRoleCredentials: dependencies.mintAwsRoleCredentials,
      clock: dependencies.now,
    })
    if (credential.kind !== "secret" && credential.kind !== "aws_keys") {
      startRecorder({
        protocol: resolved.protocol,
        url: resolved.url,
        requestedModel: prepared.requestedModel,
        stream: prepared.stream,
        credentialId: "credentialId" in credential ? credential.credentialId : null,
      })
      switch (credential.kind) {
        case "retry": {
          const response = gatewayError(503, "provider_credential_retry", "The provider credential is temporarily unavailable. Retry shortly.", { provider_id: provider.id })
          response.headers.set("retry-after", "5")
          return reject(response, credential.reason, "Provider credential retry required")
        }
        case "auth_required": {
          const response = gatewayError(
            401,
            "openwork_auth_required",
            credential.googleReason === "invalid_rapt" ? "Google requires you to sign in again. Reconnect your Vertex account in My Library."
              : credential.googleReason === "invalid_grant" ? "Google no longer accepts this sign-in. Reconnect your Vertex account in My Library."
              : `Connect your ${provider.provider_id} account in OpenWork to use this provider (${credential.reason === "missing" ? "no credential" : `credential ${credential.reason}`}).`,
            { provider_id: provider.id, credential_set_id: selection.row.credentialSet.id },
          )
          response.headers.set("x-openwork-auth-required", "1")
          return reject(response, "member_auth_required", `Member credential required (${credential.googleReason ?? credential.reason})`)
        }
        case "configuration_required": {
          const client = resolved.family === "microsoft_foundry" || liteLlmEntraScope(provider) !== null ? "Microsoft Entra ID app registration (check that its client secret has not expired)"
            : liteLlmOidcSettings(provider) !== null ? "company sign-in app (check its client ID and secret in AI Gateway)" : "Google OAuth client"
          return reject(
            gatewayError(502, "provider_misconfigured", `The ${client} requires administrator repair. Contact your organization administrator.`, { provider_id: provider.id }),
            "provider_misconfigured",
            "Member sign-in client configuration requires repair",
          )
        }
        case "access_denied":
          return reject(
            gatewayError(403, "provider_permission_denied", credential.message, { provider_id: provider.id }),
            "provider_permission_denied",
            "Member identity denied upstream access",
          )
        case "org_credential_missing":
          return reject(
            gatewayError(502, "provider_credential_missing", "No active credential is configured for this inference provider.", { provider_id: provider.id }),
            "provider_credential_missing",
            "Missing org credential",
          )
        case "org_credential_expired":
          return reject(
            gatewayError(502, "provider_credential_expired", "The organization credential for this inference provider has expired.", { provider_id: provider.id }),
            "provider_credential_expired",
            "Expired org credential",
          )
        case "invalid_secret":
          return reject(
            gatewayError(502, "provider_credential_invalid", `The credential for this inference provider is malformed: ${credential.message}`, { provider_id: provider.id }),
            "provider_credential_invalid",
            "Invalid org credential",
          )
        case "token_mint_failed":
          return reject(
            gatewayError(502, "provider_token_mint_failed", `Could not mint an upstream token for this inference provider: ${credential.message}`, { provider_id: provider.id }),
            "provider_token_mint_failed",
            "Upstream token minting failed",
          )
      }
    }

    const auth = materializeAuth(credential, provider, resolved.family, dependencies.now())
    if ("error" in auth) {
      startRecorder({ protocol: resolved.protocol, url: resolved.url, requestedModel: prepared.requestedModel, stream: prepared.stream, credentialId: credential.credentialId })
      return reject(gatewayError(502, "provider_misconfigured", auth.error, { provider_id: provider.id }), "provider_misconfigured", "Misconfigured inference provider")
    }

    if (auth.kind === "signer") prepared.url.host = auth.host
    const readEnforcement = input.loadTrueFoundryEnforcement ?? (env.readReplica ? loadTrueFoundryEnforcementFromPrimary : undefined)
    if (readEnforcement && isTrueFoundryProviderId(provider.provider_id) && (!spendTracking || providerEnforcesBudget)) {
      const current = await readEnforcement({ inferenceProviderId: provider.id, organizationId: provider.organization_id }).catch(() => null)
      if (!current || current.status !== "active") {
        startRecorder({ protocol: resolved.protocol, url: prepared.url, requestedModel: prepared.requestedModel, stream: prepared.stream, credentialId: credential.credentialId })
        return reject(gatewayError(503, "provider_configuration_changed", "The current provider configuration is unavailable. Retry the same selection."), "provider_configuration_changed", "Could not verify provider enforcement")
      }
      spendTracking = current.trackUsageCosts
      providerEnforcesBudget = current.budgetAuthority === "provider"
    }
    const usageRejection = !spendTracking || providerEnforcesBudget ? null : await dependencies.checkUsage({
      organizationId: identity.organizationId,
      memberId: identity.orgMembershipId,
      requestId: openworkRequestId,
      startedAt,
      onAdmission: (snapshot) => { gatewayUsage = snapshot },
      protocol: resolved.protocol,
      providerId: provider.provider_id,
      modelId: selection.upstreamModel,
      upstreamOrigin: prepared.url.origin,
      upstreamPath: prepared.url.pathname,
      deferred: prepared.json?.background === true || prepared.json?.async === true || prepared.json?.deferred === true,
      transcription,
      priced: transcription ? true : requestPricing && selection.upstreamModel
        ? requestPricing.getModelPrice(provider.provider_id, selection.upstreamModel) != null
        : undefined,
      tokenCount: isFreeTokenCount(resolved.family, prepared.url.pathname),
      inferenceProviderId: provider.id,
    })
    startRecorder({
      protocol: resolved.protocol,
      url: prepared.url,
      requestedModel: prepared.requestedModel,
      stream: prepared.stream,
      credentialId: credential.credentialId,
      requestBytes: clip ? clip.body.byteLength : prepared.body === null ? null : Buffer.byteLength(prepared.body),
    })

    let guardrailsEnabled = false
    if (hasBedrockGuardrail(provider.settings)) {
      try { guardrailsEnabled = await dependencies.bedrockGuardrailsEnabled(identity.organizationId) } catch {
        return reject(gatewayError(503, "bedrock_guardrail_policy_unavailable", "Your organization's guardrail policy could not be verified. Retry shortly or contact your administrator."), "bedrock_guardrail_policy_unavailable", "Bedrock guardrail policy unavailable")
      }
    }
    let guardrailApplied = false
    const authenticate = () => {
      const headers = clip ? new Headers({
        "content-type": clip.contentType, "accept": "application/json", "x-openwork-request-id": openworkRequestId,
      }) : buildUpstreamHeaders(request, resolved.family, catalog?.requestHeaders ?? [], openworkRequestId)
      if (applyFederatedAttribution(credential.credentialKind, identity.orgMembershipId, resolved.family, prepared.url, headers,
        prepared.json, resolved.regionDerived && credential.kind === "aws_keys" ? credential.attributionEmail : undefined)) {
        prepared.body = JSON.stringify(prepared.json)
      }
      const guarded = applyBedrockGuardrail({ enabled: guardrailsEnabled, settings: provider.settings, family: resolved.family, url: prepared.url, headers, body: prepared.body })
      if ("error" in guarded) return guarded
      prepared.body = guarded.body
      guardrailApplied = guarded.applied
      if (auth.kind === "header") headers.set(auth.header.name, auth.header.value)
      else auth.sign({ method, url: prepared.url, headers, body: prepared.body })
      return { headers }
    }
    const authenticated = authenticate()
    if ("error" in authenticated) return reject(Response.json({ message: authenticated.error, error: { code: "bedrock_guardrail_unsupported", type: "invalid_request_error", message: authenticated.error } }, { status: 400 }), "bedrock_guardrail_unsupported", "Bedrock guardrail could not be applied")
    const { headers } = authenticated

    const startResult = await recorder.startResult()
    if (startResult === "failed") {
      return reject(gatewayError(503, "request_log_unavailable", REQUEST_LOG_UNAVAILABLE_MESSAGE), "request_log_unavailable", "Request log unavailable")
    }
    if (startResult === "cancelled") return cancelBeforeDispatch()

    if (usageRejection) return reject(usageRejection, usageRejection.headers.get("x-openwork-error-code") ?? "openwork_gateway_accounting_unavailable", "Gateway usage admission rejected")
    if (request.signal.aborted) return cancelBeforeDispatch()

    const boundModel = !!(requestPricing?.operatorRevision || codec || transcription)
    const recheckAccess = async (signal: AbortSignal) => {
      if (checkModel) {
        const refusal = await checkModel(signal, false)
        if (refusal) return refusal
      }
      if (checkSmart) {
        const refusal = await checkSmart(false)
        if (refusal) return refusal
      }
      if (entraMode || modelAccess || boundModel || checkSmart) {
        const currentProvider = await dependencies.loadGatewayProvider({ inferenceProviderId, organizationId: identity.organizationId, consistency: "primary" })
        if (!currentProvider || !isDeepStrictEqual(provider, currentProvider)) {
          return reject(gatewayError(503, "provider_configuration_changed", "The inference provider changed before dispatch. Retry the same selection."), "credential_changed", "Gateway provider changed")
        }
      }
      const fresh = profile || modelAccess || boundModel ? "primary" : consistency
      const currentSelection = selectGatewayGrant(await dependencies.loadGatewayAccess(scope, fresh), prepared.requestedModel, selection.row.grant.id)
      if (currentSelection.kind !== "selected" || !sameGatewaySelection(selection, currentSelection.selection)
        || (boundModel && !isDeepStrictEqual(selection.row.model?.model_config, currentSelection.selection.row.model?.model_config))) {
        return reject(gatewayError(403, "gateway_selection_revoked", "The selected Gateway access is no longer available."), "gateway_selection_revoked", "Gateway selection revoked")
      }
      if (!await credential.isCurrent()) {
        return reject(gatewayError(503, "provider_credential_retry", "The selected credential changed before dispatch. Retry the same selection."), "credential_changed", "Gateway credential changed")
      }
      return null
    }
    const accessError = await recheckAccess(request.signal)
    if (accessError) return accessError
    if (clip) prepared.body = clip.body
    if (codec) {
      if (request.signal.aborted) return cancelBeforeDispatch()
      const body = encodeChat(codec, prepared.json)
      if (!body) return reject(gatewayError(400, "chat_codec_input", "This adapter cannot encode the requested chat."), "chat_codec_input", "Chat adapter input rejected")
      prepared.body = body
      headers.set("content-type", "application/json")
      headers.set("accept", "application/json")
    }

    const lifetime = upstreamLifetime(request.signal, env.upstreamTimeoutMs)
    let committedEarly = false
    const relayKeepaliveMs = dependencies.relayKeepaliveMs ?? dependencies.responseHeartbeatMs ?? env.relayKeepaliveMs
    const dispatch = async (): Promise<Response> => {
      let upstream: Response
      try {
        validateInferenceUrl(prepared.url)
        lifetime.signal.throwIfAborted()
        upstream = await dependencies.fetch(prepared.url, { method, headers, body: prepared.body, signal: lifetime.signal, redirect: "error" })
        const requestedCap = prepared.json ? requestedOutputCap(prepared.json, resolved.protocol) : null
        if (!codec && !clip && prepared.json && requestedCap !== null && (upstream.status === 400 || upstream.status === 422)
          && !responseTransformationError(upstream.headers)) {
          let refusal: Uint8Array<ArrayBuffer>
          try {
            refusal = await readBoundedBody({ body: upstream.body, signal: lifetime.signal }, 1_048_576)
          } catch {
            attribution.upstreamStatus = upstream.status
            return rejectUnreadableResponse(upstream, openworkRequestId, recorder, lifetime)
          }
          const rejection = rejectedOutputCap(upstream.status, new TextDecoder().decode(refusal), requestedCap)
          if (rejection && relaxOutputCap(prepared.json, resolved.protocol, rejection.limit)) {
            if (checkAdmission || checkModel || checkSmart || requestPricing?.operatorRevision) {
              const denied = await checkAdmission?.(lifetime.signal, true) ?? await recheckAccess(lifetime.signal)
              if (denied) {
                lifetime.dispose()
                return denied
              }
            }
            if (rejection.limit !== null && outputLimitKey) learnedOutputLimits.learn(outputLimitKey, rejection.limit, dependencies.now().getTime())
            gatewayLog.info("provider refused the output cap, retrying", {
              request_id: openworkRequestId,
              organization_id: identity.organizationId,
              inference_provider_id: provider.id,
              requested_output_cap: requestedCap,
              provider_output_limit: rejection.limit,
            })
            prepared.body = JSON.stringify(prepared.json)
            const retry = authenticate()
            if ("error" in retry) throw new Error(retry.error)
            lifetime.signal.throwIfAborted()
            upstream = await dependencies.fetch(prepared.url, { method, headers: retry.headers, body: prepared.body, signal: lifetime.signal, redirect: "error" })
          } else {
            upstream = new Response(refusal, { status: upstream.status, statusText: upstream.statusText, headers: rewrittenResponseHeaders(upstream.headers) })
          }
        }
      } catch (error) {
        const failure = describeUpstreamFetchFailure(error, {
          clientAborted: request.signal.aborted || (lifetime.signal.aborted && !lifetime.timedOut),
          timedOut: lifetime.timedOut,
          target: `the model provider at ${prepared.url.hostname}`,
        })
        lifetime.dispose()
        gatewayLog[failure.outcome === "client_aborted" ? "debug" : "warn"]("provider upstream not reached", {
          request_id: openworkRequestId,
          organization_id: identity.organizationId,
          inference_provider_id: provider.id,
          upstream_url: `${prepared.url.origin}${prepared.url.pathname}`,
          error_code: failure.code,
          network_error: failure.cause,
        })
        void recorder.finish({ status: failure.status, outcome: failure.outcome, errorCode: failure.code })
        const response = gatewayError(failure.status, failure.code, failure.message, { provider_id: provider.id })
        response.headers.set("x-openwork-request-id", openworkRequestId)
        return response
      }

      if (!upstream.ok) {
        console.error("[gateway] Upstream provider request failed", {
          openworkRequestId,
          organizationId: identity.organizationId,
          inferenceProviderId: provider.id,
          upstreamProviderId: provider.provider_id,
          upstreamUrl: `${prepared.url.origin}${prepared.url.pathname}`,
          status: upstream.status,
        })
      }

      attribution.upstreamStatus = upstream.status
      if (transcription) {
        recorder.markFirstByte()
        if (upstream.status === 200) recorder.setUsage({
          usageSource: "json", upstreamModel: transcription.modelId, costUsd: transcription.priceMicroUsd / 1_000_000,
        })
        try {
          if (credential.kind !== "secret") throw new Error("Expected custom provider credentials")
          const { text, responseBytes } = await transcript(upstream, lifetime.signal, credential.secret)
          void recorder.finish({ status: 200, outcome: "ok", responseBytes, upstreamRequestId: upstreamRequestId(upstream.headers) })
          lifetime.dispose()
          return Response.json({ text }, { headers: {
            "cache-control": "no-store", "x-openwork-request-id": openworkRequestId,
            "x-openwork-cost-micro-usd": String(transcription.priceMicroUsd),
            "x-openwork-transcription-revision": transcription.revision,
          } })
        } catch {
          if (request.signal.aborted) {
            lifetime.dispose()
            void upstream.body?.cancel().catch(() => {})
            return cancelBeforeDispatch()
          }
          return rejectUnreadableResponse(upstream, openworkRequestId, recorder, lifetime)
        }
      }
      if (codec) {
        try {
          recorder.markFirstByte()
          const { result, response, responseBytes } = await decodeChat(codec, upstream, lifetime.signal, openworkRequestId)
          recorder.setUsage({
            complete: true, usageSource: "json", upstreamModel: codec.modelId, inputTokens: result.inputTokens,
            outputTokens: result.outputTokens, totalTokens: result.inputTokens + result.outputTokens, costUsd: result.costUsd,
          })
          void recorder.finish({ status: 200, outcome: "ok", responseBytes, upstreamRequestId: upstreamRequestId(upstream.headers) })
          lifetime.dispose()
          return response
        } catch {
          return rejectUnreadableResponse(upstream, openworkRequestId, recorder, lifetime)
        }
      }
      const identityEncoding = isIdentityContentEncoding(upstream.headers.get("content-encoding"))
      const transformationError = responseTransformationError(upstream.headers)
      if (committedEarly && transformationError) {
        const status = upstream.ok ? 502 : upstream.status
        await discardUpstreamResponse(upstream, status, recorder, lifetime, upstreamTransformationErrorCode(upstream))
        return new Response(null, { status })
      }
      if (guardrailApplied && upstream.ok && upstream.body && transformationError) {
        return rejectUntransformableResponse(upstream, 502, openworkRequestId, recorder, lifetime)
      }
      if ((upstream.status === 401 || upstream.status === 403) && selection.row.credentialSet.credential_mode === "org"
        && await input.sponsoredTrialEnded?.(identity.organizationId, selection.row.credentialSet.id).catch(() => false)) {
        const code = "sandbox_trial_ended"
        const response = gatewayError(403, code, "This sandbox trial has ended. Ask a platform admin to reopen it to use this model.", {
          source: "openwork_gateway", provider_id: provider.id,
        })
        response.headers.set("x-openwork-request-id", openworkRequestId)
        void recorder.finish({ status: 403, outcome: "rejected", errorCode: code, upstreamRequestId: upstreamRequestId(upstream.headers) })
        lifetime.dispose()
        await upstream.body?.cancel().catch(() => {})
        return response
      }

      if ((resolved.family === "google_vertex" || resolved.family === "google_vertex_anthropic") && (upstream.status === 401 || upstream.status === 403)) {
        const errorCode = upstream.status === 401 ? "provider_authentication_failed" : "provider_permission_denied"
        const message = upstream.status === 401
          ? selection.row.credentialSet.credential_mode === "member"
            ? "Google rejected the provider credential. Sign in again; if the problem persists, contact your organization administrator."
            : "Google rejected the provider credential. Ask your organization administrator to check provider authentication."
          : "Google Cloud denied access. Ask your administrator to check project IAM and model access."
        const response = gatewayError(upstream.status, errorCode, message, { provider_id: provider.id })
        response.headers.set("x-openwork-request-id", openworkRequestId)
        void recorder.finish({ status: upstream.status, outcome: "upstream_error", errorCode })
        lifetime.dispose()
        await upstream.body?.cancel().catch(() => {})
        return response
      }

      if (resolved.family === "microsoft_foundry" && (upstream.status === 401 || upstream.status === 403)) {
        const member = selection.row.credentialSet.credential_mode === "member"
        const errorCode = upstream.status === 401 ? "provider_authentication_failed" : "provider_permission_denied"
        const message = upstream.status === 401
          ? member
            ? "Microsoft Foundry rejected your sign-in. Sign in again; if the problem persists, contact your organization administrator."
            : "Microsoft Foundry rejected the provider key. Ask your organization administrator to check or replace it."
          : member
            ? "Microsoft Foundry denied access. Ask your administrator to give you a role on the Foundry resource that allows inference, such as Cognitive Services User."
            : "Microsoft Foundry denied access. Ask your administrator to check the Foundry resource and model deployment."
        const response = gatewayError(upstream.status, errorCode, message, { provider_id: provider.id })
        response.headers.set("x-openwork-request-id", openworkRequestId)
        void recorder.finish({ status: upstream.status, outcome: "upstream_error", errorCode, upstreamRequestId: upstreamRequestId(upstream.headers) })
        lifetime.dispose()
        await upstream.body?.cancel().catch(() => {})
        return response
      }

      if (isAwsFamily(resolved.family) && (upstream.status === 401 || upstream.status === 403)) {
        const errorType = upstream.headers.get("x-amzn-errortype")?.split(":")[0]
        const denied = errorType === "AccessDeniedException" || (!errorType && upstream.status === 403)
        const errorCode = denied ? "provider_permission_denied" : "provider_authentication_failed"
        const member = credential.credentialKind === "aws_sso"
        const message = denied
          ? member
            ? "AWS denied access to this Bedrock model. Ask your organization administrator to check the permission set's policy and Bedrock model access in this region."
            : "AWS denied access to this Bedrock model. Ask your organization administrator to check the IAM policy and Bedrock model access in this region."
          : member
            ? "AWS rejected your sign-in. Sign in to AWS again in OpenWork."
            : "AWS rejected the Bedrock provider credential. Ask your organization administrator to check or replace the access keys."
        const response = Response.json({ message, error: { message, type: "invalid_request_error", code: errorCode, provider_id: provider.id } }, { status: upstream.status })
        response.headers.set("x-openwork-request-id", openworkRequestId)
        void recorder.finish({ status: upstream.status, outcome: "upstream_error", errorCode, upstreamRequestId: upstreamRequestId(upstream.headers) })
        lifetime.dispose()
        await upstream.body?.cancel().catch(() => {})
        return response
      }

      if (isLiteLlmProviderId(provider.provider_id) && (upstream.status === 401 || upstream.status === 403)) {
        if (!identityEncoding) await upstream.body?.cancel().catch(() => {})
        const snippet = identityEncoding
          ? new TextDecoder().decode(await readBoundedBody({ body: upstream.body, signal: lifetime.signal }, 4096).catch(() => new Uint8Array()))
          : ""
        const reason = classifyLiteLlmAuthError(snippet)
        const keySource = liteLlmKeySource(provider)
        gatewayLog.warn("litellm upstream auth or permission failure", {
          request_id: openworkRequestId,
          organization_id: identity.organizationId,
          inference_provider_id: provider.id,
          status: upstream.status,
          credential_mode: selection.row.credentialSet.credential_mode,
          litellm_key_source: keySource,
          litellm_auth_reason: reason,
        })
        const result = liteLlmProviderAuthError({
          status: upstream.status,
          providerId: provider.id,
          credentialMode: selection.row.credentialSet.credential_mode,
          keySource,
          modelId: selection.row.model?.model_id ?? selection.upstreamModel ?? "",
          reason,
          requestId: openworkRequestId,
        })
        void recorder.finish({ status: upstream.status, outcome: "upstream_error", errorCode: result.errorCode, upstreamRequestId: upstreamRequestId(upstream.headers) })
        lifetime.dispose()
        return result.response
      }

      if (upstream.status === 401 || upstream.status === 403) {
        const result = genericProviderAuthError({
          status: upstream.status,
          providerId: provider.id,
          providerName: providerDisplayName(provider),
          credentialMode: selection.row.credentialSet.credential_mode,
          requestId: openworkRequestId,
        })
        void recorder.finish({ status: upstream.status, outcome: "upstream_error", errorCode: result.errorCode, upstreamRequestId: upstreamRequestId(upstream.headers) })
        lifetime.dispose()
        await upstream.body?.cancel().catch(() => {})
        return result.response
      }

      if (guardrailApplied && upstream.ok) {
        let normalized: Response
        try {
          normalized = await normalizeBedrockGuardrailResponse(upstream, prepared.url.pathname.split("/").at(-1) ?? "")
        } catch {
          return rejectUnreadableResponse(upstream, openworkRequestId, recorder, lifetime)
        }
        if (normalized !== upstream) {
          upstream = new Response(normalized.body, {
            status: normalized.status,
            statusText: normalized.statusText,
            headers: rewrittenResponseHeaders(normalized.headers),
          })
        }
      }
      const responseHeaders = relayHeaders(upstream, openworkRequestId)
      if (!upstream.ok) return relayErrorResponse(upstream, resolved.protocol, responseHeaders, recorder, lifetime, isTrueFoundryProviderId(provider.provider_id))
      return relayStreamResponse(upstream, resolved.protocol, responseHeaders, recorder, lifetime, {
        trueFoundry: isTrueFoundryProviderId(provider.provider_id), sseKeepaliveMs: relayKeepaliveMs, leadingHeartbeatEmitted: () => committedEarly,
      })
    }
    const pending = dispatch()
    const earlyProtocol = earlyStreamProtocol(resolved.protocol, prepared)
    if (!earlyProtocol) return pending
    return respondBeforeUpstream({
      pending,
      protocol: earlyProtocol,
      commitAfterMs: dependencies.responseStartMs ?? env.responseStartMs,
      heartbeatMs: dependencies.responseHeartbeatMs ?? env.responseHeartbeatMs,
      headers: { "x-openwork-request-id": openworkRequestId, ...(isTrueFoundryProviderId(provider.provider_id) ? { [GATEWAY_EARLY_BUDGET_HEADER]: "1" } : {}) },
      onCommit() {
        committedEarly = true
        attribution.committedStatus = 200
        console.info("[gateway] Committed stream before upstream headers", {
          openworkRequestId,
          organizationId: identity.organizationId,
          inferenceProviderId: provider.id,
          upstreamProviderId: provider.provider_id,
        })
      },
      onCancel: () => lifetime.abort(),
      onFailure() { attribution.outcome ??= "upstream_error" },
    })
  }

  function autoDependencies(c: Context<GatewayEnv>, identity: GatewayContext): AutoRouterDependencies {
    return {
      fundedAccess: () => input.fundedModelGuard?.(identity, { kind: "managed" }),
      loadConfig: dependencies.loadAutoRouterConfig,
      resolveSelector: selectorFor(identity),
      loadMemberGatewayAccess: () => visibleModels(c, identity),
      catalog: dependencies.catalog,
      resolveTranslator,
      askJev: dependencies.askJev,
      reasoningStore: dependencies.autoRouterReasoning,
      routingConfigured: dependencies.autoRouterRoutingConfigured,
      forward: (target) => handleGatewayRequest(c, target),
      onJevError: (error) => console.warn("[gateway] Smart Model Router could not ask Jev; using the fallback model", {
        openworkRequestId: c.get("openworkRequestId"),
        organizationId: identity.organizationId,
        error: error instanceof Error ? error.message : String(error),
      }),
    }
  }

  function smartTools(c: Context<GatewayEnv>, identity: GatewayContext): SmartToolDependencies {
    const select = selectorFor(identity)
    return {
      routingConfigured: dependencies.autoRouterRoutingConfigured || Boolean(select),
      resolveTranslator,
      loadMemberAutoRouters: select && !dependencies.autoRouterRoutingConfigured
        ? async scope => (await dependencies.loadMemberAutoRouters(scope)).filter(router => select(router.id))
        : dependencies.loadMemberAutoRouters,
      route: ({ request, body, routerId }) => handleAutoRequest({ request, body, routerId, identity, dependencies: autoDependencies(c, identity) }),
    }
  }

  function toolDependencies(c: Context<GatewayEnv>, identity: GatewayContext): CursorDependencies {
    return {
      loadMemberGatewayAccess: dependencies.loadMemberGatewayAccess,
      catalog: dependencies.catalog,
      resolveTranslator,
      reasoningStore: dependencies.autoRouterReasoning,
      forward: (target) => handleGatewayRequest(c, target),
      smart: smartTools(c, identity),
    }
  }

  async function toolModels(c: Context<GatewayEnv>, identity: GatewayContext) {
    const rows = await visibleModels(c, identity)
    const models = cursorModels(rows, dependencies.catalog, resolveTranslator)
    const routers = await smartToolRouters(identity, rows, dependencies.catalog, smartTools(c, identity))
    return { models, routers }
  }

  api.get(gatewayModelsPath, async (c, next) => {
    const identity = c.get("inference")
    if (identity.kind !== "gateway") return next()
    c.header("cache-control", "no-store")
    const rows = await visibleModels(c, identity)
    const routers = identity.keySource === "api_key" ? await smartToolRouters(identity, rows, dependencies.catalog, smartTools(c, identity)) : []
    return c.json(listGatewayModels(rows, routers))
  })
  api.get(cursorModelsPath, async (c) => {
    const identity = c.get("inference")
    if (identity.kind !== "gateway") return gatewayError(401, "invalid_api_key", "An OpenWork Gateway key is required.")
    c.header("cache-control", "no-store")
    const { models, routers } = await toolModels(c, identity)
    return c.json(listCursorModels(models, routers))
  })
  const cursorChat = async (c: Context<GatewayEnv>, api: CursorApi) => {
    const identity = c.get("inference")
    if (identity.kind !== "gateway") return gatewayError(401, "invalid_api_key", "An OpenWork Gateway key is required.")
    const requestId = c.get("openworkRequestId")
    const finish = (response: Response) => { response.headers.set("x-openwork-request-id", requestId); return response }
    let body: unknown
    try {
      body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(await readBoundedBody(c.req.raw)))
    } catch (error) {
      if (error instanceof RequestBodyLimitError) return finish(gatewayError(413, "request_too_large", "Could not read the request body within gateway limits."))
      return finish(gatewayError(400, "invalid_json", "The request body must be JSON with a model field."))
    }
    if (!isJsonObject(body)) return finish(gatewayError(400, "invalid_json", "The request body must be JSON with a model field."))
    const guardrailRejection = clientGuardrailRejection(c.req.raw, body)
    if (guardrailRejection) return finish(guardrailRejection)
    return finish(await handleCursorChat({
      request: c.req.raw,
      body,
      api,
      identity,
      dependencies: toolDependencies(c, identity),
    }))
  }
  for (const [path, cursorApi] of Object.entries(cursorApiPaths)) api.post(path, (c) => cursorChat(c, cursorApi))
  api.all(`${cursorPathPrefix}/*`, (c) => gatewayError(404, "not_found", `Unsupported Cursor route: ${c.req.method} ${c.req.path}.`))
  api.get(claudeCodeModelsPath, async (c) => {
    const identity = c.get("inference")
    if (identity.kind !== "gateway") return claudeCodeError(401, "authentication_error", "An OpenWork Gateway key is required.")
    c.header("cache-control", "no-store")
    const { models, routers } = await toolModels(c, identity)
    return c.json(listClaudeCodeModels(models, routers))
  })
  const claudeCodeBody = async (c: Context<GatewayEnv>): Promise<JsonObject | Response> => {
    try {
      const body: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(await readBoundedBody(c.req.raw)))
      return isJsonObject(body) ? body : claudeCodeError(400, "invalid_request_error", "The request body must be a JSON object.")
    } catch (error) {
      if (error instanceof RequestBodyLimitError) return claudeCodeError(413, "request_too_large", "The request is larger than the gateway accepts.")
      return claudeCodeError(400, "invalid_request_error", "The request body must be JSON.")
    }
  }
  api.post(claudeCodeCountTokensPath, async (c) => {
    const identity = c.get("inference")
    if (identity.kind !== "gateway") return claudeCodeError(401, "authentication_error", "An OpenWork Gateway key is required.")
    const body = await claudeCodeBody(c)
    return body instanceof Response ? body : c.json(claudeCodeCountTokens(body))
  })
  api.post(claudeCodeMessagesPath, async (c) => {
    const identity = c.get("inference")
    if (identity.kind !== "gateway") return claudeCodeError(401, "authentication_error", "An OpenWork Gateway key is required.")
    const requestId = c.get("openworkRequestId")
    const finish = (response: Response) => { response.headers.set("x-openwork-request-id", requestId); return response }
    const body = await claudeCodeBody(c)
    if (body instanceof Response) return finish(body)
    const guardrailRejection = clientGuardrailRejection(c.req.raw, body)
    if (guardrailRejection) return finish(guardrailRejection)
    return finish(await handleClaudeCodeMessages({
      request: c.req.raw,
      body,
      identity,
      dependencies: toolDependencies(c, identity),
    }))
  })
  api.all(`${claudeCodePathPrefix}/*`, (c) => claudeCodeError(404, "not_found_error", `Unsupported Claude Code route: ${c.req.method} ${c.req.path}.`))
  api.get(codexModelsPath, async (c) => {
    const identity = c.get("inference")
    if (identity.kind !== "gateway") return gatewayError(401, "invalid_api_key", "An OpenWork Gateway key is required.")
    c.header("cache-control", "no-store")
    const { models, routers } = await toolModels(c, identity)
    return c.json(listCodexModels(models, routers))
  })
  api.post(codexResponsesPath, async (c) => {
    const identity = c.get("inference")
    if (identity.kind !== "gateway") return gatewayError(401, "invalid_api_key", "An OpenWork Gateway key is required.")
    const requestId = c.get("openworkRequestId")
    const finish = (response: Response) => { response.headers.set("x-openwork-request-id", requestId); return response }
    let body: unknown
    try {
      body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(await readBoundedBody(c.req.raw)))
    } catch (error) {
      if (error instanceof RequestBodyLimitError) return finish(gatewayError(413, "request_too_large", "Could not read the request body within gateway limits."))
      return finish(gatewayError(400, "invalid_json", "The request body must be JSON with a model field."))
    }
    if (!isJsonObject(body)) return finish(gatewayError(400, "invalid_json", "The request body must be JSON with a model field."))
    const guardrailRejection = clientGuardrailRejection(c.req.raw, body)
    if (guardrailRejection) return finish(guardrailRejection)
    return finish(await handleCodexResponses({
      request: c.req.raw,
      body,
      identity,
      dependencies: toolDependencies(c, identity),
    }))
  })
  api.all(`${codexPathPrefix}/*`, (c) => gatewayError(404, "not_found", `Unsupported Codex route: ${c.req.method} ${c.req.path}.`))
  for (const [path, endpoint] of Object.entries(gatewayModelEndpoints)) {
    api.post(path, async (c, next) => {
      const identity = c.get("inference")
      if (identity.kind !== "gateway") return next()
      if (endpoint.protocol === "openai_chat") {
        const auto = await readAutoBody(c.req.raw)
        if ("error" in auto) {
          auto.error.headers.set("x-openwork-request-id", c.get("openworkRequestId"))
          return auto.error
        }
        if (auto.body && auto.routerId) {
          const response = await handleAutoRequest({
            request: auto.request,
            body: auto.body,
            routerId: auto.routerId,
            identity,
            dependencies: autoDependencies(c, identity),
          })
          response.headers.set("x-openwork-request-id", c.get("openworkRequestId"))
          return response
        }
        const routed = await routeByModel(auto.request, identity.organizationId, dependencies.resolveGatewayModelProvider)
        if ("error" in routed) {
          routed.error.headers.set("x-openwork-request-id", c.get("openworkRequestId"))
          return routed.error
        }
        return handleGatewayRequest(c, { ...routed, rest: endpoint.rest, protocol: endpoint.protocol })
      }
      const routed = await routeByModel(c.req.raw, identity.organizationId, dependencies.resolveGatewayModelProvider)
      if ("error" in routed) {
        routed.error.headers.set("x-openwork-request-id", c.get("openworkRequestId"))
        return routed.error
      }
      return handleGatewayRequest(c, { ...routed, rest: endpoint.rest, protocol: endpoint.protocol })
    })
  }
  api.all(`${gatewayPathPrefix}/:inferenceProviderId`, (c) => handleGatewayRequest(c))
  api.all(`${gatewayPathPrefix}/:inferenceProviderId/*`, (c) => handleGatewayRequest(c))
}
