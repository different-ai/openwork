import { and, asc, desc, eq, getTableColumns, gt, inArray, isNull, lt, lte, sql } from "@openwork-ee/den-db/drizzle"
import { AutomationRunTable, ListenerDeliveryTable as Delivery, ListenerTable as Listener, ListenerWatchTable as Watch, MemberTable, type ListenerFilterClause } from "@openwork-ee/den-db/schema"
import { createDenTypeId, isDenTypeId, type DenTypeId } from "@openwork-ee/utils/typeid"
import { automationOccurrenceIdentity } from "@openwork/automations"
import { db } from "../db.js"
import { organizationFeatureEnabled } from "../features.js"
import type { NewListenerWatch } from "./watches.js"
import { LISTENER_MAX_EVENTS_PER_MINUTE, LISTENER_MAX_PER_MEMBER, listenerDedupeKey, type ListenerEvent, type ListenerProvider } from "./protocol.js"
import { WATCH_LEASE_MS } from "./watch-repository.js"

type OrganizationId = DenTypeId<"organization">
type MemberId = DenTypeId<"member">
type ListenerId = DenTypeId<"listener">
type DeliveryId = DenTypeId<"listenerDelivery">
type AutomationId = DenTypeId<"automation">
type Database = typeof db | typeof db.$primary | Parameters<Parameters<typeof db["transaction"]>[0]>[0]

export type ListenerRow = typeof Listener.$inferSelect
export type ListenerDeliveryRow = typeof Delivery.$inferSelect
export type ListenerDeliveryStatus = "pending" | "delivered" | "skipped" | "failed"

export const LISTENER_DELIVERY_RETENTION_MS = 7 * 24 * 60 * 60_000
export const LISTENER_MAX_WAITING_DELIVERIES = 100
const MAX_ATTEMPTS = 10
const BUSY_GIVE_UP_MS = 6 * 60 * 60_000

function duplicateKey(error: unknown) {
  for (let current = error; current instanceof Error; current = current.cause) {
    if (("code" in current && current.code === "ER_DUP_ENTRY") || ("errno" in current && current.errno === 1062)) return true
  }
  return false
}

export async function listListeners(organizationId: OrganizationId, ownerMemberId: MemberId) {
  return db.$primary.select().from(Listener)
    .where(and(eq(Listener.organization_id, organizationId), eq(Listener.owner_member_id, ownerMemberId)))
    .orderBy(asc(Listener.name))
}

const activeOwner = and(eq(MemberTable.id, Listener.owner_member_id), eq(MemberTable.organizationId, Listener.organization_id), isNull(MemberTable.removedAt))

export async function findListener(id: ListenerId) {
  const [row] = await db.$primary.select({ ...getTableColumns(Listener), userId: MemberTable.userId }).from(Listener)
    .innerJoin(MemberTable, activeOwner).where(eq(Listener.id, id)).limit(1)
  return row ?? null
}

export async function findOwnedListener(organizationId: OrganizationId, ownerMemberId: MemberId, id: ListenerId) {
  const [row] = await db.$primary.select().from(Listener)
    .where(and(eq(Listener.id, id), eq(Listener.organization_id, organizationId), eq(Listener.owner_member_id, ownerMemberId))).limit(1)
  return row ?? null
}

export async function insertListener(input: {
  organizationId: OrganizationId
  ownerMemberId: MemberId
  name: string
  provider: ListenerProvider
  eventName: string
  filter: ListenerFilterClause[] | null
  automationId: AutomationId
  secret: string | null
  watch?: NewListenerWatch
}): Promise<{ kind: "created"; listener: ListenerRow } | { kind: "name_taken" } | { kind: "limit" }> {
  const id = createDenTypeId("listener")
  try {
    return await db.transaction(async (tx) => {
      const owned = await tx.select({ name: Listener.name }).from(Listener)
        .where(and(eq(Listener.organization_id, input.organizationId), eq(Listener.owner_member_id, input.ownerMemberId))).for("update")
      if (owned.some((row) => row.name === input.name)) return { kind: "name_taken" as const }
      if (owned.length >= LISTENER_MAX_PER_MEMBER) return { kind: "limit" as const }
      await tx.insert(Listener).values({
        id, organization_id: input.organizationId, owner_member_id: input.ownerMemberId, name: input.name, provider: input.provider,
        event_name: input.eventName, filter: input.filter, automation_id: input.automationId, secret: input.secret,
      })
      if (input.watch) await tx.insert(Watch).values({
        listener_id: id, organization_id: input.organizationId, connection_id: input.watch.connectionId, connection_name: input.watch.connectionName,
        arguments: input.watch.arguments, delivery: input.watch.deliveries[0] ?? "poll", receiver_id: input.watch.receiverId, secret: input.watch.secret,
        next_check_at: new Date(Date.now() + WATCH_LEASE_MS),
      })
      const [listener] = await tx.select().from(Listener).where(eq(Listener.id, id)).limit(1)
      if (!listener) throw new Error("listener_not_durable")
      return { kind: "created" as const, listener }
    })
  } catch (error) {
    if (duplicateKey(error)) return { kind: "name_taken" }
    throw error
  }
}

