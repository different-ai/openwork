import { and, eq, sql } from "@openwork-ee/den-db/drizzle"
import { WorkbotDifferentlyConnectionTable } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId, type DenTypeId } from "@openwork-ee/utils/typeid"
import {
  WORKBOT_DIFFERENTLY_CAPABILITIES,
  WORKBOT_DIFFERENTLY_SCOPES,
  type WorkbotDifferentlyConnectionInput,
  type WorkbotDifferentlyConnectionView,
  type WorkbotDifferentlyProblem,
  type WorkbotDifferentlyRunnerConnection,
  type WorkbotDifferentlyTest,
} from "@openwork/types/den/workbot-differently"
import { z } from "zod"
import { assertPublicUrl, createGuardedFetch, createRealmSafeFetch, PrivateUrlError } from "../capability-sources/url-guard.js"
import { db } from "../db.js"
import { env } from "../env.js"

type OrganizationId = DenTypeId<"organization">
type Database = typeof db.$primary | Parameters<Parameters<typeof db["transaction"]>[0]>[0]
type ConnectionError = "address_not_allowed" | "api_key_required"
type FetchConnection = ReturnType<typeof createGuardedFetch>
type TestOptions = { allowPrivateAddresses?: boolean; fetch?: FetchConnection }

const table = WorkbotDifferentlyConnectionTable
const connectionFields = { url: table.url, projectId: table.projectId, template: table.template, portMode: table.portMode }
const viewFields = { ...connectionFields, contractCommit: table.contractCommit, updatedAt: table.updatedAt }

function loopbackHost(hostname: string): boolean {
  return hostname === "localhost" || hostname === "localhost." || hostname === "[::1]" || /^127(?:\.\d+){3}$/.test(hostname)
}

export async function normalizeWorkbotDifferentlyAddress(raw: string, allowPrivateAddresses = env.allowPrivateMcpUrls): Promise<string | null> {
  const url = URL.parse(raw)
  if (!url || (url.protocol !== "https:" && !(url.protocol === "http:" && allowPrivateAddresses && loopbackHost(url.hostname)))) return null
  if (url.username || url.password || url.href.includes("?") || url.href.includes("#")) return null
  const normalized = url.href.replace(/\/+$/, "")
  if (normalized.length > 512) return null
  if (!allowPrivateAddresses) {
    try {
      await assertPublicUrl(normalized)
    } catch (error) {
      if (error instanceof PrivateUrlError) return null
      throw error
    }
  }
  return normalized
}

async function connectionView(database: Database, organizationId: OrganizationId): Promise<WorkbotDifferentlyConnectionView> {
  const [row] = await database.select(viewFields).from(table).where(eq(table.organizationId, organizationId)).limit(1)
  return { connection: row ? { ...row, updatedAt: row.updatedAt.toISOString(), hasApiKey: true } : null }
}

export function readWorkbotDifferentlyConnection(organizationId: OrganizationId): Promise<WorkbotDifferentlyConnectionView> {
  return connectionView(db.$primary, organizationId)
}

export async function readRunnerWorkbotDifferentlyConnection(organizationId: string): Promise<WorkbotDifferentlyRunnerConnection | undefined> {
  const [row] = await db.$primary.select({ ...connectionFields, contractCommit: table.contractCommit, apiKey: table.encryptedApiKey })
    .from(table).where(eq(table.organizationId, normalizeDenTypeId("organization", organizationId))).limit(1)
  if (!row) return undefined
  const { contractCommit, ...connection } = row
  return { ...connection, ...(contractCommit === null ? {} : { contractCommit }) }
}

