import { formatAutomationSchedule } from "@openwork/types/automation-schedule"
import { ChevronRight } from "lucide-react"
import { useId } from "react"

import type { AutomationReviewDialogProps } from "@/components/chat/message-list-provider"
import { Button } from "@/components/ui/button"
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { currentLocale, t } from "@/i18n"

export function AutomationReviewDialog({
  open, onOpenChange, name, schedule, instructions, where, details, blockedReason, busy, canCreate, onCreate,
}: AutomationReviewDialogProps) {
  const titleId = useId()

  return (
    <Dialog open={open} onOpenChange={(nextOpen, eventDetails) => {
      if (busy && !nextOpen) eventDetails.cancel()
      else onOpenChange(nextOpen)
    }}>
      <DialogContent
        data-automation-review
        showCloseButton={false}
        className="grid-rows-[minmax(0,1fr)_auto] gap-4 lg:max-h-[calc(100dvh-2rem)] lg:max-w-xl motion-reduce:animate-none!"
      >
        <div
          role="region"
          aria-labelledby={titleId}
          tabIndex={0}
          className="min-w-0 space-y-3 overflow-y-auto [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
        >
          <DialogHeader>
            <DialogTitle id={titleId}>{name}</DialogTitle>
            <p>{formatAutomationSchedule(schedule, currentLocale())}</p>
            <p className="text-muted-foreground">{where}</p>
          </DialogHeader>
          <p className="whitespace-pre-wrap wrap-anywhere">{instructions}</p>
          {details != null ? (
            <details className="group/review">
              <summary className="flex w-fit cursor-pointer list-none items-center gap-1 rounded text-sm text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
                <ChevronRight aria-hidden="true" className="size-4 shrink-0 group-open/review:rotate-90" strokeWidth={1.5} />
                {t("session.details_label")}
              </summary>
              <div className="space-y-2 pt-2 text-xs text-muted-foreground">{details}</div>
            </details>
          ) : null}
        </div>
        <DialogFooter className="flex-col sm:flex-col">
          {blockedReason ? <p role="status" className="wrap-anywhere text-xs text-muted-foreground">{blockedReason}</p> : null}
          <div className="flex flex-wrap justify-end gap-2">
            <DialogClose disabled={busy} render={<Button type="button" variant="outline" size="sm" />}>
              {t("automation_card.close")}
            </DialogClose>
            <Button type="button" size="sm" disabled={!canCreate || busy} data-create-automation onClick={onCreate}>
              {t(busy ? "automation_card.turning_on" : "automation_card.turn_on")}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
