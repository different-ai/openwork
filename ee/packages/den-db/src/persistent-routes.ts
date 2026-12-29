import { open } from "node:fs/promises"
import { isAbsolute } from "node:path"
import { isDenTypeId } from "@openwork-ee/utils/typeid"

export type PersistentGatewayRoute = {
  organizationId: string
  orgMembershipId: string
  gatewayProviderId: string
  modelGroupId: string
  credentialSetId: string
  modelId: string
  endpoint: string
}

type Rule = Omit<PersistentGatewayRoute, "orgMembershipId"> & { orgMembershipId?: string }

function validRule(value: unknown): value is Rule {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const keys = ["organizationId", "orgMembershipId", "gatewayProviderId", "modelGroupId", "credentialSetId", "modelId", "endpoint"]
  if (Object.keys(value).some(key => !keys.includes(key))) return false
  if (!("organizationId" in value && isDenTypeId("organization", value.organizationId)
    && "gatewayProviderId" in value && isDenTypeId("inferenceProvider", value.gatewayProviderId)
    && "modelGroupId" in value && isDenTypeId("gatewayModelGroup", value.modelGroupId)
    && "credentialSetId" in value && isDenTypeId("gatewayCredentialSet", value.credentialSetId)
    && "modelId" in value && value.modelId === "gpt-6.3-astra"
    && "endpoint" in value && typeof value.endpoint === "string")) return false
  if ("orgMembershipId" in value && !isDenTypeId("member", value.orgMembershipId)) return false
  const url = new URL(value.endpoint)
  return url.protocol === "https:" && !url.username && !url.password && url.href === value.endpoint
    && !url.hostname.includes("*") && !url.href.includes("?") && !url.href.includes("#")
    && url.pathname.endsWith("/responses")
}

// The optional reviewed value is supplied only by the verified installation,
// after customerModelRoute has established ownership against the primary DB.
export async function persistentGatewayRoute(input: PersistentGatewayRoute,
  reviewed?: Omit<PersistentGatewayRoute, "organizationId" | "orgMembershipId">): Promise<boolean> {
  if (reviewed) return reviewed.gatewayProviderId === input.gatewayProviderId && reviewed.modelGroupId === input.modelGroupId
    && reviewed.credentialSetId === input.credentialSetId && reviewed.modelId === input.modelId && reviewed.endpoint === input.endpoint
  const path = process.env.OPENWORK_PERSISTENT_ROUTES_FILE
  if (!path || !isAbsolute(path) || !isDenTypeId("member", input.orgMembershipId)) return false
  try {
    const file = await open(path, "r")
    try {
      const stat = await file.stat()
      if (!stat.isFile() || stat.size > 1_048_576) return false
      const rules: unknown = JSON.parse(await file.readFile("utf8"))
      if (!Array.isArray(rules) || !rules.every(validRule)) return false
      const matches = rules.filter(rule => rule.organizationId === input.organizationId
        && (!rule.orgMembershipId || rule.orgMembershipId === input.orgMembershipId)
        && rule.gatewayProviderId === input.gatewayProviderId && rule.modelGroupId === input.modelGroupId
        && rule.credentialSetId === input.credentialSetId && rule.modelId === input.modelId && rule.endpoint === input.endpoint)
      return matches.length === 1
    } finally {
      await file.close()
    }
  } catch {
    return false
  }
}
