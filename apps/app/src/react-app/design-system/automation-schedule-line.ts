import { formatAutomationSchedule } from "@openwork/types/automation-schedule"
import type { AutomationSchedule } from "@openwork/types/automations"

import { t } from "@/i18n"

export function automationScheduleLine(
  schedule: AutomationSchedule,
  mode: string | null,
  { locale, now }: { locale?: Intl.LocalesArgument; now?: number } = {},
): string {
  const label = schedule.kind === "once"
    ? formatOnce(schedule, locale, now ?? Date.now())
    : formatAutomationSchedule(schedule, locale)
  return mode === null ? label : `${label} · ${mode}`
}

function formatOnce(
  { at, timezone: timeZone }: Extract<AutomationSchedule, { kind: "once" }>,
  locale: Intl.LocalesArgument,
  now: number,
): string {
  const year = new Intl.DateTimeFormat(locale, { timeZone, year: "numeric" })
  const date = new Intl.DateTimeFormat(locale, {
    timeZone,
    month: "short",
    day: "numeric",
    year: year.format(at) === year.format(now) ? undefined : "numeric",
  }).format(at)
  const time = new Intl.DateTimeFormat(locale, {
    timeZone,
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(at)
  return `${t("agents.when_date", { date, time })} (${t("automation_card.once")})`
}
