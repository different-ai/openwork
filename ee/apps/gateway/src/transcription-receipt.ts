import { GatewayRequestLogTable as logs } from "@openwork-ee/den-db"
import { and, eq } from "@openwork-ee/den-db/drizzle"
import type { GatewayAccessScope, LoadGatewayAccess } from "./provider-access.js"
import type { GatewayRequestLogRow } from "./request-log.js"
import type { createTranscriptions, GatewayTranscription } from "./transcription.js"

export const receiptPrefix = "extensions/v1/audio/receipts/"
export type LoadTranscriptionLog = (scope: GatewayAccessScope, requestId: string) => Promise<GatewayRequestLogRow | undefined>

export const loadTranscriptionLogFromDb: LoadTranscriptionLog = async (scope, requestId) => {
  const { db } = await import("./db.js")
  const [row] = await db.$primary.select().from(logs).where(and(
    eq(logs.openwork_request_id, requestId), eq(logs.route, "org_provider"),
    eq(logs.organization_id, scope.organizationId), eq(logs.org_membership_id, scope.orgMembershipId),
    eq(logs.gateway_provider_id, scope.gatewayProviderId),
    scope.keySource === "member" ? eq(logs.gateway_key_id, scope.gatewayKeyId) : eq(logs.gateway_api_key_id, scope.gatewayKeyId),
  )).limit(1)
  return row
}

type ReceiptRequest = {
  scope: GatewayAccessScope
  requestId: string
  signal: AbortSignal
  load: LoadTranscriptionLog
  access: LoadGatewayAccess
  resolve: ReturnType<typeof createTranscriptions>
  delivery?: { write: Promise<void>; binding: GatewayTranscription; grantId: string }
}

export async function readTranscriptionReceipt(input: ReceiptRequest) {
  const { scope, requestId, delivery } = input
  if (input.signal.aborted || !/^[0-9a-f]{32}$/.test(requestId)) return null
  const signal = AbortSignal.any([input.signal, AbortSignal.timeout(5000)])
  async function read() {
    if (delivery) await delivery.write
    if (signal.aborted) return null
    const row = await input.load(scope, requestId)
    if (signal.aborted || !row?.completed_at || row.openwork_request_id !== requestId || row.route !== "org_provider"
      || row.organization_id !== scope.organizationId || row.org_membership_id !== scope.orgMembershipId
      || row.gateway_provider_id !== scope.gatewayProviderId || row.upstream_provider_id !== "openwork-custom"
      || row.gateway_key_id !== (scope.keySource === "member" ? scope.gatewayKeyId : null)
      || row.gateway_api_key_id !== (scope.keySource === "api_key" ? scope.gatewayKeyId : null)
      || row.method !== "POST" || row.protocol !== "passthrough" || !row.upstream_model || !row.access_grant_id
      || row.metadata?.gateway_usage_pending === true || row.metadata?.cost_source !== "transcription_fee"
      || !["ok", "upstream_error", "client_aborted"].includes(row.outcome)) return null
    const binding = input.resolve({
      organizationId: scope.organizationId, inferenceProviderId: scope.gatewayProviderId, modelId: row.upstream_model,
    })
    if (!binding || row.metadata.transcription_revision !== binding.revision
      || row.metadata.clip_price_micro_usd !== binding.priceMicroUsd || row.cost_micro_usd !== binding.priceMicroUsd) return null
    if (delivery && (binding !== delivery.binding || row.access_grant_id !== delivery.grantId
      || row.outcome !== "ok" || row.status !== 200 || row.metadata.cost_complete !== true)) return null
    const rows = await input.access(scope, "primary")
    if (signal.aborted || !rows.some(({ grant, group, model, credentialSet }) =>
      grant.id === row.access_grant_id && grant.gateway_provider_id === scope.gatewayProviderId
      && group.id === row.model_group_id && group.profile === null && credentialSet.id === row.credential_set_id
      && model?.gateway_provider_id === scope.gatewayProviderId && model.model_id === binding.modelId)) return null
    return { requestId, revision: binding.revision, priceMicroUsd: binding.priceMicroUsd, outcome: row.outcome }
  }
  let stop: (() => void) | undefined
  const cancelled = new Promise<null>(resolve => {
    stop = () => resolve(null)
    signal.addEventListener("abort", stop, { once: true })
  })
  try {
    return await Promise.race([read(), cancelled])
  } catch {
    return null
  } finally {
    if (stop) signal.removeEventListener("abort", stop)
  }
}
