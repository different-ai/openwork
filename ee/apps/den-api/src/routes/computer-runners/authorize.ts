import { and, eq, isNull } from "@openwork-ee/den-db/drizzle"
import { MemberTable } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId, type DenTypeId } from "@openwork-ee/utils/typeid"
import { COMPUTER_SHELL_RUNNER_CAPABILITY } from "@openwork/types/den/computers"
import { createMiddleware } from "hono/factory"
import { automationRunnerRowId } from "../../automations/repository.js"
import { db } from "../../db.js"
import { markFeaturesUsed } from "../../feature-usage.js"
import { organizationFeatureEnabled } from "../../features.js"
import { createRunnerProtocol } from "../session-runners/protocol.js"
import { enrollableSources, proofPattern, resolveSources, sandboxAllowed, verifiedHost } from "../../computers/headless.js"
import { attributeAuditRequest, auditServiceAttribution } from "../../audit/request-capture.js"

const { authenticateRunner, attributeRunner } = createRunnerProtocol()

export type ComputerRunnerEnv = { Variables: { computerRunner: {
  organizationId: DenTypeId<"organization">; memberId: DenTypeId<"member">; userId: DenTypeId<"user">; runnerId: string
  enrollment?: { id: string; value: string; sandbox?: readonly string[] }
} } }

export const authorizeComputerRunner = (requiresSandbox: boolean) => createMiddleware<ComputerRunnerEnv>(async (c, next) => {
  const proof = proofPattern.exec(c.req.header("authorization") ?? "")?.[1]
  if (proof) {
    if (!requiresSandbox || c.req.method === "PUT") return c.json({ error: "forbidden" }, 403)
    const host = await verifiedHost(proof)
    if (!host?.grant.deviceId || !await sandboxAllowed(host)) return c.json({ error: "unauthorized" }, 401)
    const eligible = host.grant.sandbox ? (await enrollableSources(host.grant)).devices.map(d => d.id) : []
    const { sandbox } = resolveSources(host.grant, eligible, host.flags.cloudChats)
    if (!sandbox.length) return c.json({ error: "forbidden" }, 403)
    const { runner } = host
    const audit = await attributeAuditRequest(c, {
      organizationId: runner.organizationId,
      ...auditServiceAttribution("terminal-host", host.grant.deviceId, { memberId: runner.memberId }),
    })
    if (!audit.ok) return audit.response
    c.set("computerRunner", { ...runner, enrollment: { ...runner.enrollment, sandbox } })
    c.header("Cache-Control", "no-store")
    return next()
  }
  const identity = await authenticateRunner(c)
  if (!identity) return c.json({ error: "unauthorized" }, 401)
  const audited = await attributeRunner(c, identity)
  if (!audited.ok) return audited.response
  const organizationId = normalizeDenTypeId("organization", identity.organizationId)
  const memberId = normalizeDenTypeId("member", identity.ownerMemberId)
  const [owner] = await db.$primary.select({ userId: MemberTable.userId }).from(MemberTable).where(and(
    eq(MemberTable.organizationId, organizationId), eq(MemberTable.id, memberId), isNull(MemberTable.removedAt),
  )).limit(1)
  if (!owner?.userId) return c.json({ error: "unauthorized" }, 401)
  if (!await organizationFeatureEnabled(organizationId, "computers", { userId: owner.userId })) {
    return c.json({ error: "feature_disabled", feature: "computers" }, 404)
  }
  if (requiresSandbox && !identity.capabilities.includes(COMPUTER_SHELL_RUNNER_CAPABILITY)) return c.json({ error: "runner_capability_required" }, 403)
  markFeaturesUsed({ organizationId, memberId, keys: ["computers"] })
  c.header("Cache-Control", "no-store")
  c.set("computerRunner", { organizationId, memberId, userId: normalizeDenTypeId("user", owner.userId), runnerId: automationRunnerRowId(identity) })
  await next()
})
