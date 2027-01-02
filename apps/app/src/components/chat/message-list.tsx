"use memo";

import { appBuildActivity, appBuildInProgress, appCreationRuns } from "@/react-app/domains/apps/app-creation-progress"
import { BuiltAppChatPreview, BuiltAppPreviewSync } from "@/react-app/domains/apps/built-app-chat-preview"
import { builtAppSummary } from "@/react-app/domains/apps/built-mcp-app-model"
import { AppBuilderStep } from "./app-builder-step"
import * as React from "react"
import { Link } from "react-router"
import {
  Copy,
  Download,
  FileIcon,
  LoaderCircle,
  MoreHorizontal,
  Pencil,
  Split,
  Undo2,
  WifiOff,
} from "lucide-react"
import {
  DynamicToolUIPart,
  isFileUIPart,
  isToolUIPart,
  ToolUIPart,
  type FileUIPart,
  type UIMessage,
} from "ai"
import type { SessionStatus } from "@opencode-ai/sdk/v2/client"
import { openDesktopUrl } from "@/app/lib/desktop"
import { isElectronRuntime } from "@/app/lib/runtime-env"
import { SYNTHETIC_SESSION_ERROR_MESSAGE_PREFIX } from "@/app/types"
import { t } from "@/i18n"
import { useOpenTargets } from "@/lib/target-provider"
import { openTargetFromUrl } from "@/react-app/domains/session/artifacts/open-target"
import { interruptedTaskRecoveryPrompt, isSessionInterruption, latestSessionErrorMessage, legacyGatewaySelectionError, presentOpencodeSessionError, sessionErrorAction, sessionErrorPresentationFromUIMessage, sessionErrorRemediationFirst, type OpencodeSessionErrorPresentation } from "@/react-app/domains/session/sync/session-error"
import { ContinueWithModel, ProviderRecoveryActions, TaskRecovery, useModelRecovery, useProviderTest } from "./task-recovery"
import { BackgroundTaskNotice, BackgroundTaskNoticeLine, SubagentNoticeLine, SubagentNoticeRow, backgroundShellNoticeFromMessage, subagentNoticeFromMessage } from "./background-tasks"
import { canRetryAutoAccessWall, messageAutoAccessWall, openAlternativeModelPicker } from "@/app/lib/inference-access"
import { AutoAccessNotice } from "@/react-app/domains/cloud/auto-access-ui"
import { OpenWorkModelsLimitCard } from "@/react-app/domains/cloud/usage-limit-card"
import { rejectedRecoveryFromMessage } from "@/react-app/domains/session/sync/rejected-turn"
import { replyModelLabel, replyModelProvider } from "@/react-app/domains/session/sync/reply-model"
import { ProviderIcon } from "@/react-app/design-system/provider-icon"
import { ApplyPatchTool } from "@/components/tools/apply-patch"
import { BashTool } from "@/components/tools/bash"
import { EditTool } from "@/components/tools/edit"
import { ReadFileTool, WriteFileTool } from "@/components/tools/file"
import { GlobTool } from "@/components/tools/glob"
import { GrepTool } from "@/components/tools/grep"
import { LspTool } from "@/components/tools/lsp"
import {
  automationProposalCalls,
  automationProposalsInParts,
  isAutomationProposalToolPart,
  isPersonalAgentProposalToolPart,
  personalAgentProposalCalls,
  personalAgentProposalsInParts,
  OpenWorkAutomationProposalTool,
} from "@/components/tools/openwork-automation-proposal"
import { QuestionTool, questionToolAnswers, settledQuestionAnswers } from "@/components/tools/question"
import { SkillTool } from "@/components/tools/skill"
import { TodoWriteTool } from "@/components/tools/todowrite"
import { WebfetchTool } from "@/components/tools/webfetch"
import { WebsearchTool } from "@/components/tools/websearch"
import { useMessageList, useSessionErrorMessage, type MessageCopyRequest, type UserMessageLink } from "@/components/chat/message-list-provider"
import { PublicPart } from "@openwork/ui/modules"
import { TaskSuggestions } from "@/components/chat/task-suggestions"
import { useSessionReferencesMaybe, type SessionReferences } from "@/components/chat/session-reference-context"
import { SessionReferenceLink } from "@/components/chat/session-reference-link"
import { ProgressiveMessageList, type MessageListViewport } from "@/components/chat/progressive-message-list"
import {
  DescriptiveButtonContent,
  DescriptiveButtonDescription,
  DescriptiveButtonIcon,
  DescriptiveButtonTitle,
} from "@/components/descriptive-button"
import { Button, buttonVariants } from "@/components/ui/button"
import { DotMatrixLoader } from "@/components/ui/dot-matrix-loader"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { ActionContextMenu } from "@/components/ui/action-context-menu"
import type { MenuAction } from "@/components/ui/action-menu-model"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import { ImageAttachmentBadge } from "@/components/chat/image-attachment-badge"
import { AttachmentFileChip, ComposerBadgeChip, ComposerPillChip, PastedTextChip } from "@/components/chat/composer-pill"
import { agentBadge, fileMentionBadge } from "@/react-app/domains/session/surface/composer/composer-chips"
import { isChatAttachmentUrl } from "@/components/ui/file-actions/chat-attachment-url"
import { FileActionMenu, NoFileActionIcon, type FileActionPresentation } from "@/components/ui/file-actions/file-action-menu"
import { fileActionOverflow } from "@/components/ui/file-actions/file-action-trigger"
import { useAttachmentActionMenu } from "@/components/ui/file-actions/use-attachment-action-menu"
import { splitComposerPillText } from "@/react-app/domains/session/surface/composer/composer-pills"
import { composerDraftFromSentParts, sentTextPartToken } from "@/react-app/domains/session/surface/composer/sent-message-tokens"
import { Image } from "@/components/ui/image"
import { ImageStrip } from "@/components/ui/image-strip"
import { MediaViewer } from "@/components/ui/media-viewer"
import {
  Message,
  MessageAction,
  MessageActions,
  MessageContent,
  MessageCopyControl,
} from "@/components/ui/message"
import { Tool } from "@/components/ui/tool"
import { CapabilityCallLine } from "@/components/chat/capability-call-line"
import { CodeModeTool, isLookupScript } from "@/components/chat/code-mode-tool"
import { CreatedSkillCard, CreatedSkillsContext, useCreatedSkills, type CreatedSkillsContextValue } from "@/components/chat/created-skill-card"
import { readCreatedSkillAccess } from "@/components/chat/created-skill-access"
import { collectCreatedSkills, type ConfirmedSkillAccess, type CreatedSkillsModel } from "@/lib/created-skill"
import { openWorkNativeFailure, openWorkNativeSentence } from "@/lib/openwork-native-activity"
import { TextSentenceLine, TrailingChevron } from "@/components/chat/activity-rail"
import { ConnectionCard } from "@/components/chat/connection-card"
import { CredentialPromptCard } from "@/components/chat/credential-prompt-card"
import { credentialPromptCall } from "@/components/chat/credential-prompt"
import { connectionFromChatToolPart } from "@/components/tools/error-attribution"
import { isReservedConnectionQuestion, type ChatConnectionDecisionBinding } from "@/react-app/domains/session/surface/mcp-chat-reconnect"
import { codeModeScriptError, codeModeToolCalls } from "@/lib/code-mode-tools"
import { getCapabilityCallSentence } from "@/lib/capability-call"
import { codeModeSummary } from "@/lib/code-mode-summary"
import { skillShareRequest } from "@/lib/created-skill"
import { codeModeCallsWithResults, remoteThreadStartsInParts } from "@/lib/remote-thread-starts"
import { dedupeRenderedTurnErrors, failedTurnProgress, joinRecoveredReplies } from "@/react-app/domains/session/sync/transcript-reconcile"
import { builtMcpAppId, cloudArtifactReference, inlineMcpAppLaunch, hasPreservedMcpAppResult, isNativeConnectionAppLaunch, McpAppFrame } from "@/components/chat/mcp-app-frame"
import { ReasoningBlock } from "@/components/chat/reasoning-block"
import { SubagentRunLine, useRunningSubagentIds } from "@/components/chat/subagent-run-line"
import type { RunningJob } from "@/app/lib/background-shell-tasks"
import { RemoteThreadRunLine } from "@/components/chat/remote-thread-run-line"
import { isRemoteThreadStatusCheck, remoteThreadFromToolPart, type RemoteThreadStart } from "@/lib/remote-session-thread"
import { useReviveRemoteThread } from "@/react-app/domains/session/remote-threads/remote-thread-store"
import { ToolAggregateGroup } from "@/components/chat/tool-aggregate-group"
import {
  CurrentToolLifecycleProvider,
  useCurrentToolLifecycleResolver,
} from "@/components/chat/current-tool-lifecycle-context"
import {
  isApplyPatchToolPart,
  isBashToolPart,
  isEditToolPart,
  isGlobToolPart,
  isGrepToolPart,
  isLspToolPart,
  isQuestionToolPart,
  isReadToolPart,
  isSkillToolPart,
  isTaskToolPart,
  taskChildSessionId,
  isTodoWriteToolPart,
  isWebFetchToolPart,
  isWebSearchToolPart,
  isWriteToolPart,
} from "@/lib/build-in-tools"
import type { ThreadStatus } from "@/lib/messages"
import { useShallow } from "zustand/react/shallow"
import { useSessionActivityStore, type SessionActivityStatus, type WaitInterval } from "@/react-app/domains/session/status/session-activity-store"
import { activeDelegatedTasks, hasNoNewActivity, lastTaskProgressAt } from "@/react-app/domains/session/status/session-progress"
import { revalidateWorkspaceSessionSync } from "@/react-app/domains/session/sync/session-sync"
import { useWorkspaceMaybe } from "@/react-app/shell/workspace-provider"
import { formatElapsedSeconds, formatToolCallDuration } from "@/lib/tool-call-duration"
import { collectLatestAssistantToolParts } from "@/lib/latest-assistant-tool-parts"
import { isToolPartInFlight } from "@/lib/tool-activity"
import { markFeatureUsed } from "@/app/lib/den"
import { faviconUrlForHref } from "@/lib/favicon"
import { useOpenArtifactPath } from "@/lib/artifacts"
import { cn } from "@/lib/utils"
import { DevProfiler } from "@/react-app/shell/dev-profiler"
import { groupMessages, isMessageGroup, getLastTextPart, getAggregateOnlyParts, getAssistantRenderGroups, getFileTitle, getMediaBadge, getMessageCompleted, getMessageCreated, getMessageStopped, getRunStartedAt, getWaitedMs, formatMessageTimestamp, splitTurnAtAnswer, type UIMessageWithIndex, getMessagesText, getSafeFileDownloadUrl, getSafeFileRevealPath } from "./utils"
import { foldReadImages, isAggregatableToolPart, readImagesOf, type AnyToolPart, type ReadImage } from "@/lib/tool-aggregate"
import { collectComputerSessionHistory, isComputerToolName, withoutComputerHistory, type ComputerSessionHistory as ComputerHistory } from "@/lib/computer-session-history"
import { ComputerSessionHistory, desktopSavedFileActions } from "./computer-session-history"
import { ComputerCrewCard, useComputerCrew } from "./computer-crew"
import { useComputerSessionHistoryStore } from "./computer-session-history-store"
import { resolveConnectorToolIdentity } from "@/react-app/kernel/connector-tool-identity"

const SEARCH_HIGHLIGHT_MARK_CLASS = "rounded px-0.5 bg-amber-4/70 text-current"

const COLLAPSED_STEP_RUN_MIN_ROWS = 1
const NO_NOTICES: UIMessageWithIndex[] = []
const NO_SEGMENTS: UIMessageWithIndex[][] = []
const NO_EARLIER: { key: string; bundle: { steps: AnyToolPart[]; visible: UIMessageWithIndex[]; count: number; label: string | undefined }; notices: UIMessageWithIndex[] }[] = []
export const ActivityLayoutContext = React.createContext<{
  commandGroup: (input: unknown) => string | null
  compactLiveSteps: (items: UIMessageWithIndex[], tracked: ReadonlySet<string>, canFold: (part: AnyToolPart) => boolean, describe: (part: AnyToolPart) => string, failed: (part: AnyToolPart) => boolean) => {
    steps: AnyToolPart[]; visible: UIMessageWithIndex[]; count: number; label: string | undefined; current: string | undefined
  }
  turnSegments: (items: UIMessageWithIndex[]) => UIMessageWithIndex[][]
  latestThought: (items: UIMessageWithIndex[]) => string | undefined
  describeCommand: (command: string) => string | null
} | null>(null)

const InlineResultsContext = React.createContext<ReadonlyMap<string, DynamicToolUIPart>>(new Map())
const AppCreationPartsContext = React.createContext<ReadonlySet<string>>(new Set())
const AppPanelLiveContext = React.createContext(false)
const AppPanelFoldContext = React.createContext(false)
const NO_PINNED_REMOTE_THREADS: ReadonlySet<string> = new Set()
const PinnedRemoteThreadsContext = React.createContext<ReadonlySet<string>>(NO_PINNED_REMOTE_THREADS)
const NO_PINNED_QUESTIONS: ReadonlySet<string> = new Set()
const PinnedQuestionsContext = React.createContext<ReadonlySet<string>>(NO_PINNED_QUESTIONS)
const NO_PINNED_PROPOSALS: ReadonlySet<string> = new Set()
const PinnedAutomationProposalsContext = React.createContext<ReadonlySet<string>>(NO_PINNED_PROPOSALS)
const ParentRunActiveContext = React.createContext(true)
const RetryableSessionError = React.createContext<{ id: string; progress: ReturnType<typeof failedTurnProgress> } | undefined>(undefined)
const ComputerHistoryContext = React.createContext<ComputerHistory | null>(null)
const RenderedReplyProseContext = React.createContext<Map<HTMLElement, string> | null>(null)

function MessageTimestamp({ message, className }: { message: UIMessage; className?: string }) {
  const anchor = React.useRef<HTMLSpanElement>(null)
  const created = getMessageCreated(message)
  if (created === null) return null
  const date = new Date(created)
  const title = date.toLocaleString()

  return (
    <span
      className={cn(
        "select-none whitespace-nowrap text-[11px] tabular-nums text-muted-foreground/70",
        className
      )}
      title={title}
      ref={anchor}
    >
      <PublicPart path="chat.message.timestamp" anchor={anchor} value={{ role: message.role }}>
        <PublicPart path="chat.message.timestamp.display" anchor={anchor} value={{ role: message.role, format: "adaptive" }}>
          {({ format }) => format === "full" ? title
            : format === "time" ? date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
            : formatMessageTimestamp(created)}
        </PublicPart>
      </PublicPart>
    </span>
  )
}

interface ToolMessageProps {
  part: ToolUIPart | DynamicToolUIPart
  repeat?: number
}

class ToolMessage extends React.Component<ToolMessageProps, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  componentDidCatch(error: unknown) {
    console.error("[tool-part] render failed", error)
  }

  render() {
    if (this.state.failed) {
      return (
        <div className="text-xs text-muted-foreground">Tool step unavailable</div>
      )
    }
    return <ToolMessageInner part={this.props.part} repeat={this.props.repeat} />
  }
}

const ConnectionCardPartsContext = React.createContext<ReadonlySet<string>>(new Set())

function connectionCardPartIds(
  items: readonly UIMessageWithIndex[],
  getConnectionDecision: ((toolCallId: string) => ChatConnectionDecisionBinding | null) | undefined,
): Set<string> {
  const latest = new Map<string, string>()
  const bound = new Map<string, string>()
  for (const item of items) {
    if (item.message.role !== "assistant" || isSessionErrorMessage(item.message)) continue
    for (const part of item.message.parts) {
      if (part.type !== "dynamic-tool" || (part.state !== "output-available" && part.state !== "output-error")) continue
      const decision = getConnectionDecision?.(part.toolCallId) ?? null
      const found = connectionFromChatToolPart(part, { allowDiscovery: decision !== null })
      if (!found) continue
      if (decision) bound.set(found.connection.connectionId, part.toolCallId)
      else latest.set(found.connection.connectionId, part.toolCallId)
    }
  }
  return new Set([...latest.entries()].map(([connectionId, toolCallId]) => bound.get(connectionId) ?? toolCallId).concat([...bound.values()]))
}

function isReservedConnectionQuestionPart(part: ToolUIPart | DynamicToolUIPart): boolean {
  return part.type === "dynamic-tool" && /(?:^|_)question$/.test(part.toolName) && isReservedConnectionQuestion(part.input)
}

