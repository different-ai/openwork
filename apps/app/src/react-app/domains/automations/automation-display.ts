import type { Automation, AutomationRun, AutomationSchedule } from "@openwork/types/automations"
import { formatAutomationSchedule, formatAutomationWeekdays } from "@openwork/types/automation-schedule"
import { runResultData } from "@/react-app/kernel/automation-run-messages"
import { runStatusLabel } from "./automation-format"
import { currentLocale } from "@/i18n"

const clockTime = (at: number) => new Intl.DateTimeFormat(currentLocale(), { hour: "numeric", minute: "2-digit", timeZone: "UTC" }).format(at)
const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone
const weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]

export function scheduleZone(zone: string) {
  return new Intl.DateTimeFormat(currentLocale(), { timeZone: zone, timeZoneName: "longGeneric" })
    .formatToParts().find(part => part.type === "timeZoneName")?.value ?? zone
}

export function shortSchedule(schedule: AutomationSchedule, zone = localZone): string {
  if (schedule.kind === "event") return "When an event arrives"
  if (schedule.kind !== "daily" && schedule.kind !== "weekly") return formatAutomationSchedule(schedule)
  const days = schedule.kind === "weekly" ? schedule.daysOfWeek : []
  const cadence = schedule.kind === "daily" || days.length === 7 ? "Daily"
    : days.join() === "1,2,3,4,5" ? "Weekdays"
    : days.join() === "0,6" ? "Weekends"
    : days.length === 1 ? `Every ${weekdays[days[0]]}`
    : formatAutomationWeekdays(days)
  const at = clockTime(Date.UTC(2024, 0, 1, schedule.hour, schedule.minute))
  return `${cadence} at ${at}${zone === schedule.timezone ? "" : ` · ${schedule.timezone.replaceAll("_", " ")}`}`
}

export function runDate(timestamp: number, zone?: string) {
  const date = new Date(timestamp)
  const includeYear = date.getFullYear() !== new Date().getFullYear()
  const day = new Intl.DateTimeFormat(currentLocale(), { month: "short", day: "numeric", year: includeYear ? "numeric" : undefined, timeZone: zone }).format(date)
  const time = new Intl.DateTimeFormat(currentLocale(), { hour: "numeric", minute: "2-digit", timeZone: zone }).format(date)
  return `${day} · ${time}`
}

export function nextRunLabel(task: Pick<Automation, "state" | "nextDueAt">, schedule: AutomationSchedule) {
  if (task.state === "archived") return "Archived"
  if (task.state === "inactive") return "Paused"
  if (task.state === "needs_attention") return "Needs attention"
  if (schedule.kind === "event") return "On event"
  if (task.nextDueAt === null) return schedule.kind === "calendar" ? "Next meeting" : "Not scheduled"
  return runDate(task.nextDueAt, schedule.timezone)
}

export function compareNextRun(a: Pick<Automation, "state" | "nextDueAt">, b: Pick<Automation, "state" | "nextDueAt">) {
  const rank = (task: typeof a) => task.state === "needs_attention" ? -1
    : task.state === "active" ? task.nextDueAt ?? Number.MAX_SAFE_INTEGER - 1 : Number.MAX_SAFE_INTEGER
  return rank(a) - rank(b)
}

export function runTitle(run: AutomationRun) {
  const status = runStatusLabel(run)
  return status.charAt(0).toUpperCase() + status.slice(1)
}

export function runPreview(run: Pick<AutomationRun, "error" | "resultSummary" | "status">) {
  if (run.error?.message.trim()) return run.error.message.trim()
  if (run.resultSummary?.trim()) return runResultData(run.resultSummary) === null ? run.resultSummary.trim() : "Structured result"
  return run.status === "succeeded" ? "Completed without a summary" : ""
}
