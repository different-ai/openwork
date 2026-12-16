import { createHash } from "node:crypto"
import { Resolver } from "node:dns/promises"
import { and, eq } from "@openwork-ee/den-db/drizzle"
import { SsoConnectionTable, SsoProviderTable } from "@openwork-ee/den-db/schema"
import {
  getSsoDomainVerificationChallengeKey,
  SSO_DOMAIN_VERIFICATION_DISCRIMINATOR_LENGTH,
  ssoDomainVerificationLabel,
  ssoDomainVerificationRecord,
  ssoDomainVerificationValueMatches,
  type SsoDomainVerificationRecord,
} from "@openwork-ee/den-sso"
import { auth } from "./auth.js"
import { db } from "./db.js"
import { deploymentSsoTrust } from "./sso-deployment-trust.js"
import { appLogger } from "./observability/logger.js"
import { parseSsoDomains } from "./sso-domains.js"
import { checkRateLimit } from "./utils/rate-limit.js"

type SsoConnection = typeof SsoConnectionTable.$inferSelect

const logger = appLogger.child({ component: "sso-domain-verification" })

const LOOKUP_TIMEOUT_MS = 2_000
const LOOKUP_TRIES = 2
const LOOKUP_DEADLINE_MS = 5_000
const MISPLACED_LOOKUPS_PER_DOMAIN = 8
const MISPLACED_DOMAINS_PER_REQUEST = 3
const CONNECTION_CHECKS_PER_MINUTE = 6
const ORGANIZATION_CHECKS_PER_MINUTE = 20
const RATE_WINDOW_MS = 60_000
const SEEDED_CHALLENGE_TTL_MS = 15 * 60_000

export type SsoDomainTxtLookup = (name: string) => Promise<string[][]>

let txtLookupOverride: SsoDomainTxtLookup | null = null

export function setSsoDomainTxtLookupForTest(lookup: SsoDomainTxtLookup | null) {
  txtLookupOverride = lookup
}

function systemTxtLookup(): SsoDomainTxtLookup {
  const resolver = new Resolver({ timeout: LOOKUP_TIMEOUT_MS, tries: LOOKUP_TRIES })
  return (name) => resolver.resolveTxt(name)
}

export function ssoDomainTxtLookup(): SsoDomainTxtLookup {
  return txtLookupOverride ?? systemTxtLookup()
}

export function ssoDomainVerificationLabelFor(providerId: string) {
  const digest = createHash("sha256").update(`openwork:sso-domain-verification:v1:${providerId}`).digest("hex")
  return ssoDomainVerificationLabel(digest.slice(0, SSO_DOMAIN_VERIFICATION_DISCRIMINATOR_LENGTH))
}

export function ssoDomainVerificationRecordsFor(connection: Pick<SsoConnection, "providerId" | "domain">): SsoDomainVerificationRecord[] {
  const label = ssoDomainVerificationLabelFor(connection.providerId)
  return parseSsoDomains(connection.domain).map((domain) => ssoDomainVerificationRecord(label, domain))
}

export type SsoDomainChallenge = {
  token: string
  expiresAt: Date
  issuedUnderChallengeKeyName: boolean
}

async function readChallenge(connection: Pick<SsoConnection, "providerId" | "domainVerificationToken">, now: Date): Promise<SsoDomainChallenge | null> {
  const context = await auth.$context
  const row = await context.internalAdapter.findVerificationValue(getSsoDomainVerificationChallengeKey(connection.providerId))
  if (!row) return null
  const expiresAt = new Date(row.expiresAt)
  if (!(expiresAt > now)) return null
  return { token: row.value, expiresAt, issuedUnderChallengeKeyName: connection.domainVerificationToken === row.value }
}

export function validSsoDomainVerificationToken(token: string): boolean {
  return token.length >= 32 && token.length <= 255 && !/[^A-Za-z0-9._=-]/.test(token)
}

