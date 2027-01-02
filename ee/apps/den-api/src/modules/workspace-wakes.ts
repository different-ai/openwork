import { randomUUID } from "node:crypto"
import { and, asc, eq, isNotNull, sql } from "@openwork-ee/den-db/drizzle"
import { ExtensionInstallationsTable as installs, ExtensionWorkspaceNoticeTable as notices } from "@openwork-ee/den-db/schema"
import { db } from "../db.js"
import { signalWorkspaceChange } from "../remote-sessions/work-signal.js"
import type { Scope, Tx } from "./workspace-access.js"
import { countWorkspace, workspaceProvider } from "./workspace-provider.js"

type Notice = typeof notices.$inferSelect
type Installation = Omit<Scope, "workspaceId">

export async function enqueueWake(tx: Tx, scope: Installation & { workspaceId?: string }, refreshIndex = false) {
  if (!workspaceProvider()) return
  const version = randomUUID()
  await tx.insert(notices).values({ ...scope, workspaceId: scope.workspaceId ?? "", version, refreshIndex })
    .onDuplicateKeyUpdate({ set: { version, ...(refreshIndex && { refreshIndex }) } })
}

export async function enqueueOrganizationWakes(tx: Tx, organizationId: Scope["organizationId"]) {
  if (!workspaceProvider()) return
  const active = await tx.select({ extensionId: installs.extensionId }).from(installs)
    .where(and(eq(installs.organizationId, organizationId), isNotNull(installs.client)))
  if (!active.length) return
  const version = randomUUID()
  await tx.insert(notices).values(active.map(({ extensionId }) => ({
    organizationId, extensionId, workspaceId: "", version, refreshIndex: true,
  }))).onDuplicateKeyUpdate({ set: { version, refreshIndex: true } })
}

const batch = 16
export async function drainWakes(send: (notice: Notice) => Promise<void>) {
  const pending = await db.$primary.select().from(notices).orderBy(asc(notices.queuedAt)).limit(batch)
  const results = await Promise.allSettled(pending.map(async notice => {
    const sameVersion = and(
      eq(notices.organizationId, notice.organizationId), eq(notices.extensionId, notice.extensionId),
      eq(notices.workspaceId, notice.workspaceId), eq(notices.version, notice.version),
    )
    try {
      await send(notice)
    } catch (error) {
      const othersMayBeWaiting = pending.length === batch
      if (othersMayBeWaiting) {
        await db.update(notices).set({ queuedAt: sql`DATE_ADD(CURRENT_TIMESTAMP, INTERVAL 1 SECOND)` }).where(sameVersion)
      }
      throw error
    }
    await db.delete(notices).where(sameVersion)
  }))
  const failed = results.find(result => result.status === "rejected")
  if (failed) throw failed.reason
  return pending.length === batch
}

let flushing: Promise<void> | undefined
let retry: NodeJS.Timeout | undefined
let delay = 500
let requested = false
let stopped = false

export async function stopWakes() {
  stopped = true
  clearTimeout(retry)
  retry = undefined
  await flushing
}

export function startWakes() {
  stopped = false
  flushWakes()
  return stopWakes
}

export function flushWakes() {
  const provider = workspaceProvider()
  if (!provider || stopped) return
  requested = true
  if (flushing || retry) return
  flushing = (async () => {
    while (requested && !stopped) {
      requested = false
      const more = await drainWakes(async notice => {
        await provider.notify(notice, notice.refreshIndex)
        countWorkspace("published")
      })
      requested ||= more
      delay = 500
    }
  })().catch(() => {
    countWorkspace("publish_failed")
    if (!stopped) {
      retry = setTimeout(() => { retry = undefined; flushWakes() }, delay).unref()
      delay = Math.min(30_000, delay * 2)
    }
  }).finally(() => {
    flushing = undefined
    if (requested && !retry && !stopped) flushWakes()
  })
}

export function committed(scope: Parameters<typeof signalWorkspaceChange>[0]) {
  signalWorkspaceChange(scope)
  flushWakes()
}
