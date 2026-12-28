import { createExtensionPolicy, type ExtensionPolicy } from "@openwork/types/extension-points"
import type { GatewayContext } from "./middleware/gateway-auth.js"
import type { GatewayAccessRow } from "./provider-access.js"

export type GatewayModelFacts = Readonly<{
  organizationId: string
  orgMembershipId: string
  keySource: GatewayContext["keySource"]
  gatewayProviderId: string
  modelId: string
}>

export type GatewayModelPolicy = ExtensionPolicy<GatewayModelFacts>

export function createGatewayModelAccess(policies: readonly GatewayModelPolicy[]) {
  if (!policies.length) return
  const policy = createExtensionPolicy<GatewayModelFacts>({ id: "gateway.modelAccess", version: 1, kind: "policy" }, policies)

  async function permits(identity: GatewayContext, gatewayProviderId: string, modelId: string | null, signal: AbortSignal) {
    if (!modelId || !gatewayProviderId || !identity.orgMembershipId) return false
    const { organizationId, orgMembershipId, keySource } = identity
    return await policy.decide({ organizationId, orgMembershipId, keySource, gatewayProviderId, modelId }, signal) === "pass"
  }

  async function visible<T extends GatewayAccessRow>(identity: GatewayContext, rows: T[], parent: AbortSignal) {
    const deadline = performance.now() + 1000
    const signal = AbortSignal.any([parent, AbortSignal.timeout(1000)])
    const key = (row: T) => JSON.stringify([row.grant.gateway_provider_id, row.model?.model_id])
    const unique = new Map<string, T>()
    for (const row of rows) {
      if (row.model && row.model.gateway_provider_id === row.grant.gateway_provider_id) unique.set(key(row), row)
    }
    const entries = [...unique]
    const allowed = new Set<string>()
    for (let start = 0; start < entries.length; start += 8) {
      if (signal.aborted || performance.now() >= deadline) return []
      await Promise.all(entries.slice(start, start + 8).map(async ([id, row]) => {
        if (await permits(identity, row.grant.gateway_provider_id, row.model?.model_id ?? null, signal)) allowed.add(id)
      }))
    }
    return signal.aborted || performance.now() >= deadline ? [] : rows.filter(row =>
      row.model?.gateway_provider_id === row.grant.gateway_provider_id && allowed.has(key(row)))
  }
  return { permits, visible }
}
