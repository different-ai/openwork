import { createExtensionKit } from "@openwork/types/extension-points"
import type { GatewayAdmissionPolicy } from "../admission.js"
import type { GatewayTranslatorBindingV1 } from "../auto-router/handler.js"
import type { GatewayPriceBinding } from "../price-bindings.js"

export const { defineExtension, compose } = createExtensionKit<{
  "gateway.admission": GatewayAdmissionPolicy
  "gateway.translator": GatewayTranslatorBindingV1
  "gateway.price": GatewayPriceBinding
}>({
  "gateway.admission": "policy",
  "gateway.translator": "provider",
  "gateway.price": "provider",
})
