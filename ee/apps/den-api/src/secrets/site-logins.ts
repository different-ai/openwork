import { createCipheriv, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes } from "node:crypto"
import { and, eq, inArray, sql } from "@openwork-ee/den-db/drizzle"
import { OrgSecretTable, type OrgSecretUseOutcome } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId, type DenTypeId } from "@openwork-ee/utils/typeid"
import { db } from "../db.js"
import { organizationFeatureEnabled } from "../features.js"
import { getMcpResourceContext, verifyMcpRequest } from "../mcp/auth.js"
import { resolveMcpMemberIdentity } from "../mcp/external-capabilities.js"
import { DEN_MCP_WRITE_SCOPE } from "../mcp/scopes.js"
import { personalAgentExecution } from "../mcp/workbot-turn-limits.js"
import { personalAgentExecutionContext } from "../personal-agents/permissions-dispatch.js"
import { authorizeAndOpenOrgSecret, evaluateOrgSecretAccess, resolveActiveAgentMemberId } from "./service.js"
import { recordOrgSecretUse } from "./use-log.js"
import { grantedSecretIds } from "./use.js"

type SiteLoginCaller = {
  organizationId: DenTypeId<"organization">
  actingMemberId: DenTypeId<"member">
  agentId?: DenTypeId<"personalAgent">
  agentVerified: boolean
  teamIds: DenTypeId<"team">[]
}

type SiteLoginCallerResult =
  | { ok: true; caller: SiteLoginCaller }
  | { ok: false; status: 403; error: "token_invalid" | "read_only" | "agent_unavailable" }
  | { ok: false; status: 404; error: "feature_disabled" }

type SiteLoginMetadata = { name: string; username: string; version: number; label: string }

export type SiteLoginPayload = {
  v: 1
  sessionId: string
  origin: string
  expiresAt: number
  logins: (SiteLoginMetadata & { value: string })[]
}

const SEAL_INFO = Buffer.from("openwork/site-login/v1")
const BROWSER_PASSWORD_MIN = 6
const BROWSER_PASSWORD_MAX = 4096

export function prepareSiteLoginSeal(publicKey: string): ((payload: SiteLoginPayload) => string) | null {
  if (!/^[A-Za-z0-9_-]{43}$/.test(publicKey)) return null
  const recipientRaw = Buffer.from(publicKey, "base64url")
  if (recipientRaw.length !== 32 || recipientRaw.toString("base64url") !== publicKey) return null
  const recipient = createPublicKey({ key: { kty: "OKP", crv: "X25519", x: publicKey }, format: "jwk" })
  const ephemeral = generateKeyPairSync("x25519")
  const { x } = ephemeral.publicKey.export({ format: "jwk" })
  if (!x) throw new Error("Site login seal key export failed")
  const ephemeralRaw = Buffer.from(x, "base64url")
  let shared: Buffer
  try {
    shared = diffieHellman({ privateKey: ephemeral.privateKey, publicKey: recipient })
  } catch {
    return null
  }
  const key = Buffer.from(hkdfSync("sha256", shared, Buffer.concat([ephemeralRaw, recipientRaw]), SEAL_INFO, 32))
  return (payload) => {
    const iv = randomBytes(12)
    const cipher = createCipheriv("aes-256-gcm", key, iv)
    cipher.setAAD(SEAL_INFO)
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(payload), "utf8"), cipher.final()])
    return Buffer.concat([Buffer.from([1]), ephemeralRaw, iv, cipher.getAuthTag(), ciphertext]).toString("base64url")
  }
}

export function sealSiteLogins(publicKey: string, payload: SiteLoginPayload): string {
  const seal = prepareSiteLoginSeal(publicKey)
  if (!seal) throw new Error("Invalid site login public key")
  return seal(payload)
}

export function parseSiteLoginOrigin(input: string): { origin: string; hostname: string } | null {
  try {
    const { hostname, origin } = new URL(input)
    const normalized = input.toLowerCase()
    if (origin !== `https://${hostname}` || (normalized !== origin && normalized !== `${origin}/`)) return null
    return { origin, hostname }
  } catch {
    return null
  }
}

export async function authenticateSiteLoginCaller(request: Request, mcpToken: string): Promise<SiteLoginCallerResult> {
  if (!/^[A-Za-z0-9._~-]+$/.test(mcpToken)) return { ok: false, status: 403, error: "token_invalid" }
  const headers = new Headers({ authorization: `Bearer ${mcpToken}` })
  const resource = getMcpResourceContext(request, "agent")
  let principal = await verifyMcpRequest(headers, resource)
  if (principal instanceof Response && principal.status === 403) {
    principal = await verifyMcpRequest(headers, { ...resource, agentChatOnly: true })
  }
  if (principal instanceof Response) return { ok: false, status: 403, error: "token_invalid" }
  if (!principal.scopes.has(DEN_MCP_WRITE_SCOPE)) return { ok: false, status: 403, error: "read_only" }
  const organizationId = normalizeDenTypeId("organization", principal.organizationId)
  if (!await organizationFeatureEnabled(organizationId, "orgSecrets", { userId: principal.userId })) {
    return { ok: false, status: 404, error: "feature_disabled" }
  }
  const execution = personalAgentExecution(principal.scopes)
  if (execution) {
    const context = await personalAgentExecutionContext(execution, organizationId, undefined, execution.kind === "chat" ? principal.userId : undefined)
    if (!context || context.paused || context.userId !== principal.userId) return { ok: false, status: 403, error: "agent_unavailable" }
    return { ok: true, caller: { organizationId, actingMemberId: context.memberId, agentId: context.agentId, agentVerified: true, teamIds: [] } }
  }
  const member = await resolveMcpMemberIdentity(principal)
  if (!member) return { ok: false, status: 403, error: "token_invalid" }
  return { ok: true, caller: { organizationId, actingMemberId: member.orgMembershipId, agentVerified: false, teamIds: member.teamIds } }
}

