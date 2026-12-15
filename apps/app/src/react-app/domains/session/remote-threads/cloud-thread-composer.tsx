import { useMemo, useState } from "react"

import { CloudTaskComposer } from "../chat/cloud-task-composer"
import { deriveComposerHistory } from "../surface/session-render-state"
import { persistableComposerDraftText, useComposerStateStore } from "../surface/composer-state-store"
import { CloudChatComputerPicker, type useCloudChatComputerSelection } from "./cloud-chat-computer-picker"
import { RemoteThreadAnswerSlot } from "./remote-thread-answer-card"
import type { RemoteThreadEntry } from "./remote-thread-store"
import type { useRemoteThreadConversation } from "./use-remote-thread-conversation"

export function CloudThreadComposer({ entry, conversation, selection, scope, workspaceFiles }: {
  workspaceFiles?: import("../chat/cloud-workspace-files").CloudWorkspaceFiles | null
  entry: RemoteThreadEntry
  conversation: ReturnType<typeof useRemoteThreadConversation>
  selection: ReturnType<typeof useCloudChatComputerSelection>
  scope: string
}) {
  const draftKey = JSON.stringify(["cloud-thread", scope, entry.start.key])
  const [draft, setDraft] = useState(() => useComposerStateStore.getState().sessions[draftKey]?.draft ?? conversation.draft)
  const [showStopError, setShowStopError] = useState(false)
  const recentFiles = useMemo(() => [...new Set(conversation.transcript.flatMap(row => row.files?.flatMap(file => file ? [file.name] : []) ?? []))].reverse(), [conversation.transcript])
  const { view, sending, stopping, actionError } = conversation
  const unreachable = entry.stale || Boolean(conversation.readError)
  const running = view.active && view.started
  const busy = !view.started || sending || stopping || selection.expectedBindingRevision === undefined

  return (
    <div className="mx-auto flex w-full max-w-3xl shrink-0 flex-col gap-2 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-1" data-cloud-thread-composer="">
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
          computerControl: <CloudChatComputerPicker selection={selection} busy={running || sending || stopping} unreachable={unreachable} />,
        }}
      />
    </div>
  )
}