const ToolMessageInner = ({ part, repeat }: ToolMessageProps) => {
  const { connectorIdentities, onMcpReconnect, onMcpReopenAuthorization, connectionQuestionToolCallId, getConnectionDecision, renderAgentProposal, inlineQuestionFlow } = useMessageList()
  const pinnedRemoteThreads = React.useContext(PinnedRemoteThreadsContext)
  const pinnedQuestions = React.useContext(PinnedQuestionsContext)
  const pinnedProposals = React.useContext(PinnedAutomationProposalsContext)
  useReviveRemoteThread(part.type === "dynamic-tool" ? part : null)
  const parentActive = React.useContext(ParentRunActiveContext)
  const resolveLifecycle = useCurrentToolLifecycleResolver()
  const lifecycle = resolveLifecycle(part.toolCallId, isToolPartInFlight(part))
  const connectionCardParts = React.useContext(ConnectionCardPartsContext)
  const appCreationParts = React.useContext(AppCreationPartsContext)
  const appPanelFold = React.useContext(AppPanelFoldContext)
  if (appCreationParts.has(part.toolCallId)) return null
  if (part.toolCallId === connectionQuestionToolCallId || isReservedConnectionQuestionPart(part)) return null
  const promptCall = credentialPromptCall(part)
  const remoteStart = part.type === "dynamic-tool" ? remoteThreadFromToolPart(part) : null
  const calls = part.type === "dynamic-tool" ? codeModeToolCalls(part) : null
  const remoteStarts = calls && part.type === "dynamic-tool" ? (codeModeCallsWithResults(part) ?? []).flatMap((call) => {
    const start = remoteThreadFromToolPart(call)
    return start ? [{ start, call }] : []
  }) : []
  const foldTool = appPanelFold && lifecycle !== "waiting" && !connectionCardParts.has(part.toolCallId) && !promptCall && !isTaskToolPart(part)
  const proposalCalls = calls && part.type === "dynamic-tool"
    ? [...automationProposalCalls(part), ...(renderAgentProposal ? personalAgentProposalCalls(part) : [])]
    : []
  const proposals = proposalCalls.filter((call) => !pinnedProposals.has(call.toolCallId))
  if (foldTool && !remoteStart && remoteStarts.length === 0 && proposals.length === 0) return null

  if (isTaskToolPart(part)) return <SubagentRunLine part={part} parentActive={parentActive} />

  if (remoteStart && part.type === "dynamic-tool") {
    return pinnedRemoteThreads.has(part.toolCallId) ? null : <RemoteThreadRunLine start={remoteStart} part={part} />
  }

  if (part.type === "dynamic-tool") {
    if (calls && (remoteStarts.length > 0 || proposalCalls.length > 0)) {
      const started = new Set([...remoteStarts.map(({ call }) => call.toolCallId), ...proposalCalls.map((call) => call.toolCallId)])
      return (
        <div className="flex min-w-0 flex-col gap-1">
          {!foldTool && <CodeModeTool part={part} calls={calls.filter((call) => !started.has(call.toolCallId))} lifecycle={lifecycle} connectors={connectorIdentities} />}
          {promptCall && <CredentialPromptCard part={promptCall} continueToolCallId={part.toolCallId} />}
          {proposals.map((call) => <ProposalCard key={call.toolCallId} part={call} />)}
          {remoteStarts.filter(({ call }) => !pinnedRemoteThreads.has(call.toolCallId))
            .map(({ start, call }) => <RemoteThreadRunLine key={start.key} start={start} part={call} />)}
        </div>
      )
    }
    if (calls) {
      const script = <CodeModeTool part={part} calls={calls} lifecycle={lifecycle} connectors={connectorIdentities} />
      return promptCall ? <>{script}<CredentialPromptCard part={promptCall} continueToolCallId={part.toolCallId} /></> : script
    }
  }

  if (lifecycle === "waiting") {
    return (
      <div className="flex min-h-6.5 items-center text-sm" data-tool-lifecycle="waiting" role="status">
        <TextSentenceLine verb={t("text_activity.waiting_for_you")} tone="waiting" />
      </div>
    )
  }

  const statusUnknown = isToolPartInFlight(part) && (lifecycle === "interrupted" || (!lifecycle && !parentActive))
  if (statusUnknown && inlineQuestionFlow && lifecycle === "interrupted" && isQuestionToolPart(part)) {
    return <QuestionTool part={part} inlineFlow abandoned />
  }
  if (statusUnknown) {
    return (
      <div className="text-sm text-muted-foreground" data-tool-lifecycle="unknown">
        {part.type === "dynamic-tool" ? (
          <CapabilityCallLine part={part} connector={resolveConnectorToolIdentity(part, connectorIdentities)} statusUnknown />
        ) : "Tool activity — status unavailable"}
      </div>
    )
  }

  if (isBashToolPart(part)) {
    return <BashTool part={part} />
  }

  if (isEditToolPart(part)) {
    return <EditTool part={part} />
  }

  if (isWriteToolPart(part)) {
    return <WriteFileTool part={part} />
  }

  if (isReadToolPart(part)) {
    return <ReadFileTool part={part} />
  }

  if (isGrepToolPart(part)) {
    return <GrepTool part={part} />
  }

  if (isGlobToolPart(part)) {
    return <GlobTool part={part} />
  }

  if (isLspToolPart(part)) {
    return <LspTool part={part} />
  }

  if (isApplyPatchToolPart(part)) {
    return <ApplyPatchTool part={part} />
  }

  if (isSkillToolPart(part)) {
    return <SkillTool part={part} />
  }

  if (isTodoWriteToolPart(part)) {
    return <TodoWriteTool part={part} />
  }

  if (isWebFetchToolPart(part)) {
    return <WebfetchTool part={part} />
  }

  if (isWebSearchToolPart(part)) {
    return <WebsearchTool part={part} />
  }

  if (isQuestionToolPart(part)) {
    return pinnedQuestions.has(part.toolCallId) ? null : <QuestionTool part={part} inlineFlow={inlineQuestionFlow} />
  }

  if (part.type === "dynamic-tool" && (isAutomationProposalToolPart(part) || (renderAgentProposal && isPersonalAgentProposalToolPart(part)))) {
    return pinnedProposals.has(part.toolCallId) ? null : <ProposalCard part={part} />
  }

  if (part.type === "dynamic-tool" && connectionCardParts.has(part.toolCallId)) {
    return <ConnectionCard part={part} allowDiscovery={Boolean(getConnectionDecision?.(part.toolCallId))} />
  }

  if (part.type === "dynamic-tool" && promptCall) {
    return <CredentialPromptCard part={promptCall} continueToolCallId={part.toolCallId} />
  }

  if (part.type === "dynamic-tool") {
    return (
      <CapabilityCallLine
        part={part}
        connector={resolveConnectorToolIdentity(part, connectorIdentities)}
        shimmer={isToolPartInFlight(part)}
        repeat={repeat}
        onReconnect={hasPreservedMcpAppResult(part) ? undefined : onMcpReconnect}
        onReopenAuthorization={onMcpReopenAuthorization}
      />
    )
  }

  return (
    <Tool
      toolPart={part}
      onReconnect={onMcpReconnect}
      onReopenAuthorization={onMcpReopenAuthorization}
    />
  )
}

function ProposalCard({ part }: { part: DynamicToolUIPart }) {
  const { renderAgentProposal } = useMessageList()
  if (isPersonalAgentProposalToolPart(part)) return renderAgentProposal?.(part) ?? null
  return <OpenWorkAutomationProposalTool part={part} />
}

const isEmptyMessage = (message: UIMessage): boolean => message.parts.length === 0

function useUnchangedFor(value: string, delayMs: number): boolean {
  const [store] = React.useState(() => ({ settled: "" }))
  const subscribe = React.useCallback((notify: () => void) => {
    const timer = window.setTimeout(() => {
      store.settled = value
      notify()
    }, delayMs)
    return () => window.clearTimeout(timer)
  }, [store, value, delayMs])
  return React.useSyncExternalStore(subscribe, () => store.settled === value)
}

const LOOKUP_ROW_DELAY_MS = 1_000

type LookupRows = { quick: ReadonlySet<string>; kept: string | null }

function isAppLookup(part: DynamicToolUIPart): boolean {
  if (part.state !== "output-available" && !isToolPartInFlight(part)) return false
  if (part.toolName === "openwork_context") return true
  const catalogSearch = part.toolName === "search" || part.toolName.endsWith("search_capabilities")
  return catalogSearch && connectionFromChatToolPart(part, { allowDiscovery: true }) === null
}

function isLookup(part: DynamicToolUIPart): boolean {
  return isLookupScript(part) || isAppLookup(part)
}

function isHiddenLookup(part: DynamicToolUIPart, rows: LookupRows): boolean {
  if (!isLookup(part)) return false
  return isToolPartInFlight(part) ? rows.quick.has(part.toolCallId) : rows.kept !== part.toolCallId
}

function currentTurnLookups(messages: UIMessage[]): { running: string; lastStep: string | null } {
  const turn = messages.slice(messages.findLastIndex((message) => message.role === "user") + 1)
    .flatMap((message) => message.role === "assistant" ? message.parts : [])
  const last = turn.findLast((part) => isToolUIPart(part) || (part.type === "text" && part.text.trim().length > 0))
  const running = new Set(turn.flatMap((part) => part.type === "dynamic-tool" && isToolPartInFlight(part) && isLookup(part) ? [part.toolCallId] : []))
  return { running: [...running].join("\n"), lastStep: last?.type === "dynamic-tool" ? last.toolCallId : null }
}

const NO_TURN = { running: "", lastStep: null }

function useLookupRows(messages: UIMessage[], live: boolean): LookupRows {
  const { running, lastStep } = React.useMemo(() => live ? currentTurnLookups(messages) : NO_TURN, [messages, live])
  const [slow, setSlow] = React.useState("")
  const tookAMoment = useUnchangedFor(running, LOOKUP_ROW_DELAY_MS)
  if (running && tookAMoment && slow !== running) setSlow(running)
  return React.useMemo(() => {
    const shown = new Set(slow.split("\n"))
    return {
      quick: new Set(running.split("\n").filter((id) => !shown.has(id))),
      kept: lastStep && shown.has(lastStep) ? lastStep : null,
    }
  }, [running, lastStep, slow])
}

function isFailedStep(part: ToolUIPart | DynamicToolUIPart): boolean {
  return part.state === "output-error" || (part.type === "dynamic-tool" && openWorkNativeFailure(part) !== null)
}

export function stepsNeedAttention(items: readonly UIMessageWithIndex[], connectionCards: ReadonlySet<string>, answered: boolean): boolean {
  return items.some(({ message }) => message.role === "assistant" && !isSessionErrorMessage(message) && message.parts.some((part) => {
    if (!isToolUIPart(part)) return false
    if (part.type === "dynamic-tool" && (connectionCards.has(part.toolCallId) || credentialPromptCall(part))) return true
    if (isQuestionToolPart(part) && isToolPartInFlight(part)) return true
    if (answered) return false
    if (isFailedStep(part)) return true
    return part.type === "dynamic-tool" && (codeModeToolCalls(part) ?? []).some(isFailedStep)
  }))
}

export function turnAnswered(proseItems: readonly UIMessageWithIndex[]): boolean {
  const last = proseItems.at(-1)
  if (!last || isSessionErrorMessage(last.message)) return false
  return proseItems.some(({ message }) => message.role === "assistant" && !isSessionErrorMessage(message)
    && message.parts.some((part) => part.type === "text" && part.text.trim().length > 0))
}

function withoutSilentSteps(messages: UIMessage[], lookups: LookupRows): UIMessage[] {
  let changed = false
  const next = messages.flatMap((message) => {
    if (message.role !== "assistant") return [message]
    const parts = message.parts.filter((part) => !(part.type === "dynamic-tool"
      && (part.toolName === "use_private_values" || isHiddenLookup(part, lookups) || isRemoteThreadStatusCheck(part))))
    if (parts.length === message.parts.length) return [message]
    changed = true
    return parts.length > 0 ? [{ ...message, parts }] : []
  })
  return changed ? next : messages
}

type RetryStatus = Extract<SessionStatus, { type: "retry" }>

function isSessionErrorMessage(message: UIMessage) {
  return message.id.startsWith(SYNTHETIC_SESSION_ERROR_MESSAGE_PREFIX)
}

function retryDelaySeconds(status: RetryStatus) {
  return Math.max(0, Math.round((status.next - Date.now()) / 1000))
}

interface FileMessageProps {
  part: FileUIPart
  tone: "user" | "assistant"
}

export function FileMessage({ part, tone }: FileMessageProps) {
  const openArtifactPath = useOpenArtifactPath()
  const { fileActionController: controller } = useMessageList()
  const { target, actions: descriptors, handlers, menu, boundController } = useAttachmentActionMenu(part, controller)
  const title = getFileTitle(part, target)
  const badge = getMediaBadge(part)
  const revealPath = getSafeFileRevealPath(part)
  const isImage = part.mediaType.startsWith("image/") && Boolean(part.url) && !revealPath
  const downloadUrl = getSafeFileDownloadUrl(part)

  const handleDownload = React.useCallback(() => {
    if (!downloadUrl) return
    const anchor = document.createElement("a")
    anchor.href = downloadUrl
    anchor.download = title
    anchor.rel = "noopener noreferrer"
    document.body.append(anchor)
    anchor.click()
    anchor.remove()
  }, [downloadUrl, title])

  const fileContent = (
    <>
      <DescriptiveButtonIcon>
        <PublicPart path="chat.message.attachment.symbol" value={{ Icon: FileIcon }}>
          {({ Icon }) => <Icon className="size-5 shrink-0" />}
        </PublicPart>
      </DescriptiveButtonIcon>
      <DescriptiveButtonContent className="gap-0">
        <DescriptiveButtonTitle className="truncate text-xs">{title}</DescriptiveButtonTitle>
        {badge ? (
          <DescriptiveButtonDescription className="text-[10px]">
            {badge}
          </DescriptiveButtonDescription>
        ) : null}
      </DescriptiveButtonContent>
    </>
  )

  const present: FileActionPresentation = (id, label, native) => {
    if (id === "reveal") return (
      <PublicPart path="chat.message.attachment.reveal" value={{ label, Icon: NoFileActionIcon, role: tone }}>
        {({ label, Icon }) => native(label, <Icon />)}
      </PublicPart>
    )
    if (id === "save-or-download") return (
      <PublicPart path="chat.message.attachment.download" value={{ label, Icon: NoFileActionIcon, role: tone }}>
        {({ label, Icon }) => native(label, <Icon />)}
      </PublicPart>
    )
    return native(label)
  }
  const renderActions = (overflow: boolean, className?: string) => boundController && target && descriptors.length ? (
    <PublicPart path="chat.message.attachment.actions" value={{ role: tone, surface: "inline" }}>
      <FileActionMenu {...menu} present={present} target={target} controller={boundController} actions={descriptors} trigger={overflow ? fileActionOverflow(target, className) : undefined} />
    </PublicPart>
  ) : null
  const actions = controller ? renderActions(true) : downloadUrl ? (
    <DropdownMenu>
      <PublicPart path="chat.message.attachment.menu" value={{ label: "More actions for", Icon: MoreHorizontal, role: tone }}>
        {({ label, Icon }) => (
          <DropdownMenuTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={`${label} ${title}`}
              >
                <Icon />
              </Button>
            }
          />
        )}
      </PublicPart>
      <DropdownMenuContent align="end" className="min-w-44">
        <PublicPart path="chat.message.attachment.download" value={{ label: "Download", Icon: Download, role: tone }}>
          {({ label, Icon }) => <DropdownMenuItem onClick={handleDownload}><Icon />{label}</DropdownMenuItem>}
        </PublicPart>
      </DropdownMenuContent>
    </DropdownMenu>
  ) : null

  if (isImage && tone === "user" && !revealPath) {
    return (
      <PublicPart path="chat.message.attachment" value={{ role: tone, kind: "image" }}>
        <ImageAttachmentBadge src={part.url} alt={title} previewActions={handlers} actions={renderActions(true, "absolute end-0 top-0 size-5 bg-background/90 opacity-0 group-hover/attachment:opacity-100 group-focus-within/attachment:opacity-100 aria-expanded:opacity-100")} />
      </PublicPart>
    )
  }

  if (tone === "user" && revealPath && !isChatAttachmentUrl(part.url)) {
    return (
      <PublicPart path="chat.message.attachment" value={{ role: tone, kind: "workspace" }}>
        <button type="button" className="inline rounded-lg align-middle" onClick={() => openArtifactPath(revealPath)} title={`Open ${title} in Artifacts`} {...handlers}>
          <ComposerBadgeChip badge={fileMentionBadge(revealPath)} className="mx-0" />
        </button>
        {renderActions(false)}
      </PublicPart>
    )
  }

  if (tone === "user") {
    return (
      <PublicPart path="chat.message.attachment" value={{ role: tone, kind: "file" }}>
        <AttachmentFileChip
          filename={title}
          mime={part.mediaType}
          bytes={fileBytes(part)}
          onOpen={revealPath ? () => openArtifactPath(revealPath) : undefined}
          actions={actions}
          contextActions={handlers}
        />
      </PublicPart>
    )
  }

  if (isImage) {
    return (
      <PublicPart path="chat.message.attachment" value={{ role: tone, kind: "image" }}>
        <Image
          src={part.url}
          alt={title}
          loading="lazy"
          decoding="sync"
          previewMaxWidth={280}
          previewMaxHeight={160}
          className="rounded-xl border border-border/70"
          previewActions={handlers}
          lightboxToolbar={controller && target && descriptors.length ? (
            <PublicPart path="chat.message.attachment.actions" value={{ role: tone, surface: "preview" }}>
              <FileActionMenu modal={false} present={present} controller={controller} target={target} actions={descriptors} trigger={fileActionOverflow(target)} />
            </PublicPart>
          ) : undefined}
        />
        {renderActions(false)}
      </PublicPart>
    )
  }

  return (
    <div className="flex h-auto w-fit min-w-0 max-w-full shrink items-center justify-start gap-2 rounded-xl border border-border/70 bg-background/40 ps-2 pe-2 py-1 text-left text-sm font-medium whitespace-normal" {...handlers}>
      <PublicPart path="chat.message.attachment" value={{ role: tone, kind: revealPath ? "workspace" : "file" }}>
        {revealPath ? (
          <button
            type="button"
            className="flex min-w-0 items-center gap-2 pe-2 text-left transition-opacity hover:opacity-80"
            onClick={() => openArtifactPath(revealPath)}
            title={`Open ${title} in Artifacts`}
          >
            {fileContent}
          </button>
        ) : (
          <div className="flex min-w-0 items-center gap-2 pe-2">{fileContent}</div>
        )}
      </PublicPart>
      {actions}
    </div>
  )
}

