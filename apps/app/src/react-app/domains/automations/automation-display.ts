import type { Automation, AutomationRun, AutomationSchedule } from "@openwork/types/automations"
import { formatAutomationSchedule, formatAutomationWeekdays } from "@openwork/types/automation-schedule"
import { runResultData } from "@/react-app/kernel/automation-run-messages"
import { runStatusLabel } from "./automation-format"
import { currentLocale, t } from "@/i18n"

const clockTime = (at: number) => new Intl.DateTimeFormat(currentLocale(), { hour: "numeric", minute: "2-digit", timeZone: "UTC" }).format(at)
const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone
const weekdayName = (day: number) => new Intl.DateTimeFormat(currentLocale(), { weekday: "long", timeZone: "UTC" }).format(Date.UTC(2024, 0, 7 + day))

export function scheduleZone(zone: string) {
  return new Intl.DateTimeFormat(currentLocale(), { timeZone: zone, timeZoneName: "longGeneric" })
    .formatToParts().find(part => part.type === "timeZoneName")?.value ?? zone
}

export function shortSchedule(schedule: AutomationSchedule, zone = localZone): string {
  if (schedule.kind === "event") return t("automations.when_an_event_arrives")
  if (schedule.kind !== "daily" && schedule.kind !== "weekly") return formatAutomationSchedule(schedule)
  const days = schedule.kind === "weekly" ? schedule.daysOfWeek : []
  const cadence = schedule.kind === "daily" || days.length === 7 ? t("automations.daily")
    : days.join() === "1,2,3,4,5" ? t("automations.weekdays")
    : days.join() === "0,6" ? t("automations.weekends")
    : days.length === 1 ? t("automations.every", { weekdays: weekdayName(days[0]) })
    : formatAutomationWeekdays(days)
  const at = clockTime(Date.UTC(2024, 0, 1, schedule.hour, schedule.minute))
  return (zone === schedule.timezone ? t("automations.at", { cadence, at }) : t("automations.at_2", { cadence, at, replace_all: schedule.timezone.replaceAll("_", " ") }))
}

export function runDate(timestamp: number, zone?: string) {
  const date = new Date(timestamp)
  const includeYear = date.getFullYear() !== new Date().getFullYear()
  const day = new Intl.DateTimeFormat(currentLocale(), { month: "short", day: "numeric", year: includeYear ? "numeric" : undefined, timeZone: zone }).format(date)
  const time = new Intl.DateTimeFormat(currentLocale(), { hour: "numeric", minute: "2-digit", timeZone: zone }).format(date)
  return `${day} · ${time}`
}

export function nextRunLabel(task: Pick<Automation, "state" | "nextDueAt">, schedule: AutomationSchedule) {
  if (task.state === "archived") return t("composer.session_reference_archived")
  if (task.state === "inactive") return t("mcp.friendly_status_paused")
  if (task.state === "needs_attention") return t("connect.state_unavailable_label")
  if (schedule.kind === "event") return t("automations.on_event")
  if (task.nextDueAt === null) return schedule.kind === "calendar" ? t("automations.next_meeting") : t("automations.not_scheduled")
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
  if (run.resultSummary?.trim()) return runResultData(run.resultSummary) === null ? run.resultSummary.trim() : t("automations.structured_result")
  return run.status === "succeeded" ? t("automations.completed_without_a_summary") : ""
}
