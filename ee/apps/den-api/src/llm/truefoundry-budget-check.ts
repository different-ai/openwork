import { TRUEFOUNDRY_ADMIN_CREDENTIAL_SUBJECT } from "@openwork-ee/gateway-catalog"
import { createInferenceEgressFetch } from "@openwork-ee/gateway-upstreams"
import { and, eq, isNull } from "@openwork-ee/den-db/drizzle"
import { GatewayCredentialSetTable, GatewayProviderCredentialTable } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { trueFoundryBudgetPresenceSchema, type TrueFoundryBudgetPresence } from "@openwork/types/den/gateway"
import { z } from "zod"
import { db } from "../db.js"
import type { GatewayProvider } from "./gateway-matrix.js"
import { readTrueFoundrySettings } from "./truefoundry-settings.js"

const limits = z.object({
  cost_per_day: z.number().nullish(), cost_per_week: z.number().nullish(), cost_per_month: z.number().nullish(),
  cost_per_quarter: z.number().nullish(), cost_per_lifetime: z.number().nullish(),
}).refine((value) => Object.values(value).some((amount) => typeof amount === "number" && amount >= 0))
const budgetList = z.object({ data: z.array(z.object({ manifest: z.object({ mode: z.enum(["enforce", "audit", "soft_enforce"]), limits }) })).max(5000) })
const unavailable = (reason: Extract<TrueFoundryBudgetPresence, { status: "unavailable" }>["reason"]): TrueFoundryBudgetPresence => ({ status: "unavailable", reason })

export async function checkTrueFoundryBudgetPresence(controlPlaneUrl: string, key: string, fetchImpl = createInferenceEgressFetch(), signal = AbortSignal.timeout(5000)): Promise<TrueFoundryBudgetPresence> {
  try {
    const response = await fetchImpl(new URL("/api/svc/v1/llm-gateway/budgets", controlPlaneUrl), {
      method: "GET", headers: { authorization: `Bearer ${key}`, accept: "application/json" }, redirect: "error", signal,
    })
    if (!response.ok) {
      await response.body?.cancel()
      return unavailable(response.status === 401 || response.status === 403 ? "denied" : "request_failed")
    }
    const reader = response.body?.getReader()
    if (!reader) return unavailable("invalid_response")
    const decoder = new TextDecoder()
    let bytes = 0
    let text = ""
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      bytes += chunk.value.byteLength
      if (bytes > 1024 * 1024) {
        await reader.cancel()
        return unavailable("invalid_response")
      }
      text += decoder.decode(chunk.value, { stream: true })
    }
    let body: unknown
    try { body = JSON.parse(text + decoder.decode()) } catch { return unavailable("invalid_response") }
    const parsed = budgetList.safeParse(body)
    if (!parsed.success) return unavailable("invalid_response")
    const counts = { enforce: 0, audit: 0, soft_enforce: 0 }
    for (const { manifest } of parsed.data.data) counts[manifest.mode]++
    return trueFoundryBudgetPresenceSchema.parse({ status: "checked", ...counts })
  } catch {
    return unavailable(signal.aborted ? "timeout" : "request_failed")
  }
}

export async function checkStoredTrueFoundryBudgets(provider: GatewayProvider): Promise<TrueFoundryBudgetPresence> {
  const settings = readTrueFoundrySettings(provider.settings)
  if (!settings) return unavailable("key_missing")
  const setId = normalizeDenTypeId("gatewayCredentialSet", settings.credentialSetId)
  const credential = GatewayProviderCredentialTable
  const set = GatewayCredentialSetTable
  const [row] = await db.$primary.select({ key: credential.secret }).from(credential)
    .innerJoin(set, eq(set.id, credential.credential_set_id))
    .where(and(eq(credential.organization_id, provider.organization_id), eq(credential.gateway_provider_id, provider.id),
      eq(credential.credential_set_id, setId), eq(set.status, "active"), eq(credential.status, "active"),
      eq(credential.kind, "api_key"), eq(credential.subject, TRUEFOUNDRY_ADMIN_CREDENTIAL_SUBJECT), isNull(credential.org_membership_id)))
    .limit(1)
  if (!row?.key.trim() || row.key === "{}") return unavailable("key_missing")
  return checkTrueFoundryBudgetPresence(settings.controlPlaneUrl, row.key)
}
