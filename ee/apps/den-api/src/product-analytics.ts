import { createHash } from "node:crypto"
import { eq } from "@openwork-ee/den-db/drizzle"
import { MemberTable, type OrgSubscriptionType } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { matchExternalMcpPresetForUrl } from "./capability-sources/external-mcp-auth-policy.js"
import { db } from "./db.js"
import { env } from "./env.js"
import { processingPolicy } from "./restricted-processing.js"
import { appLogger } from "./observability/logger.js"

const CAPTURE_TIMEOUT_MS = 5_000
const logger = appLogger.child({ component: "product_analytics" })

type SubscriptionType = (typeof OrgSubscriptionType)[number]
type CheckoutType = "plan" | "seat" | "web" | "inference"
type InviteRole = "owner" | "admin" | "member" | "custom"

export type ProductEvents = {
  den_organization_created: { kind: "personal" | "created" | "singleton" }
  den_invite_sent: { role: InviteRole; refreshed: boolean; delivery: "email" | "link" }
  den_invite_blocked: { reason: "payment_required" | "plan_limit_reached" }
  den_invite_accepted: { role: InviteRole; seconds_since_invite: number }
  den_skill_created: { source: "cloud" | "import" }
  den_connector_added: {
    connector: string
    auth_type: "oauth" | "apikey" | "none"
    credential_mode: "shared" | "per_member"
    source: "direct" | "plugin"
  }
  den_connector_account_connected: { connector: string; method: "oauth" | "apikey" }
  den_connector_account_connect_failed: {
    connector: string
    method: "oauth" | "apikey"
    reason: "authorization_denied" | "callback_failed" | "key_rejected" | "request_superseded" | "scopes_incomplete" | "token_exchange_failed" | "unreachable"
  }
  den_checkout_started: { type: CheckoutType }
  den_subscription_started: { type: SubscriptionType }
  den_subscription_ended: { type: SubscriptionType; reason: "canceled_by_retention_policy" | "cancellation_requested" | "payment_disputed" | "payment_failed" | "unknown" }
}

export type ProductEventName = keyof ProductEvents

type ProductEventActor = { userId: string } | { memberId: string | null }

type ProductEventInput<Name extends ProductEventName> = {
  event: Name
  organizationId: string
  actor: ProductEventActor
  properties: ProductEvents[Name]
  dedupe?: { key: string; at: Date }
}

export function inviteRoleForAnalytics(role: string): InviteRole {
  const roles = role.split(",").map((value) => value.trim())
  if (roles.includes("owner")) return "owner"
  if (roles.includes("admin")) return "admin"
  if (roles.includes("member")) return "member"
  return "custom"
}

export function connectorForAnalytics(connection: { url: string; kind: string; nativeProviderKey: string | null }): string {
  if (connection.kind === "native_provider" && connection.nativeProviderKey) return connection.nativeProviderKey
  return matchExternalMcpPresetForUrl(connection.url)?.presetId ?? "custom"
}

export function captureConnectorAdded(input: {
  connection: {
    organizationId: string
    url: string
    kind: string
    nativeProviderKey: string | null
    authType: ProductEvents["den_connector_added"]["auth_type"]
    credentialMode: ProductEvents["den_connector_added"]["credential_mode"]
  }
  userId: string
  source: ProductEvents["den_connector_added"]["source"]
}) {
  captureProductEvent({
    event: "den_connector_added",
    organizationId: input.connection.organizationId,
    actor: { userId: input.userId },
    properties: {
      connector: connectorForAnalytics(input.connection),
      auth_type: input.connection.authType,
      credential_mode: input.connection.credentialMode,
      source: input.source,
    },
  })
}

function stableEventUuid(key: string) {
  const hex = createHash("sha256").update(key).digest("hex")
  const variant = ((Number.parseInt(hex.slice(16, 17), 16) & 0x3) | 0x8).toString(16)
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

async function userIdForActor(actor: ProductEventActor): Promise<string | null> {
  if ("userId" in actor) return actor.userId
  if (!actor.memberId) return null
  const memberId = normalizeDenTypeId("member", actor.memberId)
  const rows = await db.select({ userId: MemberTable.userId }).from(MemberTable).where(eq(MemberTable.id, memberId)).limit(1)
  return rows[0]?.userId ?? null
}

async function sendProductEvent<Name extends ProductEventName>(apiKey: string, input: ProductEventInput<Name>) {
  if (!await processingPolicy.standardProcessingAllowed(input.organizationId)) return
  const userId = await userIdForActor(input.actor)
  const response = await fetch(new URL("/i/v0/e/", env.posthog.host), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: AbortSignal.timeout(CAPTURE_TIMEOUT_MS),
    body: JSON.stringify({
      api_key: apiKey,
      event: input.event,
      distinct_id: userId ?? input.organizationId,
      ...(input.dedupe ? { uuid: stableEventUuid(`${input.event}:${input.dedupe.key}`), timestamp: input.dedupe.at.toISOString() } : {}),
      properties: {
        ...input.properties,
        organization_id: input.organizationId,
        source_app: "den-api",
        $geoip_disable: true,
        ...(userId ? {} : { $process_person_profile: false }),
      },
    }),
  })
  if (!response.ok) {
    logger.warn("failed to send product event", { event: input.event, status: response.status })
  }
}

export function captureProductEvent<Name extends ProductEventName>(input: ProductEventInput<Name>): void {
  const apiKey = env.posthog.apiKey
  if (!apiKey) return
  void sendProductEvent(apiKey, input).catch((error: unknown) => {
    logger.warn("failed to send product event", { event: input.event, error })
  })
}
