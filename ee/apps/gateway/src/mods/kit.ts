import { createExtensionKit } from "@openwork/types/extension-points"
import type { GatewayAdmissionPolicy, ManagedAdmissionPolicy } from "../admission.js"
import type { GatewayTranslatorBindingV1 } from "../auto-router/handler.js"

export const { defineExtension, compose } = createExtensionKit<{
  "gateway.admission": GatewayAdmissionPolicy
  "gateway.managedAdmission": ManagedAdmissionPolicy
  "gateway.translator": GatewayTranslatorBindingV1
}>({
  "gateway.admission": "policy",
  "gateway.managedAdmission": "policy",
  "gateway.translator": "provider",
})