export async function deleteListener(organizationId: OrganizationId, ownerMemberId: MemberId, id: ListenerId) {
  return db.transaction(async (tx) => {
    const [row] = await tx.select({ id: Listener.id }).from(Listener)
      .where(and(eq(Listener.id, id), eq(Listener.organization_id, organizationId), eq(Listener.owner_member_id, ownerMemberId))).for("update").limit(1)
    if (!row) return false
    await tx.delete(Delivery).where(eq(Delivery.listener_id, id))
    await tx.delete(Watch).where(eq(Watch.listener_id, id))
    await tx.delete(Listener).where(eq(Listener.id, id))
    return true
  })
}

export async function setListenerSecret(id: ListenerId, secret: string) {
  await db.update(Listener).set({ secret }).where(eq(Listener.id, id))
}

export async function acceptDelivery(listener: ListenerRow, event: ListenerEvent, payload: string): Promise<"accepted" | "duplicate" | "busy" | "gone"> {
  const dedupeKey = listenerDedupeKey(listener.id, event.id)
  const id = createDenTypeId("listenerDelivery")
  const runKey = automationOccurrenceIdentity({ automationId: listener.automation_id, scheduledFor: null, nonce: id }).idempotencyKey
  try {
    return await db.transaction(async (tx) => {
      const [live] = await tx.select({ id: Listener.id }).from(Listener).where(eq(Listener.id, listener.id)).for("update").limit(1)
      if (!live) return "gone" as const
      const [existing] = await tx.select({ id: Delivery.id }).from(Delivery)
        .where(and(eq(Delivery.listener_id, listener.id), eq(Delivery.dedupe_key, dedupeKey))).limit(1)
      if (existing) return "duplicate" as const
      const [waiting] = await tx.select({ count: sql<number>`count(*)` }).from(Delivery)
        .where(and(eq(Delivery.listener_id, listener.id), eq(Delivery.status, "pending")))
      if (Number(waiting?.count) >= LISTENER_MAX_WAITING_DELIVERIES) return "busy" as const
      const [recent] = await tx.select({ count: sql<number>`count(*)` }).from(Delivery)
        .where(and(eq(Delivery.listener_id, listener.id), gt(Delivery.created_at, new Date(Date.now() - 60_000))))
      if (Number(recent?.count) >= LISTENER_MAX_EVENTS_PER_MINUTE) return "busy" as const
      await tx.insert(Delivery).values({
        id, listener_id: listener.id, organization_id: listener.organization_id, dedupe_key: dedupeKey,
        event_name: event.name.slice(0, 160), payload, status: "pending", run_key: runKey,
      })
      await tx.update(Listener).set({ last_event_at: new Date() }).where(eq(Listener.id, listener.id))
      return "accepted" as const
    })
  } catch (error) {
    if (duplicateKey(error)) return "duplicate"
    throw error
  }
}

export async function claimDelivery() {
  const now = new Date()
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(Delivery).where(and(eq(Delivery.status, "pending"), lte(Delivery.available_at, now)))
      .orderBy(asc(Delivery.available_at)).limit(1).for("update", { skipLocked: true })
    if (!row) return null
    await tx.update(Delivery).set({ available_at: new Date(now.getTime() + 120_000), attempts: row.attempts + 1 }).where(eq(Delivery.id, row.id))
    return { ...row, attempts: row.attempts + 1 }
  })
}

export async function finishDelivery(id: DeliveryId, status: Exclude<ListenerDeliveryStatus, "pending">, detail: { runId?: DenTypeId<"automationRun"> | null; error?: string | null } = {}) {
  await db.update(Delivery).set({
    status, run_id: detail.runId ?? null, error: detail.error?.slice(0, 255) ?? null,
    ...(status === "delivered" ? {} : { payload: null }),
  }).where(and(eq(Delivery.id, id), eq(Delivery.status, "pending")))
}

