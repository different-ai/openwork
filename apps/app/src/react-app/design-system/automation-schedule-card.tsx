import { CalendarClock, ChevronRight, Lock } from "lucide-react"

import type { AutomationScheduleCardProps } from "@/components/chat/message-list-provider"
import { Button } from "@/components/ui/button"
import { t } from "@/i18n"

import { automationScheduleLine } from "./automation-schedule-line"

export function AutomationScheduleCard({ name, schedule, mode, state, blocked, onOpen }: AutomationScheduleCardProps) {
  const scheduled = state === "scheduled"

  return (
    <div data-automation-schedule-card={state} className="flex max-w-full flex-col items-start gap-1">
      <Button
        type="button"
        variant="ghost"
        size="xs"
        className="max-w-full justify-start px-0 text-start font-normal whitespace-normal text-muted-foreground transition-colors motion-reduce:transition-none"
        onClick={onOpen}
      >
        {t(scheduled ? "automation_card.scheduled_link" : "automation_card.review_link")}
        <ChevronRight aria-hidden="true" className="size-4" strokeWidth={1.5} />
      </Button>
      <div className="flex w-fit max-w-full items-start gap-2.5 rounded-xl bg-muted px-3 py-2.5">
        <div className="grid size-8 shrink-0 place-items-center rounded-lg bg-dls-active text-muted-foreground">
          <CalendarClock aria-hidden="true" className="size-4" strokeWidth={1.5} />
        </div>
        <div className="min-w-0 wrap-anywhere">
          <div className="text-sm font-medium text-foreground">{name}</div>
          <div className="text-xs text-muted-foreground">
            {automationScheduleLine(schedule, mode)}
            {!scheduled ? (
              <>
                {" · "}
                {blocked ? <Lock aria-hidden="true" className="me-1 inline-block size-4 align-text-bottom" strokeWidth={1.5} /> : null}
                {t(blocked ? "automation_card.cannot_turn_on" : "automation_card.not_on_yet")}
              </>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  )
}
