import { mintFederatedCredential, type FederationIdentity } from "./credentials/cloud-federation.js"
import type { InferenceProviderSecret } from "@openwork/types/den/inference"
import { BEDROCK_MANTLE_DEFAULT_API_PATH, isInferenceCredentialKindSupported, pickInferenceApiKeyFromMap, gatewayCustomCatalogProvider } from "@openwork-ee/gateway-catalog"
import { bedrockMantleHost, bedrockRuntimeHost, inferenceEgressAllowedOrigins, isAwsRegion, isPublicInferenceAddress, validateInferenceUrl, PROVIDER_TEST_SIGNATURE_HEADER, verifyProviderTestSignature, bedrockMantleService, bedrockService, signAwsRequest, buildAuthHeader, classifyProtocolFamily, defaultBaseUrl, vertexPublisherBase } from "@openwork-ee/gateway-upstreams"
import type { InferenceAddressResolver, AwsCredentials, MintGcpAccessToken, ProtocolFamily } from "@openwork-ee/gateway-upstreams"
import { GATEWAY_PROVIDER_CREDENTIAL_KINDS, parseGatewayProviderSecret } from "@openwork/types/den/gateway"
import type { GatewayAwsKeysSecret, GatewayGcpServiceAccountSecret, GatewayProviderTestResult } from "@openwork/types/den/gateway"
import { gatewayCustomModelSchema, isGatewayCustomProviderId, normalizeGatewayCustomBaseUrl } from "@openwork/types/den/gateway-custom-providers"
import type { GatewayCustomModel } from "@openwork/types/den/gateway-custom-providers"
import { lookup } from "node:dns/promises"
import { isIP } from "node:net"
import type { Context, Hono } from "hono"
import { z } from "zod"
import { bedrockGuardrailIdentifierSchema, bedrockGuardrailVersionSchema, bedrockGuardrailSettingsPaired, vertexOAuthScope, vertexScopeSetting, vertexScopeSettingSchema } from "@openwork/types/den/inference"
import { applyFederatedAttribution } from "./credentials/federated-attribution.js"
import type { InferenceAuthVariables } from "./middleware/inference-auth.js"
import type { OrganizationVariables } from "./middleware/org-context.js"
import type { CatalogProvider, ProviderCatalog } from "@openwork-ee/gateway-catalog"

import { applyBedrockGuardrail, hasBedrockGuardrail } from "@openwork-ee/gateway-upstreams"
import { BEDROCK_GUARDRAIL_BLOCKED_MESSAGE, normalizeBedrockGuardrailResponse } from "@openwork-ee/gateway-protocols"
import { bedrockGuardrailsEnabled, vertexAiScopeEnabled } from "./features.js"

export const gatewayProviderTestPath = "/api/v1/provider-tests"

const TEST_PROMPT = "Reply with the single word OK."
const MAX_OUTPUT_TOKENS = 16
const TEST_TIMEOUT_MS = 30_000
const ERROR_BODY_LIMIT = 16_384

const requestSchema = z.object({
  providerId: z.string().trim().min(1).max(255),
  model: z.string().trim().min(1).max(255),
  settings: z.object({
    project: z.string().trim().max(255).optional(),
    location: z.string().trim().max(63).optional(),
    resourceName: z.string().trim().max(63).optional(),
    apiVersion: z.string().trim().max(64).optional(),
    region: z.string().trim().max(63).optional(),
    upstreamBaseUrl: z.string().trim().max(2048).optional(),
    googleScope: vertexScopeSettingSchema.optional(),
    guardrailIdentifier: bedrockGuardrailIdentifierSchema.optional(),
    guardrailVersion: bedrockGuardrailVersionSchema.optional(),
  }).strict().refine(bedrockGuardrailSettingsPaired, "Enter both the guardrail ID or ARN and its version, or leave both empty.").default({}),
  credential: z.object({ kind: z.enum(GATEWAY_PROVIDER_CREDENTIAL_KINDS), secret: z.string().min(1).max(65535) }).strict(),
  customModel: gatewayCustomModelSchema.optional(),
}).strict()

