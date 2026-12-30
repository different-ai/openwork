import { PublicPart } from "@openwork/ui/modules"
import { useId } from "react"
import { CalendarClock, ChevronRight, Lock } from "lucide-react"

import type { AutomationScheduleCardProps } from "@/components/chat/message-list-provider"
import { Button, buttonVariants } from "@/components/ui/button"
import { t } from "@/i18n"
import { cn } from "@/lib/utils"

import { automationScheduleLine } from "./automation-schedule-line"

export function AutomationScheduleCard({ name, schedule, mode, state, blocked, onOpen }: AutomationScheduleCardProps) {
  const actionId = useId()
  const summaryId = useId()
  const scheduled = state === "scheduled"
  const reviewLabel = blocked ? "automation_card.review_link" : "automation_card.review_and_turn_on"

  return (
    <PublicPart
      path="automations.chat.card"
      value={{ label: t(scheduled ? "automation_card.scheduled_link" : reviewLabel), state, blocked: Boolean(blocked) }}
    >
      {({ label }) => (
        <Button
          type="button"
          variant="ghost"
          data-automation-schedule-card={state}
          aria-labelledby={actionId}
          aria-describedby={summaryId}
          className="group/schedule h-auto max-w-full flex-col items-start gap-1 rounded-xl p-0 text-start font-normal whitespace-normal motion-reduce:transition-none"
          onClick={onOpen}
        >
          {scheduled ? (
            <span id={actionId} className="flex items-center gap-1 text-xs text-muted-foreground group-hover/schedule:text-foreground">
              {label}
              <ChevronRight aria-hidden="true" className="size-4" strokeWidth={1.5} />
            </span>
          ) : null}
          <span className="flex w-fit max-w-full flex-wrap items-center gap-x-6 gap-y-2.5 rounded-xl bg-muted px-3 py-2.5 transition-colors group-hover/schedule:bg-muted/70 motion-reduce:transition-none">
            <span className="flex min-w-0 items-start gap-2.5">
              <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-dls-active text-muted-foreground">
                <CalendarClock aria-hidden="true" className="size-4" strokeWidth={1.5} />
              </span>
              <span id={summaryId} className="min-w-0 wrap-anywhere">
                <span className="block text-sm font-medium text-foreground">{name}</span>
                <span className="block text-xs text-muted-foreground">
                  {automationScheduleLine(schedule, mode)}
                  {!scheduled ? (
                    <>
                      {" · "}
                      {blocked ? <Lock aria-hidden="true" className="me-1 inline-block size-4 align-text-bottom" strokeWidth={1.5} /> : null}
                      {t(blocked ? "automation_card.cannot_turn_on" : "automation_card.not_on_yet")}
                    </>
                  ) : null}
                </span>
              </span>
            </span>
            {!scheduled ? (
              <span id={actionId} className={cn(buttonVariants({ variant: "outline", size: "sm" }), "bg-background dark:bg-background")}>
                {label}
              </span>
            ) : null}
          </span>
        </Button>
      )}
    </PublicPart>
  )
}
