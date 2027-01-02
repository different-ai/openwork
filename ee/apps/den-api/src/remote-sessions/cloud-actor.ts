import { createHash, timingSafeEqual } from "node:crypto"
import { and, eq, isNotNull, isNull } from "@openwork-ee/den-db/drizzle"
import { MemberTable, OrganizationTable } from "@openwork-ee/den-db/schema"
import { isDenTypeId, type DenTypeId } from "@openwork-ee/utils/typeid"
import { db } from "../db.js"
import { getOrganizationFeatures } from "../features.js"
import { openWorkWebAccessRequiredPayload } from "../openwork-web-access-error.js"
import { allowsChatWithoutWebSubscription } from "../openwork-web-runtime-access.js"
import { withPrimaryReads } from "../read-routing.js"
import { getOpenWorkWebAccess } from "../stripe-billing.js"

export type CloudActor = {
  organizationId: DenTypeId<"organization">
  userId: DenTypeId<"user">
  memberId: DenTypeId<"member">
}

type CloudActorResolution =
  | { actor: CloudActor }
  | { status: 400 | 401 | 403 | 404 | 503; payload: { error: string; message: string; feature?: string } }

const bearerToken = /^[A-Za-z0-9._~+/-]+=*$/
const digest = (value: string) => createHash("sha256").update(value).digest()

export async function authorizeCloudActor(headers: Headers, needsComputer: boolean): Promise<CloudActorResolution> {
  const token = process.env.OPENWORK_CHAT_DEN_TOKEN?.trim()
  if (!token || !bearerToken.test(token)) {
    return { status: 503, payload: { error: "cloud_chat_unavailable", message: "Cloud chat services are not configured." } }
  }
  const authorization = headers.get("authorization")
  if (!authorization || !timingSafeEqual(digest(authorization), digest(`Bearer ${token}`))
    || headers.has("origin") || headers.has("sec-fetch-site") || headers.has("cookie") || headers.has("x-api-key")) {
    return { status: 401, payload: { error: "unauthorized", message: "Cloud chat service authentication is required." } }
  }

  const [organizationId, userId, ...extra] = (headers.get("x-openwork-chat-owner") ?? "").split(":")
  if (extra.length || !isDenTypeId("organization", organizationId) || !isDenTypeId("user", userId)) {
    return { status: 400, payload: { error: "invalid_request", message: "A valid Cloud chat owner is required." } }
  }

  return resolveCloudActor(organizationId, userId, needsComputer)
}

export function resolveCloudActor(organizationId: CloudActor["organizationId"], userId: CloudActor["userId"], needsComputer: boolean) {
  return withPrimaryReads<CloudActorResolution>(async () => {
    const [member] = await db.$primary.select({ id: MemberTable.id, web: MemberTable.openworkWeb, metadata: OrganizationTable.metadata })
      .from(MemberTable)
      .innerJoin(OrganizationTable, eq(OrganizationTable.id, MemberTable.organizationId))
      .where(and(
        eq(MemberTable.organizationId, organizationId),
        eq(MemberTable.userId, userId),
        isNull(MemberTable.removedAt),
        isNotNull(MemberTable.joinedAt),
        eq(MemberTable.isSetupAgent, false),
      ))
      .limit(1)
    if (!member) return { status: 404, payload: { error: "organization_not_found", message: "An active organization membership is required." } }

    const features = await getOrganizationFeatures(organizationId, { userId, database: db.$primary })
    if (!features.cloudChats || (needsComputer && !features.computers)) {
      return {
        status: 404,
        payload: { error: "feature_disabled", feature: features.cloudChats ? "computers" : "cloudChats", message: "This Cloud chat service is disabled." },
      }
    }
    if (!member.web || (!allowsChatWithoutWebSubscription(member.metadata) && !(await getOpenWorkWebAccess(organizationId)).hasAccess)) {
      return { status: 403, payload: openWorkWebAccessRequiredPayload() }
    }
    return { actor: { organizationId, userId, memberId: member.id } }
  })
}
