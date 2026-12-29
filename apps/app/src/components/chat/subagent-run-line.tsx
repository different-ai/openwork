"use client"

import { useEffect, useMemo, useRef, useState } from "react"

import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import { useMessageList } from "@/components/chat/message-list-provider"
import { taskChildSessionId, type TaskToolPart } from "@/lib/build-in-tools"
import { isToolPartInFlight } from "@/lib/tool-activity"
import { formatElapsedSeconds, getToolCallStartedAt, trackToolCallDuration } from "@/lib/tool-call-duration"
import { cn } from "@/lib/utils"
import { t } from "@/i18n"
import { useSessionActivityStore } from "@/react-app/domains/session/status/session-activity-store"
import { hasNoNewActivity } from "@/react-app/domains/session/status/session-progress"
import { statusKey } from "@/react-app/domains/session/sync/session-sync"
import { useQueryCacheSelection, useQueryCacheState } from "@/react-app/infra/query-cache-state"
import type { SessionStatus } from "@opencode-ai/sdk/v2/client"
import { NO_RUNNING_JOBS, type RunningJob } from "@/app/lib/background-shell-tasks"

type SubagentRunLineProps = {
  part: TaskToolPart
  className?: string
  parentActive?: boolean
}

export function subagentRunActivity(input: {
  permissionPending: boolean
  questionPending?: boolean
  retrying?: boolean
  resultPending?: boolean
  childFailed?: boolean
  noNewActivity?: boolean
  timingUnknown?: boolean
  syncDegraded?: boolean
  inFlight: boolean
  failed: boolean
}): "waiting-permission" | "waiting-question" | "waiting-result" | "waiting-start" | "retrying" | "no-new-activity" | "reconnecting" | "shimmer" | "failed" | "completed" {
  if (input.permissionPending) return "waiting-permission"
  if (input.questionPending) return "waiting-question"
  if (input.inFlight && input.retrying) return "retrying"
  if (input.inFlight && input.syncDegraded) return "reconnecting"
  if (input.failed || input.childFailed) return "failed"
  if (input.inFlight && input.resultPending) return "waiting-result"
  if (input.inFlight && input.timingUnknown) return "waiting-start"
  if (input.inFlight && input.noNewActivity) return "no-new-activity"
  if (input.inFlight) return "shimmer"
  return "completed"
}

export function agentName(slug: string): string {
  const words = slug.split(/[-_.\s]+/).filter(Boolean)
  if (words.length === 0) return t("composer.agent_label")
  return words
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ")
}

export function isStoppedTaskError(errorText: string | undefined): boolean {
  return /abort|interrupt|cancel/i.test(errorText ?? "")
}

export function subagentChildRunning(runActive: boolean | undefined, status: SessionStatus | null | undefined): boolean {
  return runActive === true || status?.type === "busy" || status?.type === "retry"
}

export function useRunningSubagentIds(
  workspaceId: string,
  childSessionIds: readonly string[],
  jobs: readonly RunningJob[] = NO_RUNNING_JOBS,
): string[] {
  const jobChildIds = useMemo(() => new Set(jobs.flatMap((job) => job.kind === "subagent" ? [job.childSessionId] : [])), [jobs])
  const runningByRecord = useSessionActivityStore((state) => {
    const records = state.recordsByWorkspaceId[workspaceId]
    return childSessionIds.filter((id) => records?.[id]?.runActive).join("\n")
  })
  const runningByEngineStatus = useQueryCacheSelection((queryClient) => childSessionIds
    .filter((id) => subagentChildRunning(false, queryClient.getQueryData<SessionStatus>(statusKey(workspaceId, id))))
    .join("\n"), "")
  return useMemo(() => {
    const running = new Set([...runningByRecord.split("\n"), ...runningByEngineStatus.split("\n")])
    return [...new Set([...childSessionIds, ...jobChildIds])].filter((id) => jobChildIds.has(id) || running.has(id))
  }, [runningByRecord, runningByEngineStatus, childSessionIds, jobChildIds])
}

