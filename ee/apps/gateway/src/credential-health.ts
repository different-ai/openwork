import { and, eq, inArray, isNull, lt, or, sql } from "@openwork-ee/den-db/drizzle"
import { GatewayProviderCredentialTable as table, MemberTable } from "@openwork-ee/den-db"
import { readFeatures } from "@openwork-ee/den-db/organization-features"
import type { GatewayCredentialProblem, GatewayModelError } from "@openwork/types/den/gateway"
import type { GatewayContext } from "./middleware/gateway-auth.js"
import type { GatewayCredential } from "./provider-credentials.js"
import type { GatewayMemberAccessRow } from "./provider-access.js"

export type Observation = {
  identity: GatewayContext
  credentialId: GatewayCredential["id"]
  providerId: typeof table.$inferSelect.gateway_provider_id
  setId: typeof table.$inferSelect.credential_set_id
  revision: string | null
  mode: "member" | "org"
  startedAt: Date
  problem: GatewayCredentialProblem | "model_denied" | null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export function classifyProviderFailure(status: number, body: unknown, kind: GatewayCredential["kind"], awsType?: string | null) {
  if (![400, 401, 402, 403, 404, 429].includes(status)) return null
  const root = isRecord(body) ? body : {}
  const error = isRecord(root.error) ? root.error : root
  const details = Array.isArray(error.details) ? error.details.slice(0, 8).filter(isRecord).map(item => item.reason) : []
  const codes = new Set([error.code, error.type, error.status, error.__type, awsType?.split(":")[0], ...details]
    .filter((value): value is string => typeof value === "string").map(value => value.toLowerCase()))
  const has = (...names: string[]) => names.some(name => codes.has(name))
  const message = typeof error.message === "string" ? error.message.slice(0, 1024).toLowerCase() : ""
  if (has("budget_exceeded", "provider_budget_exceeded", "budgetlimiterror", "rate_limit_exceeded", "rate_limit_error", "tokens", "requests")
    || /\bbudget\b|rate limit|too many requests|per minute|per second/.test(message)) return null
  if (has("model_not_found", "model_access_denied", "model_not_allowed", "deploymentnotfound")
    || /(?:not allowed to access|do not have access to|does not have access to) (?:this |the )?model\b/.test(message)) return "model_denied"
  if (has("insufficient_quota", "insufficient_credits", "insufficient_balance", "credit_balance_too_low", "billing_hard_limit_reached")
    || /credit balance is too low|insufficient credits\b|out of credits\b|account has no credits\b/.test(message)) return "out_of_credit"
  if (status === 429 || status === 404 || status === 402) return null
  if (kind.startsWith("oauth_") || kind === "aws_sso") {
    return has("invalid_token", "token_expired", "expiredtokenexception", "expiredtoken", "unauthenticated", "invalid_grant")
      || /(?:access |bearer |oauth |session )?token (?:has )?expired/.test(message) ? "sign_in_required" : null
  }
  if (kind === "aws_keys" && has("invalidclienttokenid", "unrecognizedclientexception")) return "key_rejected"
  if (kind !== "api_key" && kind !== "api_key_map") return null
  if (has("invalid_api_key", "api_key_invalid", "invalidapikey", "api_key_expired", "api_key_revoked")
    || /\b(?:invalid|incorrect|expired|revoked) (?:x-api-key|api[ _-]?key)\b|\bapi[ _-]?key (?:is |was |has been )?(?:not valid|invalid|revoked|expired)\b/.test(message)) return "key_rejected"
  return null
}

export function failureCode(problem: GatewayCredentialProblem | "model_denied", member: boolean): GatewayModelError {
  if (problem === "model_denied") return "openwork_gateway_model_denied"
  if (problem === "sign_in_required") return "openwork_gateway_sign_in_required"
  return member ? `openwork_gateway_member_${problem}` : `openwork_gateway_${problem}`
}

async function enabled(identity: GatewayContext) {
  const [{ db }, { env }] = await Promise.all([import("./db.js"), import("./env.js")])
  const [member] = await db.$primary.select({ userId: MemberTable.userId }).from(MemberTable).where(and(
    eq(MemberTable.id, identity.orgMembershipId), eq(MemberTable.organizationId, identity.organizationId), isNull(MemberTable.removedAt),
  )).limit(1)
  return !!member?.userId && (await readFeatures(db.$primary, identity.organizationId, env.features, { userId: member.userId })).modelCredentialHealth
}

export async function observeCredential(input: Observation) {
  if (!await enabled(input.identity)) return false
  if (input.problem === "model_denied") return true
  const { db } = await import("./db.js")
  const member = input.mode === "member" ? input.identity.orgMembershipId : null
  await db.update(table).set({
    health_problem: input.problem, health_observed_at: input.startedAt, updated_at: sql`${table.updated_at}`,
  }).where(and(
    eq(table.id, input.credentialId), eq(table.organization_id, input.identity.organizationId), eq(table.status, "active"),
    eq(table.gateway_provider_id, input.providerId), eq(table.credential_set_id, input.setId),
    eq(table.subject, member ?? "org"), member ? eq(table.org_membership_id, member) : isNull(table.org_membership_id),
    input.revision === null ? isNull(table.secretRevision) : eq(table.secretRevision, input.revision),
    or(isNull(table.health_observed_at), lt(table.health_observed_at, input.startedAt)),
  ))
  return true
}

export async function withCredentialHealth(identity: GatewayContext, rows: GatewayMemberAccessRow[]) {
  if (!rows.length) return rows
  const { db } = await import("./db.js")
  const ids = [...new Set(rows.map(row => row.credentialSet.id))]
  const warnings = await db.$primary.select({ setId: table.credential_set_id, provider: table.gateway_provider_id,
    subject: table.subject, problem: table.health_problem }).from(table).where(and(
    eq(table.organization_id, identity.organizationId), eq(table.status, "active"), inArray(table.credential_set_id, ids),
    inArray(table.health_problem, ["key_rejected", "out_of_credit", "sign_in_required"]),
    or(and(eq(table.subject, "org"), isNull(table.org_membership_id)),
      and(eq(table.subject, identity.orgMembershipId), eq(table.org_membership_id, identity.orgMembershipId))),
  ))
  if (!warnings.length || !await enabled(identity)) return rows
  return rows.map(row => {
    const subject = row.credentialSet.credential_mode === "member" ? identity.orgMembershipId : "org"
    const warning = warnings.find(w => w.setId === row.credentialSet.id && w.provider === row.provider.id && w.subject === subject)
    return warning?.problem ? { ...row, problem: warning.problem } : row
  })
}
