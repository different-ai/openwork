import type { AuditChangeEventInput } from "../request-capture.js"
import { auditResourceId } from "../request-capture.js"
import { auditChangeEvent, auditChanges, auditText, organizationParent, relatedResource, targetResource } from "./snapshot.js"
import { recordAuditForUserMemberships } from "../fanout.js"

export async function recordAppDisconnected(input: { userId: string; organizationId: string | null; consentId: string; clientId: string; scopes: string[] }) {
  await recordAuditForUserMemberships({
    userId: input.userId, organizationId: input.organizationId, action: "oauth_consent.disconnected", kind: "oauth.consent", category: "change", actor: "member",
    resources: membership => [targetResource("oauth_consent", input.consentId), organizationParent(membership.organizationId)],
    changes: auditChanges({ clientId: auditText(input.clientId), scopes: input.scopes }, null), idempotencyDiscriminator: input.consentId,
  })
}

export type OAuthTokenAuditFacts = Readonly<{
  organizationId: string
  memberId: string
  clientId: string
  scopes: readonly string[]
  grantType: string | null
  resource: string | null
  grantId: string | null
  tokenType?: "access_token" | "refresh_token"
}>

const SCOPE = /^[A-Za-z0-9_.:/-]{1,64}$/
const GRANT_TYPE = /^[A-Za-z0-9_.:-]{1,64}$/

function snapshot(facts: OAuthTokenAuditFacts) {
  const grantType = facts.grantType && GRANT_TYPE.test(facts.grantType) ? facts.grantType : null
  const resource = auditText(facts.resource)
  return {
    clientId: auditText(facts.clientId),
    scopes: [...new Set(facts.scopes.filter((scope) => SCOPE.test(scope)))].sort(),
    ...(grantType ? { grantType } : {}),
    ...(resource ? { resource } : {}),
    ...(facts.tokenType ? { tokenType: facts.tokenType } : {}),
  }
}

function resources(facts: OAuthTokenAuditFacts) {
  const target = facts.grantId ? targetResource("oauth_consent", auditResourceId(facts.grantId)) : targetResource("oauth_client", auditResourceId(facts.clientId))
  return [target, relatedResource("member", facts.memberId), organizationParent(facts.organizationId)]
}

export function oauthTokenIssuedEvent(facts: OAuthTokenAuditFacts): AuditChangeEventInput | null {
  return auditChangeEvent({ action: "oauth_token.issued", resources: resources(facts), before: null, after: snapshot(facts) })
}

export function oauthTokenRevokedEvent(facts: OAuthTokenAuditFacts): AuditChangeEventInput | null {
  return auditChangeEvent({ action: "oauth_token.revoked", resources: resources(facts), before: snapshot(facts), after: null })
}