export async function seedSsoDomainChallenge(connection: Pick<SsoConnection, "providerId">, token: string, now = new Date()): Promise<SsoDomainChallenge> {
  if (!deploymentSsoTrust()) throw new Error("An operator-supplied SSO domain challenge is accepted only from the deployment job.")
  if (!validSsoDomainVerificationToken(token)) throw new Error("Invalid SSO domain verification token.")

  const identifier = getSsoDomainVerificationChallengeKey(connection.providerId)
  const expiresAt = new Date(now.getTime() + SEEDED_CHALLENGE_TTL_MS)
  const { internalAdapter } = await auth.$context
  await internalAdapter.deleteVerificationByIdentifier(identifier)
  try {
    await internalAdapter.createVerificationValue({ identifier, value: token, expiresAt })
  } catch {
    // A failed insert can include its parameters in the database error.
    throw new Error("Could not store the SSO domain verification challenge.")
  }
  return { token, expiresAt, issuedUnderChallengeKeyName: false }
}

export type SsoDomainChallengeOutcome =
  | { ok: true; challenge: SsoDomainChallenge }
  | { ok: false; message: string }

export async function ensureSsoDomainChallenge(connection: SsoConnection, headers: Headers, now = new Date()): Promise<SsoDomainChallengeOutcome> {
  try {
    await auth.api.requestDomainVerification({ body: { providerId: connection.providerId }, headers })
  } catch (error) {
    return { ok: false, message: error instanceof Error && error.message ? error.message : "Could not request a domain verification value." }
  }
  const challenge = await readChallenge(connection, now)
  return challenge ? { ok: true, challenge } : { ok: false, message: "Could not request a domain verification value." }
}

export type SsoDomainCheckStatus = "verified" | "not_found" | "wrong_value" | "misplaced" | "lookup_failed"

export type SsoDomainCheck = {
  domain: string
  status: SsoDomainCheckStatus
  dnsName: string
  publishedName: string | null
  message: string
}

type TxtAnswer = { state: "records"; records: string[] } | { state: "absent" } | { state: "failed" }

function errorCode(error: unknown) {
  return typeof error === "object" && error !== null && "code" in error && typeof error.code === "string" ? error.code : ""
}

async function readTxt(lookup: SsoDomainTxtLookup, name: string): Promise<TxtAnswer> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error("lookup deadline"), { code: "ETIMEOUT" })), LOOKUP_DEADLINE_MS)
  })
  try {
    const records = (await Promise.race([lookup(name), deadline])).map((chunks) => chunks.join(""))
    return records.length > 0 ? { state: "records", records } : { state: "absent" }
  } catch (error) {
    const code = errorCode(error)
    return code === "ENOTFOUND" || code === "ENODATA" ? { state: "absent" } : { state: "failed" }
  } finally {
    clearTimeout(timer)
  }
}

type Misplacement = { publishedName: string; message: string }

function misplacedCandidates(label: string, record: SsoDomainVerificationRecord): Misplacement[] {
  const [own, ...parents] = record.hosts
  const candidates: Misplacement[] = [{
    publishedName: record.domain,
    message: `The value is published on ${record.domain} itself. Move it to the Host ${own?.host ?? label}, so the record is at ${record.dnsName}.`,
  }]
  for (const entry of record.hosts) {
    candidates.push({
      publishedName: `${record.dnsName}.${entry.zone}`,
      message: `The value is published at ${record.dnsName}.${entry.zone}: the domain was added twice. Your DNS provider adds ${entry.zone} for you, so enter only ${entry.host} as the Host.`,
    })
  }
  for (const parent of parents) {
    candidates.push({
      publishedName: `${label}.${parent.zone}`,
      message: `The value is published at ${label}.${parent.zone}, but it has to be at ${record.dnsName}. In the ${parent.zone} zone, enter ${parent.host} as the Host.`,
    })
  }
  return candidates.slice(0, MISPLACED_LOOKUPS_PER_DOMAIN)
}

async function findMisplacement(lookup: SsoDomainTxtLookup, label: string, record: SsoDomainVerificationRecord, token: string): Promise<Misplacement | null> {
  const candidates = misplacedCandidates(label, record)
  const answers = await Promise.all(candidates.map((candidate) => readTxt(lookup, candidate.publishedName)))
  const index = answers.findIndex((answer) => answer.state === "records" && answer.records.some((value) => ssoDomainVerificationValueMatches(value, token)))
  return index >= 0 ? candidates[index] ?? null : null
}

type DomainLookupResult = { record: SsoDomainVerificationRecord; status: Exclude<SsoDomainCheckStatus, "misplaced"> }