export function useSubagentRunState(part: TaskToolPart, parentActive: boolean, workspaceId: string, syncDegraded: boolean, jobStartedAt?: number) {
  const childSessionId = taskChildSessionId(part)
  const child = useSessionActivityStore((state) => (
    childSessionId
      ? state.recordsByWorkspaceId[workspaceId]?.[childSessionId]
      : undefined
  ))
  const childStatus = useQueryCacheState<SessionStatus | null>(
    childSessionId ? statusKey(workspaceId, childSessionId) : null, null,
  )
  const permissionPending = (child?.waitingPermissionIds.length ?? 0) > 0
  const questionPending = (child?.waitingQuestionIds.length ?? 0) > 0
  const childRunning = jobStartedAt !== undefined || subagentChildRunning(child?.runActive, childStatus)
  const inFlight = isToolPartInFlight(part) || childRunning
  const isFailed = part.state === "output-error"
  const startedAt = childRunning && child && child.runStartedAt > 0 ? child.runStartedAt : jobStartedAt ?? getToolCallStartedAt(part)
  const lastProgressAt = child?.lastProgressAt || startedAt || 0
  const noNewActivity = hasNoNewActivity({
    active: inFlight, lastProgressAt, now: Date.now(),
  })
  const activity = subagentRunActivity({
    permissionPending, questionPending, retrying: childStatus?.type === "retry" || child?.retrying, noNewActivity,
    timingUnknown: startedAt === null,
    syncDegraded, inFlight, failed: isFailed,
    childFailed: child?.errorActive || child?.delegationOutcome === "failed",
    resultPending: !childRunning && (Boolean(child && !child.runActive && child.runStatusAt > 0) || !parentActive),
  })
  const errorText = part.state === "output-error" ? part.errorText : undefined
  return {
    childSessionId, child, childRunning, inFlight, isFailed, permissionPending, questionPending,
    startedAt, activity, stoppedByError: child?.delegationOutcome === "stopped" || (isFailed && isStoppedTaskError(errorText)),
  }
}

export function useElapsedSeconds(active: boolean, startedAt: number | null, syncDegraded: boolean, key?: string): number {
  const [elapsedSeconds, setElapsedSeconds] = useState(0)
  useEffect(() => {
    if (!active || startedAt === null || syncDegraded) return
    const update = () => {
      setElapsedSeconds(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)))
    }
    update()
    const interval = window.setInterval(update, 1000)
    return () => window.clearInterval(interval)
  }, [active, startedAt, key, syncDegraded])
  return elapsedSeconds
}

