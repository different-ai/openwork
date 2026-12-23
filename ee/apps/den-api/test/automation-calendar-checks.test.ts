import assert from "node:assert/strict"
import { test } from "node:test"
import { parseSavedCalendar, serializeSavedCalendar, type AutomationListItem } from "@openwork/automations"
import { AUTOMATION_CLOUD_DEFAULT_MODEL, type AutomationCalendarSchedule } from "@openwork/types/automations"
import type { SavedCalendarStore } from "../src/automations/calendar-store.js"
import { CalendarTriggerSource, type CalendarTriggerSourceDeps } from "../src/automations/calendar-trigger-source.js"

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const TICK = 15_000
const ZONE = "America/Los_Angeles"
const at = (time: string) => Date.parse(`2026-12-07T${time}:00-08:00`)

type Meeting = { id: string; start: number; end: number; status?: string }

function googleEvent(meeting: Meeting) {
  return {
    id: meeting.id, status: meeting.status ?? "confirmed", summary: "Planning",
    start: { dateTime: new Date(meeting.start).toISOString() }, end: { dateTime: new Date(meeting.end).toISOString() },
    organizer: { email: "owner@example.test", self: true },
    attendees: [
      { email: "owner@example.test", self: true, responseStatus: "accepted" },
      { email: "guest@example.com", responseStatus: "accepted" },
    ],
  }
}

function automation(input: { id?: string; owner?: string; edge?: "start" | "end"; offsetMinutes: number; createdAt?: number; timezone?: string }): AutomationListItem {
  const createdAt = input.createdAt ?? at("00:00") - 48 * HOUR
  const id = input.id ?? "atm_one"
  const schedule: AutomationCalendarSchedule = {
    kind: "calendar", timezone: input.timezone ?? ZONE, edge: input.edge ?? "start", offsetMinutes: input.offsetMinutes,
    rule: { withExternalAttendees: false },
  }
  return {
    automation: {
      id, organizationId: "org_one", ownerMemberId: input.owner ?? "mem_one", name: "Meeting notes", state: "active",
      currentRevisionId: `${id}_r1`, nextDueAt: null, latestRunAt: null, needsAttentionReason: null, archivedAt: null, createdAt, updatedAt: createdAt,
    },
    revision: {
      id: `${id}_r1`, automationId: id, version: 1, instructions: "Prepare", schedule, model: AUTOMATION_CLOUD_DEFAULT_MODEL,
      executionTarget: "cloud", maximumRuntimeMs: 900_000, digest: "digest", createdAt,
    },
    latestRun: null,
  } as unknown as AutomationListItem
}

function memoryStore() {
  const rows = new Map<string, { events: string | null; checkedAt: number | null; failed: boolean; readingUntil: number }>()
  const store: SavedCalendarStore = {
    checks: async () => [...rows].map(([ownerMemberId, row]) => ({ ownerMemberId, checkedAt: row.checkedAt, failed: row.failed })),
    events: async (id) => parseSavedCalendar(rows.get(id)?.events ?? null),
    startReading: async ({ ownerMemberId }, { checkedAt, now }) => {
      const row = rows.get(ownerMemberId) ?? { events: null, checkedAt: null, failed: false, readingUntil: 0 }
      if (row.checkedAt !== checkedAt || row.readingUntil > now) return false
      rows.set(ownerMemberId, { ...row, readingUntil: now + MINUTE })
      return true
    },
    save: async (id, { events, now }) => { rows.set(id, { events: serializeSavedCalendar(events), checkedAt: now, failed: false, readingUntil: 0 }) },
    readFailed: async (id, now) => {
      const row = rows.get(id)
      if (row) rows.set(id, { ...row, checkedAt: now, failed: true, readingUntil: 0 })
    },
    remove: async (ids) => { for (const id of ids) rows.delete(id) },
  }
  return { rows, store }
}