async function lookUpDomain(lookup: SsoDomainTxtLookup, input: { label: string; challengeKey: string; domain: string; challenge: SsoDomainChallenge }): Promise<DomainLookupResult> {
  const record = ssoDomainVerificationRecord(input.label, input.domain)
  const names = input.challenge.issuedUnderChallengeKeyName ? [record.dnsName, `${input.challengeKey}.${input.domain}`] : [record.dnsName]
  const keys = input.challenge.issuedUnderChallengeKeyName ? [input.challengeKey] : []
  const answers = await Promise.all(names.map((name) => readTxt(lookup, name)))
  if (answers.some((answer) => answer.state === "records" && answer.records.some((value) => ssoDomainVerificationValueMatches(value, input.challenge.token, keys)))) {
    return { record, status: "verified" }
  }
  if (answers.some((answer) => answer.state === "records")) return { record, status: "wrong_value" }
  return { record, status: answers.some((answer) => answer.state === "failed") ? "lookup_failed" : "not_found" }
}

function checkMessage(status: Exclude<SsoDomainCheckStatus, "misplaced">, dnsName: string) {
  switch (status) {
    case "verified": return "Verified."
    case "wrong_value": return `A TXT record exists at ${dnsName}, but its value is not this connection's current verification value. Replace its value with the one shown here.`
    case "lookup_failed": return `OpenWork could not look up ${dnsName} right now. This is a DNS lookup problem, not a wrong record. Try again in a few minutes.`
    default: return `No TXT record was found at ${dnsName}. If you just added it, DNS can take a while to show the change: wait, then verify again.`
  }
}

export async function checkSsoDomains(input: { providerId: string; domains: readonly string[]; challenge: SsoDomainChallenge; lookup: SsoDomainTxtLookup }): Promise<SsoDomainCheck[]> {
  const label = ssoDomainVerificationLabelFor(input.providerId)
  const challengeKey = getSsoDomainVerificationChallengeKey(input.providerId)
  const results = await Promise.all(input.domains.map((domain) => lookUpDomain(input.lookup, { label, challengeKey, domain, challenge: input.challenge })))
  const explain = new Set(results.filter((result) => result.status === "not_found").slice(0, MISPLACED_DOMAINS_PER_REQUEST))
  return Promise.all(results.map(async (result): Promise<SsoDomainCheck> => {
    const base = { domain: result.record.domain, dnsName: result.record.dnsName }
    const misplaced = explain.has(result) ? await findMisplacement(input.lookup, label, result.record, input.challenge.token) : null
    if (misplaced) return { ...base, status: "misplaced", publishedName: misplaced.publishedName, message: misplaced.message }
    return { ...base, status: result.status, publishedName: null, message: checkMessage(result.status, result.record.dnsName) }
  }))
}

export async function previewSsoDomainRecords(input: { providerId: string; domains: readonly string[]; token: string; lookup?: SsoDomainTxtLookup }): Promise<SsoDomainCheck[]> {
  return checkSsoDomains({
    providerId: input.providerId,
    domains: input.domains,
    challenge: { token: input.token, expiresAt: new Date("9999-12-31T23:59:59.999Z"), issuedUnderChallengeKeyName: false },
    lookup: input.lookup ?? ssoDomainTxtLookup(),
  })
}

export type SsoDomainVerificationOutcome =
  | { ok: true }
  | { ok: false; reason: "rate_limited"; retryAfterSeconds: number; message: string }
  | { ok: false; reason: "challenge_expired"; message: string; challenge: SsoDomainChallenge | null }
  | { ok: false; reason: "not_verified"; message: string; domains: SsoDomainCheck[] }
  | { ok: false; reason: "connection_changed"; message: string }

const CONNECTION_CHANGED = "This connection changed while its domain was being checked. Reload it, then verify again."

function summary(domains: SsoDomainCheck[]) {
  const pending = domains.filter((check) => check.status !== "verified")
  if (domains.length === 1) return pending[0]?.message ?? "The domain could not be verified."
  return `${pending.length} of ${domains.length} domains are not verified yet: ${pending.map((check) => check.domain).join(", ")}. Every domain needs its own TXT record with the same value.`
}

