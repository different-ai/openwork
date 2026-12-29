"use memo";

import { useSessionActivityStore } from "@/react-app/domains/session/status/session-activity-store"
import type { AutomationSchedule } from "@openwork/types/automations"
import type {
  ChatToolReconnectAction,
  ChatToolReconnectProgress,
  ChatToolReconnectResult,
} from "@/components/tools/error-attribution"
import * as React from "react"
import type { GatewayModelAuthorization } from "@/app/types"
import type { MenuAction } from "@/components/ui/action-menu-model"
import type { AttachmentFileActionController } from "@/components/ui/file-actions/types"
import type { DynamicToolUIPart, UIMessage } from "ai"
import type { ConnectorToolIdentity } from "@/react-app/kernel/connector-tool-identity"
import type { OpenworkServerClient } from "@/app/lib/openwork-server"
import type { McpAppOrigin } from "./mcp-app-origin"
import type { RemoteThreadStart } from "@/lib/remote-session-thread"
import { publicModelTitle } from "@/react-app/domains/models/model-catalog"
import type { AutoRouteNameResolver, ReplyModelTitleResolver } from "@/react-app/domains/session/sync/reply-model"
import type { AutoRouterReplyRoute } from "@openwork/types/den/auto-router"
import { useSessionAutoRoutes } from "@/react-app/domains/session/sync/auto-route-store"
import { useModelPickerCatalogStore } from "@/react-app/domains/session/models/model-collections-store"
import type { ChatConnectionDecisionBinding } from "@/react-app/domains/session/surface/mcp-chat-reconnect"
import type { SentMessageDraft } from "@/react-app/domains/session/surface/composer/sent-message-tokens"

export type RenderedMessageProse = { element: HTMLElement; source: string }
export type UserMessageLink = { start: number; end: number; label: string; url: string }
export type UserMessageLinkParser = (text: string) => readonly UserMessageLink[]

export type MessageCopyRequest = {
  markdown: string
  enabled: boolean
  source: string
  getProse?: () => readonly RenderedMessageProse[]
}

export type PortableReplyCopyAdapter = {
  enabled: boolean
  copySelection: (
    event: ClipboardEvent,
    root: HTMLElement,
    grouped: boolean,
    proseGroups?: readonly HTMLElement[],
  ) => boolean
  menuActions: (request: MessageCopyRequest) => MenuAction[]
  renderCopyButton: (request: MessageCopyRequest) => React.ReactNode
  onPortableCopy?: () => void
}

export type AutomationScheduleCardProps = {
  name: string
  schedule: AutomationSchedule
  mode: string | null
  state: "draft" | "scheduled"
  blocked?: boolean
  onOpen: () => void
}

export type AutomationReviewDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  name: string
  schedule: AutomationSchedule
  instructions: string
  where: string
  details?: React.ReactNode
  blockedReason: string | null
  busy: boolean
  canCreate: boolean
  onCreate: () => void
}

export type AutomationPromptRef = { messageId: string; sessionTitle: string }

export type AutomationRunPromptProps = {
  workspaceId: string
  sessionId: string
  sessionTitle: string
  message: UIMessage
  children: React.ReactNode
}

type ProposalCreatedKey = { organizationId: string; sessionId: string; toolCallId: string }

export type AutomationChatCards = {
  ScheduleCard: React.ComponentType<AutomationScheduleCardProps>
  ReviewDialog: React.ComponentType<AutomationReviewDialogProps>
  CreatedCard: React.ComponentType<{ part: DynamicToolUIPart }>
  RunPrompt: React.ComponentType<AutomationRunPromptProps>
  createdId: (part: DynamicToolUIPart) => string | null
  readCreated: (key: ProposalCreatedKey) => string | null
  writeCreated: (key: ProposalCreatedKey, automationId: string) => void
}

