import { isDenTypeId } from "@openwork-ee/utils/typeid"
import { gatewayCustomCostSchema } from "@openwork/types/den/gateway-custom-providers"
import { createExtensionBindings } from "@openwork/types/extension-points"
import { z } from "zod"
import { fixedModelPricing, readModelPrice, type PricingCatalog } from "./pricing.js"

const maxRate = Math.floor(Number.MAX_SAFE_INTEGER / (5 * (2 ** 31 - 1)))
const priceBinding = z.strictObject({
  version: z.literal(1),
  organizationId: z.string().refine(id => isDenTypeId("organization", id)),
  inferenceProviderId: z.string().refine(id => isDenTypeId("inferenceProvider", id)),
  providerId: z.enum(["openwork-custom", "litellm"]),
  modelId: z.string().min(1).max(255).refine(id => id.trim() === id),
  revision: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/),
  usdPerMillion: gatewayCustomCostSchema.required({ input: true, output: true }).refine(
    cost => Object.values(cost).every(rate => rate !== undefined && rate <= maxRate) && cost.input > 0 && cost.output > 0,
  ),
})

export type GatewayPriceBinding = Readonly<z.infer<typeof priceBinding>>
type Selection = { organizationId: string; inferenceProviderId: string; providerId: string; modelId: string }

function priceKey({ organizationId, inferenceProviderId, providerId, modelId }: Selection) {
  return JSON.stringify([organizationId, inferenceProviderId, providerId, modelId])
}

export function createGatewayPrices(bindings: readonly GatewayPriceBinding[]) {
  const prices = createExtensionBindings<PricingCatalog>(
    { id: "gateway.price", version: 1, kind: "provider" },
    bindings.map(input => {
      const result = priceBinding.safeParse(input)
      if (!result.success) throw new Error("Invalid gateway.price binding")
      const binding = result.data
      const price = readModelPrice({ cost: binding.usdPerMillion })
      if (!price) throw new Error("Invalid gateway.price rates")
      const value = {
        ...fixedModelPricing(binding.providerId, binding.modelId, Object.freeze(price)),
        operatorRevision: binding.revision,
      }
      return { version: binding.version, key: priceKey(binding), value: Object.freeze(value) }
    }),
  )
  return (selection: Selection, config: unknown): PricingCatalog => {
    if (config && typeof config === "object" && !Array.isArray(config) && !Object.hasOwn(config, "cost")) {
      const fallback = prices.get(priceKey(selection))
      if (fallback) return fallback
    }
    return fixedModelPricing(selection.providerId, selection.modelId, readModelPrice(config))
  }
}