type TestRequest = z.infer<typeof requestSchema>
type Settings = TestRequest["settings"]
type UpstreamCall = { url: URL; headers: Headers; body: string }
type Credential =
  | Extract<InferenceProviderSecret, { kind: "aws_assume_role" | "gcp_workload_identity" }>
  | { kind: "secret"; secret: string }
  | { kind: "aws_keys"; awsKeys: GatewayAwsKeysSecret }
  | { kind: "gcp_service_account"; serviceAccount: GatewayGcpServiceAccountSecret }

export type ProviderTestDependencies = {
  bedrockGuardrailsEnabled?: (organizationId: string) => Promise<boolean>
  vertexAiScopeEnabled?: (organizationId: string) => Promise<boolean>
  fetch: typeof fetch
  signingSecret: string | undefined
  catalog: ProviderCatalog
  mintGcpAccessToken: MintGcpAccessToken
  now: () => Date
  resolveHost?: InferenceAddressResolver
}

function failed(code: string, message: string, model: string, status: number | null = null): GatewayProviderTestResult {
  return { ok: false, model, status, code, message }
}

function readCredential(input: TestRequest, catalog: CatalogProvider): Credential | { error: string } {
  let parsed: ReturnType<typeof parseGatewayProviderSecret>
  try { parsed = parseGatewayProviderSecret(input.credential.kind, input.credential.secret) } catch {
    return { error: "The key isn't in the format this provider expects." }
  }
  if (!isInferenceCredentialKindSupported(parsed.kind, input.providerId)) return { error: "This kind of key isn't supported for this provider." }
  switch (parsed.kind) {
    case "aws_assume_role":
    case "gcp_workload_identity":
      return parsed
    case "api_key":
      return { kind: "secret", secret: parsed.apiKey }
    case "api_key_map": {
      const secret = pickInferenceApiKeyFromMap(parsed.apiKeys, catalog.env)
      return secret ? { kind: "secret", secret } : { error: "Paste the provider's API key." }
    }
    case "aws_keys":
      return { kind: "aws_keys", awsKeys: parsed.awsKeys }
    case "gcp_service_account":
      return { kind: "gcp_service_account", serviceAccount: parsed.serviceAccount }
    default:
      return { error: "Only a shared organization key can be tested." }
  }
}

function messagesBody(model: string) {
  return { model, max_tokens: MAX_OUTPUT_TOKENS, messages: [{ role: "user", content: TEST_PROMPT }] }
}

function operatorBaseUrl(settings: Settings): string | null | { error: string } {
  const override = settings.upstreamBaseUrl
  if (!override) return null
  try {
    if (inferenceEgressAllowedOrigins().has(new URL(override).origin)) return override
  } catch {}
  return { error: "This provider address can't be tested. Remove the custom address or ask your operator to allow it." }
}

const CUSTOM_ADDRESS_REFUSED = "AI Gateway only reaches public HTTPS addresses. Private networks (localhost, 10.x, 192.168.x, internal hosts) need your operator to allow the address first."

function customBaseUrl(settings: Settings): { url: URL } | { error: string; code: "invalid_settings" | "address_not_allowed" } {
  const normalized = settings.upstreamBaseUrl ? normalizeGatewayCustomBaseUrl(settings.upstreamBaseUrl) : null
  if (!normalized) return { code: "invalid_settings", error: "Enter the provider's API address, for example https://api.example.com/v1." }
  try { return { url: validateInferenceUrl(normalized, { base: true }) } } catch {
    return { code: "address_not_allowed", error: CUSTOM_ADDRESS_REFUSED }
  }
}

