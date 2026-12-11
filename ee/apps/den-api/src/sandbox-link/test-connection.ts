import {
  SANDBOX_LINK_CAPABILITIES,
  SANDBOX_LINK_SCOPES,
  type SandboxLinkInput,
  type SandboxLinkProblem,
  type SandboxLinkTest,
} from "@openwork/types/den/sandbox-link"
import { z } from "zod"
import { createGuardedFetch, createRealmSafeFetch, PrivateUrlError } from "../capability-sources/url-guard.js"
import { env } from "../env.js"
import { normalizeSandboxLinkAddress } from "./address.js"
import { readSandboxLinkKeyForAddress, type SandboxLinkOrganizationId } from "./store.js"

type FetchConnection = ReturnType<typeof createGuardedFetch>
type TestOptions = { allowPrivateAddresses?: boolean; fetch?: FetchConnection }

const identitySchema = z.object({ projectId: z.string(), operator: z.boolean().optional(), scopes: z.array(z.string()) })
const templatesSchema = z.object({ items: z.array(z.object({
  name: z.string(), pools: z.array(z.string()).optional(), images: z.record(z.string(), z.unknown()).optional(),
})) })
const capabilitiesSchema = z.object({ items: z.array(z.object({
  pool: z.string(), enabled: z.boolean(), health: z.string(), capabilities: z.array(z.string()),
})) })

async function requestStatus<T>(send: FetchConnection, url: string, key: string, schema: z.ZodType<T>) {
  const response = await send(url, {
    method: "GET", headers: { Authorization: `Bearer ${key}` }, redirect: "error", signal: AbortSignal.timeout(5_000),
  })
  if (response.status !== 200) {
    await response.body?.cancel().catch(() => undefined)
    return undefined
  }
  const data: unknown = await response.json().catch(() => undefined)
  return schema.safeParse(data).data
}

function emptyTest(): SandboxLinkTest {
  return {
    ok: false, reachable: false, keyAccepted: false, projectKey: false, projectMatches: false, hasScopes: false,
    templateFound: false, poolReady: false, problem: null,
  }
}

async function checkConnection(send: FetchConnection, url: string, key: string, input: SandboxLinkInput): Promise<SandboxLinkTest> {
  const result = emptyTest()
  const fail = (problem: SandboxLinkProblem) => ({ ...result, problem })
  try {
    const identity = await requestStatus(send, `${url}/v1/me`, key, identitySchema)
    result.reachable = true
    if (!identity) return fail("key_rejected")
    result.keyAccepted = true
    if (identity.operator === true) return fail("operator_key")
    result.projectKey = true
    if (identity.projectId !== input.projectId) return fail("wrong_project")
    result.projectMatches = true
    if (!SANDBOX_LINK_SCOPES.every((scope) => identity.scopes.includes(scope))) return fail("missing_scopes")
    result.hasScopes = true

    const templates = await requestStatus(send, `${url}/v1/templates`, key, templatesSchema)
    const template = templates?.items.find(({ name }) => name === input.template)
    if (!template) return fail("template_not_found")
    result.templateFound = true

    const pools = await requestStatus(send, `${url}/v1/capabilities`, key, capabilitiesSchema)
    const images = Object.keys(template.images ?? {})
    result.poolReady = pools?.items.some(({ pool, enabled, health, capabilities }) =>
      Boolean(pool) && enabled && health === "healthy"
      && (!template.pools?.length || template.pools.includes(pool))
      && (!images.length || images.includes(pool))
      && SANDBOX_LINK_CAPABILITIES.every((capability) => capabilities.includes(capability))) ?? false
    if (!result.poolReady) return fail("no_ready_pool")
    return { ...result, ok: true }
  } catch (error) {
    if (error instanceof PrivateUrlError) return { ...emptyTest(), problem: "address_not_allowed" }
    return fail("unreachable")
  }
}

export async function testSandboxLinkConnection(
  organizationId: SandboxLinkOrganizationId,
  input: SandboxLinkInput,
  options: TestOptions = {},
): Promise<{ result: SandboxLinkTest } | { error: "api_key_required" }> {
  const allowPrivateAddresses = options.allowPrivateAddresses ?? env.allowPrivateMcpUrls
  const url = await normalizeSandboxLinkAddress(input.url, allowPrivateAddresses)
  if (url === null) return { result: { ...emptyTest(), problem: "address_not_allowed" } }
  const key = input.apiKey ?? await readSandboxLinkKeyForAddress(organizationId, url)
  if (key === undefined) return { error: "api_key_required" }
  const send = allowPrivateAddresses ? createRealmSafeFetch(options.fetch) : createGuardedFetch(options.fetch)
  return { result: await checkConnection(send, url, key, input) }
}
