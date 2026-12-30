import { isLiteLlmProviderId, isTrueFoundryProviderId } from "@openwork-ee/gateway-catalog"
import type { GatewayProviderSummary } from "@openwork/types/den/gateway"
import { z } from "zod"
import { effectiveGatewaySummaryGrants, gatewaySummary, readGatewaySummaries, type GatewayMemberId, type GatewayProvider } from "./gateway-matrix.js"
import { scheduleLiteLlmProvisioning } from "./litellm-issued.js"
import { scheduleTrueFoundryProvisioning } from "./truefoundry-sync.js"

export const inventoryQuery = z.object({
  scope: z.enum(["usable", "manageable"]).default("usable"),
  provision: z.enum(["true", "false"]).optional().describe("Set to false to list usable providers without scheduling LiteLLM or TrueFoundry member provisioning. Defaults to true for usable providers. Management reads never provision."),
})

export async function listInventory(input: {
  query: z.infer<typeof inventoryQuery>
  providers: GatewayProvider[]
  organizationId: GatewayProvider["organization_id"]
  memberId: GatewayMemberId
  managerDetails: boolean
  baseUrl: string
}) {
  const { query, organizationId, memberId, managerDetails, baseUrl } = input
  const manage = query.scope === "manageable"
  const passive = !manage && query.provision === "false"
  const providers = input.providers.filter(provider => manage || provider.status === "active")
  const reads = await readGatewaySummaries({ identities: managerDetails, manage, memberId, organizationId, providers, primary: passive })
  const summaries: GatewayProviderSummary[] = []
  for (const provider of providers) {
    if (!manage) {
      if (!effectiveGatewaySummaryGrants(provider, memberId, reads).length) continue
      if (!passive) {
        if (isLiteLlmProviderId(provider.provider_id)) scheduleLiteLlmProvisioning(provider, memberId)
        if (isTrueFoundryProviderId(provider.provider_id)) scheduleTrueFoundryProvisioning(provider, memberId)
      }
    }
    summaries.push(await gatewaySummary(provider, memberId, baseUrl, manage, { managerDetails }, reads))
  }
  return summaries
}
