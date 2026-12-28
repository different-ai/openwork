import { createExtensionKit } from "@openwork/types/extension-points"
import type { GatewayAdmissionPolicy, ManagedAdmissionPolicy } from "../admission.js"
import type { GatewayTranslatorBindingV1 } from "../auto-router/handler.js"
import type { GatewayPriceBinding } from "../price-bindings.js"
import type { GatewayChatCodec } from "../chat-codecs.js"
import type { GatewayTranscription } from "../transcription.js"
import type { GatewayModelPolicy } from "../model-access.js"
import type { SmartSelector } from "../auto-router/selector.js"

export const { defineExtension, compose } = createExtensionKit<{
  "gateway.admission": GatewayAdmissionPolicy
  "gateway.managedAdmission": ManagedAdmissionPolicy
  "gateway.translator": GatewayTranslatorBindingV1
  "gateway.price": GatewayPriceBinding
  "gateway.chatCodec": GatewayChatCodec
  "gateway.transcription": GatewayTranscription
  "gateway.modelAccess": GatewayModelPolicy
  "gateway.smartSelector": SmartSelector
}>({
  "gateway.admission": "policy",
  "gateway.managedAdmission": "policy",
  "gateway.translator": "provider",
  "gateway.price": "provider",
  "gateway.chatCodec": "provider",
  "gateway.transcription": "provider",
  "gateway.modelAccess": "policy",
  "gateway.smartSelector": "provider",
})