interface CopyMessageButtonProps {
  messages: UIMessage[]
}

function CopyMessageButton({ messages }: CopyMessageButtonProps) {
  const [copied, setCopied] = React.useState(false)
  const text = React.useMemo(() => getMessagesText(messages), [messages])

  const onCopy = React.useCallback(async () => {
    if (!text) {
      return
    }

    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2000)
    } catch {
    }
  }, [text])

  if (!text) {
    return null
  }

  return <MessageCopyControl copied={copied} onCopy={onCopy} />
}

function renderedAssistantProseSource(
  messages: readonly UIMessage[],
  computerHistory: ComputerHistory | null,
  showThinking: boolean,
): string {
  return messages.flatMap((message) => {
    if (message.role !== "assistant" || isSessionErrorMessage(message)) {
      return message.parts.flatMap((part) => part.type === "text" && part.text.trim() ? [part.text] : [])
    }
    return getAssistantRenderGroups(withoutComputerHistory(message.parts, computerHistory), showThinking)
      .flatMap((group) => group.kind === "text" && group.text.trim() ? [group.text] : [])
  }).join("")
}

function createReplyCopyRequest(
  items: readonly UIMessageWithIndex[],
  markdown: string,
  enabled: boolean,
  prose: Map<HTMLElement, string> | null,
  computerHistory: ComputerHistory | null,
  showThinking: boolean,
): MessageCopyRequest {
  const messages = items.map((item) => item.message)
  return {
    markdown,
    source: renderedAssistantProseSource(messages, computerHistory, showThinking),
    enabled,
    getProse: messages.every((message) => message.role === "assistant") && prose
      ? () => [...prose].map(([element, source]) => ({ element, source }))
      : undefined,
  }
}

type AssistantMessageProps = {
  message: UIMessage
  isLastMessage: boolean
  isStreaming: boolean
  isLastStep: boolean
  finalAssistantReply?: boolean
  hideReasoning?: boolean
}

type NativeBody = React.ReactNode | ((bubbles: boolean) => React.ReactNode)
const NativeBodyContext = React.createContext<NativeBody>(null)

function MessageBody({ role, readOnly, bubbles, children }: { role: UIMessage["role"]; readOnly: boolean; bubbles?: boolean; children: NativeBody }) {
  const boundary = React.useMemo(() => {
    const native = (showBubbles: boolean) => (
      <NativeBodyContext.Consumer>{body => typeof body === "function" ? body(showBubbles) : body}</NativeBodyContext.Consumer>
    )
    return (
      <PublicPart path="chat.message.body" value={{ role, readOnly }}>
        {bubbles === undefined ? native(false) : (
          <PublicPart path="chat.reply.prose" value={{ bubbles }}>
            {({ bubbles }) => native(bubbles)}
          </PublicPart>
        )}
      </PublicPart>
    )
  }, [role, readOnly, bubbles])
  return <NativeBodyContext.Provider value={children}>{boundary}</NativeBodyContext.Provider>
}

const AssistantMessage = React.memo(
  ({ message, isStreaming, finalAssistantReply, hideReasoning }: AssistantMessageProps) => {
    const { showThinking, highlightQuery, onRunCommand, assistantBubbles, portableReplyCopy, readOnly } = useMessageList()
    const computerHistory = React.useContext(ComputerHistoryContext)
    const inlineResults = React.useContext(InlineResultsContext)
    const renderedProse = React.useContext(RenderedReplyProseContext)
    const registerRenderedMarkdown = React.useCallback((element: HTMLElement, source: string) => {
      if (!renderedProse) return
      renderedProse.set(element, source)
      return () => { renderedProse.delete(element) }
    }, [renderedProse])
    const assistantRenderGroups = React.useMemo(
      () => {
        const groups = getAssistantRenderGroups(withoutComputerHistory(message.parts, computerHistory), showThinking)
        return hideReasoning ? groups.filter((group) => group.kind !== "reasoning") : groups
      },
      [hideReasoning, message.parts, showThinking, computerHistory]
    )

    const finalReplyGroup = finalAssistantReply ? assistantRenderGroups.findLast((group) => group.kind !== "file" && group.kind !== "reasoning") : undefined

    return (
      <Message
        className="mx-auto flex w-full max-w-3xl flex-col items-start gap-2 px-2 md:px-10"
        data-message-id={message.id}
        data-message-role={message.role}
      >
        <div
          className="group flex w-full flex-col gap-0 space-y-2"
          onCopy={portableReplyCopy?.enabled ? (event) => {
            if (portableReplyCopy.copySelection(event.nativeEvent, event.currentTarget, true)) {
              portableReplyCopy.onPortableCopy?.()
            }
          } : undefined}
        >
          {assistantRenderGroups.map((group, index) => {
            if (group.kind === "text") {
              return (
                <MessageBody key={`text-${index}`} role="assistant" readOnly={readOnly} bubbles={assistantBubbles}>
                  {bubbles => (
                    <div data-assistant-reply-prose="" className="flex min-w-0 flex-wrap items-start gap-x-2">
                      <MessageContent
                        className={bubbles
                          ? "text-foreground prose border-border bg-background w-fit max-w-[92%] min-w-0 rounded-3xl border px-4 py-2.5 [&>*:first-child]:mt-0 [&>*:last-child]:mb-0"
                          : "text-foreground prose w-full min-w-0 flex-1 rounded-lg bg-transparent p-0"}
                        markdown
                        sessionReferences
                        githubReferences
                        onRunCommand={onRunCommand}
                        onRenderedMarkdown={portableReplyCopy?.enabled && renderedProse ? registerRenderedMarkdown : undefined}
                        isStreaming={isStreaming}
                        finalAssistantReply={group === finalReplyGroup}
                        highlightQuery={highlightQuery}
                      >
                        {group.text}
                      </MessageContent>
                    </div>
                  )}
                </MessageBody>
              )
            }

            if (group.kind === "reasoning") {
              return (
                <PublicPart key={`reasoning-${index}`} path="chat.timeline.reasoning" value={{ streaming: group.isStreaming, folded: false }}>
                  <ReasoningBlock
                    disclosureKey={JSON.stringify(["reasoning", message.id, index])}
                    text={group.text}
                    isStreaming={group.isStreaming}
                    durationMs={group.durationMs}
                  />
                </PublicPart>
              )
            }

            if (group.kind === "file") {
              return (
                <div key={`file-${index}`} className="w-fit max-w-full">
                  <FileMessage part={group.part} tone="assistant" />
                </div>
              )
            }

            if (group.kind === "tool-aggregate") {
              return (
                <div key={`tool-aggregate-${index}`} className="w-full">
                  <ToolAggregateGroup messageId={message.id} parts={group.parts} thoughts={group.thoughts} />
                </div>
              )
            }

            const inline = inlineResults.get(group.part.toolCallId)
            if (inline) return inline === group.part ? (
              <div key={`inline-${inline.toolCallId}`} className="w-full min-w-0 empty:hidden">
                <McpAppFrame part={inline} />
              </div>
            ) : null

            return (
              <div key={`tool-${index}`} className="w-full">
                <ToolMessage part={group.part} repeat={group.repeat} />
              </div>
            )
          })}
        </div>
      </Message>
    )
  }
)

AssistantMessage.displayName = "AssistantMessage"

type UserMessageProps = {
  message: UIMessage
}

function fileBytes(part: FileUIPart) {
  const metadata = part.providerMetadata?.opencode
  const bytes = metadata && typeof metadata === "object" && "bytes" in metadata ? metadata.bytes : undefined
  return typeof bytes === "number" ? bytes : undefined
}

function renderSentTokenChip(part: UIMessage["parts"][number], key: string, renderPastedText?: (text: string) => React.ReactNode) {
  const token = sentTextPartToken(part)
  if (!token || (token.kind === "pasted" && part.type !== "text")) return null
  return (
    <PublicPart key={key} path="chat.message.inline.token" value={{ kind: token.kind }}>
      {token.kind === "pill" && <ComposerPillChip pill={token.pill} />}
      {token.kind === "pasted" && part.type === "text" && <PastedTextChip text={part.text} renderText={renderPastedText} />}
      {token.kind === "agent" && <ComposerBadgeChip badge={agentBadge(token.name)} />}
      {token.kind === "file" && <ComposerBadgeChip badge={fileMentionBadge(token.path)} />}
    </PublicPart>
  )
}

function renderPlainTextWithSearchHighlights(text: string, highlightQuery: string | undefined, keyPrefix: string) {
  const needle = highlightQuery?.trim().toLowerCase() ?? ""
  if (needle.length < 2) return text

  const lower = text.toLowerCase()
  if (!lower.includes(needle)) return text

  const nodes: React.ReactNode[] = []
  let cursor = 0
  let matchIndex = lower.indexOf(needle)
  while (matchIndex >= 0) {
    if (matchIndex > cursor) {
      nodes.push(text.slice(cursor, matchIndex))
    }
    const end = matchIndex + needle.length
    nodes.push(
      <mark
        key={`${keyPrefix}:match:${matchIndex}`}
        data-search-highlight="true"
        className={SEARCH_HIGHLIGHT_MARK_CLASS}
      >
        {text.slice(matchIndex, end)}
      </mark>
    )
    cursor = end
    matchIndex = lower.indexOf(needle, cursor)
  }

  if (cursor < text.length) {
    nodes.push(text.slice(cursor))
  }

  return nodes
}

