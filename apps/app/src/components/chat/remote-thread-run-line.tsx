"use client"

import { useEffect, useState, type ReactNode } from "react"
import type { DynamicToolUIPart } from "ai"
import { ChevronRight } from "lucide-react"

import { useMessageList } from "@/components/chat/message-list-provider"
import { t } from "@/i18n"
import { remoteToolCallStartedAt, type RemoteThreadStart } from "@/lib/remote-session-thread"
import { cn } from "@/lib/utils"
import { usePanelTabStore } from "@/react-app/domains/session/panel/panel-tab-store"
import { RemoteThreadRowAnswers } from "@/react-app/domains/session/remote-threads/remote-thread-row-answers"
import { stopRemoteThread } from "@/react-app/domains/session/remote-threads/remote-thread-actions"
import {
  useFollowRemoteThread, useRemoteThread,
} from "@/react-app/domains/session/remote-threads/remote-thread-store"
import { rowQuestionOptions } from "@/lib/remote-session-answers"
import { remoteThreadSentence, remoteThreadView, type RemoteThreadView } from "@/react-app/domains/session/remote-threads/remote-thread-view"
import { useUiStateStore } from "@/react-app/shell/ui-state-store"

export function openRemoteThreadPanel(sessionId: string, workspaceId: string, start: RemoteThreadStart, label: string) {
  usePanelTabStore.getState().openTab(sessionId, {
    type: "remote-thread",
    id: `remote-thread:${start.key}`,
    label,
    threadKey: start.key,
    owner: { workspaceId, sessionId },
  })
  useUiStateStore.getState().setSidePanelState(sessionId, "panel")
}

export function RemoteThreadRunLine({ start, part, className }: { start: RemoteThreadStart; part: DynamicToolUIPart; className?: string }) {
  const { workspaceId, sessionId, readOnly, onOpenRemoteTask } = useMessageList()
  useFollowRemoteThread(start, { workspaceId, sessionId }, remoteToolCallStartedAt(part))
  const entry = useRemoteThread(start.key)
  const [stopping, setStopping] = useState(false)
  const [stoppedHere, setStoppedHere] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const view = remoteThreadView(start, entry, now, stoppedHere)
  const ticking = view.state === "running" && !view.lastChecked
  useEffect(() => {
    if (!ticking) return
    const interval = window.setInterval(() => setNow(Date.now()), 1_000)
    return () => window.clearInterval(interval)
  }, [ticking])
  const stop = view.active && view.started && entry && !readOnly ? () => {
    setStopping(true)
    void stopRemoteThread(entry).then((failure) => {
      if (!failure) setStoppedHere(true)
    }).finally(() => setStopping(false))
  } : null

  const choices = entry && !readOnly && view.waitingFor === "question" ? rowQuestionOptions(entry.status?.pending) : null
  const withAnswers = (row: ReactNode, openTask: (() => void) | null) => {
    if (!entry || !choices) return row
    return (
      <div className="flex min-w-0 max-w-full flex-col gap-1.5">
        {row}
        <RemoteThreadRowAnswers entry={entry} choices={choices} computer={view.computer} openPanel={openTask} />
      </div>
    )
  }

  const open = onOpenRemoteTask
    ? () => onOpenRemoteTask(start)
    : () => openRemoteThreadPanel(sessionId, workspaceId, start, view.title)
  return withAnswers(<RemoteThreadSentenceRow start={start} view={view} className={className} open={open} stop={stop} stopping={stopping} />, open)
}

function RemoteThreadStopButton({ title, stopping, onStop }: { title: string; stopping: boolean; onStop: () => void }) {
  return (
    <button
      type="button"
      data-remote-thread-stop=""
      disabled={stopping}
      aria-label={t(stopping ? "session.remote_task_stopping" : "session.remote_task_stop", { title })}
      className="shrink-0 cursor-pointer rounded-sm px-1 text-sm text-muted-foreground underline decoration-foreground/20 underline-offset-4 transition-colors hover:text-foreground disabled:cursor-default disabled:opacity-50"
      onClick={onStop}
    >
      {t(stopping ? "session.subagent_tracker_stopping" : "text_activity.stop")}
    </button>
  )
}

export function RemoteThreadSentenceRow({ start, view, className, open, stop, stopping }: {
  start: RemoteThreadStart
  view: RemoteThreadView
  className?: string
  open: () => void
  stop: (() => void) | null
  stopping: boolean
}) {
  const sentence = remoteThreadSentence(start, view)
  const running = sentence.tone === "running"
  const waiting = sentence.tone === "waiting"
  return (
    <div
      data-remote-thread={start.key}
      data-remote-thread-state={view.state}
      data-remote-thread-waiting={view.waitingFor ?? undefined}
      data-remote-thread-sentence={sentence.tone}
      className={cn("flex min-w-0 max-w-full items-start gap-2", className)}
    >
      <button
        type="button"
        className="group flex min-w-0 max-w-full cursor-pointer flex-col gap-0.5 text-start text-sm transition-colors"
        aria-label={t("session.remote_task_open", { title: view.title, computer: view.computer })}
        onClick={open}
      >
        <span className="flex min-w-0 max-w-full items-center gap-1">
          <span className={cn("min-w-0 wrap-anywhere", running && !view.lastChecked && "ow-text-shimmer")}>
            <span className={cn(waiting ? "font-medium text-amber-11" : "text-muted-foreground group-hover:text-foreground")} data-remote-thread-lead="">
              {sentence.lead}
            </span>
            <span className="text-muted-foreground">: </span>
            <span className="text-muted-foreground/70 group-hover:text-muted-foreground" data-remote-thread-title="">{sentence.title}</span>
          </span>
          <ChevronRight aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground/70" />
        </span>
        {sentence.detail ? (
          <span className={cn("min-w-0 truncate text-xs", waiting ? "text-amber-11" : sentence.tone === "failed" ? "text-red-11" : "text-muted-foreground/70")} data-remote-thread-detail="">
            {sentence.detail}
          </span>
        ) : null}
      </button>
      {stop ? <RemoteThreadStopButton title={view.title} stopping={stopping} onStop={stop} /> : null}
    </div>
  )
}
