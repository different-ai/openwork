"use client"

import { useEffect, useState } from "react"
import { ChevronRight } from "lucide-react"

import type { RunningJob } from "@/app/lib/background-shell-tasks"
import { commandPreview } from "@/components/chat/background-tasks"
import { Button } from "@/components/ui/button"
import { t } from "@/i18n"
import { formatElapsedSeconds } from "@/lib/tool-call-duration"
import { cn } from "@/lib/utils"
import type { BackgroundShell } from "@/react-app/domains/session/status/background-shell-store"

export type ComposerBackgroundTask = { id: string; label: string; startedAt: number; kind: Exclude<RunningJob["kind"], "subagent"> }

export function composerBackgroundTasks(shells: readonly BackgroundShell[], jobs: readonly RunningJob[], settledShellIds: readonly string[] = []): ComposerBackgroundTask[] {
  const tasks = new Map<string, ComposerBackgroundTask>(shells.map(shell => [
    shell.id, { id: shell.id, label: shell.command, startedAt: shell.startedAt, kind: "shell" },
  ]))
  for (const job of jobs) {
    if (job.kind === "subagent" || (job.kind === "shell" && settledShellIds.includes(job.shellId))) continue
    const id = job.kind === "shell" ? job.shellId : job.id
    tasks.set(id, { id, label: job.label, startedAt: job.startedAt, kind: job.kind })
  }
  return [...tasks.values()].sort((left, right) => left.startedAt - right.startedAt || left.id.localeCompare(right.id))
}

type ComposerBackgroundTasksProps = {
  tasks: readonly ComposerBackgroundTask[]
  syncDegraded: boolean
  belowAgents?: boolean
  onStop?: (taskId: string) => Promise<void>
}

export function ComposerBackgroundTasks(props: ComposerBackgroundTasksProps) {
  const count = props.tasks.length
  const [manualExpanded, setManualExpanded] = useState<boolean | null>(null)
  const expanded = manualExpanded ?? count <= 3
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (count === 0 || props.syncDegraded) return
    setNow(Date.now())
    const interval = window.setInterval(() => setNow(Date.now()), 1_000)
    return () => window.clearInterval(interval)
  }, [count, props.syncDegraded])

  if (count === 0) return null

  return (
    <div
      data-background-tasks={count}
      data-background-tasks-expanded={expanded ? "true" : "false"}
      className="overflow-hidden bg-transparent"
    >
      <button
        type="button"
        data-testid="background-tasks-toggle"
        aria-expanded={expanded}
        className={cn("group/toggle flex w-full cursor-pointer items-center gap-1.5 px-4 pb-1.5 text-start text-xs", props.belowAgents ? "pt-2" : "pt-3")}
        onClick={() => setManualExpanded(!expanded)}
      >
        <span className="shrink-0 font-medium text-gray-12">{t("session.background_tasks_label")}</span>
        <span data-background-tasks-summary className="min-w-0 truncate text-gray-9 transition-colors group-hover/toggle:text-gray-11">
          {t("session.background_tasks_summary_running", { count })}
        </span>
        <ChevronRight
          aria-hidden="true"
          size={14}
          className={cn("shrink-0 text-gray-9 transition-transform duration-150 ease-out group-hover/toggle:text-gray-11 motion-reduce:transition-none", expanded && "rotate-90")}
        />
      </button>
      <div hidden={!expanded} className="max-h-44 overflow-y-auto pt-0.5 pb-2">
        {props.tasks.map((task) => (
          <BackgroundTaskRow key={task.id} task={task} now={now} syncDegraded={props.syncDegraded} onStop={props.onStop} />
        ))}
      </div>
      <div aria-hidden="true" className={cn("mx-4 h-px bg-dls-border", !expanded && "mt-1.5")} />
    </div>
  )
}

function BackgroundTaskRow(props: { task: ComposerBackgroundTask; now: number; syncDegraded: boolean; onStop?: (taskId: string) => Promise<void> }) {
  const { task, onStop } = props
  const [stopping, setStopping] = useState(false)
  const [stopFailed, setStopFailed] = useState(false)
  const stop = async () => {
    if (!onStop || stopping || props.syncDegraded) return
    setStopFailed(false)
    setStopping(true)
    try {
      await onStop(task.id)
    } catch {
      setStopFailed(true)
    } finally {
      setStopping(false)
    }
  }
  const isCommand = task.kind === "shell"
  const Label = isCommand ? "code" : "span"
  const command = commandPreview(task.label) || t("session.background_tasks_label")
  const elapsed = task.startedAt > 0 ? formatElapsedSeconds(Math.max(0, Math.floor((props.now - task.startedAt) / 1_000))) : null
  return (
    <div
      data-background-task={task.id}
      className="group/row mx-2 flex h-9 min-w-0 items-center gap-3 rounded-lg px-2 text-[13px] transition-colors hover:bg-gray-2 focus-within:bg-gray-2"
    >
      <Label
        data-background-task-command=""
        title={task.label}
        className={cn("min-w-0 flex-1 truncate text-xs text-gray-11", isCommand && "font-mono")}
      >
        {command}
      </Label>
      <span
        data-background-task-status=""
        role={stopFailed ? "alert" : undefined}
        className={cn("shrink-0 text-xs tabular-nums", stopFailed ? "text-red-11" : "text-gray-9", !props.syncDegraded && !stopping && !stopFailed && "ow-text-shimmer")}
      >
        {stopping ? t("session.subagent_tracker_stopping") : stopFailed ? t("session.background_task_stop_failed") : props.syncDegraded ? t("session.subagent_tracker_reconnecting") : elapsed ? (
          <>
            <span className="sr-only">{t("session.background_task_running_prefix")} </span>
            {elapsed}
          </>
        ) : t("session.background_task_running_prefix")}
      </span>
      <span className={cn("flex w-[92px] shrink-0 justify-end max-sm:w-auto", !onStop && "max-sm:hidden")}>
        {onStop ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            data-background-task-stop=""
            aria-label={t("session.background_task_stop", { command })}
            title={props.syncDegraded ? t("session.subagent_tracker_reconnecting") : isCommand ? t("session.background_task_stop_hint") : t("text_activity.stop")}
            disabled={stopping || props.syncDegraded}
            className={cn("text-gray-11 hover:text-gray-12", !stopFailed && !stopping && "opacity-0 transition-opacity group-hover/row:opacity-100 group-focus-within/row:opacity-100 [@media(hover:none)]:opacity-100")}
            onClick={() => void stop()}
          >
            {stopFailed ? t("session.background_task_stop_retry") : t("text_activity.stop")}
          </Button>
        ) : null}
      </span>
    </div>
  )
}
