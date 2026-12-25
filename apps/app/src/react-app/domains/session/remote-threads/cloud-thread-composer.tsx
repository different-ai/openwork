import { useMemo, useState } from "react"

import { CloudTaskComposer } from "../chat/cloud-task-composer"
import { deriveComposerHistory } from "../surface/session-render-state"
import { persistableComposerDraftText, useComposerStateStore } from "../surface/composer-state-store"
import { CloudChatComputerPicker, type useCloudChatComputerSelection } from "./cloud-chat-computer-picker"
import { RemoteThreadAnswerSlot } from "./remote-thread-answer-card"
import type { RemoteThreadEntry } from "./remote-thread-store"
import type { useRemoteThreadConversation } from "./use-remote-thread-conversation"
import { t } from "@/i18n"

type CloudThreadComposerProps = {
  workspaceFiles?: import("../chat/cloud-workspace-files").CloudWorkspaceFiles | null
  entry: RemoteThreadEntry
  conversation: ReturnType<typeof useRemoteThreadConversation>
  selection: ReturnType<typeof useCloudChatComputerSelection>
  scope: string
}

export function CloudThreadComposer(props: CloudThreadComposerProps) {
  const draftKey = JSON.stringify(["cloud-thread", props.scope, props.entry.start.key])
  return <CloudThreadDraft key={draftKey} draftKey={draftKey} {...props} />
}

function CloudThreadDraft({ entry, conversation, selection, scope, workspaceFiles, draftKey }: CloudThreadComposerProps & { draftKey: string }) {
  const [draft, setDraft] = useState(() => useComposerStateStore.getState().sessions[draftKey]?.draft ?? conversation.draft)
  const [showStopError, setShowStopError] = useState(false)
  const recentFiles = useMemo(() => [...new Set(conversation.transcript.flatMap(row => row.files?.flatMap(file => file ? [file.path ?? file.name] : []) ?? []))].reverse(), [conversation.transcript])
  const { view, sending, stopping, actionError } = conversation
  const unreachable = entry.stale || Boolean(conversation.readError)
  const running = view.active && view.started
  const busy = sending || stopping
  const sendPending = !view.started || selection.expectedBindingRevision === undefined
  const sendBlockedReason = unreachable ? t("session.cant_reach_this_chat_reconnect_before_sending")
    : selection.binding.isError ? t("session.couldnt_verify_the_computer_selection_refresh")
    : null

  return (
    <div className="mx-auto flex w-full min-w-0 max-w-3xl shrink-0 flex-col gap-2 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-1 sm:px-4" data-cloud-thread-composer="">
      {showStopError && actionError ? <p className="px-1 text-xs text-destructive" role="alert">{actionError}</p> : null}
      <CloudTaskComposer
        context={null}
        draft={draft}
        onDraftChange={(text) => {
          setDraft(text)
          conversation.setDraft(persistableComposerDraftText(text))
        }}
        onRunTask={() => undefined}
        busy={busy}
        cloudThread={{
          draftKey,
          scope,
          sessionId: entry.start.sessionId,
          sendPending,
          sendBlockedReason,
          topAccessory: <RemoteThreadAnswerSlot entry={entry} conversation={conversation} />,
          inputHistory: deriveComposerHistory(conversation.messages),
          workspaceFiles,
          recentFiles,
          running,
          stopping,
          onStop: () => {
            setShowStopError(true)
            void conversation.stop()
          },
          send: (turn) => {
            setShowStopError(false)
            return conversation.sendCloudTurn(turn)
          },
          computerControl: (controlsBusy) => <CloudChatComputerPicker selection={selection} busy={controlsBusy} unreachable={unreachable} />,
        }}
      />
    </div>
  )
}