function world(input: { meetings?: Meeting[]; items: AutomationListItem[]; smart?: boolean }) {
  const saved = memoryStore()
  const state = {
    meetings: input.meetings ?? [], items: input.items, smart: input.smart ?? true, now: 0,
    outcome: "ok" as "ok" | "google_api_error" | "needs_connection",
    reads: [] as { at: number; timeMin: string; timeMax: string }[],
    runs: [] as { id: string; at: number; scheduledFor: number }[],
    attention: [] as string[],
    rows: saved.rows,
  }
  const claims = new Set<string>()
  const deps: CalendarTriggerSourceDeps = {
    list: async () => state.items,
    read: async ({ timeMin, timeMax }) => {
      state.reads.push({ at: state.now, timeMin, timeMax })
      if (state.outcome !== "ok") return { kind: state.outcome }
      const items = state.meetings.filter((meeting) => meeting.end > Date.parse(timeMin) && meeting.start < Date.parse(timeMax))
      return { kind: "ok", json: { items: items.map(googleEvent) } }
    },
    claim: async (item, occurrence) => {
      const key = `${item.automation.id} ${occurrence.nonce}`
      if (claims.has(key)) return null
      claims.add(key)
      state.runs.push({ id: item.automation.id, at: state.now, scheduledFor: occurrence.scheduledFor })
      return key
    },
    needsConnection: async (item) => { state.attention.push(item.automation.id) },
    smartChecks: async () => state.smart,
    saved: saved.store,
  }
  const run = async (sources: CalendarTriggerSource[], from: number, to: number) => {
    for (let now = from; now < to; now += TICK) {
      state.now = now
      await Promise.all(sources.map((source) => source.tick(now)))
    }
  }
  return { state, run, source: () => new CalendarTriggerSource(deps) }
}

const meeting = (id: string, start: string, minutes = 30): Meeting => ({ id, start: at(start), end: at(start) + minutes * MINUTE })

test("a quiet day is read every 30 minutes from 07:00 to 19:00 and every 4 hours overnight, 24 hours ahead", async () => {
  const { state, run, source } = world({ items: [automation({ offsetMinutes: -10 })] })
  await run([source()], at("00:00"), at("00:00") + 24 * HOUR)
  const times = state.reads.map((read) => new Date(read.at - 8 * HOUR).toISOString().slice(11, 16))
  assert.deepEqual(times.slice(0, 5), ["00:00", "04:00", "07:00", "07:30", "08:00"])
  assert.deepEqual(times.slice(-3), ["18:00", "18:30", "22:30"])
  assert.equal(state.reads.length, 27)
  const [first] = state.reads
  assert.equal(Date.parse(first?.timeMax ?? "") - at("00:00"), 24 * HOUR)
  assert.equal(at("00:00") - Date.parse(first?.timeMin ?? ""), 135 * MINUTE)
})

test("six meetings cost about 33 reads a day, against 288 before", async (t) => {
  const meetings = ["08:22", "09:52", "11:37", "13:22", "15:07", "16:52"].map((start, index) => meeting(`m${index}`, start))
  const counts: Record<string, number> = {}
  for (const smart of [true, false]) {
    const { state, run, source } = world({ meetings, smart, items: [automation({ offsetMinutes: -10 })] })
    await run([source()], at("00:00"), at("00:00") + 24 * HOUR)
    assert.equal(state.runs.length, 6)
    counts[smart ? "smart" : "polled"] = state.reads.length
  }
  t.diagnostic(JSON.stringify(counts))
  assert.equal(counts.polled, 288)
  assert.ok((counts.smart ?? 99) <= 33)
})

test("a run is confirmed once, and that read resets the 30-minute timer", async () => {
  const { state, run, source } = world({ meetings: [meeting("m", "10:30")], items: [automation({ offsetMinutes: -10 })] })
  await run([source()], at("10:00"), at("11:00"))
  assert.deepEqual(state.reads.map((read) => read.at), [at("10:00"), at("10:20"), at("10:50")])
  assert.deepEqual(state.runs, [{ id: "atm_one", at: at("10:20"), scheduledFor: at("10:20") }])
})

test("a list read under 5 minutes ago confirms the run by itself", async () => {
  const { state, run, source } = world({ meetings: [meeting("m", "10:14")], items: [automation({ offsetMinutes: -10 })] })
  await run([source()], at("10:00"), at("10:10"))
  assert.equal(state.reads.length, 1)
  assert.equal(state.runs.length, 1)
})

test("a moved meeting runs at its new time only, and a cancelled one never runs", async () => {
  const { state, run, source } = world({ meetings: [meeting("moved", "10:30"), meeting("gone", "10:31")], items: [automation({ offsetMinutes: -10 })] })
  const den = source()
  await run([den], at("10:00"), at("10:05"))
  state.meetings = [meeting("moved", "11:30"), { ...meeting("gone", "10:31"), status: "cancelled" }]
  await run([den], at("10:05"), at("12:00"))
  assert.deepEqual(state.runs, [{ id: "atm_one", at: at("11:20"), scheduledFor: at("11:20") }])
})

test("a restart keeps the saved list: no new read, and no second run", async () => {
  const { state, run, source } = world({ meetings: [meeting("m", "10:14"), meeting("n", "10:40")], items: [automation({ offsetMinutes: -10 })] })
  await run([source()], at("10:00"), at("10:05"))
  await run([source()], at("10:05"), at("10:30"))
  assert.equal(state.runs.length, 1)
  assert.ok(state.reads.length <= 2, "at most one confirmation while the first run is still within its window")
  await run([source()], at("10:30"), at("10:31"))
  assert.equal(state.runs.length, 2)
})