function renderPlainTextWithSessionReferences(text: string, highlightQuery: string | undefined, keyPrefix: string, references: SessionReferences | undefined) {
  if (!references) return renderPlainTextWithSearchHighlights(text, highlightQuery, keyPrefix)
  const nodes: React.ReactNode[] = []
  let cursor = 0
  for (const match of text.matchAll(/[^\s()[\]{}<>"'`]+/g)) {
    const raw = match[0].replace(/[.,;:!]+$/, "")
    const reference = references.resolve(raw)
    if (!reference) continue
    const start = match.index
    nodes.push(
      <React.Fragment key={`${keyPrefix}:pre:${cursor}`}>
        {renderPlainTextWithSearchHighlights(text.slice(cursor, start), highlightQuery, `${keyPrefix}:pre:${cursor}`)}
      </React.Fragment>
    )
    const needle = highlightQuery?.trim().toLowerCase() ?? ""
    nodes.push(
      <PublicPart key={`${keyPrefix}:session:${start}`} path="chat.message.inline.reference" value={{ archived: Boolean(reference.archived) }}>
        <SessionReferenceLink reference={reference} openReference={references.openReference}>
          {needle.length >= 2 && raw.toLowerCase().includes(needle) ? (
            <mark data-search-highlight="true" className={SEARCH_HIGHLIGHT_MARK_CLASS}>{reference.title}</mark>
          ) : renderPlainTextWithSearchHighlights(reference.title, highlightQuery, `${keyPrefix}:title:${start}`)}
        </SessionReferenceLink>
      </PublicPart>
    )
    cursor = start + raw.length
  }
  nodes.push(
    <React.Fragment key={`${keyPrefix}:post:${cursor}`}>
      {renderPlainTextWithSearchHighlights(text.slice(cursor), highlightQuery, `${keyPrefix}:post:${cursor}`)}
    </React.Fragment>
  )
  return nodes
}

const PLAIN_URL_RE = /https?:\/\/[^\s<>"')\]]+[^\s<>"')\].,;:!?]/g

function renderPlainTextWithLinks(text: string, highlightQuery: string | undefined, keyPrefix: string, references: SessionReferences | undefined) {
  const nodes: React.ReactNode[] = []
  let cursor = 0
  for (const match of text.matchAll(PLAIN_URL_RE)) {
    const start = match.index
    const url = match[0]
    if (start > cursor) {
      nodes.push(
        <React.Fragment key={`${keyPrefix}:pre:${cursor}`}>
          {renderPlainTextWithSessionReferences(text.slice(cursor, start), highlightQuery, `${keyPrefix}:pre:${cursor}`, references)}
        </React.Fragment>
      )
    }
    const favicon = faviconUrlForHref(url)
    nodes.push(
      <PublicPart key={`${keyPrefix}:url:${start}`} path="chat.message.inline.link" value={{ source: "plain", showFavicon: true }}>
        {({ showFavicon }) => (
          <a href={url} target="_blank" rel="noreferrer noopener" className="text-indigo-10 transition-colors hover:text-indigo-8 break-all">
            {showFavicon && favicon ? (
              <img
                src={favicon}
                alt=""
                aria-hidden="true"
                loading="lazy"
                decoding="async"
                className="me-1 inline-block size-3.5 rounded-[3px] align-[-2px]"
              />
            ) : null}
            {url}
          </a>
        )}
      </PublicPart>
    )
    cursor = start + url.length
  }
  if (nodes.length === 0) return renderPlainTextWithSessionReferences(text, highlightQuery, keyPrefix, references)
  if (cursor < text.length) {
    nodes.push(
      <React.Fragment key={`${keyPrefix}:post:${cursor}`}>
        {renderPlainTextWithSessionReferences(text.slice(cursor), highlightQuery, `${keyPrefix}:post:${cursor}`, references)}
      </React.Fragment>
    )
  }
  return nodes
}

function renderUserTextWithPills(text: string, highlightQuery: string | undefined, references: SessionReferences | undefined) {
  const segments = splitComposerPillText(text)
  if (segments.length === 1 && typeof segments[0] === "string") return renderPlainTextWithLinks(text, highlightQuery, "text", references)
  let offset = 0
  return segments.map((segment) => {
    const key = `${offset}`
    if (typeof segment !== "string") {
      offset += 1
      return (
        <PublicPart key={`pill:${key}`} path="chat.message.inline.token" value={{ kind: "pill" }}>
          <ComposerPillChip pill={segment} />
        </PublicPart>
      )
    }
    offset += segment.length
    return <React.Fragment key={`text:${key}`}>{renderPlainTextWithLinks(segment, highlightQuery, key, references)}</React.Fragment>
  })
}

function renderUserProse(text: string, highlightQuery: string | undefined, references: SessionReferences | undefined) {
  const nodes: React.ReactNode[] = []
  const ticks = /`+/g
  let cursor = 0
  let match: RegExpExecArray | null
  while ((match = ticks.exec(text))) {
    const start = match.index
    const delimiter = match[0]
    const bodyStart = ticks.lastIndex
    let closing: RegExpExecArray | null
    do {
      closing = ticks.exec(text)
    } while (closing && closing[0] !== delimiter)
    const end = closing ? ticks.lastIndex : text.length
    const body = text.slice(bodyStart, closing?.index ?? text.length)
    const exactId = Boolean(closing) && /^ses_[A-Za-z0-9][A-Za-z0-9_-]*$/.test(body)
    nodes.push(
      <React.Fragment key={`prose:${cursor}`}>
        {renderUserTextWithPills(text.slice(cursor, start), highlightQuery, references)}
      </React.Fragment>,
      <React.Fragment key={`inline-code:${start}`}>
        {renderUserTextWithPills(text.slice(start, end), highlightQuery, exactId ? references : undefined)}
      </React.Fragment>
    )
    cursor = end
    if (!closing) break
  }
  nodes.push(<React.Fragment key={`prose:${cursor}`}>{renderUserTextWithPills(text.slice(cursor), highlightQuery, references)}</React.Fragment>)
  return nodes
}

function renderUserText(text: string, highlightQuery: string | undefined, references: SessionReferences | undefined) {
  if (!references) return renderUserTextWithPills(text, highlightQuery, undefined)
  const nodes: React.ReactNode[] = []
  const blocks = /^(?:[ \t]*(?:>[ \t]*)*(?:(?:[-+*]|\d+[.)])[ \t]+)?(`{3,}|~{3,})[^\n]*(?:\n|$)|(?: {4}|\t)[^\n]*(?:\n|$))/gm
  let cursor = 0
  let match: RegExpExecArray | null
  while ((match = blocks.exec(text))) {
    const start = match.index
    const fence = match[1]
    let end = blocks.lastIndex
    if (fence) {
      const closing = new RegExp(`^[ \\t]*(?:>[ \\t]*)*${fence[0]}{${fence.length},}[ \\t]*\\r?(?:\\n|$)`, "gm")
      closing.lastIndex = end
      end = closing.exec(text) ? closing.lastIndex : text.length
      blocks.lastIndex = end
    }
    nodes.push(
      <React.Fragment key={`prose:${cursor}`}>
        {renderUserProse(text.slice(cursor, start), highlightQuery, references)}
      </React.Fragment>,
      <React.Fragment key={`code-block:${start}`}>
        {renderUserTextWithPills(text.slice(start, end), highlightQuery, undefined)}
      </React.Fragment>
    )
    cursor = end
  }
  nodes.push(<React.Fragment key={`prose:${cursor}`}>{renderUserProse(text.slice(cursor), highlightQuery, references)}</React.Fragment>)
  return nodes
}

function renderUserPasteLinks(text: string, links: readonly UserMessageLink[], highlightQuery?: string, references?: SessionReferences) {
  const nodes: React.ReactNode[] = []
  let cursor = 0
  for (const { start, end, label, url } of links) {
    const favicon = faviconUrlForHref(url)
    nodes.push(
      <React.Fragment key={`paste:pre:${start}`}>{renderUserText(text.slice(cursor, start), highlightQuery, references)}</React.Fragment>,
      <PublicPart key={`paste:link:${start}`} path="chat.message.inline.link" value={{ source: "paste", showFavicon: true }}>
        {({ showFavicon }) => (
          <a href={url} title={url} target="_blank" rel="noreferrer noopener"
            className="text-indigo-10 transition-colors hover:text-indigo-8 break-all">
            {showFavicon && favicon ? <img src={favicon} alt="" aria-hidden="true" loading="lazy" decoding="async" className="me-1 inline-block size-3.5 rounded-[3px] align-[-2px]" /> : null}
            {renderPlainTextWithSearchHighlights(label, highlightQuery, `paste:label:${start}`)}
          </a>
        )}
      </PublicPart>,
    )
    cursor = end
  }
  nodes.push(<React.Fragment key="paste:tail">{renderUserText(text.slice(cursor), highlightQuery, references)}</React.Fragment>)
  return nodes
}

const FOLLOW_UP_WAITING_DELAY_MS = 600

function FollowUpWaitingStatus() {
  return (
    <span
      role="status"
      data-follow-up-waiting
      className="px-1 text-xs text-muted-foreground animate-in fade-in duration-200"
      style={{ animationDelay: `${FOLLOW_UP_WAITING_DELAY_MS}ms`, animationFillMode: "backwards" }}
    >
      <PublicPart path="chat.message.waiting" value={{ label: t("session.follow_up_waiting") }}>
        {({ label }) => label}
      </PublicPart>
    </span>
  )
}

export const CloudFileRenderer = React.createContext<React.ComponentType<{ part: FileUIPart }> | null>(null)

const UserMessage = React.memo(
  ({ message }: UserMessageProps) => {
    const { onRevertToUserMessage, onEditUserMessage, highlightQuery, readOnly, waitingFollowUpIds } = useMessageList()
    const { userLinkParser } = useMessageList()
    const CloudFileChip = React.useContext(CloudFileRenderer)
    const revertLabel = CloudFileChip ? "Revert chat only (files stay unchanged)" : "Revert"
    const references = useSessionReferencesMaybe()
    const wall = messageAutoAccessWall(message.metadata)
    const { sessionId, workspaceId } = useMessageList()
    const waitingForStep = waitingFollowUpIds.includes(message.id)
    const { onOpenTarget } = useOpenTargets()
    const openLink = (event: React.MouseEvent) => {
      if (event.defaultPrevented || !onOpenTarget || !(event.target instanceof Element)) return
      const link = event.target.closest("a[href]")
      const target = openTargetFromUrl(link?.getAttribute("href") ?? "")
      if (!target) return
      event.preventDefault()
      onOpenTarget(target)
    }
    const messageText = React.useMemo(() => getMessagesText([message]), [message])
    const editMessage = () => {
      const draft = composerDraftFromSentParts(message.parts)
      onEditUserMessage(message.id, draft.text, draft)
    }
    const inlineParts = React.useMemo(
      () => message.parts.filter((part) => (part.type === "text" && Boolean(part.text)) || isFileUIPart(part)),
      [message.parts],
    )
    const hasContent = inlineParts.length > 0
    const menuActions: MenuAction[] = []
    if (messageText) menuActions.push(
      { type: "item", id: "copy", label: "Copy", icon: <Copy className="size-4" />, onSelect: () => navigator.clipboard.writeText(messageText) },
      { type: "item", id: "edit", label: "Edit message", icon: <Pencil className="size-4" />, disabled: readOnly || Boolean(wall), onSelect: editMessage },
    )
    if (!wall) menuActions.push(
      { type: "item", id: "revert", label: revertLabel, icon: <Undo2 className="size-4" />, disabled: readOnly, onSelect: () => onRevertToUserMessage(message.id) },
    )

    return (
      <Message
        className="mx-auto flex w-full max-w-3xl flex-col items-end gap-2 px-2 md:px-10"
        data-message-id={message.id}
        data-message-role={message.role}
      >
          <ActionContextMenu
            tabIndex={0}
            actions={menuActions}
            className="!select-text"
            render={
              <div
                className={cn("group flex w-full flex-col items-end gap-1 !select-text", wall && "opacity-50")}
                data-unprocessed={wall ? "true" : undefined}
                style={{ userSelect: "text" }}
              >
                {hasContent ? (
                  <MessageBody role={message.role} readOnly={readOnly}>
                    <MessageContent
                      className="bg-muted text-foreground max-w-[85%] rounded-3xl px-4 py-2.5 leading-6 sm:max-w-[75%] !select-text not-prose"
                      style={{ userSelect: "text" }}
                      onClick={openLink}
                    >
                      {inlineParts.map((part, index) => {
                        const chip = renderSentTokenChip(part, `chip-${index}`, userLinkParser
                          ? (text) => renderUserPasteLinks(text, userLinkParser(text), highlightQuery, references)
                          : undefined)
                        if (chip) return chip
                        if (part.type === "text") {
                          return (
                            <span key={`text-${index}`} className="whitespace-pre-wrap">
                              {userLinkParser ? renderUserPasteLinks(part.text, userLinkParser(part.text), highlightQuery, references) : renderUserText(part.text, highlightQuery, references)}
                            </span>
                          )
                        }
                        if (isFileUIPart(part)) {
                          const attachmentIndex = inlineParts.slice(0, index).filter(isFileUIPart).length
                          return (
                            <span
                              key={`file-${attachmentIndex}`}
                              className="mx-1 inline-flex align-middle not-prose"
                            >
                              {CloudFileChip && part.url.startsWith("openwork-cloud-file:") ? (
                                <PublicPart path="chat.message.attachment" value={{ role: "user", kind: "cloud" }}>
                                  <CloudFileChip key={part.url} part={part} />
                                </PublicPart>
                              ) : <FileMessage part={part} tone="user" />}
                            </span>
                          )
                        }
                        return null
                      })}
                    </MessageContent>
                  </MessageBody>
                ) : null}
                {waitingForStep ? <FollowUpWaitingStatus /> : null}
                {!wall && (
                  <MessageActions
                    className="flex items-center gap-0 opacity-0 transition-opacity duration-150 group-hover:opacity-100 max-lg:opacity-100 pointer-coarse:opacity-100"
                  >
                    <PublicPart path="chat.message.actions" value={{ readOnly }}>
                      <MessageTimestamp message={message} className="mr-1.5" />
                      <CopyMessageButton messages={[message]} />
                      {!readOnly && messageText ? (
                        <PublicPart path="chat.message.actions.edit" value={{ label: "Edit message", Icon: Pencil }}>
                          {({ label, Icon }) => (
                            <MessageAction tooltip={label}>
                              <Button variant="ghost" size="icon" aria-label={label} onClick={editMessage}>
                                <Icon />
                              </Button>
                            </MessageAction>
                          )}
                        </PublicPart>
                      ) : null}
                      {!readOnly ? (
                        <PublicPart path="chat.message.actions.revert" value={{ label: revertLabel, Icon: Undo2 }}>
                          {({ label, Icon }) => (
                            <MessageAction tooltip={label}>
                              <Button variant="ghost" size="icon" aria-label={label} onClick={() => onRevertToUserMessage(message.id)}>
                                <Icon />
                              </Button>
                            </MessageAction>
                          )}
                        </PublicPart>
                      ) : null}
                    </PublicPart>
                  </MessageActions>
                )}
              </div>
            }
          />
          {wall ? (
            <PublicPart path="chat.message.error.access" value={{ readOnly, canRetry: false }}>
              <div className="w-full">
                <AutoAccessNotice wall={wall} sessionId={sessionId} workspaceId={workspaceId} recovery={rejectedRecoveryFromMessage(message)} />
              </div>
            </PublicPart>
          ) : null}
      </Message>
    )
  }
)

UserMessage.displayName = "UserMessage"

type MessageComponentProps = {
  message: UIMessage
  isLastMessage: boolean
  isStreaming: boolean
  isLastStep: boolean
  finalAssistantReply?: boolean
  hideReasoning?: boolean
}

const MessageComponent = React.memo(
  ({ message, isLastMessage, isStreaming, isLastStep, finalAssistantReply, hideReasoning }: MessageComponentProps) => {
    const describeCommand = React.useContext(ActivityLayoutContext)?.describeCommand
    if (isSessionErrorMessage(message)) {
      return <ErrorMessage
        error={getMessagesText([message]) || "Session failed"}
        presentation={sessionErrorPresentationFromUIMessage(message)}
        messageId={message.id}
      />
    }

    const backgroundShellNotice = backgroundShellNoticeFromMessage(message)
    if (backgroundShellNotice) return <BackgroundTaskNotice message={message} notice={backgroundShellNotice} describe={describeCommand} />
    const subagentNotice = subagentNoticeFromMessage(message)
    if (subagentNotice) return <SubagentNoticeRow message={message} notice={subagentNotice} />

    if (isEmptyMessage(message)) {
      return null
    }

    if (message.role === "assistant") {
      return (
        <AssistantMessage
          message={message}
          isLastMessage={isLastMessage}
          isStreaming={isStreaming}
          isLastStep={isLastStep}
          finalAssistantReply={finalAssistantReply}
          hideReasoning={hideReasoning}
        />
      )
    }

    return (
      <UserMessage message={message} />
    )
  }
)

MessageComponent.displayName = "MessageComponent"

const NO_WAITS: WaitInterval[] = []

type WorkingModel = { label: string; providerId?: string }
const LiveClockContext = React.createContext<{ elapsed: number; model: WorkingModel | null } | null>(null)

const ReplyModel = React.memo(function ReplyModel({ label, providerId, live }: WorkingModel & { live: boolean }) {
  return (
    <PublicPart path="chat.reply.model" value={{ live, hasLogo: Boolean(providerId) }}>
      {live ? (
        <span
          data-working-model=""
          className="opacity-0 transition-opacity duration-150 ease-out group-hover/working:opacity-100 pointer-coarse:opacity-100 motion-reduce:transition-none"
        >
          <span aria-hidden="true"> · </span>
          <span className="sr-only">{t("session.reply_model_live_prefix")}</span>
          {providerId ? <span aria-hidden="true" data-working-model-logo="" className="mr-1 inline-flex size-3 items-center justify-center align-[-0.125em]"><ProviderIcon providerId={providerId} size={12} /></span> : null}
          {label}
        </span>
      ) : (
        <span
          data-testid="reply-model"
          className="inline-flex min-w-0 items-center gap-1 text-[11px] text-muted-foreground dark:text-foreground/70 opacity-0 transition-opacity duration-150 ease-out motion-reduce:transition-none group-hover/message-group:opacity-100 group-focus-within/message-group:opacity-100 pointer-coarse:opacity-100"
        >
          <span className="sr-only">Replied with </span>
          {providerId ? <span aria-hidden="true" className="flex size-3 shrink-0 items-center justify-center">
            <ProviderIcon providerId={providerId} size={12} />
          </span> : null}
          <span className="truncate">{label}</span>
        </span>
      )}
    </PublicPart>
  )
})

const LoadingMessage = React.memo(({ elapsedSeconds, starting, model = null }: {
  elapsedSeconds: number
  starting: boolean
  model?: WorkingModel | null
}) => {
  return (
    <Message className="mx-auto flex w-full max-w-3xl flex-col items-start gap-2 px-2 md:px-10">
      <div role={starting ? "status" : undefined} data-loading-message={starting ? "starting" : "working"} className="group/working py-1 text-sm text-muted-foreground">
        <PublicPart path="chat.timeline.loading" value={{ label: starting ? "Starting…" : "Working", starting }}>
          {({ label }) => (
            <span className="ow-text-shimmer tabular-nums">
              {starting ? label : `${label} ${formatElapsedSeconds(elapsedSeconds)}`}
            </span>
          )}
        </PublicPart>
        {model ? <ReplyModel {...model} live /> : null}
      </div>
    </Message>
  )
})

LoadingMessage.displayName = "LoadingMessage"

const RECONNECTING_LAST_CONFIRMED_AFTER_MS = 120_000

export function reconnectingLastConfirmedLabel(
  lastConfirmedAt: number | null,
  now: number,
): string | null {
  if (lastConfirmedAt === null) return null
  if (now - lastConfirmedAt < RECONNECTING_LAST_CONFIRMED_AFTER_MS) return null
  return new Date(lastConfirmedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
}

const ReconnectingMessage = React.memo(({ lastConfirmedAt }: { lastConfirmedAt: number | null }) => {
  const [now, setNow] = React.useState(() => Date.now())
  React.useEffect(() => {
    const interval = window.setInterval(() => setNow(Date.now()), 30_000)
    return () => window.clearInterval(interval)
  }, [])
  const lastConfirmedLabel = reconnectingLastConfirmedLabel(lastConfirmedAt, now)
  return (
    <Message className="mx-auto flex w-full max-w-3xl flex-col items-start gap-2 px-2 md:px-10">
      <div
        data-loading-message="reconnecting"
        className="flex min-w-0 items-center gap-2 py-1 text-sm text-muted-foreground"
      >
        <PublicPart path="chat.timeline.reconnecting" value={{ label: "Connection lost — reconnecting…", Icon: WifiOff, lastUpdate: Boolean(lastConfirmedLabel) }}>
          {({ label, Icon }) => (
            <>
              <Icon aria-hidden="true" className="size-4 shrink-0" />
              <span className="min-w-0 truncate">
                {label}
                {lastConfirmedLabel ? ` · last update ${lastConfirmedLabel}` : ""}
              </span>
            </>
          )}
        </PublicPart>
      </div>
    </Message>
  )
})

ReconnectingMessage.displayName = "ReconnectingMessage"

const recoveryGuidance = {
  text: {
    description: "The partial reply is still here. Retry to continue where it stopped.",
    prompt: `${interruptedTaskRecoveryPrompt} Read the partial reply and continue from the last unfinished point without repeating it. If an action’s outcome is unclear, ask me before taking that action.`,
  },
  tool: {
    description: "Some actions may have taken effect. Check what changed before continuing.",
    prompt: `${interruptedTaskRecoveryPrompt} Before taking further action, check the tool results and verify any changes in the affected service. If an action’s outcome is unclear, ask me before taking that action.`,
  },
}

function ErrorMessage({ error, presentation, messageId }: {
  error: string
  presentation?: OpencodeSessionErrorPresentation | null
  messageId?: string
}) {
  const { onResumeInterrupted, dispatchAction, sessionId, workspaceId, readOnly } = useMessageList()
  const retryable = React.useContext(RetryableSessionError)
  const canRetry = Boolean(messageId && messageId === retryable?.id)
  const display = legacyGatewaySelectionError(error) ?? presentation ?? presentOpencodeSessionError(error)
  const recovery = useModelRecovery(messageId)
  const continuation = display.gatewayFailure && canRetry && !readOnly ? recovery : null
  const openTest = useProviderTest(display.gatewayFailure ? "gateway" : display.kind)
  const test = !readOnly && canRetry ? openTest : null
  const interrupted = isSessionInterruption(display.kind)
  const guidance = canRetry && !readOnly && retryable?.progress && !display.autoAccessWall && !display.openworkModelsLimit
    && display.recoveryPrompt === interruptedTaskRecoveryPrompt
    && (interrupted || display.kind === "generic" || display.kind === "provider-connection-dropped")
    ? recoveryGuidance[retryable.progress] : null
  const prompt = guidance?.prompt ?? display.recoveryPrompt
  const onRetry = !test && canRetry && !readOnly && onResumeInterrupted && prompt ? () => onResumeInterrupted(prompt) : undefined
  if (display.autoAccessWall) {
    return (
      <PublicPart path="chat.message.error.access" value={{ readOnly, canRetry: Boolean(onRetry) && canRetryAutoAccessWall(display.autoAccessWall) }}>
        <div className="mx-auto w-full max-w-3xl px-2 md:px-10">
          <AutoAccessNotice wall={display.autoAccessWall} sessionId={sessionId} workspaceId={workspaceId} onRetry={onRetry} />
        </div>
      </PublicPart>
    )
  }
  if (display.openworkModelsLimit) {
    return (
      <PublicPart path="chat.message.error.limit" value={{ readOnly, canRetry: Boolean(onRetry) }}>
        <div className="mx-auto w-full max-w-3xl px-2 py-2 md:px-10">
          <OpenWorkModelsLimitCard limit={display.openworkModelsLimit} sessionId={sessionId} onRetry={onRetry} />
        </div>
      </PublicPart>
    )
  }
  const action = readOnly || (display.gatewayFailure && !canRetry) ? null : sessionErrorAction(display)
  const warning = guidance?.description ?? (display.kind === "provider-incomplete" ? display.description : null)
  const remediationFirst = sessionErrorRemediationFirst(display.kind)
  const remedy = test ? <ProviderRecoveryActions test={test} change={() => openAlternativeModelPicker(sessionId)} /> : action ? (
    <PublicPart path="chat.message.error.remedy" value={{ label: action.label }}>
      {({ label }) => <Button variant="ghost" size="xs" data-testid={action.testId} onClick={action.target === "model"
        ? () => openAlternativeModelPicker(sessionId)
        : () => dispatchAction(action.request)}>{label}</Button>}
    </PublicPart>
  ) : null
  return (
    <PublicPart path="chat.message.error" value={{ state: interrupted ? "paused" : "failed", readOnly, canRetry: Boolean(onRetry) }}>
      <TaskRecovery title={display.title} state={interrupted ? "paused" : "failed"}
        testId={interrupted ? "session-error-interrupted" : undefined}
        description={warning ? <span data-testid="session-error-interruption-warning">{warning}</span>
          : interrupted ? null : display.description}
        technicalDetails={display.technicalDetails}
        onRetry={continuation ? undefined : onRetry}
        retryTestId="session-error-resume"
        beforeRetry={remediationFirst ? <>
          {!readOnly && display.kind === "provider-budget-exceeded" ? (
            <PublicPart path="chat.message.error.usage" value={{ label: "See usage" }}>
              {({ label }) => <Link to="/settings/usage" className={buttonVariants({ variant: "ghost", size: "xs" })}>{label}</Link>}
            </PublicPart>
          ) : null}
          {continuation && onRetry && <ContinueWithModel {...continuation} />}
          {remedy}
          {display.gatewayFailure && action?.target === "connection" ? (
            <PublicPart path="chat.recovery.provider.change" value={{ label: "Change model" }}>
              {({ label }) => <Button variant="ghost" size="xs" onClick={() => openAlternativeModelPicker(sessionId)}>{label}</Button>}
            </PublicPart>
          ) : null}
        </> : null}
        actions={remediationFirst ? null : remedy} />
    </PublicPart>
  )
}

interface RetryMessageProps {
  status: RetryStatus
}

const RetryMessage = React.memo(({ status }: RetryMessageProps) => {
  const { dispatchAction } = useMessageList()
  const [seconds, setSeconds] = React.useState(() => retryDelaySeconds(status))

  React.useEffect(() => {
    let timer: number | null = null
    const update = () => {
      const nextSeconds = retryDelaySeconds(status)
      setSeconds((current) => current === nextSeconds ? current : nextSeconds)
      if (nextSeconds > 0) timer = window.setTimeout(update, 1000)
    }
    update()
    return () => {
      if (timer !== null) window.clearTimeout(timer)
    }
  }, [status])

  const info = seconds > 0
    ? `Retrying in ${seconds}s · attempt ${status.attempt}`
    : `Retrying · attempt ${status.attempt}`
  const action = status.action
  const freeModelLimit = action?.reason === "free_tier_limit"
  const presentation = presentOpencodeSessionError({ name: "APIError", data: { message: status.message } })
  const reconnecting = !freeModelLimit && !action
    && ["network-unavailable", "provider-unreachable", "provider-connection-dropped"].includes(presentation.kind)
  const mode = freeModelLimit ? "freeModel" : reconnecting ? "reconnecting" : action ? "provider" : "retrying"
  const description = freeModelLimit ? (
    <PublicPart path="chat.timeline.retry.guidance" value={{ label: "To keep working now, connect your own model provider." }}>
      {({ label }) => label}
    </PublicPart>
  ) : reconnecting ? (
    <PublicPart path="chat.timeline.retry.progress" value={{ attempt: status.attempt, seconds }}>
      {seconds > 0 ? `Attempt ${status.attempt}, next try in ${seconds}s` : `Attempt ${status.attempt}`}
    </PublicPart>
  ) : action?.message
  const actions = freeModelLimit ? (
    <PublicPart path="chat.timeline.retry.connect" value={{ label: "Connect a model provider" }}>
      {({ label }) => (
        <Button type="button" variant="ghost" size="xs"
          onClick={() => dispatchAction({ target: "settings", action: "open", section: "providers" })}>{label}</Button>
      )}
    </PublicPart>
  ) : action?.link ? (
    <PublicPart path="chat.timeline.retry.link" value={{}}>
      <Button type="button" variant="ghost" size="xs" onClick={openDesktopUrl.bind(null, action.link)}>{action.label}</Button>
    </PublicPart>
  ) : null

  return (
    <PublicPart path="chat.timeline.retry" value={{ mode, attempt: status.attempt, waiting: seconds > 0 }}>
      <TaskRecovery state="retrying" testId="session-retrying"
        title={reconnecting ? "Reconnecting to the model"
          : `${(freeModelLimit ? "The free starter model is busy right now" : action?.title ?? presentation.title).replace(/[.!?…]+$/, "")}. Retrying…`}
        description={description} technicalDetails={[info, presentation.technicalDetails].join("\n")} actions={actions} />
    </PublicPart>
  )
})

RetryMessage.displayName = "RetryMessage"

const isMessageEmptyGroup = (messages: UIMessageWithIndex[]) =>
  messages.every(message => isEmptyMessage(message.message));

const getRenderableMessages = (messages: UIMessageWithIndex[]) =>
  messages.flatMap((item) => {
    const renderableMessage = getRenderableMessage(item.message);

    return renderableMessage ? [{ ...item, message: renderableMessage }] : []
  })

function getRenderableMessage(message: UIMessage) {
  const parts = message.parts.filter((part) => part.type === "text" || part.type === "file");

  return parts.length > 0 ? { ...message, parts } : null;
}

function LiveTurnReserve({ active }: { active: boolean }) {
  const ref = React.useRef<HTMLDivElement>(null)
  React.useLayoutEffect(() => {
    const spacer = ref.current
    const list = spacer?.parentElement
    if (!spacer || !list) return
    spacer.style.height = ""
    if (!active || typeof ResizeObserver === "undefined") return
    let anchor: string | null = null
    let measuredWidth = 0
    let tallest = 0
    let releaseUntil = 0
    const measure = () => {
      const groups = list.querySelectorAll(":scope > [data-thread-group], :scope > [data-thread-placeholder]")
      const last = groups[groups.length - 1]
      if (!last || last.hasAttribute("data-thread-placeholder")) return
      const box = spacer.getBoundingClientRect()
      const span = box.top - last.getBoundingClientRect().top
      const group = last.getAttribute("data-thread-group")
      if (group !== anchor || measuredWidth !== box.width) {
        measuredWidth = box.width
        tallest = span
        anchor = group
      }
      tallest = performance.now() < releaseUntil ? span : Math.max(tallest, span)
      const view = list.closest("[data-thread-scroll]")?.clientHeight || window.innerHeight
      const reserve = Math.min(Math.max(0, tallest - span), view / 2)
      if (Math.abs(reserve - box.height) > 0.5) spacer.style.height = reserve > 0 ? `${reserve}px` : ""
    }
    const release = () => { releaseUntil = performance.now() + 500 }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(list)
    list.addEventListener("pointerdown", release)
    list.addEventListener("keydown", release)
    return () => {
      observer.disconnect()
      list.removeEventListener("pointerdown", release)
      list.removeEventListener("keydown", release)
      spacer.style.height = ""
    }
  }, [active])
  return <div ref={ref} aria-hidden="true" data-live-turn-reserve="" className="-mt-2 shrink-0" style={{ overflowAnchor: "none" }} />
}

function failedStep(part: AnyToolPart) {
  return isFailedStep(part) || (part.type === "dynamic-tool" && (Boolean(codeModeScriptError(part)) || (codeModeToolCalls(part) ?? []).some(isFailedStep)))
}

function needsLiveRow(part: DynamicToolUIPart, passed = false) {
  return (isFailedStep(part) && !passed) || isQuestionToolPart(part) || hasPreservedMcpAppResult(part)
    || isAutomationProposalToolPart(part) || isPersonalAgentProposalToolPart(part)
    || Boolean(skillShareRequest(part) || remoteThreadFromToolPart(part) || credentialPromptCall(part))
}

function RoutineHistory({ steps, notices }: { steps: AnyToolPart[]; notices: UIMessageWithIndex[] }) {
  const layout = React.useContext(ActivityLayoutContext)
  const groups = new Map<string, AnyToolPart[]>()
  const running: [string, AnyToolPart[]][] = []
  for (const part of steps) {
    const family = isBashToolPart(part) ? layout?.commandGroup(part.input) ?? "workspace"
      : isAggregatableToolPart(part) ? "workspace"
      : isTaskToolPart(part) ? "agent calls"
      : isSkillToolPart(part) ? "skills"
      : part.type === "dynamic-tool" && part.toolName.startsWith("browser_") ? "browser actions"
      : "other actions"
    if (isToolPartInFlight(part)) {
      running.push([family, [part]])
      continue
    }
    const group = groups.get(family) ?? []
    group.push(part)
    groups.set(family, group)
  }
  const rows = (entries: [string, AnyToolPart[]][]) => entries.map(([family, parts]) => {
      const key = parts[0]?.toolCallId ?? family
      if (family === "workspace" || family === "file inspections" || family === "code searches") {
        const groupLabel = family === "workspace" ? undefined : `${parts.length} ${family}`
        return <ToolAggregateGroup key={key} messageId={key} parts={parts} groupLabel={groupLabel} className="w-full" />
      }
      const rows = parts.map(part => <ToolMessage key={part.toolCallId} part={part} />)
      if (parts.length < 3) return <React.Fragment key={key}>{rows}</React.Fragment>
      return <HistoryFold key={family} family={family} label={`${parts.length} ${family}`}>{rows}</HistoryFold>
  })
  return <div className="mx-auto flex w-full max-w-3xl flex-col gap-2 px-2 md:px-10">
    <PublicPart path="chat.timeline.steps.history" value={{ count: steps.length, running: running.length, notices: notices.length }}>
      {[...rows([...groups]), notices.length > 0 && <ActivityNotices key="notices" notices={notices} />, ...rows(running)]}
    </PublicPart>
  </div>
}

function HistoryFold({ family, label, children }: { family: string; label: string; children: React.ReactNode[] }) {
  return <Collapsible data-activity-family={family}>
    <PublicPart path="chat.timeline.steps.group" value={{ count: children.length }}>
      <CollapsibleTrigger className="group flex min-h-5 cursor-pointer items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
        {label}
        <TrailingChevron open={false} className="group-aria-expanded:rotate-90" />
      </CollapsibleTrigger>
    </PublicPart>
    <CollapsibleContent className="h-(--collapsible-panel-height) overflow-hidden transition-[height,opacity] duration-200 ease-out data-starting-style:h-0 data-ending-style:h-0 data-starting-style:opacity-0 data-ending-style:opacity-0 motion-reduce:transition-none">
      <div className="mt-2 flex flex-col gap-2 ps-4">{children}</div>
    </CollapsibleContent>
  </Collapsible>
}

function isActivityNotice(message: UIMessage) {
  return Boolean(backgroundShellNoticeFromMessage(message) || subagentNoticeFromMessage(message))
}

function noticeUpdates(count: number) {
  return `${count} background ${count === 1 ? "update" : "updates"}`
}

function ActivityNotices({ notices }: { notices: UIMessageWithIndex[] }) {
  const describe = React.useContext(ActivityLayoutContext)?.describeCommand
  const tasks: React.ReactNode[] = []
  const agents: React.ReactNode[] = []
  for (const { message } of notices) {
    const task = backgroundShellNoticeFromMessage(message)
    const agent = task ? null : subagentNoticeFromMessage(message)
    if (task) tasks.push(<BackgroundTaskNoticeLine key={message.id} notice={task} describe={describe} />)
    if (agent) agents.push(<SubagentNoticeLine key={message.id} notice={agent} />)
  }
  const families: [string, string, React.ReactNode[]][] = [
    ["background tasks", `${tasks.length} background ${tasks.length === 1 ? "task" : "tasks"} ended`, tasks],
    ["agents", `${agents.length} ${agents.length === 1 ? "agent" : "agents"} reported back`, agents],
  ]
  return <div data-activity-notices="" className="contents">
    <PublicPart path="chat.timeline.updates" value={{ tasks: tasks.length, agents: agents.length }}>
      {families.map(([family, label, rows]) => rows.length < 3
        ? <React.Fragment key={family}>{rows}</React.Fragment>
        : <HistoryFold key={family} family={family} label={label}>{rows}</HistoryFold>)}
    </PublicPart>
  </div>
}

function liveStepLabel(part: AnyToolPart, connectors: Parameters<typeof resolveConnectorToolIdentity>[1]): string {
  const running = isToolPartInFlight(part)
  if (isSkillToolPart(part)) return running ? "Loading a skill" : "Used a skill"
  if (isTodoWriteToolPart(part)) return running ? "Updating the plan" : "Updated the plan"
  if (isLspToolPart(part)) return running ? "Checking code" : "Checked code"
  if (part.type !== "dynamic-tool") return "Activity"
  const calls = codeModeToolCalls(part)
  if (calls) {
    const current = running && calls.findLast(isToolPartInFlight)
    if (current) return liveStepLabel(current, connectors)
    const serviceName = (call: DynamicToolUIPart) => resolveConnectorToolIdentity(call, connectors)?.name ?? getCapabilityCallSentence(call).service
    return plainStepLabel(codeModeSummary(running ? [] : calls, { running, failed: false, serviceName }), running)
  }
  const sentence = openWorkNativeSentence(part, { includeQuery: false }) ?? getCapabilityCallSentence(part, { includeQuery: false, connectionName: resolveConnectorToolIdentity(part, connectors)?.name })
  return plainStepLabel(running ? sentence.present : sentence.past, running)
}

function plainStepLabel(label: string, running: boolean): string {
  const artifact = /^(\w+)(?: write)? app(?: data)? · /.exec(label)?.[1]
  if (artifact) return /^Read/.test(artifact) ? `${running ? "Reading" : "Read"} an artifact` : `${running ? "Updating" : "Updated"} an artifact`
  const service = / · (.+)$/.exec(label)?.[1]
  if (service) return `${running ? "Using" : "Used"} ${service}`
  const looked = /^(?:Looking up|Looked up) (?!information|models|people|available)(.+)$/.exec(label)?.[1]
  return looked ? `${running ? "Checking" : "Checked"} ${looked}` : label
}

const NO_IMAGES: ReadImage[] = []
const RECAP_DELAY_MS = 3_000

function useSteadyLabel(label: string, step: string | null): string {
  const [shown, setShown] = React.useState(label)
  const settled = useUnchangedFor(step === null ? "" : `${step}: ${label}`, RECAP_DELAY_MS)
  const next = step === null || settled ? label : shown
  if (next !== shown) setShown(next)
  return next
}

function StepRun({ label: recap, current, thought, progress, count, duration, children, compact = false, live = false, betweenSteps = false, standaloneTask, opened, images = NO_IMAGES }: {
  images?: ReadImage[]
  label: string; current?: string; thought?: string; progress?: string; count?: string | null; duration?: string | null; children: React.ReactNode; compact?: boolean; live?: boolean; betweenSteps?: boolean
  standaloneTask?: boolean; opened?: { key: string; rows: Set<string> }
}) {
  const [open, setOpenState] = React.useState(() => Boolean(opened?.rows.has(opened.key)))
  const setOpen = (next: boolean) => {
    if (next) opened?.rows.add(opened.key)
    else opened?.rows.delete(opened.key)
    setOpenState(next)
  }
  const [viewing, setViewing] = React.useState<number | null>(null)
  const clock = compact && live && !standaloneTask ? React.use(LiveClockContext) : null
  const label = useSteadyLabel(
    compact && live ? current ?? (clock ? thought ?? progress ?? "Working" : recap) : recap,
    clock && betweenSteps && count && !current && !thought ? count : null,
  )
  if (compact && live && !count) return null
  const summary = clock ? `${label}, in progress` : compact ? [label, count, duration].filter(Boolean).join(" · ") : label

  return (
    <Collapsible open={open} onOpenChange={setOpen} className={cn("flex w-full flex-col gap-2", compact && live && "-mt-1")}>
      <div className="mx-auto flex w-full max-w-3xl items-center gap-2 px-2 md:px-10">
        <PublicPart path="chat.timeline.steps" value={{ label: open ? "Hide steps" : "Show steps", expanded: open, live, condensed: compact }}>
          {({ label: command }) => (
            <CollapsibleTrigger
              className={cn("group flex min-h-6 min-w-0 cursor-pointer select-none items-center gap-2 text-xs text-muted-foreground transition-colors hover:text-foreground", compact && "w-fit max-w-full gap-1.5 text-sm focus-visible:outline-offset-2 motion-reduce:transition-none")}
              data-compact-live={clock ? "" : undefined}
              aria-label={`${summary}${!compact && count ? `, ${count}` : ""}. ${command}`}
              data-testid={live ? "live-work-rail" : "completed-work-rail"}
              onClick={() => { if (compact && !open) markFeatureUsed("compactChatActivity") }}
            >
              {compact ? <>
                {clock && <DotMatrixLoader label="Working" aria-hidden="true" className="size-3 text-muted-foreground" />}
                <span data-activity-label="" className={cn("min-w-0 text-start wrap-anywhere leading-5", clock && "truncate ow-text-shimmer")}>{label}</span>
                {clock && <span role="timer" aria-live="off" title={clock.model?.label} className="shrink-0 tabular-nums text-muted-foreground/80">{formatElapsedSeconds(clock.elapsed)}</span>}
              </> : <span className="text-start">{summary}</span>}
              <TrailingChevron open={open} />
            </CollapsibleTrigger>
          )}
        </PublicPart>
        {compact && <span role="status" className="sr-only">{clock ? "Working" : ""}</span>}
        {images.length > 0 && !open ? (
          <PublicPart path="chat.timeline.steps.images" value={{ count: images.length }}>
            <span className="ms-auto flex"><ImageStrip images={images} onOpen={setViewing} /></span>
          </PublicPart>
        ) : null}
        {images.length > 0 ? <MediaViewer items={images.map(image => ({ ...image, kind: "image" }))} index={viewing} onIndexChange={setViewing} /> : null}
      </div>
      <CollapsibleContent className="h-(--collapsible-panel-height) overflow-hidden transition-[height,opacity] duration-200 ease-out data-starting-style:h-0 data-ending-style:h-0 data-starting-style:opacity-0 data-ending-style:opacity-0 motion-reduce:transition-none [&[hidden]:not([hidden='until-found'])]:hidden">
        <div className={compact ? "relative mx-auto max-w-3xl space-y-2 ps-4 text-sm text-muted-foreground before:absolute before:inset-y-0 before:start-2 before:w-px before:bg-foreground/10 md:before:start-10 [&_[data-tool-icon]]:hidden [&_[data-text-rail-mark]]:hidden [&_[data-text-step]>span]:text-inherit [&_[data-text-group-summary]_span]:text-inherit" : "contents"}>
          {compact && open && count && (
            <PublicPart path="chat.timeline.steps.stats" value={{ live, includesDuration: !live && Boolean(duration) }}>
              <div data-activity-stats="" className="mx-auto flex w-full max-w-3xl items-center px-2 text-xs tabular-nums md:px-10">
                {count}{!live && duration ? ` · ${duration}` : null}
              </div>
            </PublicPart>
          )}
          {children}
        </div>
      </CollapsibleContent>
    </Collapsible>
  )
}

interface AssistantMessageGroupProps {
  items: UIMessageWithIndex[]
  notices?: UIMessageWithIndex[]
  isLastGroup: boolean
  isStreaming: boolean
  newestAppCallIds: string
}

function isMcpAppFramePart(part: UIMessage["parts"][number]): part is DynamicToolUIPart {
  return part.type === "dynamic-tool"
    && (part.state === "output-available" || part.state === "output-error")
    && hasPreservedMcpAppResult(part)
    && !isNativeConnectionAppLaunch(part)
}

function collectRemoteThreadStarts(items: UIMessageWithIndex[]) {
  const starts = new Map<string, { start: RemoteThreadStart; part: DynamicToolUIPart }>()
  for (const item of items) {
    if (item.message.role !== "assistant" || isSessionErrorMessage(item.message)) continue
    for (const found of remoteThreadStartsInParts(item.message.parts)) {
      if (!starts.has(found.start.key)) starts.set(found.start.key, found)
    }
  }
  return [...starts.values()]
}

function collectAnsweredQuestions(items: UIMessageWithIndex[], inlineFlow = false) {
  return items.flatMap(({ message }) => message.role !== "assistant" || isSessionErrorMessage(message) ? [] : message.parts.flatMap((part) =>
    isToolUIPart(part) && isQuestionToolPart(part) && !isReservedConnectionQuestionPart(part) && (inlineFlow ? settledQuestionAnswers(part) : questionToolAnswers(part)) ? [part] : []))
}

function collectAutomationProposals(items: UIMessageWithIndex[], withAgentProposals: boolean): DynamicToolUIPart[] {
  const proposals = new Map<string, DynamicToolUIPart>()
  for (const { message } of items) {
    if (message.role !== "assistant" || isSessionErrorMessage(message)) continue
    for (const part of automationProposalsInParts(message.parts)) proposals.set(part.toolCallId, part)
    if (withAgentProposals) for (const part of personalAgentProposalsInParts(message.parts)) proposals.set(part.toolCallId, part)
  }
  return [...proposals.values()]
}

function collectCreatedAutomations(items: UIMessageWithIndex[], createdId: ((part: DynamicToolUIPart) => string | null) | null): DynamicToolUIPart[] {
  const created = new Map<string, DynamicToolUIPart>()
  if (!createdId) return []
  for (const { message } of items) {
    if (message.role !== "assistant" || isSessionErrorMessage(message)) continue
    for (const part of message.parts) {
      if (part.type !== "dynamic-tool") continue
      for (const call of codeModeCallsWithResults(part) ?? [part]) {
        const id = createdId(call)
        if (id && !created.has(id)) created.set(id, call)
      }
    }
  }
  return [...created.values()]
}

function collectMcpAppParts(items: UIMessageWithIndex[]): DynamicToolUIPart[] {
  const parts = new Map<string, DynamicToolUIPart>()
  for (const item of items) {
    if (item.message.role !== "assistant" || isSessionErrorMessage(item.message)) continue
    for (const part of item.message.parts) {
      if (isMcpAppFramePart(part)) parts.set(part.toolCallId, part)
    }
  }
  return [...parts.values()]
}

function newestBuiltAppCallIds(messages: UIMessage[]): string {
  const newest = new Map<string, string>()
  for (const message of messages) {
    if (message.role !== "assistant" || isSessionErrorMessage(message)) continue
    for (const part of message.parts) {
      if (!isMcpAppFramePart(part)) continue
      const appId = builtMcpAppId(part)
      if (appId) newest.set(appId, part.toolCallId)
    }
  }
  return [...newest.values()].sort().join("\n")
}

function MessageGroup({
  items,
  notices = NO_NOTICES,
  isLastGroup,
  isStreaming,
  newestAppCallIds,
}: AssistantMessageGroupProps) {
  const { onForkAtMessage, forkingMessageId, showThinking, readOnly, getConnectionDecision, resolveReplyModelTitle, autoRoutes, resolveAutoRouteName, sessionId, renderAgentProposal, portableReplyCopy, inlineQuestionFlow, automationCards } = useMessageList()
  const [renderedProse] = React.useState(() => new Map<HTMLElement, string>())
  const [openedRows] = React.useState(() => new Set<string>())
  const connectionCardParts = React.useMemo(() => connectionCardPartIds(items, getConnectionDecision), [items, getConnectionDecision])
  const newestAppCalls = React.useMemo(() => new Set(newestAppCallIds.split("\n")), [newestAppCallIds])
  const lastItem = items[items.length - 1]
  const lastRealItem = items.findLast((item) => !isSessionErrorMessage(item.message))
  const branching = Boolean(forkingMessageId && forkingMessageId === lastRealItem?.message.id)
  const parentActive = React.useContext(ParentRunActiveContext)
  const panelLive = React.useContext(AppPanelLiveContext) && isLastGroup
  const creationLive = (parentActive || panelLive) && isLastGroup && !readOnly
  const creationRuns = React.useMemo(() => appCreationRuns(items.map(item => item.message), creationLive), [items, creationLive])
  const creationParts = React.useMemo(() => new Set(creationRuns.flatMap(run => [...(run.executions ?? []).map(part => part.toolCallId), ...(run.discoveries ?? []).map(part => part.toolCallId), ...(run.attempts ?? []).map(part => part.toolCallId), ...(run.preparation ? [run.preparation.toolCallId] : []), ...run.builds.map(part => part.toolCallId)])), [creationRuns])
  const isLiveGroup = (isStreaming || (creationLive && creationRuns.length > 0)) && isLastGroup
  const panelActivity = React.useMemo(
    () => panelLive ? appBuildActivity(items.map(item => item.message), creationParts, showThinking) : null,
    [panelLive, items, creationParts, showThinking],
  )
  const remoteThreadStarts = React.useMemo(() => collectRemoteThreadStarts(items), [items])
  const createdId = automationCards?.createdId ?? null
  const createdAutomations = React.useMemo(() => collectCreatedAutomations(items, createdId), [items, createdId])
  const computerHistory = React.useMemo(() => collectComputerSessionHistory(items.map(item => item.message), { thinking: showThinking }), [items, showThinking])
  const computerWorking = useComputerSessionHistoryStore(state => Boolean(state.working[sessionId]))
  const crewMembers = useComputerCrew(sessionId, isLastGroup && isElectronRuntime() && !readOnly)
  const crew = React.useMemo(() => crewMembers.length ? { members: crewMembers, onOpen: (member: { sessionId: string }) => {
    const history = useComputerSessionHistoryStore.getState()
    history.setAgent(sessionId, member.sessionId)
    history.setWatching(sessionId, true)
  } } : undefined, [crewMembers, sessionId])
  const savedFileActions = React.useMemo(() => isElectronRuntime() && !readOnly ? desktopSavedFileActions(sessionId) : undefined, [readOnly, sessionId])
  const watchingComputer = useComputerSessionHistoryStore(state => Boolean(state.watching[sessionId]))
  const { cards: createdSkillCards } = useCreatedSkills()
  const groupSkillCards = React.useMemo(() => {
    const ids = new Set(items.flatMap((item) => item.message.parts.flatMap((part) => part.type === "dynamic-tool" ? [part.toolCallId] : [])))
    return createdSkillCards.filter((card) => ids.has(card.anchorToolCallId))
  }, [items, createdSkillCards])

  const { composerSubagentToolCallIds, connectorIdentities, renderTaskOutcome } = useMessageList()
  const layout = React.useContext(ActivityLayoutContext)
  const resolveLifecycle = useCurrentToolLifecycleResolver()
  const mcpAppParts = React.useMemo(() => collectMcpAppParts(items), [items])
  const inlineResults = React.useMemo(() => {
    const results = new Map<string, DynamicToolUIPart>()
    for (const part of mcpAppParts) {
      if (part.state !== "output-available" || !inlineMcpAppLaunch(part) || cloudArtifactReference(part) || creationParts.has(part.toolCallId)
        || connectionCardParts.has(part.toolCallId) || builtAppSummary(part) || isFailedStep(part) || credentialPromptCall(part)
        || (builtMcpAppId(part) && !newestAppCalls.has(part.toolCallId))) continue
      results.set(part.toolCallId, part)
    }
    return results
  }, [mcpAppParts, creationParts, connectionCardParts, newestAppCalls])
  if (!lastItem || isMessageEmptyGroup(items)) {
    return null;
  }

  const renderableItems = getRenderableMessages(items)
  const lastTextMessage = items.findLast(item => getLastTextPart(item.message))
  const outcomeMessageId = renderTaskOutcome && !readOnly && !isLiveGroup
    ? items.findLast(({ message }) => message.role === "assistant" && !isSessionErrorMessage(message)
        && message.parts.some(part => part.type === "text" && part.text.trim()))?.message.id
    : undefined
  const replyText = getMessagesText(renderableItems.map((item) => item.message))
  const copyRequest = createReplyCopyRequest(items, replyText, Boolean(portableReplyCopy?.enabled), renderedProse, computerHistory, showThinking)
  const replyMenuActions: MenuAction[] = []
  if (lastTextMessage && !isStreaming) {
    if (replyText) replyMenuActions.push(
      ...(portableReplyCopy
        ? portableReplyCopy.menuActions(copyRequest)
        : [{ type: "item" as const, id: "copy", label: "Copy", icon: <Copy className="size-4" />, onSelect: () => navigator.clipboard.writeText(replyText) }]),
    )
    if (lastRealItem && onForkAtMessage) replyMenuActions.push(
      { type: "item", id: "branch", label: forkingMessageId === lastRealItem.message.id ? "Branching..." : "Branch in new chat", icon: <Split className="size-4 rotate-90" />, disabled: Boolean(forkingMessageId), onSelect: () => onForkAtMessage(lastRealItem.message.id) },
    )
  }
  const replyModelMessage = items.findLast(item => item.message.role === "assistant" && replyModelLabel(item.message, resolveReplyModelTitle, autoRoutes, resolveAutoRouteName))?.message
  const resolvedReplyModel = replyModelMessage ? replyModelLabel(replyModelMessage, resolveReplyModelTitle, autoRoutes, resolveAutoRouteName) : null
  const replyModelProviderId = replyModelMessage ? replyModelProvider(replyModelMessage, autoRoutes, resolvedReplyModel, resolveAutoRouteName) : undefined
  const latestStep = layout ? items.flatMap(({ message }) => message.parts).findLast(part => isToolUIPart(part) || (part.type === "text" && part.text.trim().length > 0)) : undefined
  const segments = layout ? layout.turnSegments(items) : NO_SEGMENTS
  const current = segments.at(-1) ?? items
  const folds = (live: boolean) => (part: AnyToolPart) => {
    if (computerHistory?.toolCallIds.has(part.toolCallId) || creationParts.has(part.toolCallId)) return false
    if (connectionCardParts.has(part.toolCallId) || isQuestionToolPart(part)) return false
    if (isToolPartInFlight(part) && (!live || resolveLifecycle(part.toolCallId, true) !== "running")) return false
    if (part.type !== "dynamic-tool") return false
    const passed = part !== latestStep
    if (isComputerToolName(part.toolName) || needsLiveRow(part, passed)) return false
    const nested = codeModeCallsWithResults(part)
    return !nested || ((passed || !codeModeScriptError(part)) && !nested.some(call => needsLiveRow(call, passed)))
  }
  const describeStep = (part: AnyToolPart) => liveStepLabel(part, connectorIdentities)
  const earlier = layout ? segments.slice(0, -1).map((segment, index) => {
    const from = segment[0]?.index ?? 0
    const until = segments[index + 1]?.[0]?.index ?? Infinity
    return {
      key: segment[0]?.message.id ?? String(index),
      bundle: layout.compactLiveSteps(segment, composerSubagentToolCallIds, folds(false), describeStep, failedStep),
      notices: notices.filter(notice => notice.index > from && notice.index < until),
    }
  }) : NO_EARLIER
  const rowOpened = layout ? { key: current[0]?.message.id ?? "activity", rows: openedRows } : undefined
  const currentFrom = current[0]?.index ?? 0
  const currentNotices = earlier.length ? notices.filter(notice => notice.index > currentFrom) : notices
  const liveBundle = layout
    ? layout.compactLiveSteps(current, composerSubagentToolCallIds, folds(isLiveGroup), describeStep, failedStep) : null
  const transcript = liveBundle?.visible ?? items
  const standaloneTask = Boolean(liveBundle && isLiveGroup && transcript.some(({ message }) => message.parts.some(part =>
    isToolUIPart(part) && isTaskToolPart(part) && isToolPartInFlight(part) && resolveLifecycle(part.toolCallId, true) === "running")))
  let stepCount = 0
  const hasInlineResult = (message: UIMessage) => message.parts.some(part => isToolUIPart(part) && inlineResults.has(part.toolCallId))
  while (stepCount < transcript.length && !getRenderableMessage(transcript[stepCount].message) && !hasInlineResult(transcript[stepCount].message)) {
    stepCount += 1
  }
  let stepItems = transcript.slice(0, stepCount)
  let proseItems = transcript.slice(stepCount)
  const firstProse = proseItems[0]
  const splitAtAnswer = !inlineResults.size && (!isLiveGroup || (panelLive && !liveBundle))
  if (splitAtAnswer && firstProse && firstProse.message.role === "assistant" && !isSessionErrorMessage(firstProse.message)) {
    const split = splitTurnAtAnswer(firstProse.message)
    if (split) {
      stepItems = [...stepItems, { index: firstProse.index, message: split.steps }]
      proseItems = [{ index: firstProse.index, message: split.answer }, ...proseItems.slice(1)]
    }
  }
  const appFrame = (part: DynamicToolUIPart) => (
    <Message
      key={`mcp-app-${part.toolCallId}`}
      className="mx-auto flex w-full max-w-3xl flex-col px-2 empty:hidden md:px-10"
    >
      {builtMcpAppId(part) && !newestAppCalls.has(part.toolCallId)
        ? <p className="mt-2 text-xs text-muted-foreground">This artifact has a newer version below.</p>
        : cloudArtifactReference(part) ? creationParts.has(part.toolCallId) ? null : <BuiltAppChatPreview part={part} />
        : builtAppSummary(part) ? null : <McpAppFrame part={part} />}
    </Message>
  )
  const stepsStartedAt = liveBundle?.count ? getMessageCreated(items[0].message) : stepItems.length > 0 ? getMessageCreated(stepItems[0].message) : null
  const stepsEndedAt = getMessageCompleted(lastItem.message) ?? getMessageCreated(lastItem.message)

  const proseReasoning = proseItems.flatMap((item) =>
    item.message.role === "assistant" && !isSessionErrorMessage(item.message)
      ? getAssistantRenderGroups(item.message.parts, showThinking).flatMap((group, groupIndex) =>
        group.kind === "reasoning"
          ? [{ key: JSON.stringify(["reasoning", item.message.id, groupIndex]), text: group.text, isStreaming: group.isStreaming, durationMs: group.durationMs }]
          : []
      )
      : []
  )
  const stepRowCount =
    stepItems.reduce(
      (total, item) =>
        total +
        (item.message.role === "assistant" && !isSessionErrorMessage(item.message)
          ? getAssistantRenderGroups(withoutComputerHistory(item.message.parts, computerHistory).filter(part => !layout || part.type !== "dynamic-tool" || !creationParts.has(part.toolCallId)), showThinking).reduce(
            (rows, group) => rows + (group.kind === "tool-aggregate" ? group.parts.length + group.thoughts.length : 1),
            0
          )
          : 1),
      0
    ) + proseReasoning.length + (isLiveGroup ? 0 : liveBundle?.count ?? 0)
  const stepRunLabel =
    stepsStartedAt !== null && stepsEndedAt !== null && stepsEndedAt > stepsStartedAt
      ? `Worked for ${formatToolCallDuration(stepsEndedAt - stepsStartedAt)}`
      : stepRowCount === 1
        ? "1 step"
        : `${stepRowCount} steps`
  const collapseSteps =
    !isLiveGroup && (stepItems.length > 0 || Boolean(liveBundle?.count)) && stepRowCount >= COLLAPSED_STEP_RUN_MIN_ROWS
    && !stepsNeedAttention(stepItems, connectionCardParts, turnAnswered(proseItems))
  const pinnedRemoteThreads = collapseSteps ? remoteThreadStarts : []
  const pinnedRemoteIds = pinnedRemoteThreads.length > 0 ? new Set(pinnedRemoteThreads.map(({ part }) => part.toolCallId)) : NO_PINNED_REMOTE_THREADS
  const answeredQuestions = collapseSteps ? collectAnsweredQuestions(stepItems, inlineQuestionFlow) : []
  const answeredQuestionIds = answeredQuestions.length > 0 ? new Set(answeredQuestions.map((part) => part.toolCallId)) : NO_PINNED_QUESTIONS
  const pinnedProposals = collectAutomationProposals(items, Boolean(renderAgentProposal))
  const pinnedProposalIds = pinnedProposals.length > 0 ? new Set(pinnedProposals.map((part) => part.toolCallId)) : NO_PINNED_PROPOSALS
  const replyStartedAt = stepsStartedAt ?? (lastRealItem ? getMessageCreated(lastRealItem.message) : null)
  const stepCountLabel = stepRowCount ? `${stepRowCount} ${stepRowCount === 1 ? "step" : "steps"}` : null
  const replyWorkedLabel = replyStartedAt !== null && stepsEndedAt !== null && stepsEndedAt > replyStartedAt
    ? `Worked for ${formatToolCallDuration(stepsEndedAt - replyStartedAt)}`
    : null
  const replySummaryLabel = replyWorkedLabel
    ? `${replyWorkedLabel}${stepCountLabel ? ` · ${stepCountLabel}` : ""}`
    : stepRowCount ? stepRunLabel : ""
  const foldedReasoning = collapseSteps
    ? proseReasoning.map((reasoning) => (
      <Message
        key={`folded-reasoning-${reasoning.key}`}
        className="mx-auto flex w-full max-w-3xl flex-col items-start gap-2 px-2 md:px-10"
      >
        <PublicPart path="chat.timeline.reasoning" value={{ streaming: reasoning.isStreaming, folded: true }}>
          <ReasoningBlock disclosureKey={reasoning.key} text={reasoning.text} isStreaming={reasoning.isStreaming} durationMs={reasoning.durationMs} />
        </PublicPart>
      </Message>
    ))
    : []

  const renderItem = (item: UIMessageWithIndex, groupIndex: number, hideReasoning?: boolean, finalAssistantReply?: boolean) => {
    const isLastMessage = isLastGroup && item.index === lastItem.index

    return (
      <div key={item.message.id} className="[&:not(:has(:is(span,p,img,svg,button,pre,a,li,iframe,video,canvas,input,textarea,hr,table,dl)))]:hidden">
        <MessageComponent
          message={item.message}
          isLastMessage={isLastMessage}
          isStreaming={isLastMessage && isStreaming}
          isLastStep={groupIndex === items.length - 1}
          finalAssistantReply={finalAssistantReply}
          hideReasoning={hideReasoning}
        />
      </div>
    )
  }

  const renderItems = (slice: UIMessageWithIndex[], offset: number, hideReasoning?: boolean, finalReply = false) => {
    const nodes: React.ReactNode[] = []
    let run: { parts: AnyToolPart[]; key: string } | null = null
    const flush = () => {
      if (!run) return
      if (panelLive && !layout) {
        run = null
        return
      }
      nodes.push(
        <div key={`aggregate-${run.key}`}>
          <Message className="mx-auto flex w-full max-w-3xl flex-col items-start gap-2 px-2 md:px-10">
            <ToolAggregateGroup messageId={run.key} parts={run.parts} className="w-full" />
          </Message>
        </div>
      )
      run = null
    }
    slice.forEach((item, sliceIndex) => {
      if (computerHistory && item.message.role === "assistant" && !isSessionErrorMessage(item.message)
        && getAssistantRenderGroups(withoutComputerHistory(item.message.parts, computerHistory), showThinking).length === 0) return
      const aggregateParts =
        item.message.role === "assistant" && !isSessionErrorMessage(item.message)
          ? getAggregateOnlyParts(item.message, showThinking)
          : null
      if (aggregateParts) {
        if (!run) run = { parts: [], key: item.message.id }
        run.parts.push(...aggregateParts)
        return
      }
      flush()
      nodes.push(renderItem(item, offset + sliceIndex, hideReasoning, finalReply && item.message.id === lastTextMessage?.message.id))
    })
    flush()
    return nodes
  }

  const trailingActivity = Boolean(liveBundle || inlineResults.size || creationRuns.length)
  const replyDuration = !isLiveGroup && resolvedReplyModel && !collapseSteps && replySummaryLabel ? <div data-testid="completed-work-rail" data-completed-work-rail="open" className="mx-auto flex w-full max-w-3xl select-none px-2 md:px-10">
    <div className="flex min-h-6 items-center gap-2 text-xs text-muted-foreground">
      <PublicPart path="chat.reply.duration" value={{ label: replyWorkedLabel ?? replySummaryLabel }}>
        {({ label }) => <span>{label}</span>}
      </PublicPart>
    </div>
  </div> : null
  const completedActivity = collapseSteps ? (
    <StepRun
      key="activity"
      compact={Boolean(layout)} opened={rowOpened}
      label={liveBundle?.label ?? (resolvedReplyModel ? replyWorkedLabel : null) ?? stepRunLabel}
      images={[...(liveBundle?.steps ?? []), ...stepItems.flatMap(item => item.message.parts.filter(isToolUIPart))].flatMap(readImagesOf)}
      duration={liveBundle?.label ? replyWorkedLabel : null}
      count={liveBundle?.label || ((resolvedReplyModel ? replyWorkedLabel : null) ?? stepRunLabel).startsWith("Worked for") ? stepCountLabel : null}
    >
      <div className="flex flex-col gap-2">
        {liveBundle && (liveBundle.steps.length > 0 || currentNotices.length > 0) && <RoutineHistory steps={liveBundle.steps} notices={currentNotices} />}
        {renderItems(stepItems, 0)}
        {foldedReasoning}
      </div>
    </StepRun>
  ) : null

  return (
    <DevProfiler id={`MessageGroup:${lastItem.message.id}`}>
      <InlineResultsContext.Provider value={inlineResults}>
      <AppCreationPartsContext.Provider value={creationParts}>
      <AppPanelFoldContext.Provider value={panelLive && !layout}>
      <PinnedRemoteThreadsContext.Provider value={pinnedRemoteIds}>
      <PinnedQuestionsContext.Provider value={answeredQuestionIds}>
      <PinnedAutomationProposalsContext.Provider value={pinnedProposalIds}>
      <ConnectionCardPartsContext.Provider value={connectionCardParts}>
      <ComputerHistoryContext.Provider value={computerHistory}>
      <RenderedReplyProseContext.Provider value={renderedProse}>
      <ActionContextMenu
        actions={replyMenuActions}
        className="!select-text"
        render={(
          <div
            className="flex flex-col gap-2 group/message-group !select-text"
            data-compact-task={standaloneTask ? "" : undefined}
            style={{ userSelect: "text" }}
            onCopy={portableReplyCopy?.enabled ? (event) => {
              if (portableReplyCopy.copySelection(event.nativeEvent, event.currentTarget, true, [...renderedProse.keys()])) {
                portableReplyCopy.onPortableCopy?.()
              }
            } : undefined}
          />
        )}
      >
      {mcpAppParts.filter(part => !inlineResults.has(part.toolCallId)).map(appFrame)}
      {earlier.map(({ key, bundle, notices: updates }) => {
        const steps = bundle.count ? `${bundle.count} ${bundle.count === 1 ? "step" : "steps"}` : updates.length ? noticeUpdates(updates.length) : null
        return <React.Fragment key={key}>
          {renderItems(bundle.visible, 0, true)}
          {!bundle.count && updates.length > 0 && updates.length < 3
            ? <div className="mx-auto flex w-full max-w-3xl flex-col px-2 md:px-10"><ActivityNotices notices={updates} /></div>
            : steps && <StepRun compact opened={{ key, rows: openedRows }} label={bundle.label ?? steps} count={steps} images={bundle.steps.flatMap(readImagesOf)}>
              <RoutineHistory steps={bundle.steps} notices={updates} />
            </StepRun>}
        </React.Fragment>
      })}
      {!trailingActivity && (completedActivity ?? replyDuration)}
      {!collapseSteps && stepItems.length > 0 && stepRowCount > 0 ? (
        <div data-live-steps="" className="flex flex-col gap-2">
          <PublicPart path="chat.timeline.steps.live" value={{ count: stepRowCount }}>
            {renderItems(stepItems, 0, panelLive)}
          </PublicPart>
        </div>
      ) : null}
      {answeredQuestions.map((part) => (
        <Message key={`answered-question-${part.toolCallId}`} data-answered-question="" className="mx-auto flex w-full max-w-3xl flex-col px-2 md:px-10">
          <QuestionTool part={part} inlineFlow={inlineQuestionFlow} />
        </Message>
      ))}
      {creationRuns.map(run => <Message key={`creation-${run.id}`} className="mx-auto flex w-full max-w-3xl flex-col px-2 md:px-10"><AppBuilderStep run={run} startedAt={getMessageCreated(items[0]!.message)} completedAt={getMessageCompleted(lastItem.message)} activity={run === creationRuns.at(-1) ? panelActivity : null} active={creationLive && (run === creationRuns.at(-1) || Boolean(run.preparation && isToolPartInFlight(run.preparation)) || run.builds.some(isToolPartInFlight))} /></Message>)}
      {pinnedRemoteThreads.map(({ start, part }) => (
        <Message key={`remote-thread-${start.key}`} className="mx-auto flex w-full max-w-3xl flex-col px-2 md:px-10">
          <RemoteThreadRunLine start={start} part={part} />
        </Message>
      ))}
      {renderItems(proseItems, stepItems.length, collapseSteps || panelLive, !isLiveGroup)}
      {trailingActivity && (completedActivity ?? replyDuration)}
      {!collapseSteps && liveBundle && (isLiveGroup || liveBundle.count || currentNotices.length) ? (
        <StepRun
          key="activity"
          compact live={isLiveGroup} standaloneTask={standaloneTask}
          betweenSteps={Boolean(latestStep && isToolUIPart(latestStep))}
          images={liveBundle.steps.flatMap(readImagesOf)}
          opened={rowOpened}
          label={liveBundle.label ?? (currentNotices.length ? noticeUpdates(currentNotices.length) : "Working")}
          current={liveBundle.current} thought={isLiveGroup ? layout?.latestThought(current) : undefined} progress={liveBundle.label}
          count={liveBundle.count ? `${liveBundle.count} ${liveBundle.count === 1 ? "step" : "steps"}` : currentNotices.length ? noticeUpdates(currentNotices.length) : null}
        >
          {(liveBundle.steps.length > 0 || currentNotices.length > 0) && <RoutineHistory steps={liveBundle.steps} notices={currentNotices} />}
        </StepRun>
      ) : null}
      {layout && !isLiveGroup && getMessageStopped(lastItem.message) ? (
        <div data-turn-stopped="" className="mx-auto flex w-full max-w-3xl select-none px-2 md:px-10">
          <PublicPart path="chat.timeline.stopped" value={{ label: "Stopped before it finished" }}>
            {({ label }) => <div className="flex min-h-6 items-center text-xs text-muted-foreground">{label}</div>}
          </PublicPart>
        </div>
      ) : null}
      {pinnedProposals.map((part) => (
        <Message key={`automation-proposal-${part.toolCallId}`} className="mx-auto flex w-full max-w-3xl flex-col px-2 md:px-10">
          <ProposalCard part={part} />
        </Message>
      ))}
      {automationCards ? createdAutomations.map((part) => (
        <Message key={`created-automation-${part.toolCallId}`} className="mx-auto flex w-full max-w-3xl flex-col px-2 md:px-10">
          <automationCards.CreatedCard part={part} />
        </Message>
      )) : null}
      {computerHistory ? <Message className="mx-auto flex w-full max-w-3xl flex-col px-2 md:px-10">
        <ComputerSessionHistory key={computerHistory.id} history={computerHistory} active={isLiveGroup && parentActive} renderAction={part => <ToolMessage part={part} />}
          live={computerWorking && isLastGroup ? { watching: watchingComputer, onWatch: watching => useComputerSessionHistoryStore.getState().setWatching(sessionId, watching) } : undefined}
          fileActions={savedFileActions}
          turnEndedAt={isLiveGroup && parentActive ? null : getMessageCompleted(lastItem.message)}
          turnStartedAt={getMessageCreated(items[0]!.message) ?? null}
          crew={crew} />
      </Message> : crew ? <Message className="mx-auto flex w-full max-w-3xl flex-col px-2 md:px-10">
        <ComputerCrewCard members={crew.members} onOpen={crew.onOpen} />
      </Message> : null}
      {groupSkillCards.length > 0 ? (
        <div data-created-skills="" className="mx-auto mt-1 flex w-full max-w-3xl flex-col gap-2 px-2 md:px-10">
          {groupSkillCards.map((card) => <CreatedSkillCard key={card.kind === "ready" ? card.skillId : card.key} card={card} />)}
        </div>
      ) : null}
      {lastTextMessage && !isStreaming && (
        <div className="mx-auto flex w-full max-w-3xl select-none flex-wrap items-center gap-2 px-2 md:px-8">
          <div className={cn("flex items-center gap-2 transition-opacity duration-150 ease-out motion-reduce:transition-none group-hover/message-group:opacity-100 group-focus-within/message-group:opacity-100 pointer-coarse:opacity-100", branching ? "opacity-100" : "opacity-0")}>
            <MessageActions data-testid="reply-actions" className="flex gap-0">
              <PublicPart path="chat.reply.actions" value={{ readOnly }}>
                {portableReplyCopy ? portableReplyCopy.renderCopyButton(copyRequest) : <CopyMessageButton messages={renderableItems.map((item) => item.message)} />}
                {outcomeMessageId ? renderTaskOutcome?.(outcomeMessageId) : null}
                {lastRealItem && onForkAtMessage ? (
                  <PublicPart path="chat.message.actions.branch" value={{ label: "Branch in new chat", Icon: Split, busy: branching, disabled: Boolean(forkingMessageId) }}>
                    {({ label, Icon, disabled }) => (
                      <>
                        <MessageAction tooltip={branching ? "Branching..." : label}>
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label={branching ? "Branching..." : label}
                            aria-busy={branching || undefined}
                            disabled={disabled}
                            onClick={() => onForkAtMessage(lastRealItem.message.id)}
                          >
                            {branching ? <LoaderCircle className="motion-safe:animate-spin" /> : <Icon className="rotate-90" />}
                          </Button>
                        </MessageAction>
                        {branching ? <span role="status" className="sr-only">Branching...</span> : null}
                      </>
                    )}
                  </PublicPart>
                ) : null}
              </PublicPart>
            </MessageActions>
            <MessageTimestamp message={lastItem.message} />
          </div>
          {!isLiveGroup && resolvedReplyModel ? <ReplyModel label={resolvedReplyModel} providerId={replyModelProviderId} live={false} /> : null}
        </div>
      )}
      </ActionContextMenu>
      </RenderedReplyProseContext.Provider>
      </ComputerHistoryContext.Provider>
      </ConnectionCardPartsContext.Provider>
      </PinnedAutomationProposalsContext.Provider>
      </PinnedQuestionsContext.Provider>
      </PinnedRemoteThreadsContext.Provider>
      </AppPanelFoldContext.Provider>
      </AppCreationPartsContext.Provider>
      </InlineResultsContext.Provider>
    </DevProfiler>
  )
}

function sameMessageGroupProps(left: AssistantMessageGroupProps, right: AssistantMessageGroupProps): boolean {
  return left.isLastGroup === right.isLastGroup
    && left.isStreaming === right.isStreaming
    && left.newestAppCallIds === right.newestAppCallIds
    && left.items.length === right.items.length
    && left.items.every((item, index) => (
      item.index === right.items[index]?.index
      && item.message === right.items[index]?.message
    ))
    && left.notices?.length === right.notices?.length
    && (left.notices ?? NO_NOTICES).every((item, index) => item.message === right.notices?.[index]?.message)
}

const MemoizedMessageGroup = React.memo(MessageGroup, sameMessageGroupProps)

type StandaloneMessageProps = {
  message: UIMessage
  isLastMessage: boolean
  isStreaming: boolean
  isLastStep: boolean
}

const StandaloneMessage = React.memo(function StandaloneMessage(props: StandaloneMessageProps) {
  return <MessageComponent {...props} />
})

export interface RunSyncHealth {
  degraded: boolean
  lastConfirmedAt: number | null
}

interface MessageListProps {
  messages: UIMessage[]
  messageIdReplacements?: ReadonlyMap<string, string>
  runningJobs?: readonly RunningJob[]
  hideBackgroundAgentsBanner?: boolean
  status: ThreadStatus
  activityStatus: SessionActivityStatus
  retryStatus?: RetryStatus | null
  syncHealth?: RunSyncHealth
  viewport?: MessageListViewport
  sessionErrorHandled?: boolean
  trailing?: React.ReactNode
  trailingWaitsForPerson?: boolean
  fallbackRunStartedAt?: number | null
}

export function shouldShowMessageListLoading(status: ThreadStatus, messageCount: number) {
  return status === "streaming" || (status === "submitted" && messageCount > 0)
}

export function shouldShowRunReconnecting(status: ThreadStatus, syncDegraded: boolean) {
  if (!syncDegraded) return false
  return status === "submitted" || status === "streaming" || status === "retrying"
}

export function MessageList({ messages: transcript, messageIdReplacements, status, activityStatus, retryStatus, syncHealth, viewport, sessionErrorHandled = false, trailing, trailingWaitsForPerson = false, fallbackRunStartedAt = null, runningJobs, hideBackgroundAgentsBanner = false }: MessageListProps) {
  const { workspaceId, sessionId, onStopSubagentSession, resolveReplyModelTitle, autoRoutes, resolveAutoRouteName, automationCards, automationPrompt } = useMessageList()
  const messages = React.useMemo(() => transcript.map(foldReadImages), [transcript])
  const workingModel = React.useMemo<WorkingModel | null>(() => {
    const lastUser = messages.findLastIndex((message) => message.role === "user")
    const reply = messages.slice(lastUser + 1).findLast((message) => message.role === "assistant")
    const label = reply ? replyModelLabel(reply, resolveReplyModelTitle, autoRoutes, resolveAutoRouteName) : null
    if (!reply || !label) return null
    const providerId = replyModelProvider(reply, autoRoutes, label, resolveAutoRouteName)
    return providerId ? { label, providerId } : { label }
  }, [messages, resolveReplyModelTitle, autoRoutes, resolveAutoRouteName])
  const [stoppingBackground, setStoppingBackground] = React.useState(false)
  const workspace = useWorkspaceMaybe()
  const tasks = React.useMemo(() => activeDelegatedTasks(messages), [messages])
  const newestAppCallIds = React.useMemo(() => newestBuiltAppCallIds(messages), [messages])
  const delegatedIds = React.useMemo(() => [...new Set(messages.flatMap(message => message.parts)
    .filter(isToolUIPart).filter(isTaskToolPart).map(taskChildSessionId).filter((id): id is string => Boolean(id)))], [messages])
  const runningHelperIds = useRunningSubagentIds(workspaceId, delegatedIds, runningJobs)
  const backgroundCount = runningHelperIds.length
  const foregroundHelperIds = React.useMemo(() => [...new Set(messages.flatMap(message => message.parts)
    .filter(isToolUIPart).filter(isTaskToolPart).filter(part => part.input?.background !== true)
    .map(taskChildSessionId).filter((id): id is string => Boolean(id)))], [messages])
  const runWaits = useSessionActivityStore(useShallow(state => [sessionId, ...foregroundHelperIds]
    .map(id => state.recordsByWorkspaceId[workspaceId]?.[id]?.waits ?? NO_WAITS)))

  const [observedAt] = React.useState(() => Date.now())
  const lastProgressAt = useSessionActivityStore((state) => {
    const records = state.recordsByWorkspaceId[workspaceId]
    const own = records?.[sessionId]
    return lastTaskProgressAt(Math.max(own?.runStartedAt || observedAt, own?.lastProgressAt ?? 0), tasks, records)
  })
  const childBlocked = useSessionActivityStore((state) => tasks.some((part) => {
    const id = taskChildSessionId(part)
    const child = id ? state.recordsByWorkspaceId[workspaceId]?.[id] : undefined
    return (child?.waitingPermissionIds.length ?? 0) > 0 || (child?.waitingQuestionIds.length ?? 0) > 0
      || child?.compacting || child?.retrying
  }))
  const isStreaming = status === "streaming" || status === "retrying"
  const runActive = status === "streaming" || status === "retrying"
  const appRunActive = runActive || activityStatus === "thinking" || activityStatus === "responding" || activityStatus === "compacting" || activityStatus === "waiting"
  const layout = React.useContext(ActivityLayoutContext)
  const compact = Boolean(layout)
  const appPanelLive = React.useMemo(() => (appRunActive || status === "submitted") && appBuildInProgress(messages, { runningOnly: compact }), [appRunActive, status, messages, compact])
  const syncDegraded = syncHealth?.degraded === true
  const activityActive = runActive || tasks.length > 0
  const runStartedAtRef = React.useRef<number | null>(null)
  const [runElapsedSeconds, setRunElapsedSeconds] = React.useState(0)
  const inferredRunStartedAt = React.useMemo(() => runActive ? getRunStartedAt(messages) : null, [messages, runActive])
  const runStartedAt = runActive
    ? (inferredRunStartedAt !== null && fallbackRunStartedAt !== null
        ? Math.max(inferredRunStartedAt, fallbackRunStartedAt)
        : (inferredRunStartedAt ?? fallbackRunStartedAt ?? null))
    : null
  React.useEffect(() => {
    if (!activityActive) {
      runStartedAtRef.current = null
      setRunElapsedSeconds(0)
      return
    }
    if (runStartedAt !== null) runStartedAtRef.current = runStartedAt
    else if (runStartedAtRef.current === null) runStartedAtRef.current = Date.now()
    if (syncDegraded) return
    const waits = runWaits.flat()
    const updateElapsed = () => {
      const startedAt = runStartedAtRef.current
      if (startedAt === null) return
      const now = Date.now()
      setRunElapsedSeconds(Math.max(0, Math.floor((now - startedAt - getWaitedMs(waits, startedAt, now)) / 1000)))
    }
    updateElapsed()
    const interval = window.setInterval(updateElapsed, 1000)
    return () => window.clearInterval(interval)
  }, [activityActive, runStartedAt, syncDegraded, runWaits])
  const latestUserMessageId = React.useMemo(() => messages.findLast((message) => message.role === "user")?.id, [messages])
  const lookups = useLookupRows(messages, runActive)
  const visibleMessages = React.useMemo(() => dedupeRenderedTurnErrors(joinRecoveredReplies(withoutSilentSteps(messages, lookups))), [messages, lookups]);
  const retryable = React.useMemo(() => {
    const error = status === "ready" ? latestSessionErrorMessage(visibleMessages) : undefined
    return error ? { id: error.id, progress: failedTurnProgress(visibleMessages, error) } : undefined
  }, [status, visibleMessages])
  const items = React.useMemo(() => groupMessages(visibleMessages, status, compact ? isActivityNotice : undefined), [visibleMessages, status, compact]);
  const lastVisibleIndex = visibleMessages.length - 1;
  const error = useSessionErrorMessage();
  const hasSessionErrorMessage = React.useMemo(() => messages.some(isSessionErrorMessage), [messages])
  const latestAssistantToolParts = React.useMemo(
    () => collectLatestAssistantToolParts(messages),
    [messages],
  )
  const waiting = activityStatus === "waiting" || activityStatus === "compacting" || childBlocked
  const showReconnecting = !waiting && !retryStatus && shouldShowRunReconnecting(status, syncDegraded)
  const noNewActivity = hasNoNewActivity({
    active: activityActive && activityStatus !== "error", waiting, retrying: status === "retrying" || Boolean(retryStatus),
    disconnected: syncDegraded, lastProgressAt, now: Date.now(),
  })
  const showLoading = !waiting && !showReconnecting
    && shouldShowMessageListLoading(status, messages.length)
  const baseUrl = workspace?.opencodeBaseUrl
  React.useEffect(() => {
    if (!noNewActivity || !baseUrl) return
    void revalidateWorkspaceSessionSync({ workspaceId, baseUrl })
  }, [noNewActivity, workspaceId, sessionId, baseUrl])
  const currentToolCallIds = React.useMemo(
    () => new Set(latestAssistantToolParts.map((part) => part.toolCallId)),
    [latestAssistantToolParts],
  )
  const createdSkills = useCreatedSkillsModel(messages, appRunActive && !syncDegraded)

  return (
    <CreatedSkillsContext.Provider value={createdSkills}>
    <RetryableSessionError.Provider value={retryable}>
    <ParentRunActiveContext.Provider value={appRunActive}>
    <AppPanelLiveContext.Provider value={appPanelLive}>
    <BuiltAppPreviewSync key={sessionId} messages={messages} active={runActive}>
    <CurrentToolLifecycleProvider
      activityStatus={activityStatus}
      currentToolCallIds={currentToolCallIds}
    >
      <LiveClockContext.Provider value={compact && showLoading ? { elapsed: runElapsedSeconds, model: workingModel } : null}>
      <ProgressiveMessageList
        groups={items}
        groupKeyReplacements={messageIdReplacements}
        priorityMessageId={latestUserMessageId}
        viewport={viewport}
        className={cn("@container/message-list", compact && "[&:has([data-compact-live])>[data-working-fallback]]:hidden [&:has([data-compact-live])_[data-app-builder-live-timer]]:hidden [&:has([data-compact-task]_[data-subagent-activity=shimmer])>[data-working-fallback]]:hidden")}
        getGroupKey={(item) => isMessageGroup(item) ? item.messages[0]?.message.id ?? "empty-assistant-group" : item.message.id}
        getMessageIds={(item) => isMessageGroup(item) ? [...item.messages.flatMap(({ message }) => [message.id, `${message.id}:steps`]), ...(item.notices ?? NO_NOTICES).map(({ message }) => message.id)] : [item.message.id]}
        header={messages.length === 0 && <TaskSuggestions className="mx-auto w-full max-w-3xl shrink-0 px-3 pb-3 md:px-5 md:pb-5 grow" />}
        renderGroup={(item) => {
        if (isMessageGroup(item)) {
          const isLastGroup = Math.max(item.messages.at(-1)?.index ?? -1, item.notices?.at(-1)?.index ?? -1) === lastVisibleIndex
          return (
            <MemoizedMessageGroup
              key={item.messages[0]?.message.id ?? "empty-assistant-group"}
              items={item.messages}
              notices={item.notices}
              isLastGroup={isLastGroup}
              isStreaming={isStreaming && isLastGroup}
              newestAppCallIds={newestAppCallIds}
            />
          )
        }

        const isLastMessage = item.index === lastVisibleIndex
        const isLastStep =
          !visibleMessages[item.index + 1] || visibleMessages[item.index + 1].role !== item.message.role

        const standalone = (
          <StandaloneMessage
            key={item.message.id}
            message={item.message}
            isLastMessage={isLastMessage}
            isStreaming={isLastMessage && isStreaming}
            isLastStep={isLastStep}
          />
        )
        return automationCards && automationPrompt?.messageId === item.message.id ? (
          <automationCards.RunPrompt key={item.message.id} workspaceId={workspaceId} sessionId={sessionId} sessionTitle={automationPrompt.sessionTitle} message={item.message}>
            {standalone}
          </automationCards.RunPrompt>
        ) : standalone
        }}
      >
        {!hideBackgroundAgentsBanner && !runActive && backgroundCount > 0 && <div data-background-agents className="mx-auto flex w-full max-w-3xl items-center gap-3 px-2 py-2 text-sm text-muted-foreground md:px-10">
          <PublicPart path="chat.timeline.background.status" value={{ count: backgroundCount, reconnecting: syncDegraded }}>
            <span>{syncDegraded ? "Background activity — reconnecting…" : `${backgroundCount} ${backgroundCount === 1 ? "agent" : "agents"} running`}</span>
          </PublicPart>
          {onStopSubagentSession && !syncDegraded ? (
            <PublicPart path="chat.timeline.background.stop" value={{ label: backgroundCount === 1 ? "Stop" : "Stop all", count: backgroundCount, disabled: stoppingBackground }}>
              {({ label }) => (
                <button
                  type="button"
                  disabled={stoppingBackground}
                  className="cursor-pointer text-xs text-muted-foreground/70 underline-offset-2 transition-colors hover:text-foreground hover:underline disabled:cursor-default disabled:opacity-50"
                  onClick={() => {
                    setStoppingBackground(true)
                    void Promise.allSettled(runningHelperIds.map((id) => Promise.resolve().then(() => onStopSubagentSession(id))))
                      .finally(() => setStoppingBackground(false))
                  }}
                >
                  {stoppingBackground ? "Stopping…" : label}
                </button>
              )}
            </PublicPart>
          ) : null}
        </div>}
        {showLoading && !appPanelLive && <div data-working-fallback=""><LoadingMessage elapsedSeconds={runElapsedSeconds} starting={status === "submitted"} model={workingModel} /></div>}
        {showReconnecting && <ReconnectingMessage lastConfirmedAt={syncHealth?.lastConfirmedAt ?? null} />}
        {retryStatus ? <RetryMessage status={retryStatus} /> : null}
        {error && !hasSessionErrorMessage && !sessionErrorHandled ? <ErrorMessage error={error} /> : null}
        {trailing}
        {trailing && trailingWaitsForPerson ? null : <LiveTurnReserve key={sessionId} active={runActive || status === "submitted"} />}
      </ProgressiveMessageList>
      </LiveClockContext.Provider>
    </CurrentToolLifecycleProvider>
    </BuiltAppPreviewSync>
    </AppPanelLiveContext.Provider>
    </ParentRunActiveContext.Provider>
    </RetryableSessionError.Provider>
    </CreatedSkillsContext.Provider>
  )
}

function sameCreatedSkills(left: CreatedSkillsModel, right: CreatedSkillsModel): boolean {
  return JSON.stringify([left.cards, [...left.shareLabels], [...left.savedNames]])
    === JSON.stringify([right.cards, [...right.shareLabels], [...right.savedNames]])
}

function useCreatedSkillsModel(messages: UIMessage[], live: boolean): CreatedSkillsContextValue {
  const { onOpenLibraryDetail } = useMessageList()
  const [checked, setChecked] = React.useState<ReadonlyMap<string, ConfirmedSkillAccess>>(() => new Map())
  const next = React.useMemo(() => {
    const collected = collectCreatedSkills(messages, { live })
    return checked.size === 0 ? collected : {
      ...collected,
      cards: collected.cards.map((card) => {
        const access = card.kind === "ready" ? checked.get(card.pluginId) : undefined
        if (!access || card.kind !== "ready") return card
        return { ...card, access, pending: card.pending?.state === "unverified" ? null : card.pending }
      }),
    }
  }, [messages, live, checked])
  const [stable, setStable] = React.useState<CreatedSkillsModel>(next)
  const unchanged = stable === next || sameCreatedSkills(stable, next)
  if (!unchanged) setStable(next)
  const model = unchanged ? stable : next
  const onCheckSharing = React.useCallback(async (pluginId: string) => {
    try {
      const access = await readCreatedSkillAccess(pluginId)
      setChecked((current) => new Map(current).set(pluginId, access))
    } catch (cause) {
      console.warn("[created-skill] checking sharing failed", cause)
    }
  }, [])
  return React.useMemo(() => ({ ...model, onOpenSkill: onOpenLibraryDetail, onCheckSharing }), [model, onOpenLibraryDetail, onCheckSharing])
}
