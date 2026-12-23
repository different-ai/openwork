"use client"

import { formatTime } from "@openwork/calendar"
import type { AutomationRunCardModel, AutomationRunIssue } from "@openwork/types/automation-run-card"
import { hideRawIds } from "@openwork/types/automation-run-text"
import { ChevronRight, Lock } from "lucide-react"
import { useId, useState } from "react"

export type WorkbotRunCardProps = {
  model: AutomationRunCardModel
  timeZone: string
  instructions?: string | null
  issueAction?: (issue: AutomationRunIssue) => { label: string; run: () => void } | null
}

const statusCopy: Record<AutomationRunCardModel["status"], { label: string; fallback: string }> = {
  working: { label: "Working", fallback: "Working on it" },
  done: { label: "Done", fallback: "Finished with nothing to report." },
  partly_done: { label: "Partly done", fallback: "Some steps did not finish." },
  failed: { label: "Failed", fallback: "This run did not finish." },
  needs_you: { label: "Needs you", fallback: "This run needs your attention." },
  missed: { label: "Missed", fallback: "This run never started." },
  cancelled: { label: "Cancelled", fallback: "This run was stopped." },
}

const issueCopy: Record<AutomationRunIssue["kind"], string> = {
  connection: "needs a fresh sign-in",
  approval: "asked for your approval",
  blocked: "is blocked by your organization",
  failed: "didn't work",
}

export function WorkbotRunCard({ model, timeZone, instructions, issueAction }: WorkbotRunCardProps) {
  const instructionsId = useId()
  const [open, setOpen] = useState(false)
  const { label, fallback } = statusCopy[model.status]
  const outcome = hideRawIds(model.outcome ?? "").trim() || fallback
  const instructionText = hideRawIds(instructions ?? "").trim()

  return (
    <div className="flex min-w-0 flex-col gap-1 py-2" data-workbot-run-card={model.runId} data-automation-run-status={model.status}>
      <div className="flex flex-wrap items-baseline gap-x-2 text-[12px] leading-4">
        <span className={`font-semibold ${model.status === "failed" ? "text-[var(--wb-danger)]" : "text-[var(--wb-text)]"}`}>{label}</span>
        <time dateTime={new Date(model.at).toISOString()} className="tabular-nums text-[var(--wb-muted)]">{formatTime(model.at, timeZone)}</time>
      </div>
      <p className="line-clamp-2 text-[12px] leading-4 wrap-anywhere text-[var(--wb-muted)]">{outcome}</p>
      {model.issues.length ? (
        <ul className="mt-1 border-t border-[var(--wb-row-line)] pt-1">
          {model.issues.slice(0, 3).map((issue) => {
            const name = hideRawIds(issue.connectionName ?? "").trim() || hideRawIds(issue.tool ?? "").trim() || "A step"
            const action = issueAction?.(issue)
            return (
              <li key={issue.key} className="flex min-h-7 items-center gap-2 py-0.5 text-[12px] leading-4 text-[var(--wb-text)]">
                {issue.kind === "blocked" ? <Lock size={16} strokeWidth={1.5} aria-hidden className="shrink-0 text-[var(--wb-muted)]" /> : null}
                <span className="min-w-0 flex-1 wrap-anywhere">{name} {issueCopy[issue.kind]}</span>
                {action ? (
                  <button type="button" onClick={action.run} className="min-h-7 max-w-[45%] shrink-0 rounded-[7px] bg-[var(--wb-chip)] px-2.5 py-1 text-center font-medium wrap-anywhere hover:bg-[var(--wb-bubble)] focus-visible:outline-none focus-visible:shadow-[var(--wb-focus)]">{action.label}</button>
                ) : null}
              </li>
            )
          })}
        </ul>
      ) : null}
      {instructionText ? (
        <>
          <button type="button" aria-expanded={open} aria-controls={instructionsId} onClick={() => setOpen((value) => !value)} className="-ml-1 flex min-h-7 items-center gap-1 self-start rounded-[7px] px-1 text-[12px] font-medium leading-4 text-[var(--wb-muted)] hover:bg-[var(--wb-chip)] hover:text-[var(--wb-text)] focus-visible:outline-none focus-visible:shadow-[var(--wb-focus)]">
            <ChevronRight size={16} strokeWidth={1.5} aria-hidden className={`motion-safe:transition-transform motion-safe:duration-150 motion-safe:ease-out ${open ? "rotate-90" : ""}`} />
            {open ? "Hide instructions" : "Show instructions"}
          </button>
          <div id={instructionsId} hidden={!open} role="region" aria-label="Instructions" tabIndex={open ? 0 : undefined} className="max-h-36 overflow-y-auto rounded-[7px] bg-[var(--wb-tray)] px-2.5 py-2 text-[12px] leading-4 wrap-anywhere whitespace-pre-wrap text-[var(--wb-text)] focus-visible:outline-none focus-visible:shadow-[var(--wb-focus)]">
            {open ? instructionText : null}
          </div>
        </>
      ) : null}
    </div>
  )
}