export async function retryDelivery(id: DeliveryId, attempts: number, error: string) {
  if (attempts >= MAX_ATTEMPTS) return finishDelivery(id, "failed", { error })
  await db.update(Delivery).set({ available_at: new Date(Date.now() + Math.min(300_000, 1000 * 2 ** attempts)), error: error.slice(0, 255) })
    .where(and(eq(Delivery.id, id), eq(Delivery.status, "pending")))
}

export async function deferDelivery(delivery: Pick<ListenerDeliveryRow, "id" | "attempts" | "created_at">) {
  if (Date.now() - delivery.created_at.getTime() > BUSY_GIVE_UP_MS) return finishDelivery(delivery.id, "failed", { error: "target_busy" })
  await db.update(Delivery).set({ available_at: new Date(Date.now() + 30_000), attempts: Math.max(0, delivery.attempts - 1) })
    .where(and(eq(Delivery.id, delivery.id), eq(Delivery.status, "pending")))
}

export async function pruneDeliveries() {
  await db.delete(Delivery).where(lt(Delivery.created_at, new Date(Date.now() - LISTENER_DELIVERY_RETENTION_MS)))
}

export async function listDeliveries(listenerId: ListenerId, limit = 20) {
  return db.$primary.select({
    id: Delivery.id, eventName: Delivery.event_name, status: Delivery.status, attempts: Delivery.attempts,
    runId: Delivery.run_id, error: Delivery.error, createdAt: Delivery.created_at,
  }).from(Delivery).where(eq(Delivery.listener_id, listenerId)).orderBy(desc(Delivery.created_at), desc(Delivery.id)).limit(limit)
}

export function isListenerRunKey(runKey: string) {
  return isDenTypeId("listenerDelivery", runKey.split(":manual%3A")[1])
}

export async function listenerEventForRun(runKey: string, eventOnlyTarget?: { id: string; ownerMemberId: string; organizationId: string; state: string }) {
  const [row] = await db.$primary.select({
    organizationId: Listener.organization_id, userId: MemberTable.userId, ownerMemberId: Listener.owner_member_id, automationId: Listener.automation_id,
    listener: Listener.name, provider: Listener.provider, source: Watch.connection_name, eventName: Delivery.event_name, payload: Delivery.payload,
  }).from(Delivery).innerJoin(Listener, eq(Listener.id, Delivery.listener_id)).innerJoin(MemberTable, activeOwner)
    .leftJoin(Watch, eq(Watch.listener_id, Listener.id)).where(eq(Delivery.run_key, runKey)).limit(1)
  if (!row?.payload || !row.userId || !await organizationFeatureEnabled(row.organizationId, "eventListeners", { userId: row.userId })) return null
  if (eventOnlyTarget && (eventOnlyTarget.id !== row.automationId || eventOnlyTarget.organizationId !== row.organizationId || eventOnlyTarget.ownerMemberId !== row.ownerMemberId || eventOnlyTarget.state !== "active" || !await organizationFeatureEnabled(row.organizationId, "personalAgents", { userId: row.userId }))) return null
  return { listener: row.listener, provider: row.source ?? row.provider, eventName: row.eventName, payload: row.payload }
}

export async function runForKey(runKey: string) {
  const [row] = await db.$primary.select({ id: AutomationRunTable.id, status: AutomationRunTable.status }).from(AutomationRunTable)
    .where(eq(AutomationRunTable.idempotency_key, runKey)).limit(1)
  return row ?? null
}

export async function automationHasActiveRun(automationId: AutomationId) {
  const [row] = await db.$primary.select({ id: AutomationRunTable.id }).from(AutomationRunTable)
    .where(and(eq(AutomationRunTable.automation_id, automationId), inArray(AutomationRunTable.status, ["queued", "claimed", "running"]))).limit(1)
  return Boolean(row)
}

export async function deleteMemberListeners(database: Database, organizationId: OrganizationId, memberId: MemberId): Promise<void> {
  const owned = await database.select({ id: Listener.id }).from(Listener)
    .where(and(eq(Listener.organization_id, organizationId), eq(Listener.owner_member_id, memberId)))
  if (owned.length === 0) return
  const ids = owned.map((row) => row.id)
  await database.delete(Delivery).where(inArray(Delivery.listener_id, ids))
  await database.delete(Watch).where(inArray(Watch.listener_id, ids))
  await database.delete(Listener).where(inArray(Listener.id, ids))
}

export async function deleteOrganizationListeners(database: Database, organizationId: OrganizationId): Promise<void> {
  await database.delete(Delivery).where(eq(Delivery.organization_id, organizationId))
  await database.delete(Watch).where(eq(Watch.organization_id, organizationId))
  await database.delete(Listener).where(eq(Listener.organization_id, organizationId))
}