export async function listSiteLogins(caller: SiteLoginCaller) {
  const { organizationId, actingMemberId, agentId, teamIds } = caller
  const grantMember = agentId ? await resolveActiveAgentMemberId(organizationId, agentId) : actingMemberId
  if (!grantMember) return []
  const granted = await grantedSecretIds(organizationId, grantMember, teamIds)
  if (granted.length === 0) return []
  const candidates = await db.$primary.select({
    id: OrgSecretTable.id,
    name: OrgSecretTable.name,
    hostname: OrgSecretTable.target_host,
    username: OrgSecretTable.login_username,
    version: OrgSecretTable.secret_version,
  }).from(OrgSecretTable).where(and(
    eq(OrgSecretTable.organization_id, organizationId),
    eq(OrgSecretTable.secret_type, "web_login"),
    inArray(OrgSecretTable.id, granted),
  )).orderBy(OrgSecretTable.name)
  const logins: { name: string; origin: string; username: string; version: number; usable: boolean }[] = []
  for (const { id, name, hostname, username, version } of candidates) {
    if (!hostname || !username) continue
    const access = await evaluateOrgSecretAccess({ ...caller, secretId: id })
    if (access.ok) logins.push({ name, origin: `https://${hostname.toLowerCase()}`, username, version, usable: access.access.effectiveRule === "allow" })
  }
  return logins
}

export async function releaseSiteLogins(caller: SiteLoginCaller, input: {
  sessionId: string
  origin: string
  hostname: string
  seal: (payload: SiteLoginPayload) => string
}) {
  const candidates = await db.$primary.select().from(OrgSecretTable).where(and(
    eq(OrgSecretTable.organization_id, caller.organizationId),
    eq(OrgSecretTable.secret_type, "web_login"),
    eq(sql`lower(${OrgSecretTable.target_host})`, input.hostname),
  )).orderBy(OrgSecretTable.name)
  const logins: SiteLoginMetadata[] = []
  const plaintext: SiteLoginPayload["logins"] = []
  const waiting: { name: string }[] = []
  const activity: { secret: typeof OrgSecretTable.$inferSelect; outcome: OrgSecretUseOutcome }[] = []
  for (const secret of candidates) {
    if (secret.target_host?.toLowerCase() !== input.hostname || !secret.login_username) continue
    const access = await evaluateOrgSecretAccess({ ...caller, secretId: secret.id })
    if (!access.ok) {
      activity.push({ secret, outcome: access.denial })
      continue
    }
    if (access.access.effectiveRule === "ask") {
      waiting.push({ name: secret.name })
      activity.push({ secret, outcome: "approval_required" })
      continue
    }
    const opened = await authorizeAndOpenOrgSecret({ ...caller, secret, surface: "cloud" })
    if (!opened.ok) {
      if (opened.failure.error === "approval_required") {
        waiting.push({ name: secret.name })
        activity.push({ secret, outcome: "approval_required" })
      } else if (opened.failure.error === "forbidden") {
        const current = await evaluateOrgSecretAccess({ ...caller, secretId: secret.id })
        activity.push({ secret, outcome: current.ok ? "not_allowed" : current.denial })
      } else {
        activity.push({ secret, outcome: "failed" })
      }
      continue
    }
    if (opened.plaintext.length < BROWSER_PASSWORD_MIN || opened.plaintext.length > BROWSER_PASSWORD_MAX) {
      activity.push({ secret, outcome: "failed" })
      continue
    }
    const { name, login_username: username, secret_version: version } = secret
    const metadata = { name, username, version, label: `${name}: password for ${username}`.slice(0, 80) }
    logins.push(metadata)
    plaintext.push({ ...metadata, value: opened.plaintext })
    activity.push({ secret, outcome: "released" })
  }
  const sealed = plaintext.length === 0 ? null : input.seal({
    v: 1, sessionId: input.sessionId, origin: input.origin, expiresAt: Date.now() + 120_000, logins: plaintext,
  })
  for (const { secret, outcome } of activity) {
    await recordOrgSecretUse({
      organizationId: caller.organizationId,
      secretId: secret.id,
      secretName: secret.name,
      secretType: "web_login",
      memberId: caller.actingMemberId,
      agentId: caller.agentId,
      surface: "cloud",
      target: input.origin,
      outcome,
    })
  }
  return { sealed, logins, waiting }
}
