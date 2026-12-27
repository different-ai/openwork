import type { GatewayRequestProtocol } from "@openwork/types/den/gateway"
import { createExtensionPolicy, type ExtensionPolicy } from "@openwork/types/extension-points"

/** Only the authorized selection and invocation metadata, never the client payload or credentials. */
export type GatewayAdmissionFacts = Readonly<{
  organizationId: string
  orgMembershipId: string
  gatewayProviderId: string
  providerId: string
  modelId: string | null
  accessGrantId: string
  protocol: GatewayRequestProtocol
  stream: boolean
  retry: boolean
}>

export type GatewayAdmissionPolicy = ExtensionPolicy<GatewayAdmissionFacts>

export function createGatewayAdmission(policies: readonly GatewayAdmissionPolicy[] = []) {
  if (policies.length === 0) return
  const policy = createExtensionPolicy<GatewayAdmissionFacts>({ id: "gateway.admission", kind: "policy", version: 1 }, policies)
  return async (facts: GatewayAdmissionFacts, signal: AbortSignal) => {
    const decision = await policy.decide(facts, signal)
    if (decision === "pass") return null
    // Gateway requests have no interactive approval channel.
    return decision === "ask"
      ? { code: "openwork_gateway_approval_required", message: "This model request requires approval. Contact your administrator." }
      : { code: "openwork_gateway_admission_denied", message: "Your organization's Gateway policy blocked this model request." }
  }
}
