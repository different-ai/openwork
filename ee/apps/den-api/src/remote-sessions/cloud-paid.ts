import { and, eq, isNotNull, isNull } from "@openwork-ee/den-db/drizzle"
import { AuthUserTable, InferenceOrgUpstreamProviderKeyTable, MemberTable, OrganizationTable } from "@openwork-ee/den-db/schema"
import { parseGatewayModelAlias } from "@openwork-ee/gateway-catalog"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { freeInferenceOrganizationAllowed, INFERENCE_MODEL_ALIASES } from "@openwork/types/den/inference"
import { evaluateManagedModelsPolicy } from "@openwork/types/den/managed-models-policy"
import { db } from "../db.js"
import { env } from "../env.js"
import { ensureMemberInferenceKey, readInferenceMetadata } from "../inference.js"
import { assertFundedUserAllowed } from "../openai-safety/account-suspensions.js"
import type { CloudAgentGatewayActor } from "../workbot/gateway-model.js"
import type { CloudActor } from "./cloud-actor.js"
import { cloudChatConfigured } from "./chat-cell.js"

type Member = Pick<CloudActor, "memberId" | "organizationId">

async function eligibleMember(scope: CloudAgentGatewayActor | Member) {
  if (!env.gatewayEnabled || !cloudChatConfigured() || process.env.OPENWORK_RESTRICTED_ORGANIZATION_ID
    || !parseGatewayModelAlias(process.env.OPENWORK_CHAT_MODEL_ID?.trim() ?? "")
    || !/^[A-Za-z0-9._~+/-]+=*$/.test(process.env.OPENWORK_CHAT_DEN_TOKEN?.trim() ?? "")) return null
  const organizationId = normalizeDenTypeId("organization", scope.organizationId)
  const [member] = await db.$primary.select({
    memberId: MemberTable.id, userId: AuthUserTable.id, metadata: OrganizationTable.metadata,
    upstream: InferenceOrgUpstreamProviderKeyTable.id,
  }).from(MemberTable)
    .innerJoin(AuthUserTable, eq(AuthUserTable.id, MemberTable.userId))
    .innerJoin(OrganizationTable, eq(OrganizationTable.id, MemberTable.organizationId))
    .leftJoin(InferenceOrgUpstreamProviderKeyTable, and(
      eq(InferenceOrgUpstreamProviderKeyTable.organization_id, MemberTable.organizationId),
      eq(InferenceOrgUpstreamProviderKeyTable.provider, "openrouter"), eq(InferenceOrgUpstreamProviderKeyTable.status, "active"),
    )).where(and(eq(MemberTable.organizationId, organizationId),
      "userId" in scope ? eq(MemberTable.userId, normalizeDenTypeId("user", scope.userId)) : eq(MemberTable.id, scope.memberId),
      isNull(MemberTable.removedAt), isNotNull(MemberTable.joinedAt), eq(MemberTable.isSetupAgent, false),
      eq(MemberTable.openworkWeb, true), env.requireEmailVerification ? eq(AuthUserTable.emailVerified, true) : undefined,
    )).limit(1)
  if (!member || !evaluateManagedModelsPolicy(member.metadata).allowed || !freeInferenceOrganizationAllowed(member.metadata)) return null
  await assertFundedUserAllowed(member.userId)
  return member
}

export async function canOfferChatModels(scope: Member) {
  if (!env.openRouterManagementApiKey) return false
  const member = await eligibleMember(scope)
  return !!member && !readInferenceMetadata(member.metadata)
}

export async function cloudPaidMember(scope: CloudAgentGatewayActor | Member) {
  const member = await eligibleMember(scope)
  return member?.upstream && readInferenceMetadata(member.metadata) ? member.memberId : null
}

export async function cloudPaidAccess(actor: CloudActor, model: string) {
  if (!Object.entries(INFERENCE_MODEL_ALIASES).some(([id, entry]) => id === model && entry.enabled)
    || await cloudPaidMember(actor) !== actor.memberId) return null
  const apiKey = await ensureMemberInferenceKey(actor)
  return { baseUrl: `${env.modelsPublicBaseUrl.replace(/\/+$/, "")}/api/v1`, apiKey, protocol: "openai" as const, model }
}