export async function verifySsoConnectionDomains(connection: SsoConnection, headers: Headers, now = new Date()): Promise<SsoDomainVerificationOutcome> {
  const [provider] = await db.$primary.select().from(SsoProviderTable)
    .where(and(eq(SsoProviderTable.providerId, connection.providerId), eq(SsoProviderTable.organizationId, connection.organizationId)))
    .limit(1)
  if (!provider) return { ok: false, reason: "connection_changed", message: CONNECTION_CHANGED }
  if (provider.domainVerified) return { ok: true }

  const limits: Array<{ key: string; limit: number }> = [
    { key: `sso-domain-verify:connection:${connection.id}`, limit: CONNECTION_CHECKS_PER_MINUTE },
    { key: `sso-domain-verify:organization:${connection.organizationId}`, limit: ORGANIZATION_CHECKS_PER_MINUTE },
  ]
  for (const { key, limit } of limits) {
    const retryAfterSeconds = await checkRateLimit(key, limit, RATE_WINDOW_MS, now.getTime())
    if (retryAfterSeconds !== null) {
      return { ok: false, reason: "rate_limited", retryAfterSeconds, message: "Too many verification attempts. DNS changes take time to appear: wait a minute, then verify again." }
    }
  }

  const challenge = await readChallenge(connection, now)
  if (!challenge) {
    const issued = await ensureSsoDomainChallenge(connection, headers, now)
    return {
      ok: false,
      reason: "challenge_expired",
      challenge: issued.ok ? issued.challenge : null,
      message: issued.ok
        ? "The previous verification value expired. Replace the TXT record's value with the new one shown here, then verify again."
        : "The verification value expired. Request a new one, replace the TXT record's value with it, then verify again.",
    }
  }

  const domains = parseSsoDomains(provider.domain)
  const checks = await checkSsoDomains({ providerId: provider.providerId, domains, challenge, lookup: ssoDomainTxtLookup() })
  logger.info("sso domain check", {
    organization_id: connection.organizationId,
    sso_connection_id: connection.id,
    domains: checks.length,
    verified: checks.filter((check) => check.status === "verified").length,
    statuses: [...new Set(checks.map((check) => check.status))].sort().join(","),
  })
  if (checks.length === 0 || checks.some((check) => check.status !== "verified")) {
    return { ok: false, reason: "not_verified", message: summary(checks), domains: checks }
  }

  const current = await readChallenge(connection, new Date())
  if (!current || current.token !== challenge.token) return { ok: false, reason: "connection_changed", message: CONNECTION_CHANGED }
  const committed = await db.transaction(async (tx) => {
    const [lockedConnection] = await tx.select({ providerId: SsoConnectionTable.providerId, domain: SsoConnectionTable.domain })
      .from(SsoConnectionTable)
      .where(and(eq(SsoConnectionTable.id, connection.id), eq(SsoConnectionTable.organizationId, connection.organizationId)))
      .limit(1)
      .for("update")
    const [lockedProvider] = await tx.select({ id: SsoProviderTable.id, domain: SsoProviderTable.domain, domainVerified: SsoProviderTable.domainVerified })
      .from(SsoProviderTable)
      .where(and(eq(SsoProviderTable.providerId, provider.providerId), eq(SsoProviderTable.organizationId, connection.organizationId)))
      .limit(1)
      .for("update")
    if (!lockedConnection || !lockedProvider || lockedProvider.id !== provider.id) return false
    if (lockedConnection.providerId !== connection.providerId || lockedConnection.domain !== connection.domain || lockedProvider.domain !== provider.domain) return false
    if (!lockedProvider.domainVerified) {
      await tx.update(SsoProviderTable).set({ domainVerified: true }).where(eq(SsoProviderTable.id, lockedProvider.id))
    }
    await tx.update(SsoConnectionTable).set({ domainVerificationToken: null }).where(eq(SsoConnectionTable.id, connection.id))
    return true
  })
  if (!committed) return { ok: false, reason: "connection_changed", message: CONNECTION_CHANGED }

  const context = await auth.$context
  await context.internalAdapter.deleteVerificationByIdentifier(getSsoDomainVerificationChallengeKey(provider.providerId)).catch((error: unknown) => {
    logger.warn("used sso domain challenge was not removed", { sso_connection_id: connection.id, error })
  })
  return { ok: true }
}
