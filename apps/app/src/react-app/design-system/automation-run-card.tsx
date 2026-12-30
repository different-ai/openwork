import type { AutomationRunCardModel, AutomationRunIssue } from "@openwork/types/automation-run-card"
import { hideRawIds } from "@openwork/types/automation-run-text"
import { ChevronRight, Clock, Lock } from "lucide-react"
import { useState, type ReactNode } from "react"

import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { currentLocale, t } from "@/i18n"
import { cn } from "@/lib/utils"

export type AutomationRunIssueAction = { label: string; run: () => void }

export type AutomationRunCardProps = {
  model: AutomationRunCardModel
  instructions?: string | null
  issueAction?: (issue: AutomationRunIssue) => AutomationRunIssueAction | null
  onOpen?: () => void
  children?: ReactNode
}

const statusKeys = {
  working: "automation_card.status_working",
  done: "automation_card.status_done",
  partly_done: "automation_card.status_partly_done",
  failed: "automation_card.status_failed",
  needs_you: "automation_card.status_needs_you",
  missed: "automation_card.status_missed",
  cancelled: "automation_card.status_cancelled",
} satisfies Record<AutomationRunCardModel["status"], string>

const issueKeys = {
  connection: "automation_card.issue_connection",
  approval: "automation_card.issue_approval",
  blocked: "automation_card.issue_blocked",
  failed: "automation_card.issue_failed",
} satisfies Record<AutomationRunIssue["kind"], string>

const disclosureKeys = {
  instructions: { show: "automation_card.show_instructions", hide: "automation_card.hide_instructions" },
  activity: { show: "automation_card.show_activity", hide: "automation_card.hide_activity" },
}

const outcomeKeys = {
  working: "automation_card.outcome_working",
  done: "automation_card.outcome_empty",
  partly_done: "automation_card.outcome_empty",
  failed: "automation_card.outcome_failed",
  needs_you: null,
  missed: "automation_card.outcome_missed",
  cancelled: "automation_card.outcome_cancelled",
}

function RunTime({ at }: { at: number }) {
  const date = new Date(at)
  if (Number.isNaN(date.getTime())) return null

  const isToday = date.toDateString() === new Date().toDateString()
  return (
    <time
      dateTime={date.toISOString()}
      title={date.toLocaleString(currentLocale(), { dateStyle: "full", timeStyle: "long" })}
    >
      {date.toLocaleString(currentLocale(), { dateStyle: isToday ? undefined : "short", timeStyle: "short" })}
    </time>
  )
}

function issueLabel(issue: AutomationRunIssue) {
  const name = issue.connectionName || (issue.tool && hideRawIds(issue.tool).trim()) || t("automation_card.issue_step")
  const key = issue.kind === "connection" && !issue.needsConnection ? "automation_card.issue_connection_expired" : issueKeys[issue.kind]
  return t(key, { name })
}

function RunDisclosure({ section, children }: { section: "instructions" | "activity"; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const [opened, setOpened] = useState(false)
  return (
    <Collapsible className="contents" open={open} onOpenChange={(nextOpen) => {
      setOpen(nextOpen)
      if (nextOpen) setOpened(true)
    }}>
      <CollapsibleTrigger
        render={<Button type="button" variant="ghost" size="sm" className="order-1 h-auto min-h-7 whitespace-normal px-1 text-start text-dls-secondary" />}
      >
        <ChevronRight className={cn("size-4 motion-safe:transition-transform motion-safe:duration-150", open && "rotate-90")} strokeWidth={1.5} aria-hidden="true" />
        {t(disclosureKeys[section][open ? "hide" : "show"])}
      </CollapsibleTrigger>
      <CollapsibleContent className="order-2 w-full min-w-0" keepMounted={section === "activity"}>
        {opened ? <div className="pt-1">{children}</div> : null}
      </CollapsibleContent>
    </Collapsible>
  )
}

export function AutomationRunCard({ model, instructions, issueAction, onOpen, children }: AutomationRunCardProps) {
  const working = model.status === "working"
  const outcomeKey = outcomeKeys[model.status]
  const outcome = model.outcome?.trim() || (outcomeKey && t(outcomeKey))
  const hasInstructions = Boolean(instructions?.trim())
  const hasActivity = children != null && typeof children !== "boolean"

  return (
    <div
      className="not-prose w-full max-w-2xl space-y-2 rounded-2xl border border-dls-border bg-dls-surface px-4 py-3 text-sm text-dls-primary"
      data-automation-run-card={model.runId}
      data-automation-run-status={model.status}
    >
      <div className="flex items-start gap-2.5">
        <Clock className="mt-0.5 size-4 shrink-0 text-dls-secondary" strokeWidth={1.5} aria-hidden="true" />
        <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3 gap-y-0.5">
          <h3 className="min-w-0 flex-1 basis-32 wrap-anywhere font-medium">{model.name}</h3>
          <div className="flex flex-wrap gap-x-2 text-xs text-dls-secondary">
            <span className={model.status === "failed" ? "text-destructive" : undefined}>
              {t(statusKeys[model.status])}
            </span>
            <RunTime at={model.at} />
          </div>
        </div>
      </div>
      {outcome ? (
        <p
          role={working ? "status" : undefined}
          className={cn("wrap-anywhere text-dls-secondary", !hasActivity && "line-clamp-2", working && "motion-safe:animate-pulse")}
        >
          {outcome}
        </p>
      ) : null}
      {model.issues.length > 0 ? (
        <ul className="space-y-1">
          {model.issues.slice(0, 3).map((issue) => {
            const action = issueAction?.(issue)
            return (
              <li key={issue.key} className="flex items-start gap-2 text-dls-secondary">
                {issue.kind === "blocked" ? <Lock className="mt-0.5 size-4 shrink-0" strokeWidth={1.5} aria-hidden="true" /> : null}
                <span className="min-w-0 flex-1 wrap-anywhere">{issueLabel(issue)}</span>
                {action ? (
                  <Button type="button" variant="outline" size="xs" className="h-auto min-h-6 max-w-1/2 whitespace-normal wrap-anywhere" onClick={action.run}>
                    {action.label}
                  </Button>
                ) : null}
              </li>
            )
          })}
        </ul>
      ) : null}
      {hasInstructions || hasActivity || onOpen ? (
        <div className="-mx-1 flex flex-wrap gap-x-2">
          {hasInstructions ? (
            <RunDisclosure section="instructions">
              <p className="max-h-48 overflow-y-auto whitespace-pre-wrap wrap-anywhere px-1 text-dls-secondary">{hideRawIds(instructions ?? "")}</p>
            </RunDisclosure>
          ) : null}
          {hasActivity ? <RunDisclosure section="activity">{children}</RunDisclosure> : null}
          {onOpen ? (
            <Button type="button" variant="ghost" size="sm" className="order-1 h-auto min-h-7 whitespace-normal px-1 text-dls-secondary" onClick={onOpen}>
              {t("automation_card.open_run")}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
