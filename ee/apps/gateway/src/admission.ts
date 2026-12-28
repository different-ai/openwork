import type { GatewayRequestProtocol } from "@openwork/types/den/gateway"
import { createExtensionPolicy, type ExtensionPolicy } from "@openwork/types/extension-points"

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
  operation?: "transcription"
}>

export type GatewayAdmissionPolicy = ExtensionPolicy<GatewayAdmissionFacts>

export type ManagedAdmissionFacts = Readonly<{
  organizationId: string
  orgMembershipId: string
  modelId: string
  upstreamModel: string
  stream: boolean
}>
export type ManagedAdmissionPolicy = ExtensionPolicy<ManagedAdmissionFacts>

export function createGatewayAdmission(policies: readonly GatewayAdmissionPolicy[] = []) {
  return createAdmission("gateway.admission", policies)
}

export function createManagedAdmission(policies: readonly ManagedAdmissionPolicy[]) {
  return createAdmission("gateway.managedAdmission", policies)
}

function createAdmission<T extends object>(id: string, policies: readonly ExtensionPolicy<T>[]) {
  if (policies.length === 0) return
  const policy = createExtensionPolicy<T>({ id, kind: "policy", version: 1 }, policies)
  return async (facts: T, signal: AbortSignal) => {
    const decision = await policy.decide(facts, signal)
    if (decision === "pass") return null
    return decision === "ask"
      ? { code: "openwork_gateway_approval_required", message: "This model request requires approval. Contact your administrator." }
      : { code: "openwork_gateway_admission_denied", message: "Your organization's Gateway policy blocked this model request." }
  }
}
