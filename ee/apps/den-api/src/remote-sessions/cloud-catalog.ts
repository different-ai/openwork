import { parseGatewayModelAlias } from "@openwork-ee/gateway-catalog"
import { cloudChatModelIdSchema, type CloudChatModel } from "@openwork/types/den/remote-sessions"
import { cloudAgentGatewayCatalogModels, type CloudAgentGatewayActor } from "../workbot/gateway-model.js"

export function createCloudChatCatalog({ configuredModelId, gatewayModels }: {
  configuredModelId: () => string | undefined
  gatewayModels: typeof cloudAgentGatewayCatalogModels
}) {
  return async (scope: CloudAgentGatewayActor): Promise<{ modelId: string; models: CloudChatModel[] }> => {
    const selection = cloudChatModelIdSchema.safeParse(configuredModelId()?.trim())
    if (!selection.success) throw new Error("cloud_model_not_configured")
    const configured = selection.data
    if (!configured.startsWith("gwm_")) {
      return { modelId: configured, models: [{ id: configured, name: configured, protocol: "openai" }] }
    }

    const target = parseGatewayModelAlias(configured)
    if (!target) throw new Error("cloud_model_not_configured")
    const models = (await gatewayModels(scope)).map(({ id, name, provider, protocol }) => ({ id, name, provider, protocol }))
    if (models.some(({ id }) => id === configured)) return { modelId: configured, models }

    const matches = models.filter(({ id }) => {
      const candidate = parseGatewayModelAlias(id)
      return candidate?.modelGroupId === target.modelGroupId && candidate.gatewayProviderModelId === target.gatewayProviderModelId
    })
    const [match] = matches
    if (matches.length !== 1 || !match) throw new Error("cloud_model_unavailable")
    return { modelId: match.id, models }
  }
}

export const cloudChatCatalog = createCloudChatCatalog({
  configuredModelId: () => process.env.OPENWORK_CHAT_MODEL_ID,
  gatewayModels: cloudAgentGatewayCatalogModels,
})