async function checkCustomHost(url: URL, resolveHost: InferenceAddressResolver): Promise<{ code: string; message: string } | null> {
  const host = url.hostname.replace(/^\[|\]$/g, "")
  if (isIP(host) || inferenceEgressAllowedOrigins().has(url.origin)) return null
  let addresses: { address: string }[]
  try { addresses = await resolveHost(host) } catch {
    return { code: "upstream_unreachable", message: `AI Gateway couldn't find ${host}. Check the API address.` }
  }
  if (!addresses.length) return { code: "upstream_unreachable", message: `AI Gateway couldn't find ${host}. Check the API address.` }
  if (addresses.some(({ address }) => !isPublicInferenceAddress(address))) return { code: "address_not_allowed", message: CUSTOM_ADDRESS_REFUSED }
  return null
}

const TEST_TOOL = { type: "function", function: { name: "noop", description: "Does nothing. Do not call it.", parameters: { type: "object", properties: {} } } }

function customBody(model: string, customModel: GatewayCustomModel | undefined, tokenField: "max_tokens" | "max_completion_tokens") {
  const { max_tokens: _maxTokens, ...base } = messagesBody(model)
  return { ...base, [tokenField]: MAX_OUTPUT_TOKENS, ...(customModel?.tool_call ? { tools: [TEST_TOOL] } : {}) }
}

function buildCall(family: ProtocolFamily, catalog: CatalogProvider, settings: Settings, model: string): { url: string; body: Record<string, unknown>; headers?: Record<string, string> } | { error: string } {
  const encoded = encodeURIComponent(model)
  const vertex = family === "google_vertex" || family === "google_vertex_anthropic"
  const override = vertex ? null : operatorBaseUrl(settings)
  if (override !== null && typeof override === "object") return override
  const root = (fallback: string | null) => (override ?? fallback)?.replace(/\/+$/, "") ?? null
  const missing = { error: "This provider has no address to test." }
  const generateContent = { contents: [{ role: "user", parts: [{ text: TEST_PROMPT }] }], generationConfig: { maxOutputTokens: MAX_OUTPUT_TOKENS } }
  switch (family) {
    case "anthropic":
    case "microsoft_foundry": {
      const url = root(family === "anthropic" ? catalog.api ?? defaultBaseUrl(family, settings) : defaultBaseUrl(family, settings))
      if (!url) return family === "microsoft_foundry" ? { error: "Enter the Foundry resource name." } : missing
      return { url: `${url}/messages`, body: messagesBody(model), headers: { "anthropic-version": "2023-06-01" } }
    }
    case "google_vertex_anthropic": {
      const url = vertexPublisherBase(settings, "anthropic")
      if (!url) return { error: "Enter the Google Cloud project and location." }
      const { model: _model, ...body } = messagesBody(model)
      return { url: `${url}/models/${encoded}:rawPredict`, body: { ...body, anthropic_version: "vertex-2023-10-16" } }
    }
    case "google": {
      const url = root(catalog.api ?? defaultBaseUrl(family, settings))
      return url ? { url: `${url}/models/${encoded}:generateContent`, body: generateContent } : missing
    }
    case "google_vertex": {
      const url = vertexPublisherBase(settings, "google")
      return url ? { url: `${url}/models/${encoded}:generateContent`, body: generateContent } : { error: "Enter the Google Cloud project and location." }
    }
    case "openai": {
      const url = root(catalog.api ?? defaultBaseUrl(family, settings))
      return url ? { url: `${url}/responses`, body: { model, input: TEST_PROMPT, max_output_tokens: MAX_OUTPUT_TOKENS } } : missing
    }
    case "azure": {
      const url = root(defaultBaseUrl(family, settings))
      if (!url) return { error: "Enter the Azure resource name." }
      const { model: _model, ...body } = messagesBody(model)
      return { url: `${url}/deployments/${encoded}/chat/completions?api-version=${encodeURIComponent(settings.apiVersion || "2024-10-21")}`, body }
    }
    case "mistral":
    case "openai_compatible": {
      const url = root(catalog.api ?? defaultBaseUrl(family, settings))
      return url ? { url: `${url}/chat/completions`, body: messagesBody(model) } : missing
    }
    case "bedrock_mantle": {
      if (!isAwsRegion(settings.region)) return { error: "Enter an AWS region code such as us-east-1." }
      const url = root(`https://${bedrockMantleHost(settings.region)}${catalog.modelApiPaths?.get(model) ?? BEDROCK_MANTLE_DEFAULT_API_PATH}`)
      return { url: `${url}/chat/completions`, body: messagesBody(model) }
    }
    case "bedrock": {
      if (!isAwsRegion(settings.region)) return { error: "Enter an AWS region code such as us-east-1." }
      const url = root(`https://${bedrockRuntimeHost(settings.region)}`)
      return { url: `${url}/model/${encoded}/converse`, body: { messages: [{ role: "user", content: [{ text: TEST_PROMPT }] }], inferenceConfig: { maxTokens: MAX_OUTPUT_TOKENS } } }
    }
  }
}