export async function saveWorkbotDifferentlyConnection(
  organizationId: OrganizationId,
  memberId: DenTypeId<"member">,
  input: WorkbotDifferentlyConnectionInput,
): Promise<{ view: WorkbotDifferentlyConnectionView } | { error: ConnectionError }> {
  const url = await normalizeWorkbotDifferentlyAddress(input.url)
  if (url === null) return { error: "address_not_allowed" }
  const values = {
    url, projectId: input.projectId, template: input.template, portMode: input.portMode ?? "native",
    contractCommit: input.contractCommit ?? null, updatedByOrgMemberId: memberId,
  }
  return db.transaction(async (tx) => {
    if (input.apiKey === undefined) {
      const [current] = await tx.select({ url: table.url }).from(table).where(eq(table.organizationId, organizationId)).for("update")
      if (current?.url !== url) return { error: "api_key_required" }
      await tx.update(table).set(values).where(eq(table.organizationId, organizationId))
    } else {
      const withKey = { ...values, encryptedApiKey: input.apiKey }
      await tx.insert(table).values({ organizationId, ...withKey }).onDuplicateKeyUpdate({ set: withKey })
    }
    return { view: await connectionView(tx, organizationId) }
  })
}

export async function deleteOrganizationWorkbotDifferentlyConnection(database: Database, organizationId: OrganizationId): Promise<void> {
  await database.delete(table).where(eq(table.organizationId, organizationId))
}

export function removeWorkbotDifferentlyConnection(organizationId: OrganizationId): Promise<void> {
  return deleteOrganizationWorkbotDifferentlyConnection(db.$primary, organizationId)
}

async function savedApiKey(organizationId: OrganizationId, url: string): Promise<string | undefined> {
  const [row] = await db.$primary.select({ apiKey: table.encryptedApiKey }).from(table)
    .where(and(eq(table.organizationId, organizationId), sql`CAST(${table.url} AS BINARY) = CAST(${url} AS BINARY)`)).limit(1)
  return row?.apiKey
}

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

function emptyTest(): WorkbotDifferentlyTest {
  return {
    ok: false, reachable: false, keyAccepted: false, projectKey: false, projectMatches: false, hasScopes: false,
    templateFound: false, poolReady: false, problem: null,
  }
}

async function checkConnection(send: FetchConnection, url: string, key: string, input: WorkbotDifferentlyConnectionInput): Promise<WorkbotDifferentlyTest> {
  const result = emptyTest()
  const fail = (problem: WorkbotDifferentlyProblem) => ({ ...result, problem })
  try {
    const identity = await requestStatus(send, `${url}/v1/me`, key, identitySchema)
    result.reachable = true
    if (!identity) return fail("key_rejected")
    result.keyAccepted = true
    if (identity.operator === true) return fail("operator_key")
    result.projectKey = true
    if (identity.projectId !== input.projectId) return fail("wrong_project")
    result.projectMatches = true
    if (!WORKBOT_DIFFERENTLY_SCOPES.every((scope) => identity.scopes.includes(scope))) return fail("missing_scopes")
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
      && WORKBOT_DIFFERENTLY_CAPABILITIES.every((capability) => capabilities.includes(capability))) ?? false
    if (!result.poolReady) return fail("no_ready_pool")
    return { ...result, ok: true }
  } catch (error) {
    if (error instanceof PrivateUrlError) return { ...emptyTest(), problem: "address_not_allowed" }
    return fail("unreachable")
  }
}

export async function testWorkbotDifferentlyConnection(
  organizationId: OrganizationId,
  input: WorkbotDifferentlyConnectionInput,
  options: TestOptions = {},
): Promise<{ result: WorkbotDifferentlyTest } | { error: "api_key_required" }> {
  const allowPrivateAddresses = options.allowPrivateAddresses ?? env.allowPrivateMcpUrls
  const url = await normalizeWorkbotDifferentlyAddress(input.url, allowPrivateAddresses)
  if (url === null) return { result: { ...emptyTest(), problem: "address_not_allowed" } }
  const key = input.apiKey ?? await savedApiKey(organizationId, url)
  if (key === undefined) return { error: "api_key_required" }
  const send = allowPrivateAddresses ? createRealmSafeFetch(options.fetch) : createGuardedFetch(options.fetch)
  return { result: await checkConnection(send, url, key, input) }
}
