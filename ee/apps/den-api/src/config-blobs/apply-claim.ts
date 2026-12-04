import type { ConfigChangeRequestApproval } from "@openwork-ee/den-db/schema"
import type { ConfigBlobSettings, ConfigChangeRequestStatus } from "@openwork/types/den/config-blobs"
import { configActorForMembership } from "./actor.js"
import type { ConfigActor } from "./area.js"
import type { ChangeRequestPatch, ClaimedChangeRequest } from "./repository.js"

type ApprovalState = Pick<ClaimedChangeRequest, "approvals" | "approvedPlanHash" | "planHash">

export function currentApprovals(row: ApprovalState): ConfigChangeRequestApproval[] {
  return row.planHash && row.approvedPlanHash === row.planHash ? row.approvals : []
}

export function approvalsSatisfied(approvals: readonly ConfigChangeRequestApproval[], settings: ConfigBlobSettings): boolean {
  const distinct = new Set(approvals.map((approval) => approval.memberId))
  return distinct.size >= (settings.requireSecondApprover ? 2 : 1)
}

export function applyingApproval(row: ApprovalState): ConfigChangeRequestApproval | null {
  const approvals = currentApprovals(row)
  return approvals[approvals.length - 1] ?? null
}

const CONFIG_APPROVAL_MAX_AGE_MS = 24 * 60 * 60 * 1000
export const APPROVAL_EXPIRED_ERROR = "Approval expired: changes are applied within 24 hours of their last approval. Review and approve it again."

export function approvalExpired(approval: ConfigChangeRequestApproval, now = Date.now()): boolean {
  const at = Date.parse(approval.at)
  return !Number.isFinite(at) || now - at > CONFIG_APPROVAL_MAX_AGE_MS
}

type ApplyClaim = ApprovalState & { organizationId: string }

type ApplyClaimDependencies<Claim extends ApplyClaim> = {
  getSettings: (organizationId: Claim["organizationId"]) => Promise<ConfigBlobSettings>
  loadMembership: (organizationId: Claim["organizationId"], memberId: string) => Promise<Parameters<typeof configActorForMembership>[0]>
  releaseClaim: (claim: Claim, patch: ChangeRequestPatch) => Promise<boolean>
  applyAsActor: (claim: Claim, approval: ConfigChangeRequestApproval, actor: ConfigActor) => Promise<ConfigChangeRequestStatus | null>
}

export function createClaimedChangeRequestApplier<Claim extends ApplyClaim>(deps: ApplyClaimDependencies<Claim>) {
  return async function applyClaimedChangeRequest(claim: Claim): Promise<ConfigChangeRequestStatus | null> {
    const settings = await deps.getSettings(claim.organizationId)
    const approval = applyingApproval(claim)
    if (!approval || !approvalsSatisfied(currentApprovals(claim), settings)) {
      await deps.releaseClaim(claim, { status: "needs_review", approvals: [], approvedPlanHash: null, errors: ["The approval no longer matches this plan."] })
      return "needs_review"
    }
    if (approvalExpired(approval)) {
      await deps.releaseClaim(claim, { status: "needs_review", approvals: [], approvedPlanHash: null, applyRequestedBy: null, errors: [APPROVAL_EXPIRED_ERROR] })
      return "needs_review"
    }

    const member = await deps.loadMembership(claim.organizationId, approval.memberId)
    const actor = configActorForMembership(member, "execution")
    if (!actor) {
      await deps.releaseClaim(claim, { status: "failed", errors: ["The person who approved this change is no longer a member of the organization."], secretInputs: null })
      return "failed"
    }
    return deps.applyAsActor(claim, approval, actor)
  }
}