test("two Den replicas share one set of reads", async () => {
  const { state, run, source } = world({ meetings: [meeting("m", "10:30")], items: [automation({ offsetMinutes: -10 })] })
  await run([source(), source()], at("10:00"), at("11:00"))
  assert.equal(state.reads.length, 3)
  assert.equal(state.runs.length, 1)
})

test("creating or editing refreshes, at most every 5 minutes, and a due run is still confirmed", async () => {
  const { state, run, source } = world({ items: [automation({ offsetMinutes: -10 })] })
  const den = source()
  await run([den], at("10:00"), at("10:12"))
  state.meetings = [meeting("m", "10:36")]
  for (const minute of [12, 13, 14, 15, 16]) {
    state.items = [automation({ offsetMinutes: -10, createdAt: at(`10:${minute}`) - 1 })]
    await run([den], at(`10:${minute}`), at(`10:${minute + 1}`))
  }
  assert.deepEqual(state.reads.map((read) => read.at), [at("10:00"), at("10:12")])
  await run([den], at("10:17"), at("10:30"))
  assert.deepEqual(state.reads.map((read) => read.at), [at("10:00"), at("10:12"), at("10:17"), at("10:26")])
  assert.equal(state.runs.length, 1)
})

test("a before-the-meeting run may be late until the meeting starts; an after-the-meeting run keeps 10 minutes", async () => {
  const before = automation({ id: "atm_before", offsetMinutes: -60 })
  const after = automation({ id: "atm_after", edge: "end", offsetMinutes: 0 })
  const { state, run, source } = world({ items: [before, after] })
  const den = source()
  await run([den], at("10:00"), at("10:05"))
  state.meetings = [meeting("soon", "10:45"), meeting("started", "10:29", 60), meeting("over", "10:06", 12)]
  await run([den], at("10:05"), at("10:40"))
  assert.deepEqual(state.runs, [{ id: "atm_before", at: at("10:30"), scheduledFor: at("09:45") }])
})

test("a failed read keeps the saved meetings running and is retried every 5 minutes", async () => {
  const { state, run, source } = world({ meetings: [meeting("m", "10:43")], items: [automation({ offsetMinutes: -10 })] })
  const den = source()
  await run([den], at("10:00"), at("10:29"))
  state.outcome = "google_api_error"
  await run([den], at("10:29"), at("10:41"))
  assert.deepEqual(state.reads.map((read) => read.at), [at("10:00"), at("10:30"), at("10:35"), at("10:40")])
  assert.equal(state.runs.length, 1)
  state.outcome = "ok"
  await run([den], at("10:41"), at("11:15"))
  assert.deepEqual(state.reads.slice(4).map((read) => read.at), [at("10:45")])
})

test("missing Google access flags the Automation and forgets the saved list", async () => {
  const { state, run, source } = world({ items: [automation({ offsetMinutes: -10 })] })
  const den = source()
  await run([den], at("10:00"), at("10:01"))
  state.outcome = "needs_connection"
  await run([den], at("10:30"), at("10:30") + TICK)
  assert.deepEqual(state.attention, ["atm_one"])
  assert.equal(state.rows.size, 0)
})

test("the saved list goes when the last calendar Automation does, or when smart checks are turned off", async () => {
  const { state, run, source } = world({ items: [automation({ offsetMinutes: -10 })] })
  const den = source()
  await run([den], at("10:00"), at("10:01"))
  assert.equal(state.rows.size, 1)
  state.smart = false
  await run([den], at("10:01"), at("10:02"))
  assert.equal(state.rows.size, 0)
  state.smart = true
  await run([den], at("10:02"), at("10:03"))
  state.items = []
  await run([den], at("10:03"), at("10:04"))
  assert.equal(state.rows.size, 0)
  assert.equal(state.reads.length, 3)
})

test("only meetings a trigger could run for are saved, and an unreadable list is read again", async () => {
  const { state, run, source } = world({ meetings: [meeting("m", "12:00"), { ...meeting("gone", "13:00"), status: "cancelled" }], items: [automation({ offsetMinutes: -10 })] })
  await run([source()], at("10:00"), at("10:01"))
  const row = state.rows.get("mem_one")
  assert.deepEqual(parseSavedCalendar(row?.events ?? null)?.map((event) => event.id), ["m"])
  if (row) row.events = "{\"v\":2}"
  await run([source()], at("10:06"), at("10:07"))
  assert.equal(state.reads.length, 2)
})