function isAwsFamily(family: ProtocolFamily) {
  return family === "bedrock" || family === "bedrock_mantle"
}

async function readErrorMessage(response: Response, secrets: string[]) {
  try {
    const reader = response.body?.getReader()
    if (!reader) return null
    const chunks: Uint8Array[] = []
    let size = 0
    while (size < ERROR_BODY_LIMIT) {
      const { done, value } = await reader.read()
      if (done) break
      chunks.push(value)
      size += value.byteLength
    }
    await reader.cancel().catch(() => {})
    const text = new TextDecoder().decode(Buffer.concat(chunks).subarray(0, ERROR_BODY_LIMIT))
    let message: unknown = null
    try {
      const json: unknown = JSON.parse(text)
      const pending: unknown[] = [json]
      while (pending.length && typeof message !== "string") {
        const value = pending.shift()
        if (Array.isArray(value)) { pending.push(...value); continue }
        if (typeof value !== "object" || value === null) continue
        const candidate = Reflect.get(value, "message")
        if (typeof candidate === "string" && candidate.trim()) message = candidate
        else for (const child of Object.values(value)) if (typeof child === "object" && child !== null) pending.push(child)
      }
    } catch {}
    if (typeof message !== "string") return null
    let safe = message.trim().slice(0, 300)
    for (const secret of secrets) if (secret.length >= 8) safe = safe.split(secret).join("…")
    return safe.replace(/\b(sk|key|AKIA|ASIA)[-_A-Za-z0-9]{12,}\b/g, "…")
  } catch { return null }
}

