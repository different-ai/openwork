import {
  CALENDAR_CHECK_AHEAD_MS,
  CALENDAR_CHECK_FRESH_MS,
  CALENDAR_TRIGGER_GRACE_MS,
  CALENDAR_TRIGGER_POLL_MS,
  CALENDAR_TRIGGER_READ_MARGIN_MS,
  calendarCheckDue,
  calendarMeetingContext,
  calendarTriggerLateFrom,
  calendarTriggerOccurrences,
  type AutomationListItem,
  type CalendarTriggerOccurrence,
} from "@openwork/automations"
import { projectGoogleCalendarEvents, type CalendarEventFacts } from "@openwork/automations/proactive"
import type { AutomationRunTriggerContext } from "@openwork/types/automations"
import type { MemberCalendarRead } from "../routes/org/google-workspace.js"
import { appLogger } from "../observability/logger.js"
import type { SavedCalendarCheck, SavedCalendarStore } from "./calendar-store.js"

const logger = appLogger.child({ component: "automation_calendar_triggers" })

const LIST_LIMIT = 200
const CLAIMED_MEMORY = 5_000

export type CalendarTriggerOwner = { organizationId: string; ownerMemberId: string }

export type CalendarTriggerSourceDeps = {
  list: (limit: number) => Promise<AutomationListItem[]>
  read: (input: CalendarTriggerOwner & { timeMin: string; timeMax: string }) => Promise<MemberCalendarRead>
  claim: (item: AutomationListItem, occurrence: { scheduledFor: number; nonce: string; triggerContext: AutomationRunTriggerContext }) => Promise<string | null>
  needsConnection: (item: AutomationListItem, message: string) => Promise<void>
  smartChecks: (organizationId: string) => Promise<boolean>
  saved: SavedCalendarStore
}

type OwnerItems = { key: string; owner: CalendarTriggerOwner; items: AutomationListItem[] }
type DueRun = { item: AutomationListItem; memory: string; occurrence: CalendarTriggerOccurrence }

const CONNECT_MESSAGE = "Connect Google Calendar with calendar access in OpenWork so this Automation can run around your meetings."

export class CalendarTriggerSource {
  private readonly reads = new Map<string, { readAt: number; events: CalendarEventFacts[] }>()
  private readonly lists = new Map<string, { checkedAt: number | null; events: CalendarEventFacts[] | null }>()
  private readonly claimed = new Set<string>()

  constructor(private readonly deps: CalendarTriggerSourceDeps) {}

  async tick(now: number): Promise<string[]> {
    const owners = new Map<string, OwnerItems>()
    const listed = await this.deps.list(LIST_LIMIT)
    for (const item of listed) {
      if (item.revision.schedule.kind !== "calendar") continue
      const { organizationId, ownerMemberId } = item.automation
      const key = `${organizationId}\n${ownerMemberId}`
      const entry = owners.get(key) ?? { key, owner: { organizationId, ownerMemberId }, items: [] }
      entry.items.push(item)
      owners.set(key, entry)
    }
    const smart = await this.smartOwners([...owners.values()])
    for (const key of [...this.reads.keys()]) if (!owners.has(key) || smart.has(key)) this.reads.delete(key)
    const checks = await this.savedChecks([...smart.values()], listed.length < LIST_LIMIT)
    const started: string[] = []
    for (const entry of owners.values()) {
      try {
        const runs = smart.has(entry.key)
          ? checks ? await this.smartRuns(entry, checks.get(entry.owner.ownerMemberId) ?? null, now) : []
          : await this.polledRuns(entry, now)
        for (const run of runs) {
          const runId = await this.deps.claim(run.item, {
            scheduledFor: run.occurrence.at,
            nonce: run.occurrence.key,
            triggerContext: calendarMeetingContext(run.occurrence.event),
          })
          if (runId) started.push(runId)
          this.remember(run.memory)
        }
      } catch (error) {
        logger.warn("calendar trigger cycle failed for one owner", { error, automation_ids: entry.items.map((item) => item.automation.id) })
      }
    }
    return started
  }

  private async smartOwners(owners: OwnerItems[]): Promise<Map<string, OwnerItems>> {
    const organizations = new Map<string, boolean>()
    for (const { owner } of owners) {
      if (!organizations.has(owner.organizationId)) organizations.set(owner.organizationId, await this.deps.smartChecks(owner.organizationId))
    }
    return new Map(owners.filter(({ owner }) => organizations.get(owner.organizationId)).map((entry) => [entry.key, entry]))
  }

  private async savedChecks(owners: OwnerItems[], complete: boolean): Promise<Map<string, SavedCalendarCheck> | null> {
    try {
      const wanted = new Set(owners.map(({ owner }) => owner.ownerMemberId))
      for (const ownerMemberId of [...this.lists.keys()]) if (!wanted.has(ownerMemberId)) this.lists.delete(ownerMemberId)
      const rows = await this.deps.saved.checks()
      if (complete) await this.deps.saved.remove(rows.map((row) => row.ownerMemberId).filter((id) => !wanted.has(id)))
      return new Map(rows.map((row) => [row.ownerMemberId, row]))
    } catch (error) {
      logger.warn("saved calendars are unavailable; trying again on the next cycle", { error })
      return null
    }
  }

