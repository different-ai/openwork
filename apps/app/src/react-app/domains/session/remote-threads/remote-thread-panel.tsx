import { useId, useState } from "react"
import { ComputerHeaderProvider, SessionHeaderComputerSlot } from "../surface/composer/session-computer-header"
import { Maximize2, X } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { t } from "@/i18n"
import { cn } from "@/lib/utils"
import { useLocal } from "@/react-app/kernel/local-provider"
import type { RemoteThreadPanelTab } from "../panel/panel-tab-store"
import { RemoteThreadAnswerSlot } from "./remote-thread-answer-card"
import { useFollowRemoteThread, useRemoteThread, type RemoteThreadEntry } from "./remote-thread-store"
import { REMOTE_THREAD_PAGE_MAX, REMOTE_THREAD_PAGE_SIZE, useRemoteThreadConversation } from "./use-remote-thread-conversation"
import { RemoteFollowUpComposer } from "./remote-follow-up-composer"
import { RemoteTranscriptView } from "@/react-app/design-system/readonly-transcript-view"
import { CloudFileRenderer } from "@/components/chat/message-list"
import { CloudFileChip } from "./cloud-file-chip"
import { useCloudChatComputerSelection } from "./cloud-chat-computer-picker"
import { CloudThreadComposer } from "./cloud-thread-composer"
import { CloudRunHistory } from "./cloud-run-history"
import { remoteHelperOrigin } from "./remote-helper-navigation"
import { useRemoteHelperScope } from "./use-remote-helper-scope"

export function RemoteThreadPanel({ tab, onClose, onExpand }: {
  tab: RemoteThreadPanelTab
  onClose?: () => void
  onExpand?: () => void
}) {
  const entry = useRemoteThread(tab.threadKey)
  const scope = useRemoteHelperScope()
  const visibleEntry = entry?.start.cloudChat && (!scope || !remoteHelperOrigin(tab.threadKey, scope)?.start.cloudChat) ? null : entry
  useFollowRemoteThread(visibleEntry?.start ?? null, tab.owner, null)
  if (!visibleEntry) {
    return (
      <div className="flex h-full flex-col bg-dls-surface">
        <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border px-3">
          <span className="min-w-0 flex-1 truncate text-xs font-medium text-dls-text">{tab.label}</span>
          {onClose ? (
            <Button variant="ghost" size="icon-xs" aria-label={t("session_management.close_split_view")} title={t("session_management.close_split_view")} onClick={onClose}>
              <X />
            </Button>
          ) : null}
        </div>
        <div className="p-4 text-sm text-muted-foreground">{t("session.remote_task_read_failed")}</div>
      </div>
    )
  }
  const key = visibleEntry.start.cloudChat ? JSON.stringify([scope, visibleEntry.start.key]) : visibleEntry.start.key
  return <RemoteThreadConversation key={key} entry={visibleEntry} scope={scope} onClose={onClose} onExpand={onExpand} />
}

function RemoteThreadConversation({ entry, scope, onClose, onExpand }: {
  entry: RemoteThreadEntry
  scope: string | null
  onClose?: () => void
  onExpand?: () => void
}) {
  const selection = useCloudChatComputerSelection(entry.start.cloudChat ? entry.start.sessionId : null, entry.organizationId)
  const conversation = useRemoteThreadConversation(entry, selection)
  const { view, stopping } = conversation
  const slot = useId()

  return (
    <div className="flex h-full min-h-0 flex-col bg-dls-surface" data-remote-thread-panel={entry.start.key} data-remote-thread-state={view.state}>
      <div className="flex h-10 shrink-0 items-center gap-1.5 border-b border-border bg-dls-surface px-3">
        <div className="flex min-w-0 flex-1 items-center gap-1 text-xs">
          {!entry.start.cloudChat ? (
            <>
              <span className="max-w-36 shrink-0 truncate text-dls-secondary" data-remote-thread-computer="">{view.computer}</span>
              <span aria-hidden="true" className="text-dls-secondary/50">/</span>
            </>
          ) : null}
          <span className="min-w-0 truncate font-medium text-dls-text" title={view.title}>{view.title}</span>
        </div>
        {entry.start.cloudChat ? <><CloudRunHistory entry={entry} /><SessionHeaderComputerSlot slot={slot} /></> : null}
        {!entry.start.cloudChat && view.active && view.started ? (
          <Button
            variant="ghost"
            size="xs"
            disabled={stopping}
            aria-label={t(stopping ? "session.remote_task_stopping" : "session.remote_task_stop", { title: view.title })}
            onClick={() => void conversation.stop()}
          >
            {t(stopping ? "session.remote_task_stopping_short" : "session.remote_task_stop_short")}
          </Button>
        ) : null}
        {onExpand ? (
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={t("session_management.expand_side_chat")}
            title={t("session_management.expand_side_chat")}
            onClick={onExpand}
          >
            <Maximize2 />
          </Button>
        ) : null}
        {onClose ? (
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={t("session_management.close_split_view")}
            title={t("session_management.close_split_view")}
            onClick={onClose}
          >
            <X />
          </Button>
        ) : null}
      </div>

      <RemoteThreadTranscriptBody
        entry={entry}
        conversation={conversation}
        className="py-4 [&_.md\:px-10]:md:px-4 [&_.md\:px-8]:md:px-3"
      />

      {entry.start.cloudChat ? (
        scope ? <ComputerHeaderProvider slot={slot}><CloudThreadComposer entry={entry} conversation={conversation} selection={selection} scope={scope} /></ComputerHeaderProvider> : null
      ) : (
        <>
          <RemoteThreadAnswerSlot entry={entry} conversation={conversation} />
          <RemoteFollowUpComposer
            draft={conversation.draft}
            onDraftChange={conversation.setDraft}
            onSend={() => void conversation.sendFollowUp()}
            onStop={() => void conversation.stop()}
            computer={view.computer}
            running={view.active && view.started}
            disabled={!view.started}
            sending={conversation.sending}
            stopping={stopping}
            error={conversation.actionError}
          />
        </>
      )}
    </div>
  )
}

