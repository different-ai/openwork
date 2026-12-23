import { createHash, createHmac, randomUUID } from "node:crypto"
import { canonicalAuditJson } from "@openwork-ee/den-db/audit-log"
import { and, eq, sql } from "@openwork-ee/den-db/drizzle"
import { CloudConnectorWriteReceiptTable as Receipt } from "@openwork-ee/den-db/schema"
import { auditRequestOutcome } from "../audit/request-capture.js"
import { auditServiceActionDeclaration } from "../audit/service-actions.js"
import { runAuditedServiceAction } from "../audit/service-capture.js"
import type { ExternalMcpConnectionRow } from "../capability-sources/external-mcp-connections.js"
import { externalMcpWriteIdentity } from "../capability-sources/external-mcp-write-identity.js"
import { getConnectedAccountForListing } from "../capability-sources/oauth-credentials.js"
import { db } from "../db.js"
import type { ExternalCapabilityMatch } from "../mcp/external-capabilities.js"
import { checkFixedWindowRateLimit } from "../utils/rate-limit.js"
import type { CloudActor } from "./cloud-actor.js"
import { cloudWriteOutcomeSchema, invalidRequest, needsApproval, unknownOutcome, type CloudConnectorWrite, type CloudConnectorWriteOutcome } from "./cloud-mcp-write-contract.js"

const sha = (value: string) => createHash("sha256").update(value).digest("hex")

class CloudWriteRefusal extends Error {
  constructor(readonly status: number) {
    super("cloud_connector_write_refused")
  }
}

type Target = { connection: ExternalMcpConnectionRow; credentialIdentity: string; schemaDigest: string; annotations?: ExternalCapabilityMatch["annotations"] }

export function cloudWriteTargetDigest(actor: CloudActor, name: string, target: Target) {
  const key = process.env.OPENWORK_CHAT_DEN_TOKEN?.trim()
  if (!key) return null
  const { connection, credentialIdentity, schemaDigest, annotations } = target
  const binding = canonicalAuditJson([actor.organizationId, actor.memberId, name, schemaDigest, credentialIdentity,
    connection.id, {
      title: annotations?.title ?? null, destructiveHint: annotations?.destructiveHint ?? null, readOnlyHint: annotations?.readOnlyHint ?? null,
      idempotentHint: annotations?.idempotentHint ?? null, openWorldHint: annotations?.openWorldHint ?? null,
    }])
  return `sha256:${createHmac("sha256", key).update(binding).digest("hex")}`
}

export async function discoverCloudWrite(actor: CloudActor, connection: ExternalMcpConnectionRow, match: ExternalCapabilityMatch) {
  if (!match.schemaDigest) return null
  const account = connection.credentialMode === "per_member" ? await getConnectedAccountForListing({
    organizationId: actor.organizationId, orgMembershipId: actor.memberId, providerId: connection.id,
  }) : null
  return cloudWriteTargetDigest(actor, match.name, { connection, credentialIdentity: externalMcpWriteIdentity(connection, account),
    schemaDigest: match.schemaDigest, annotations: match.annotations })
}

function approvedTime(value: string | number) {
  return typeof value === "string" ? Date.parse(value) : value
}

async function dispatchOnce(actor: CloudActor, input: CloudConnectorWrite, argumentDigest: string, dispatch: () => Promise<CloudConnectorWriteOutcome>) {
  if (!input.approval) return needsApproval
  if (!input.idempotencyKey) return invalidRequest
  const { approval, idempotencyKey } = input
  const approvedAt = approvedTime(approval.approvedAt)
  const now = Date.now()
  const claim_id = randomUUID()
  const key_digest = sha(idempotencyKey)
  const approval_digest = sha(approval.requestId)
  const action_digest = sha(canonicalAuditJson([input.name, input.schemaDigest, argumentDigest]))
  const scope = and(eq(Receipt.organization_id, actor.organizationId), eq(Receipt.member_id, actor.memberId), eq(Receipt.key_digest, key_digest))
  const fresh = approvedAt <= now + 15_000 && approvedAt >= now - 10 * 60_000
  const row = await db.transaction(async (tx) => {
    if (fresh) {
      await tx.insert(Receipt).values({ organization_id: actor.organizationId, member_id: actor.memberId, key_digest, approval_digest,
        action_digest, claim_id }).onDuplicateKeyUpdate({ set: { key_digest: sql`${Receipt.key_digest}` } })
    }
    const [stored] = await tx.select().from(Receipt).where(scope).limit(1).for("update")
    return stored
  })
  if (!row) return needsApproval
  if (row.action_digest !== action_digest) return { status: 409, body: { error: "idempotency_conflict" } } satisfies CloudConnectorWriteOutcome
  if (row.approval_digest !== approval_digest) return needsApproval
  if (row.claim_id !== claim_id) {
    if (!row.outcome) return unknownOutcome
    return cloudWriteOutcomeSchema.parse(JSON.parse(row.outcome))
  }
  try {
    const limit = await checkFixedWindowRateLimit(`cloud-connector-write:${actor.memberId}`, 30, 60_000, now)
    const response: CloudConnectorWriteOutcome = limit === null ? await dispatch() : { status: 429, body: { error: "rate_limited" } }
    await db.update(Receipt).set({ outcome: JSON.stringify(response) }).where(and(scope, eq(Receipt.claim_id, claim_id)))
    return response
  } catch {
    return unknownOutcome
  }
}

export async function cloudConnectorWrite(actor: CloudActor, input: CloudConnectorWrite, dispatch: () => Promise<CloudConnectorWriteOutcome>) {
  const declaration = auditServiceActionDeclaration("cloud_chat.connector.write")
  const argumentDigest = (() => {
    try { return sha(canonicalAuditJson(input.arguments)) } catch { return null }
  })()
  let response: CloudConnectorWriteOutcome = invalidRequest
  try {
    return await runAuditedServiceAction({
      organizationId: actor.organizationId, actor: { type: "user", id: actor.userId, memberId: actor.memberId },
      principalKey: `user:${actor.userId}:member:${actor.memberId}:cloud-chat`, origin: declaration.origin,
      kind: declaration.kind, action: declaration.action, class: declaration.class,
      resource: { type: declaration.resource.type, id: input.name },
      relatedResources: argumentDigest ? [{ type: "argument_digest", id: `sha256:${argumentDigest}`, relationship: "related" }] : [],
      outcomeForStatus: (status) => {
        const mapped = auditRequestOutcome(declaration.class, status)
        const code = status === response.status && "error" in response.body ? response.body.error : null
        if (code === "outcome_unknown") return { ...mapped, suffix: "unknown", outcome: "unknown", reasonCode: code }
        return code ? { ...mapped, reasonCode: code } : mapped
      },
    }, async () => {
      if (argumentDigest && Array.from(`${input.name}\n${JSON.stringify(input.arguments)}`).length <= 2_000) {
        response = await dispatchOnce(actor, input, argumentDigest, dispatch)
      }
      if (response.status >= 400) throw new CloudWriteRefusal(response.status)
      return response
    })
  } catch (error) {
    if (error instanceof CloudWriteRefusal) return response
    throw error
  }
}
