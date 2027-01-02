import { and, eq, isNotNull, isNull } from "@openwork-ee/den-db/drizzle"
import { AuthUserTable, MemberTable } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { CLOUD_CHAT_FREE_GRANT_TTL_MS } from "@openwork/free-auto"
import { signCloudChatFreeGrant } from "@openwork/free-auto/node"
import { db } from "../db.js"
import { env } from "../env.js"
import { getMemberInferenceAccess, issueMemberFreeInferenceCredential } from "../inference.js"
import { assertFundedUserAllowed } from "../openai-safety/account-suspensions.js"
import { withPrimaryReads } from "../read-routing.js"
import { standardProcessingAllowed } from "../restricted-processing.js"
import type { CloudAgentGatewayActor } from "../workbot/gateway-model.js"
import type { CloudActor } from "./cloud-actor.js"

async function eligibleMember(scope: CloudAgentGatewayActor) {
  if (!env.inferenceFree.enabled || !env.workbotFreeGrantSecret || !env.gatewayEnabled) return null
  const organizationId = normalizeDenTypeId("organization", scope.organizationId)
  const userId = normalizeDenTypeId("user", scope.userId)
  if (!await standardProcessingAllowed(organizationId)) return null
  const [member] = await db.$primary.select({ memberId: MemberTable.id }).from(MemberTable)
    .innerJoin(AuthUserTable, eq(AuthUserTable.id, MemberTable.userId))
    .where(and(eq(MemberTable.organizationId, organizationId), eq(MemberTable.userId, userId),
      isNull(MemberTable.removedAt), isNotNull(MemberTable.joinedAt), eq(MemberTable.isSetupAgent, false),
      eq(MemberTable.openworkWeb, true), eq(AuthUserTable.emailVerified, true))).limit(1)
  if (!member) return null
  await assertFundedUserAllowed(userId)
  const input = { organizationId, userId, memberId: member.memberId }
  const access = await withPrimaryReads(() => getMemberInferenceAccess(input))
  if (access.reason === "accounting_unavailable") throw new Error("free_accounting_unavailable")
  return access.kind === "free" || access.kind === "exhausted" ? { input, access } : null
}

export async function cloudFreeAvailable(scope: CloudAgentGatewayActor) {
  return Boolean(await eligibleMember(scope))
}

export async function cloudFreeAccess(actor: CloudActor) {
  const secret = env.workbotFreeGrantSecret
  const member = await eligibleMember(actor)
  if (!secret || !member || member.input.memberId !== actor.memberId) return null
  const { input, access } = member
  if (access.kind === "exhausted") return { exhausted: true as const, resetsAt: access.resetsAt }
  const issued = await issueMemberFreeInferenceCredential(input)
  if (!("credential" in issued)) return null
  const { keyId, baseURL, apiKey, modelID } = issued.credential
  const grant = signCloudChatFreeGrant(secret, {
    keyId, organizationId: input.organizationId, memberId: input.memberId, expiresAt: Date.now() + CLOUD_CHAT_FREE_GRANT_TTL_MS,
  })
  return { baseUrl: baseURL, apiKey, model: modelID, protocol: "openai-responses" as const, grant }
}
