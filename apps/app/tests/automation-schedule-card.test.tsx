import { expect, mock, test } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import type { AutomationSchedule } from "@openwork/types/automations"
import { act } from "react"

import { AutomationScheduleCard } from "../src/react-app/design-system/automation-schedule-card"
import { automationScheduleLine } from "../src/react-app/design-system/automation-schedule-line"

const options = { locale: "en-US", now: Date.UTC(2026, 11, 1) }
const once: AutomationSchedule = {
  kind: "once",
  timezone: "America/Los_Angeles",
  at: Date.UTC(2026, 11, 21, 17),
}
const daily: AutomationSchedule = { kind: "daily", timezone: "Europe/Paris", hour: 9, minute: 15 }

test("a one-time schedule shows the run's local date, time, short zone and mode", () => {
  expect(automationScheduleLine(once, "Manual", options)).toBe("Dec 21 at 9:00 AM PST (once) · Manual")
})

test("a one-time schedule includes the year when it differs in its own time zone", () => {
  const newYear = Date.UTC(2027, 0, 1)
  expect(automationScheduleLine(once, null, { ...options, now: newYear })).toBe("Dec 21 at 9:00 AM PST (once)")
  expect(automationScheduleLine(once, null, { ...options, now: newYear + 8 * 60 * 60_000 })).toBe("Dec 21, 2026 at 9:00 AM PST (once)")
})

test("a daily schedule includes its zone exactly once and leaves out a null mode", () => {
  expect(automationScheduleLine(daily, null, options)).toBe("Daily · 09:15 · Europe/Paris")
})

test("a weekly schedule includes the days, zone and mode", () => {
  const schedule = { kind: "weekly", timezone: "Asia/Tokyo", daysOfWeek: [1, 3], hour: 18, minute: 5 } satisfies AutomationSchedule
  expect(automationScheduleLine(schedule, "Manual", options)).toBe("Weekly · Mon, Wed · 18:05 · Asia/Tokyo · Manual")
})

test("a calendar schedule shows the meeting-relative trigger and zone", () => {
  const schedule = {
    kind: "calendar",
    timezone: "America/New_York",
    edge: "start",
    offsetMinutes: -15,
    rule: { withExternalAttendees: true },
  } satisfies AutomationSchedule
  expect(automationScheduleLine(schedule, null, options)).toBe("15 min before each meeting · with people outside the organization · America/New_York")
})

test("interval and event schedules retain their shared labels", () => {
  const schedule = {
    kind: "interval",
    timezone: "UTC",
    everyHours: 3,
    startHour: 9,
    endHour: 18,
    daysOfWeek: [2, 4],
  } satisfies AutomationSchedule
  expect(automationScheduleLine(schedule, null, options)).toBe("Every 3 hours · 09:00–18:00 · Tue, Thu · UTC")
  expect(automationScheduleLine({ kind: "event" }, null, options)).toBe("On listener events only")
})

test("the whole card opens by pointer and keyboard, and drafts say they are off", async () => {
  const ownsDom = !GlobalRegistrator.isRegistered && typeof document === "undefined"
  if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" })
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true)

  const container = document.createElement("div")
  document.body.append(container)
  const root = (await import("react-dom/client")).createRoot(container)
  const onOpen = mock(() => {})
  const render = (state: "scheduled" | "draft", blocked = false) => act(async () => {
    root.render(<AutomationScheduleCard name="Morning summary" schedule={daily} mode="Manual" state={state} blocked={blocked} onOpen={onOpen} />)
  })

  try {
    await render("scheduled")
    const link = container.querySelector("button")
    if (!link) throw new Error("Missing schedule button")
    expect(container.querySelectorAll("button")).toHaveLength(1)
    const label = () => document.getElementById(link.getAttribute("aria-labelledby") ?? "")?.textContent
    const cardName = () => [...container.querySelectorAll("span")].find((element) => element.textContent === "Morning summary")
    expect(label()).toBe("Scheduled message")
    expect(container.textContent).toContain("Morning summary")
    expect(container.textContent).toContain("Daily · 09:15 · Europe/Paris · Manual")
    expect(container.textContent).not.toContain("Not on yet")
    await act(async () => { link.click() })
    expect(onOpen).toHaveBeenCalledTimes(1)

    link.focus()
    expect(document.activeElement).toBe(link)
    expect(link.tabIndex).toBe(0)
    expect(link.disabled).toBe(false)
    await act(async () => {
      const notCancelled = link.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }))
      // happy-dom does not generate the native button click for Enter.
      if (notCancelled) link.click()
    })
    expect(onOpen).toHaveBeenCalledTimes(2)
    await act(async () => { cardName()?.click() })
    expect(onOpen).toHaveBeenCalledTimes(3)

    await render("draft")
    expect(container.querySelectorAll("button")).toHaveLength(1)
    expect(label()).toBe("Review and turn on")
    await act(async () => { cardName()?.click() })
    expect(onOpen).toHaveBeenCalledTimes(4)
    expect(container.textContent).toContain("Manual · Not on yet")
    expect(container.textContent).not.toContain("Scheduled message")
    expect(container.textContent).not.toContain("Create and turn on")

    await render("draft", true)
    expect(label()).toBe("Review schedule")
    expect(container.textContent).toContain("Manual · Can't turn on yet")
    expect(container.textContent).not.toContain("Not on yet")
  } finally {
    await act(async () => root.unmount())
    container.remove()
    if (ownsDom) await GlobalRegistrator.unregister()
  }
})