export function SubagentRunLine({ part, className, parentActive = true }: SubagentRunLineProps) {
  const [open, setOpen] = useState(false)
  const { onOpenSubagentSession, onStopSubagentSession, composerSubagentToolCallIds, syncDegraded, workspaceId } = useMessageList()
  const [stopping, setStopping] = useState(false)
  const [stopError, setStopError] = useState<string | null>(null)
  const stoppedByPerson = useRef(false)
  const {
    childSessionId, child, childRunning, inFlight, isFailed, permissionPending, questionPending,
    startedAt, activity, stoppedByError,
  } = useSubagentRunState(part, parentActive, workspaceId, syncDegraded)
  const duration = trackToolCallDuration(part)
  const elapsedSeconds = useElapsedSeconds(inFlight, startedAt, syncDegraded, part.toolCallId)
  const title = part.input?.description?.trim().slice(0, 160) || t("chat.sub_agent_task")
  const stopped = stoppedByPerson.current || stoppedByError
  const agent = agentName(part.input?.subagent_type ?? "")
  const status = stopping ? t("composer.stopping") : stopError ? t("chat.could_not_stop_retry") : stopped && !childRunning ? t("session.subagent_tracker_stopped") : permissionPending
    ? t("session.subagent_permission_needed")
    : questionPending ? t("session.subagent_question_pending")
    : activity === "retrying" ? t("session.subagent_tracker_retrying")
    : activity === "failed" ? (stopped ? t("session.subagent_tracker_stopped") : t("chat.task_reported_an_error"))
    : activity === "waiting-result" ? t("chat.waiting_for_task_result")
    : activity === "waiting-start" ? t("chat.waiting_for_task_update")
    : activity === "no-new-activity" ? t("chat.still_working_waiting_for_updates")
    : inFlight
    ? syncDegraded
      ? t("chat.connection_lost_reconnecting")
      : t("chat.working", { elapsed_seconds: formatElapsedSeconds(elapsedSeconds) })
    : isFailed
      ? t("common.task_failed")
      : t("session.remote_task_completed")

  const latest = inFlight && child?.latestActivity
    ? (child.lastProgressAt > 0 ? t("chat.ago", { latest_activity: child.latestActivity, max: formatElapsedSeconds(Math.max(0, Math.floor((Date.now() - child.lastProgressAt) / 1000))) }) : `${child.latestActivity}`)
    : null
  const summary = `${status}${!inFlight && !isFailed && duration ? ` · ${duration}` : ""}`
  const details = [t("chat.agent", { agent }), title, summary, latest].filter(Boolean).join(" · ")
  const rowClass = "group flex w-full min-w-0 cursor-pointer items-baseline gap-3 text-start text-sm text-muted-foreground transition-colors hover:text-foreground"
  const lines = (
    <>
      <span className="min-w-0 truncate">{title}</span>
      <span role={stopError ? "alert" : undefined} className={cn("max-w-[55%] text-end tabular-nums", status === t("session.remote_task_completed") && "sr-only", (permissionPending || questionPending) && "font-medium text-amber-11", activity === "shimmer" && "ow-text-shimmer")}>
        {summary}
      </span>
    </>
  )

  if (childSessionId && onOpenSubagentSession) {
    return (
      <div
        data-subagent-run={part.toolCallId}
        data-subagent-session-id={childSessionId}
        data-subagent-activity={activity}
        data-subagent-permission={permissionPending ? "pending" : undefined}
        className={cn("flex min-w-0 max-w-full items-start gap-2", className)}
      >
        <button
          type="button"
          className={rowClass} title={details} aria-description={details}
          aria-label={t("chat.open_sub_agent_chat_3", { title })}
          onClick={() => onOpenSubagentSession(childSessionId)}
        >
          {lines}
        </button>
        {childRunning && onStopSubagentSession && !composerSubagentToolCallIds.has(part.toolCallId) ? (
          <button
            type="button"
            data-subagent-stop=""
            disabled={stopping}
            aria-label={stopping ? t("chat.stopping_sub_agent", { title }) : t("chat.stop_sub_agent", { title })}
            className="mt-0.5 shrink-0 cursor-pointer rounded-md px-1.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:cursor-default disabled:opacity-50"
            onClick={() => {
              setStopError(null)
              setStopping(true)
              void Promise.resolve().then(() => onStopSubagentSession(childSessionId)).then(() => { stoppedByPerson.current = true }, error => {
                setStopError(error instanceof Error ? error.message : t("session.background_task_stop_failed"))
              }).finally(() => setStopping(false))
            }}
          >
            {t("text_activity.stop")}
          </button>
        ) : null}
      </div>
    )
  }

  return (
    <Collapsible
      data-subagent-run={part.toolCallId}
      data-subagent-activity={activity}
      data-subagent-permission={permissionPending ? "pending" : undefined}
      open={open}
      onOpenChange={setOpen}
      className={cn("min-w-0 max-w-full", className)}
    >
      <CollapsibleTrigger
        className={rowClass} title={details} aria-description={details}
        aria-label={open ? t("chat.hide_details", { title }) : t("chat.show_details", { title })}
      >
        {lines}
      </CollapsibleTrigger>
      <CollapsibleContent className="h-(--collapsible-panel-height) overflow-hidden transition-[height] duration-150 ease-out data-starting-style:h-0 data-ending-style:h-0 [&[hidden]:not([hidden='until-found'])]:hidden">
        <div className="mt-2 flex flex-col gap-2 rounded-lg bg-muted p-2 text-xs">
          <span>{childSessionId ? t("chat.child_chat_navigation_is_unavailable") : t("chat.the_child_chat_is_not_available_yet")}</span>
          <span>{part.state === "output-available" ? t("chat.task_output_received") : isFailed ? t("chat.task_reported_an_error") : t("chat.waiting_for_task_output")}</span>
        </div>
      </CollapsibleContent>
    </Collapsible>
  )
}
