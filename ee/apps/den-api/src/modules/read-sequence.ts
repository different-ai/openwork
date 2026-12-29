import { and, eq } from "@openwork-ee/den-db/drizzle"
import { ToolApprovalTable as approvals } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { z } from "zod"
import { cache } from "../cache.js"
import { openToken, sealToken } from "../capability-sources/signed-links.js"
import { db } from "../db.js"
import { digest, moduleApprovalScope } from "./approval-scope.js"
import type { Actor } from "./registry.js"

const ttl = 300
const checkpoint = z.strictObject({
  e: z.number(),
  approvalId: z.string(),
  next: z.string(),
  reads: z.array(z.strictObject({ id: z.string(), approved: z.boolean(), result: z.unknown() })).max(12),
})
type Checkpoint = z.infer<typeof checkpoint>
export type ReadSequence = {
  key: string
  prefix: `module:${string}:`
  reads: Checkpoint["reads"]
  resume: Checkpoint | null
}
export type ModuleApproval = {
  revision: number
  moduleId: string
  action: string
  text: string
  pending: () => void
  sequence?: Promise<ReadSequence>
}

export async function startReads(actor: Actor, approval: ModuleApproval): Promise<ReadSequence> {
  const scope = await moduleApprovalScope(db.$primary, actor.organizationId, actor.memberId)
  if (!scope || scope.revision !== approval.revision) throw new Error("Module approval is no longer current")
  const key = digest([actor.organizationId, actor.memberId, actor.userId, scope.prefix, approval.moduleId, approval.action, approval.text])
  const fresh = { key, prefix: scope.prefix, reads: [], resume: null }
  const sealed = await cache.moduleReads.take(key)
  if (!sealed) return fresh
  const resume = openToken(`module-reads:${key}`, sealed, checkpoint)
  if (!resume) throw new Error("Module review expired")
  const [card] = await db.$primary.select({ status: approvals.status }).from(approvals).where(and(
    eq(approvals.id, normalizeDenTypeId("toolApproval", resume.approvalId)),
    eq(approvals.organization_id, normalizeDenTypeId("organization", actor.organizationId)),
    eq(approvals.requested_by_member_id, normalizeDenTypeId("member", actor.memberId)),
    eq(approvals.context_kind, "chat"), eq(approvals.context_id, resume.next),
  )).limit(1)
  if (card?.status === "pending") {
    await cache.moduleReads.save(key, sealed, Math.max(1, resume.e - Math.floor(Date.now() / 1000)))
    approval.pending()
    throw new Error("Module approval required")
  }
  if (card?.status !== "allowed_once") return fresh
  return { ...fresh, resume }
}

export async function pauseReads(sequence: ReadSequence, next: string, url: string) {
  if (!sequence.reads.length) return
  const approvalId = new URL(url).searchParams.get("id")
  if (!approvalId) throw new Error("Missing module approval")
  const e = Math.floor(Date.now() / 1000) + ttl
  const sealed = sealToken(`module-reads:${sequence.key}`, { e, approvalId, next, reads: sequence.reads })
  await cache.moduleReads.save(sequence.key, sealed, ttl)
}
