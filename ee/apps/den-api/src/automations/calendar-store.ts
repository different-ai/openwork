import { parseSavedCalendar, serializeSavedCalendar } from "@openwork/automations"
import type { CalendarEventFacts } from "@openwork/automations/proactive"
import { and, eq, inArray, isNull, lte, or } from "@openwork-ee/den-db/drizzle"
import { AutomationOwnerCalendarTable as Calendar } from "@openwork-ee/den-db/schema"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { db } from "../db.js"
import type { CalendarTriggerOwner } from "./calendar-trigger-source.js"
import { automationUpdateChangedRows } from "./update-result.js"

const READING_MS = 60_000

export type SavedCalendarCheck = { ownerMemberId: string; checkedAt: number | null; failed: boolean }

export type SavedCalendarStore = {
  checks: () => Promise<SavedCalendarCheck[]>
  events: (ownerMemberId: string) => Promise<CalendarEventFacts[] | null>
  startReading: (owner: CalendarTriggerOwner, input: { checkedAt: number | null; now: number }) => Promise<boolean>
  save: (ownerMemberId: string, input: { events: CalendarEventFacts[]; now: number }) => Promise<void>
  readFailed: (ownerMemberId: string, now: number) => Promise<void>
  remove: (ownerMemberIds: string[]) => Promise<void>
}

const memberId = (value: string) => normalizeDenTypeId("member", value)

export const savedCalendarStore: SavedCalendarStore = {
  async checks() {
    const rows = await db.$primary
      .select({ ownerMemberId: Calendar.owner_member_id, checkedAt: Calendar.checked_at, failed: Calendar.read_failed })
      .from(Calendar)
    return rows.map((row) => ({ ...row, checkedAt: row.checkedAt?.getTime() ?? null }))
  },

  async events(ownerMemberId) {
    const [row] = await db.$primary.select({ events: Calendar.events }).from(Calendar)
      .where(eq(Calendar.owner_member_id, memberId(ownerMemberId))).limit(1)
    return parseSavedCalendar(row?.events ?? null)
  },

  async startReading(owner, { checkedAt, now }) {
    const id = memberId(owner.ownerMemberId)
    if (checkedAt === null) {
      await db.insert(Calendar).ignore().values({
        owner_member_id: id,
        organization_id: normalizeDenTypeId("organization", owner.organizationId),
      })
    }
    const result: unknown = await db.update(Calendar).set({ reading_until: new Date(now + READING_MS) }).where(and(
      eq(Calendar.owner_member_id, id),
      checkedAt === null ? isNull(Calendar.checked_at) : eq(Calendar.checked_at, new Date(checkedAt)),
      or(isNull(Calendar.reading_until), lte(Calendar.reading_until, new Date(now))),
    ))
    return automationUpdateChangedRows(result)
  },

  async save(ownerMemberId, { events, now }) {
    await db.update(Calendar)
      .set({ events: serializeSavedCalendar(events), checked_at: new Date(now), read_failed: false, reading_until: null })
      .where(eq(Calendar.owner_member_id, memberId(ownerMemberId)))
  },

  async readFailed(ownerMemberId, now) {
    await db.update(Calendar).set({ checked_at: new Date(now), read_failed: true, reading_until: null })
      .where(eq(Calendar.owner_member_id, memberId(ownerMemberId)))
  },

  async remove(ownerMemberIds) {
    if (ownerMemberIds.length === 0) return
    await db.delete(Calendar).where(inArray(Calendar.owner_member_id, ownerMemberIds.map(memberId)))
  },
}