const MODEL_MISSING = /\b(?:model[^.]{0,80}\b(?:not (?:be )?found|does ?n[o']t exist|not exist|is not (?:available|supported|a valid model)|unknown|invalid)|(?:unknown|invalid|unsupported|no such) model)\b/i
const PARAMETER_REFUSED = /\b(?:unsupported (?:parameter|value|argument)|unrecognized (?:request )?(?:argument|parameter)|unknown (?:parameter|field|argument)|extra (?:inputs|fields) (?:are )?not permitted|(?:parameter|argument|field)[^.]{0,80}\bnot supported|does not support (?:tools|tool|function)|not supported (?:with|for|by) this model)/i

function refusesParameter(status: number, providerMessage: string | null) {
  return (status === 400 || status === 422) && providerMessage !== null && PARAMETER_REFUSED.test(providerMessage)
}

function statusMessage(status: number, providerMessage: string | null, model: string) {
  const detail = providerMessage ? ` The provider said: ${providerMessage}` : ""
  if ((status === 400 || status === 422) && providerMessage && MODEL_MISSING.test(providerMessage) && !PARAMETER_REFUSED.test(providerMessage)) {
    return { code: "model_not_found", message: `The provider couldn't find ${model} for this key or account.${detail}` }
  }
  if (refusesParameter(status, providerMessage)) {
    return { code: "unsupported_parameter", message: `${model} refused a setting in the test request. Check this model's settings (for example tool calling).${detail}` }
  }
  if (status === 402) return { code: "insufficient_credit", message: `The provider accepted the key but the account has no credit left.${detail}` }
  if (status === 401) return { code: "provider_authentication_failed", message: "The provider rejected this key. Check that it's correct and still active." }
  if (status === 403) return { code: "provider_permission_denied", message: `The provider denied access with this key. Check its permissions and that ${model} is enabled for it.${detail}` }
  if (status === 404) return { code: "model_not_found", message: `The provider couldn't find ${model} for this key or account.${detail}` }
  if (status === 429) return { code: "rate_limited", message: `The provider accepted the key but is rate limiting it or it has no credit left.${detail}` }
  if (status >= 500) return { code: "upstream_error", message: `The provider had a problem answering (${status}). Try again in a moment.` }
  return { code: "upstream_rejected", message: `The provider rejected the test prompt (${status}).${detail}` }
}

type PreparedCall = { url: string; body: Record<string, unknown>; headers?: Record<string, string> }

async function buildCustomCall(input: TestRequest, dependencies: ProviderTestDependencies): Promise<PreparedCall | { code: string; error: string }> {
  if (input.customModel && input.customModel.id !== input.model) return { code: "invalid_request", error: "The model settings don't match the model being tested." }
  const base = customBaseUrl(input.settings)
  if ("error" in base) return base
  const refused = await checkCustomHost(base.url, dependencies.resolveHost ?? ((host) => lookup(host, { all: true, verbatim: true })))
  if (refused) return { code: refused.code, error: refused.message }
  return { url: `${base.url.href.replace(/\/+$/, "")}/chat/completions`, body: customBody(input.model, input.customModel, "max_tokens") }
}

export async function runProviderTest(input: TestRequest, dependencies: ProviderTestDependencies, guardrailsEnabled = false, identity?: FederationIdentity, vertexAiScope = false): Promise<GatewayProviderTestResult> {
  const { model } = input
  const custom = isGatewayCustomProviderId(input.providerId)
  const catalog = custom ? gatewayCustomCatalogProvider : dependencies.catalog.getCatalogProvider(input.providerId)
  const family = classifyProtocolFamily(catalog)
  if (!catalog || !family) return failed("unsupported_provider", "AI Gateway can't test this provider.", model)
  if (!custom && input.customModel) return failed("invalid_request", "Model settings can only be sent for a custom provider.", model)
  let attributionEmail: string | undefined
  let credential = readCredential(input, catalog)
  if ("error" in credential) return failed("invalid_credential", credential.error, model)
  if (credential.kind === "aws_assume_role" || credential.kind === "gcp_workload_identity") {
    if (!identity || input.settings.upstreamBaseUrl) return failed("invalid_settings", "Federation requires a member and a native cloud endpoint.", model)
    const lease = await mintFederatedCredential(credential, identity, vertexOAuthScope(vertexAiScope))
    if (lease.kind === "error") return failed("provider_authentication_failed", lease.message, model)
    if (lease.kind === "aws_keys") attributionEmail = lease.attributionEmail
    credential = lease
  }
  let auth: { kind: "header"; name: string; value: string } | { kind: "aws"; credentials: AwsCredentials; region: string }
  const secrets: string[] = []
  if (credential.kind === "gcp_service_account") {
    if (family !== "google_vertex" && family !== "google_vertex_anthropic") return failed("invalid_credential", "A service account key only works with Google Vertex AI.", model)
    const minted = await dependencies.mintGcpAccessToken({ credentialId: `provider-test:${crypto.randomUUID()}`, serviceAccount: credential.serviceAccount, now: dependencies.now(), scope: vertexOAuthScope(vertexAiScope) })
    if (minted.kind === "error") return failed("provider_authentication_failed", "Google rejected the service account key. Check that it's current and belongs to this project.", model)
    auth = { kind: "header", ...buildAuthHeader(family, minted.accessToken) }
  } else if (credential.kind === "aws_keys") {
    if (!isAwsFamily(family)) return failed("invalid_credential", "AWS keys only work with Amazon Bedrock.", model)
    const { accessKeyId, secretAccessKey, sessionToken } = credential.awsKeys
    const region = credential.awsKeys.region ?? input.settings.region
    if (!isAwsRegion(region)) return failed("invalid_settings", "Enter an AWS region code such as us-east-1.", model)
    secrets.push(secretAccessKey, accessKeyId, ...(sessionToken ? [sessionToken] : []))
    auth = { kind: "aws", credentials: { accessKeyId, secretAccessKey, ...(sessionToken ? { sessionToken } : {}) }, region }
  } else {
    secrets.push(credential.secret)
    auth = { kind: "header", ...buildAuthHeader(family, credential.secret) }
  }

  const settings = auth.kind === "aws" ? { ...input.settings, region: auth.region } : input.settings
  let call: PreparedCall
  if (custom) {
    const built = await buildCustomCall(input, dependencies)
    if ("error" in built) return failed(built.code, built.error, model)
    call = built
  } else {
    const built = buildCall(family, catalog, settings, model)
    if ("error" in built) return failed("invalid_settings", built.error, model)
    call = built
  }

  const send = async (body: Record<string, unknown>): Promise<Response | GatewayProviderTestResult> => {
    let upstream: UpstreamCall
    try {
      const url = validateInferenceUrl(call.url)
      const headers = new Headers({ "content-type": "application/json", accept: "application/json", ...call.headers })
      if (identity) applyFederatedAttribution(input.credential.kind, identity.orgMembershipId, family, url, headers, body, attributionEmail)
      upstream = { url, headers, body: JSON.stringify(body) }
    } catch {
      return custom ? failed("address_not_allowed", CUSTOM_ADDRESS_REFUSED, model) : failed("invalid_settings", "These settings don't make a valid provider address.", model)
    }
    const guarded = applyBedrockGuardrail({ enabled: guardrailsEnabled, settings, family, url: upstream.url, headers: upstream.headers, body: upstream.body })
    if ("error" in guarded) return failed("bedrock_guardrail_unsupported", guarded.error, model)
    if (typeof guarded.body !== "string") return failed("invalid_settings", "The provider test requires a JSON request.", model)
    upstream.body = guarded.body
    if (auth.kind === "header") upstream.headers.set(auth.name, auth.value)
    else signAwsRequest({ method: "POST", url: upstream.url, headers: upstream.headers, body: upstream.body, credentials: auth.credentials, region: auth.region, service: family === "bedrock_mantle" ? bedrockMantleService : bedrockService, now: dependencies.now() })
    try {
      return await dependencies.fetch(upstream.url, { method: "POST", headers: upstream.headers, body: upstream.body, redirect: "error", signal: AbortSignal.timeout(TEST_TIMEOUT_MS) })
    } catch (error) {
      const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")
      if (timedOut) return failed("upstream_timeout", "The provider didn't answer within 30 seconds.", model)
      return failed("upstream_unreachable", custom
        ? "AI Gateway couldn't connect to this address. Check the API address, and that it's reachable from the internet over HTTPS with a valid certificate."
        : "AI Gateway couldn't reach the provider. Check the settings above.", model)
    }
  }

  let response = await send(call.body)
  if (!(response instanceof Response)) return response
  let providerMessage: string | null = null
  if (!response.ok) {
    providerMessage = isAwsFamily(family) ? null : await readErrorMessage(response, secrets)
    if (isAwsFamily(family)) await response.body?.cancel().catch(() => {})
    if (custom && refusesParameter(response.status, providerMessage) && /max_tokens/.test(providerMessage ?? "")) {
      response = await send(customBody(model, input.customModel, "max_completion_tokens"))
      if (!(response instanceof Response)) return response
      providerMessage = response.ok ? null : await readErrorMessage(response, secrets)
    }
  }
  if (response.ok) {
    if (guardrailsEnabled && family === "bedrock" && hasBedrockGuardrail(settings)) {
      const checked = await normalizeBedrockGuardrailResponse(response, "converse")
      if (!checked.ok) {
        await checked.body?.cancel().catch(() => {})
        return failed("invalid_guarded_response", "The provider did not return a valid guarded response. Ask your administrator to check the provider.", model, checked.status)
      }
      const result: unknown = await checked.json()
      if (typeof result === "object" && result !== null && Reflect.get(result, "stopReason") === "guardrail_intervened") return failed("bedrock_guardrail_intervened", BEDROCK_GUARDRAIL_BLOCKED_MESSAGE, model, response.status)
    } else await response.body?.cancel().catch(() => {})
    return { ok: true, model, status: response.status, code: null, message: null }
  }
  if (custom && response.status === 404 && !(providerMessage && (MODEL_MISSING.test(providerMessage) || providerMessage.includes(model)))) {
    return failed("endpoint_not_found", "Nothing answered at this API address. Check it ends where the provider's OpenAI-compatible API starts, usually /v1.", model, 404)
  }
  const { code, message } = statusMessage(response.status, providerMessage, model)
  return failed(code, message, model, response.status)
}

export type ProviderTestEnv = { Variables: InferenceAuthVariables & OrganizationVariables }

export function registerProviderTestRoute(api: Hono<ProviderTestEnv>, dependencies: ProviderTestDependencies) {
  api.post(gatewayProviderTestPath, async (c: Context<ProviderTestEnv>) => {
    c.header("cache-control", "no-store")
    const identity = c.get("inference")
    if (identity.kind !== "gateway") return c.json({ error: { code: "invalid_api_key", message: "An OpenWork Gateway key is required." } }, 401)
    const body = await c.req.text()
    const signature = c.req.header(PROVIDER_TEST_SIGNATURE_HEADER)
    if (!dependencies.signingSecret || !signature || !verifyProviderTestSignature(dependencies.signingSecret, { organizationId: identity.organizationId, memberId: identity.orgMembershipId, body }, signature, dependencies.now().getTime())) {
      return c.json({ error: { code: "provider_test_not_authorized", message: "Provider tests are started from AI Gateway in OpenWork." } }, 403)
    }
    let json: unknown
    try { json = JSON.parse(body) } catch { return c.json({ error: { code: "invalid_json", message: "The request body must be JSON." } }, 400) }
    const parsed = requestSchema.safeParse(json)
    if (!parsed.success) return c.json({ error: { code: "invalid_request", message: "Send providerId, model, settings and an organization credential." } }, 400)
    let enabled = false
    if (hasBedrockGuardrail(parsed.data.settings)) {
      try { enabled = await (dependencies.bedrockGuardrailsEnabled ?? bedrockGuardrailsEnabled)(identity.organizationId) } catch {
        return c.json(failed("bedrock_guardrail_policy_unavailable", "Your organization's guardrail policy could not be verified. Retry shortly or contact your administrator.", parsed.data.model, 503))
      }
    }
    let vertexAiScope = false
    if (parsed.data.credential.kind === "gcp_service_account" || parsed.data.credential.kind === "gcp_workload_identity") {
      try { vertexAiScope = vertexScopeSetting(parsed.data.settings) ?? await (dependencies.vertexAiScopeEnabled ?? vertexAiScopeEnabled)(identity.organizationId) } catch {
        return c.json(failed("vertex_scope_unavailable", "Your organization's Google access scope could not be verified. Retry shortly or contact your administrator.", parsed.data.model, 503))
      }
    }
    return c.json(await runProviderTest(parsed.data, dependencies, enabled, identity, vertexAiScope))
  })
}
