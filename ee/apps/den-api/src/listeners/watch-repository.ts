import { and, asc, eq, inArray, lte } from "@openwork-ee/den-db/drizzle"
import { ListenerWatchTable as Watch } from "@openwork-ee/den-db/schema"
import type { DenTypeId } from "@openwork-ee/utils/typeid"
import { db } from "../db.js"

type ListenerId = DenTypeId<"listener">

export type ListenerWatch = typeof Watch.$inferSelect
export type ListenerWatchChange = Partial<Omit<typeof Watch.$inferInsert, "listener_id" | "organization_id" | "connection_id">>
export type ListenerWatchAttention = "connection_unavailable" | "source_failed" | "ended_by_source"

export const WATCH_LEASE_MS = 120_000

export async function findWatch(listenerId: ListenerId): Promise<ListenerWatch | null> {
  const [row] = await db.$primary.select().from(Watch).where(eq(Watch.listener_id, listenerId)).limit(1)
  return row ?? null
}

export async function findWatchByReceiver(receiverId: string): Promise<ListenerWatch | null> {
  const [row] = await db.$primary.select().from(Watch).where(eq(Watch.receiver_id, receiverId)).limit(1)
  return row ?? null
}

export async function listWatches(listenerIds: ListenerId[]): Promise<Map<string, ListenerWatch>> {
  if (listenerIds.length === 0) return new Map()
  const rows = await db.$primary.select().from(Watch).where(inArray(Watch.listener_id, listenerIds))
  return new Map(rows.map((row) => [row.listener_id, row]))
}

export async function claimDueWatch(): Promise<ListenerWatch | null> {
  const now = new Date()
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(Watch).where(lte(Watch.next_check_at, now))
      .orderBy(asc(Watch.next_check_at)).limit(1).for("update", { skipLocked: true })
    if (!row) return null
    await tx.update(Watch).set({ next_check_at: new Date(now.getTime() + WATCH_LEASE_MS) }).where(eq(Watch.listener_id, row.listener_id))
    return row
  })
}

export async function changeWatch(listenerId: ListenerId, change: ListenerWatchChange) {
  await db.update(Watch).set(change).where(eq(Watch.listener_id, listenerId))
}

export async function endRemoteWatch(listenerId: ListenerId, remoteId: string | null, retryAt: Date) {
  if (!remoteId) return
  await db.update(Watch).set({ remote_id: null, remote_expires_at: null, attention: "ended_by_source", missed_events: true, next_check_at: retryAt })
    .where(and(eq(Watch.listener_id, listenerId), eq(Watch.remote_id, remoteId)))
}