interface MessageListContextValue {
  mcpAppOrigin: McpAppOrigin | null
  readOnly: boolean
  assistantBubbles: boolean
  unifiedFileActionsEnabled: boolean
  fileActionController?: AttachmentFileActionController
  userLinkParser?: UserMessageLinkParser
  portableReplyCopy?: PortableReplyCopyAdapter
  renderTaskOutcome?: (assistantId: string) => React.ReactNode
  waitingFollowUpIds: readonly string[]
  workspaceId: string
  sessionId: string
  uiStateOwner?: string | null
  getConnectionDecision?: (toolCallId: string) => ChatConnectionDecisionBinding | null
  continueAfterConnection?: (toolCallId: string, prompt?: string) => void
  connectionQuestionToolCallId?: string | null
  inlineQuestionFlow?: boolean
  showThinking: boolean
  highlightQuery?: string
  developerMode: boolean
  displaySuggestions: boolean
  providerConnectedCount: number
  resolveReplyModelTitle: ReplyModelTitleResolver
  autoRoutes: readonly AutoRouterReplyRoute[]
  resolveAutoRouteName: AutoRouteNameResolver
  connectorIdentities: ConnectorToolIdentity[]
  syncDegraded: boolean
  renderAgentProposal?: (part: DynamicToolUIPart) => React.ReactNode
  automationCards?: AutomationChatCards
  automationPrompt?: AutomationPromptRef
  dispatchAction: (action: DispatchAction) => void
  setPrompt: (prompt: string) => void
  onRevertToUserMessage: (messageId: string) => void
  onForkAtMessage?: (messageId: string) => void | Promise<void>
  forkingMessageId?: string
  onEditUserMessage: (messageId: string, text: string, draft?: SentMessageDraft) => void
  onOpenSubagentSession?: (sessionId: string) => void
  onStopSubagentSession?: (sessionId: string) => void | Promise<void>
  onOpenRemoteTask?: (start: RemoteThreadStart) => void
  composerSubagentToolCallIds: ReadonlySet<string>
  onResumeInterrupted?: (recoveryPrompt: string) => void
  onRunCommand?: (command: string) => void
  onOpenLibraryDetail?: (detailId: string) => void
  onMcpReconnect: (
    action: ChatToolReconnectAction,
    onProgress: (progress: ChatToolReconnectProgress) => void,
    isCurrent?: () => boolean,
  ) => Promise<ChatToolReconnectResult>
  onMcpReopenAuthorization: (action: ChatToolReconnectAction, authorizeUrl: string, isCurrent?: () => boolean) => Promise<void>
}

const NO_TOOL_CALL_IDS: ReadonlySet<string> = new Set()

const MessageListContext = React.createContext<MessageListContextValue | null>(null)

interface MessageListProviderProps {
  client?: OpenworkServerClient
  mcpAppEngine?: "v1" | "v2"
  readOnly?: boolean
  assistantBubbles?: boolean
  unifiedFileActionsEnabled?: boolean
  fileActionController?: AttachmentFileActionController
  userLinkParser?: UserMessageLinkParser
  portableReplyCopy?: PortableReplyCopyAdapter
  renderTaskOutcome?: (assistantId: string) => React.ReactNode
  waitingFollowUpIds?: readonly string[]
  children: React.ReactNode
  workspaceId: string
  sessionId: string
  uiStateOwner?: string | null
  getConnectionDecision?: (toolCallId: string) => ChatConnectionDecisionBinding | null
  continueAfterConnection?: (toolCallId: string, prompt?: string) => void
  connectionQuestionToolCallId?: string | null
  inlineQuestionFlow?: boolean
  showThinking: boolean
  highlightQuery?: string
  developerMode: boolean
  onRevertToUserMessage: (messageId: string) => void
  onForkAtMessage?: (messageId: string) => void | Promise<void>
  forkingMessageId?: string
  onEditUserMessage: (messageId: string, text: string, draft?: SentMessageDraft) => void
  onOpenSubagentSession?: (sessionId: string) => void
  onStopSubagentSession?: (sessionId: string) => void | Promise<void>
  onOpenRemoteTask?: (start: RemoteThreadStart) => void
  composerSubagentToolCallIds?: ReadonlySet<string>
  onResumeInterrupted?: (recoveryPrompt: string) => void
  onRunCommand?: (command: string) => void
  onOpenLibraryDetail?: (detailId: string) => void
  onMcpReconnect: (
    action: ChatToolReconnectAction,
    onProgress: (progress: ChatToolReconnectProgress) => void,
    isCurrent?: () => boolean,
  ) => Promise<ChatToolReconnectResult>
  onMcpReopenAuthorization: (action: ChatToolReconnectAction, authorizeUrl: string, isCurrent?: () => boolean) => Promise<void>
  displaySuggestions: boolean
  providerConnectedCount: number
  connectorIdentities?: ConnectorToolIdentity[]
  syncDegraded?: boolean
  renderAgentProposal?: (part: DynamicToolUIPart) => React.ReactNode
  automationCards?: AutomationChatCards
  automationPrompt?: AutomationPromptRef
  dispatchAction: (action: DispatchAction) => void
  setPrompt: (prompt: string) => void
}

export type DispatchAction = {
  target: "settings"
  action: "open"
  section: "commands" | "skills" | "mcps" | "plugins" | "providers"
} | {
  target: "gateway"
  action: "connect"
  authorization: GatewayModelAuthorization
}

const NO_WAITING_FOLLOW_UPS: readonly string[] = []

