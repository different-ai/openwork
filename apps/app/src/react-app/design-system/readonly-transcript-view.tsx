import { useCallback, type ComponentProps } from "react"
import type { UIMessage } from "ai"

import { UntrustedMarkdown } from "@/components/markdown/untrusted-markdown"
import { MessageList } from "@/components/chat/message-list"
import { MessageListProvider } from "@/components/chat/message-list-provider"
import type { ChatToolReconnectResult } from "@/components/tools/error-attribution"
import { useSessionExtensions } from "@/react-app/kernel/session-extensions"
import { ClientlessFileActionProvider } from "./clientless-file-action-provider"
import { t } from "@/i18n"

export function RemoteTranscriptView({
  threadKey,
  messages,
  running,
  showThinking,
  developerMode,
  assistantBubbles = false,
  connectorIdentities,
  waiting = false,
  runStartedAt = null,
}: {
  threadKey: string
  messages: UIMessage[]
  running: boolean
  showThinking: boolean
  developerMode: boolean
  assistantBubbles?: boolean
  connectorIdentities?: ComponentProps<typeof MessageListProvider>["connectorIdentities"]
  waiting?: boolean
  runStartedAt?: number | null
}) {
  const scope = `remote:${threadKey}`
  const { automationCards } = useSessionExtensions()
  const noop = useCallback(() => {}, [])
  const reconnect = useCallback(async (): Promise<ChatToolReconnectResult> => {
    throw new Error(t("common.reconnect_on_the_computer_that_runs_this"))
  }, [])
  const reopen = useCallback(async () => {}, [])
  return (
    <MessageListProvider
      readOnly
      assistantBubbles={assistantBubbles}
      connectorIdentities={connectorIdentities}
      automationCards={automationCards}
      workspaceId={scope}
      sessionId={scope}
      showThinking={showThinking}
      developerMode={developerMode}
      displaySuggestions={false}
      providerConnectedCount={0}
      dispatchAction={noop}
      setPrompt={noop}
      onRevertToUserMessage={noop}
      onEditUserMessage={noop}
      onMcpReconnect={reconnect}
      onMcpReopenAuthorization={reopen}
    >
      <UntrustedMarkdown>
        <ClientlessFileActionProvider alwaysIsolate>
          <MessageList
            messages={messages}
            status={running || waiting ? "streaming" : "ready"}
            activityStatus={waiting ? "waiting" : running ? "thinking" : "idle"}
            fallbackRunStartedAt={runStartedAt}
          />
        </ClientlessFileActionProvider>
      </UntrustedMarkdown>
    </MessageListProvider>
  )
}