  private due(items: AutomationListItem[], events: CalendarEventFacts[], now: number, lateFrom: typeof calendarTriggerLateFrom): DueRun[] {
    return items.flatMap((item) => {
      const trigger = item.revision.schedule
      if (trigger.kind !== "calendar") return []
      const from = Math.max(lateFrom(trigger, now), item.revision.createdAt)
      return calendarTriggerOccurrences({ trigger, events, from, to: now + 1 })
        .map((occurrence) => ({ item, occurrence, memory: `${item.automation.id}\n${occurrence.key}` }))
        .filter(({ memory }) => !this.claimed.has(memory))
    })
  }

  private async polledRuns({ key, owner, items }: OwnerItems, now: number): Promise<DueRun[]> {
    const events = await this.events(key, owner, items, now)
    return events ? this.due(items, events, now, () => now - CALENDAR_TRIGGER_GRACE_MS) : []
  }

  private async smartRuns(entry: OwnerItems, check: SavedCalendarCheck | null, now: number): Promise<DueRun[]> {
    const checkedAt = check?.checkedAt ?? null
    const due = (events: CalendarEventFacts[]) => this.due(entry.items, events, now, calendarTriggerLateFrom)
    const checkDue = checkedAt === null || calendarCheckDue({
      checkedAt,
      failed: check?.failed ?? false,
      changedAt: Math.max(...entry.items.map((item) => item.revision.createdAt)),
      timezones: entry.items.flatMap(({ revision }) => revision.schedule.kind === "calendar" ? [revision.schedule.timezone] : []),
      now,
    })
    if (!checkDue) {
      const saved = await this.savedEvents(entry.owner, checkedAt)
      if (!saved && check?.failed) return []
      if (saved) {
        const runs = due(saved)
        if (runs.length === 0 || now - checkedAt < CALENDAR_CHECK_FRESH_MS) return runs
      }
    }
    const events = await this.checkCalendar(entry, checkedAt, now)
    return events ? due(events) : []
  }

  private async savedEvents({ ownerMemberId }: CalendarTriggerOwner, checkedAt: number | null): Promise<CalendarEventFacts[] | null> {
    const cached = this.lists.get(ownerMemberId)
    if (cached && cached.checkedAt === checkedAt) return cached.events
    const events = await this.deps.saved.events(ownerMemberId)
    this.lists.set(ownerMemberId, { checkedAt, events })
    return events
  }

  private async checkCalendar({ owner, items }: OwnerItems, checkedAt: number | null, now: number): Promise<CalendarEventFacts[] | null> {
    if (!await this.deps.saved.startReading(owner, { checkedAt, now })) return null
    const read = await this.deps.read({
      ...owner,
      timeMin: new Date(now - CALENDAR_TRIGGER_READ_MARGIN_MS).toISOString(),
      timeMax: new Date(now + CALENDAR_CHECK_AHEAD_MS).toISOString(),
    })
    if (read.kind === "ok") {
      const { events } = projectGoogleCalendarEvents(read.json)
      await this.deps.saved.save(owner.ownerMemberId, { events, now })
      return events
    }
    if (read.kind === "google_api_error") {
      logger.warn("google calendar read failed; trying again in a few minutes", { automation_ids: items.map((item) => item.automation.id) })
      await this.deps.saved.readFailed(owner.ownerMemberId, now)
      return this.savedEvents(owner, checkedAt)
    }
    for (const item of items) await this.deps.needsConnection(item, CONNECT_MESSAGE)
    await this.deps.saved.remove([owner.ownerMemberId])
    return null
  }

  private remember(memory: string) {
    this.claimed.add(memory)
    if (this.claimed.size <= CLAIMED_MEMORY) return
    const oldest = this.claimed.values().next()
    if (!oldest.done) this.claimed.delete(oldest.value)
  }

  private async events(key: string, owner: CalendarTriggerOwner, items: AutomationListItem[], now: number): Promise<CalendarEventFacts[] | null> {
    const cached = this.reads.get(key)
    if (cached && now - cached.readAt < CALENDAR_TRIGGER_POLL_MS) return cached.events
    const read = await this.deps.read({
      ...owner,
      timeMin: new Date(now - CALENDAR_TRIGGER_READ_MARGIN_MS).toISOString(),
      timeMax: new Date(now + CALENDAR_TRIGGER_READ_MARGIN_MS).toISOString(),
    })
    if (read.kind === "ok") {
      const events = projectGoogleCalendarEvents(read.json).events
      this.reads.set(key, { readAt: now, events })
      return events
    }
    this.reads.set(key, { readAt: now, events: cached?.events ?? [] })
    if (read.kind === "google_api_error") {
      logger.warn("google calendar read failed; trying again on the next poll", { automation_ids: items.map((item) => item.automation.id) })
      return cached?.events ?? null
    }
    for (const item of items) await this.deps.needsConnection(item, CONNECT_MESSAGE)
    this.reads.delete(key)
    return null
  }
}