export function MessageListProvider({
  client,
  mcpAppEngine,
  readOnly = false,
  assistantBubbles = false,
  unifiedFileActionsEnabled = false,
  fileActionController,
  userLinkParser,
  portableReplyCopy,
  renderTaskOutcome,
  waitingFollowUpIds = NO_WAITING_FOLLOW_UPS,
  children,
  workspaceId,
  sessionId,
  uiStateOwner,
  getConnectionDecision,
  continueAfterConnection,
  connectionQuestionToolCallId,
  inlineQuestionFlow,
  showThinking,
  highlightQuery,
  developerMode,
  displaySuggestions,
  providerConnectedCount,
  connectorIdentities,
  syncDegraded = false,
  renderAgentProposal,
  automationCards,
  automationPrompt,
  dispatchAction,
  setPrompt,
  onRevertToUserMessage,
  onForkAtMessage,
  forkingMessageId,
  onEditUserMessage,
  onOpenSubagentSession,
  onStopSubagentSession,
  onOpenRemoteTask,
  composerSubagentToolCallIds = NO_TOOL_CALL_IDS,
  onResumeInterrupted,
  onRunCommand,
  onOpenLibraryDetail,
  onMcpReconnect,
  onMcpReopenAuthorization,
}: MessageListProviderProps) {
  const handlersRef = React.useRef({
    dispatchAction,
    setPrompt,
    onRevertToUserMessage,
    onForkAtMessage,
    onEditUserMessage,
    onOpenSubagentSession,
    onStopSubagentSession,
    onOpenRemoteTask,
    onResumeInterrupted,
    onRunCommand,
    onOpenLibraryDetail,
    onMcpReconnect,
    onMcpReopenAuthorization,
  })
  React.useEffect(() => {
    handlersRef.current = {
      dispatchAction,
      setPrompt,
      onRevertToUserMessage,
      onForkAtMessage,
      onEditUserMessage,
      onOpenSubagentSession,
      onStopSubagentSession,
      onOpenRemoteTask,
      onResumeInterrupted,
      onRunCommand,
      onOpenLibraryDetail,
      onMcpReconnect,
      onMcpReopenAuthorization,
    }
  }, [
    dispatchAction,
    setPrompt,
    onRevertToUserMessage,
    onForkAtMessage,
    onEditUserMessage,
    onOpenSubagentSession,
    onStopSubagentSession,
    onOpenRemoteTask,
    onResumeInterrupted,
    onRunCommand,
    onOpenLibraryDetail,
    onMcpReconnect,
    onMcpReopenAuthorization,
  ])
  const stableHandlers = React.useMemo(() => ({
    dispatchAction: (action: DispatchAction) => handlersRef.current.dispatchAction(action),
    setPrompt: (prompt: string) => handlersRef.current.setPrompt(prompt),
    onRevertToUserMessage: (messageId: string) => handlersRef.current.onRevertToUserMessage(messageId),
    onForkAtMessage: (messageId: string) => handlersRef.current.onForkAtMessage?.(messageId),
    onEditUserMessage: (messageId: string, text: string, draft?: SentMessageDraft) => handlersRef.current.onEditUserMessage(messageId, text, draft),
    onOpenSubagentSession: (sessionId: string) => handlersRef.current.onOpenSubagentSession?.(sessionId),
    onStopSubagentSession: (sessionId: string) => handlersRef.current.onStopSubagentSession?.(sessionId),
    onOpenRemoteTask: (start: RemoteThreadStart) => handlersRef.current.onOpenRemoteTask?.(start),
    onResumeInterrupted: (recoveryPrompt: string) => handlersRef.current.onResumeInterrupted?.(recoveryPrompt),
    onRunCommand: (command: string) => handlersRef.current.onRunCommand?.(command),
    onOpenLibraryDetail: (detailId: string) => handlersRef.current.onOpenLibraryDetail?.(detailId),
    onMcpReconnect: (
      action: ChatToolReconnectAction,
      onProgress: (progress: ChatToolReconnectProgress) => void,
      isCurrent?: () => boolean,
    ) => handlersRef.current.onMcpReconnect(action, onProgress, isCurrent),
    onMcpReopenAuthorization: (action: ChatToolReconnectAction, authorizeUrl: string, isCurrent?: () => boolean) => (
      handlersRef.current.onMcpReopenAuthorization(action, authorizeUrl, isCurrent)
    ),
  }), [])
  const canForkAtMessage = Boolean(onForkAtMessage)
  const canOpenSubagentSession = Boolean(onOpenSubagentSession)
  const canStopSubagentSession = Boolean(onStopSubagentSession)
  const canOpenRemoteTask = Boolean(onOpenRemoteTask)
  const canResumeInterrupted = Boolean(onResumeInterrupted)
  const canRunCommand = Boolean(onRunCommand)
  const canOpenLibraryDetail = Boolean(onOpenLibraryDetail)
  const mcpAppOrigin = React.useMemo<McpAppOrigin | null>(
    () => client ? { client, workspaceId, sessionId, readOnly, ...(mcpAppEngine ? { engine: mcpAppEngine } : {}) } : null,
    [client, workspaceId, sessionId, readOnly, mcpAppEngine],
  )
  const replyModelOptions = useModelPickerCatalogStore(state => state.bySession[sessionId]?.options)
  const resolveReplyModelTitle = React.useCallback<ReplyModelTitleResolver>(
    model => {
      const option = replyModelOptions?.find(option => option.providerID === model.providerID && option.modelID === model.modelID);
      return option ? publicModelTitle(option) : undefined;
    },
    [replyModelOptions],
  )
  const autoRoutes = useSessionAutoRoutes(sessionId)
  const resolveAutoRouteName = React.useCallback<AutoRouteNameResolver>(
    modelID => {
      const option = replyModelOptions?.find(option => option.modelID === modelID || option.modelID.endsWith(`/${modelID}`));
      return option ? publicModelTitle(option) : undefined;
    },
    [replyModelOptions],
  )
  const value = React.useMemo(
    () => ({
      mcpAppOrigin,
      readOnly,
      assistantBubbles,
      unifiedFileActionsEnabled,
      fileActionController,
      userLinkParser,
      portableReplyCopy,
      renderTaskOutcome,
      waitingFollowUpIds,
      workspaceId,
      sessionId,
      uiStateOwner,
      getConnectionDecision,
      continueAfterConnection,
      connectionQuestionToolCallId,
      inlineQuestionFlow,
      showThinking,
      highlightQuery,
      forkingMessageId,
      developerMode,
      displaySuggestions,
      providerConnectedCount,
      resolveReplyModelTitle,
      autoRoutes,
      resolveAutoRouteName,
      connectorIdentities: connectorIdentities ?? [],
      syncDegraded,
      renderAgentProposal,
      automationCards,
      automationPrompt,
      composerSubagentToolCallIds,
      ...stableHandlers,
      onForkAtMessage: canForkAtMessage ? stableHandlers.onForkAtMessage : undefined,
      onOpenSubagentSession: canOpenSubagentSession
        ? stableHandlers.onOpenSubagentSession
        : undefined,
      onStopSubagentSession: canStopSubagentSession
        ? stableHandlers.onStopSubagentSession
        : undefined,
      onOpenRemoteTask: canOpenRemoteTask ? stableHandlers.onOpenRemoteTask : undefined,
      onResumeInterrupted: canResumeInterrupted
        ? stableHandlers.onResumeInterrupted
        : undefined,
      onRunCommand: canRunCommand ? stableHandlers.onRunCommand : undefined,
      onOpenLibraryDetail: canOpenLibraryDetail
        ? stableHandlers.onOpenLibraryDetail
        : undefined,
    }),
    [
      mcpAppOrigin,
      readOnly,
      assistantBubbles,
      unifiedFileActionsEnabled,
      fileActionController,
      userLinkParser,
      portableReplyCopy,
      renderTaskOutcome,
      waitingFollowUpIds,
      workspaceId,
      sessionId,
      uiStateOwner,
      getConnectionDecision,
      continueAfterConnection,
      connectionQuestionToolCallId,
      inlineQuestionFlow,
      showThinking,
      highlightQuery,
      forkingMessageId,
      developerMode,
      displaySuggestions,
      providerConnectedCount,
      resolveReplyModelTitle,
      autoRoutes,
      resolveAutoRouteName,
      connectorIdentities,
      syncDegraded,
      renderAgentProposal,
      automationCards,
      automationPrompt,
      composerSubagentToolCallIds,
      stableHandlers,
      canForkAtMessage,
      canOpenSubagentSession,
      canStopSubagentSession,
      canOpenRemoteTask,
      canResumeInterrupted,
      canRunCommand,
      canOpenLibraryDetail,
    ],
  )

  return (
    <MessageListContext.Provider value={value}>
      {children}
    </MessageListContext.Provider>
  )
}

export function useMessageList() {
  const context = React.useContext(MessageListContext)

  if (!context) {
    throw new Error("useMessageList must be used within a MessageListProvider")
  }

  return context
}

export function useSessionErrorMessage() {
  const { workspaceId, sessionId } = useMessageList();

  return useSessionActivityStore(state => state.getSessionError(workspaceId, sessionId));
}

export function useOptionalMessageList() {
  return React.useContext(MessageListContext)
}