export function RemoteThreadTranscriptBody({ entry, conversation, className }: {
  entry: RemoteThreadEntry
  conversation: ReturnType<typeof useRemoteThreadConversation>
  className?: string
}) {
  const local = useLocal()
  const [developerMode] = useState(() => typeof window !== "undefined" && window.localStorage.getItem("openwork.developerMode") === "1")
  const { view, page, transcript, limit, setLimit, readError, read, running, messages } = conversation
  const cloudWaiting = entry.start.cloudChat && view.state === "waiting"
  const showStatusLine = view.lastChecked !== null || (!running && !cloudWaiting && !(entry.start.cloudChat && view.state === "idle"))
  const statusLine = view.state === "idle" ? t("session.remote_task_completed") : view.status
  return (
    <div
      ref={conversation.scroller}
      className={cn("min-h-0 flex-1 overflow-y-auto py-3", className)}
      data-remote-thread-transcript=""
      onScroll={(event) => conversation.onScroll(event.currentTarget)}
    >
      <div className="flex flex-col gap-3">
        {page?.hasEarlier && limit >= REMOTE_THREAD_PAGE_MAX ? (
          <p className="text-center text-xs text-muted-foreground">
            {entry.start.cloudChat ? "Showing the latest messages." : "Earlier messages are available in OpenWork Web."}
          </p>
        ) : null}
        {page && (page.hasEarlier ?? (transcript.length >= limit)) && limit < REMOTE_THREAD_PAGE_MAX ? (
          <Button variant="ghost" size="xs" className="self-center" onClick={() => setLimit((current) => Math.min(REMOTE_THREAD_PAGE_MAX, current + REMOTE_THREAD_PAGE_SIZE))}>
            {t("session.remote_task_earlier")}
          </Button>
        ) : null}
        <CloudFileRenderer.Provider value={entry.start.cloudChat ? CloudFileChip : null}>
          <RemoteTranscriptView
            threadKey={entry.start.key}
            messages={messages}
            running={running && page !== null}
            waiting={Boolean(view.waitingFor)}
            runStartedAt={entry.activeSince}
            showThinking={local.prefs.showThinking}
            developerMode={developerMode}
          />
        </CloudFileRenderer.Provider>
        {view.started && !page && !readError ? (
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-2 px-2 md:px-10" aria-hidden="true" data-remote-thread-loading="">
            <Skeleton className="h-4 w-1/2" />
            <Skeleton className="h-4 w-11/12" />
            <Skeleton className="h-4 w-3/4" />
          </div>
        ) : null}
        {readError ? (
          <div className="mx-auto flex w-full max-w-3xl items-center gap-2 px-2 text-xs text-muted-foreground md:px-10" role="status">
            <span className="min-w-0 truncate">{t("session.remote_task_read_failed")}: {readError}</span>
            <Button variant="ghost" size="xs" onClick={() => void read()}>
              {t("session.remote_task_retry")}
            </Button>
          </div>
        ) : null}
        {showStatusLine ? (
          <span
            className={cn("mx-auto w-full max-w-3xl px-2 text-xs md:px-10", view.waitingFor && !cloudWaiting ? "font-medium text-amber-11" : "text-muted-foreground/70", running && "ow-text-shimmer")}
            role="status"
            data-remote-thread-status=""
          >
            {cloudWaiting ? view.lastChecked : `${statusLine}${view.lastChecked ? ` · ${view.lastChecked}` : ""}`}
          </span>
        ) : null}
      </div>
    </div>
  )
}
