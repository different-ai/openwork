/** @jsxImportSource react */
import { rememberGatewayEffort } from "./gateway-effort";
import { currentPersistentTurn, persistentUnavailable, isPersistentEffort } from "@/app/lib/model-behavior";
import { controlSessionModel } from "../control/list-control-sessions";
import { memoWithLatestHandlers } from "@/react-app/infra/latest-functions";
import { sessionLayout } from "@openwork/ui/modules";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { openMemberApiKeyDialog } from "../../connections/member-api-key-dialog";
import { childOrigin, rememberChildOrigin, prepareChildReturn, consumeChildReturn, registerChildDraftPersistence } from "@/lib/child-navigation";
import { remoteSessionRouteId } from "@/lib/remote-session-route";
import type { RemoteThreadStart } from "@/lib/remote-session-thread";
import { rememberRemoteHelperOrigin } from "@/react-app/domains/session/remote-threads/remote-helper-navigation";
import { useRemoteHelperScope } from "@/react-app/domains/session/remote-threads/use-remote-helper-scope";
import { useRemoteThreadStore } from "@/react-app/domains/session/remote-threads/remote-thread-store";
import { verifyChildTarget } from "@/lib/verify-child-target";
import { isTaskToolPart, taskChildSessionId } from "@/lib/build-in-tools";
import { Collapsible, CollapsibleTrigger, CollapsibleContent } from "@/components/ui/collapsible";
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from "react";
import type { DynamicToolUIPart, UIMessage } from "ai";
import type { ArtifactFileService } from "../artifacts/artifact-file-service";
import { cloudAttachmentNames, searchCloudFiles } from "../chat/cloud-file-mentions";
import { isCloudEngineScope } from "@/react-app/kernel/cloud-engine";
import type { CloudCatalogControls } from "@/react-app/kernel/cloud-catalog-state";
import { hashKey, useQuery, useQueryClient } from "@tanstack/react-query";
import type { SessionStatus } from "@opencode-ai/sdk/v2/client";
import { Check, CircleAlert, LoaderCircle, Minimize2 } from "lucide-react";
import { toast } from "@/components/ui/sonner";
import { SandboxActivityContext } from "@/components/chat/current-tool-lifecycle-context";
import { Badge } from "@/components/ui/badge";
import { sandboxSendDisposition } from "@/react-app/kernel/sandbox-transition";
import { useSandboxSettings, useSandboxStatus } from "@/react-app/infra/use-sandbox";
import { SandboxModePill } from "@/react-app/domains/session/surface/composer/sandbox-mode-pill";
import { sandboxCurrentStepText, sandboxEffectiveMode, sandboxPillView } from "@/react-app/kernel/sandbox-chat";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

import { blockFirstSubmit, captureTaskRetry, featureAnalytics, rememberFailedTurn } from "@/app/lib/analytics";
import { SetupEntry } from "../onboarding/setup-entry";
import { waitingFileRequest, type ContinueFileTask } from "../onboarding/web-file-task";
import { restoreWebDraft } from "../sync/web-draft-parts";
import { firstSubmitErrorDetail, firstSubmitErrorReason } from "../sync/first-submit-error";
import { startSendPreparation, taskTurns, taskTurnScope, trackTaskTurn, withTaskTurnInterruption, type SendPreparation, type TrackedTaskTurn } from "../sync/task-turn-analytics";
import type { TaskTurnOrigin } from "@openwork/product-analytics";
import { createSessionInterruptionClient, hasTerminalSessionReply, interruptSessionTurn, sessionHasPendingSubmission, sessionNeedsStop, sessionWorkHeld, submitAfterInterruption, submitImmediateSessionTurn, subscribeSessionInterruption } from "@/app/lib/opencode-interruption";
import { createClient, createPromptMessageID, isPromptAdmissionUnknown, promptAdmissionFailure, unwrap } from "@/app/lib/opencode";
import { createClientV2, isCloudEngineBaseUrl, isOpencodeV2BaseUrl, isOpencodeV2Client, v2AcknowledgementText } from "@/app/lib/opencode-v2-adapter";
import * as opencodeSessionNative from "@/app/lib/opencode-session-native";
import type { NativeSessionSnapshotTarget } from "@/app/lib/opencode-session-native";
import { isDesktopRuntime } from "@/app/lib/runtime-env";
import { cn } from "@/lib/utils";
import { t } from "@/i18n";
import type { ComposerSettingsSection } from "@/react-app/domains/settings/library";
import { type CloudImportedPlugin } from "@/app/cloud/import-state";
import { createDenClient, markFeatureUsed, readDenSettings } from "@/app/lib/den";
import { denSettingsChangedEvent } from "@/app/lib/den-session-events";
import { dispatchProviderCatalogChanged } from "@/app/lib/provider-events";
import { hasMovedRejectedTurn, rejectedTurnOwner, useRejectedTurns, useSessionDraftState } from "@/react-app/domains/session/sync/draft-store";
import { mergeRejectedTurns, retainRejectedTurn } from "@/react-app/domains/session/sync/rejected-turn";
import { autoRoutesFromSession, useAutoRouteStore } from "@/react-app/domains/session/sync/auto-route-store";
import type {
  OpenworkServerClient,
  OpenworkSessionHistory,
} from "@/app/lib/openwork-server";
import { isLoopbackOpenworkServerUrl } from "@/app/lib/openwork-server";
import type {
  ComposerAttachment,
  ComposerDraft,
  ComposerPart,
  GatewayModelAuthorization,
  McpServerEntry,
  McpStatusMap,
  ModelRef,
  ModelOption,
  PendingPermission,
  PendingQuestion,
  SkillCard,
  TodoItem,
} from "@/app/types";
import {
  publishInspectorSlice,
  recordInspectorEvent,
} from "@/app/lib/app-inspector";
import { useControlAction, type OpenworkControlAction } from "@/react-app/shell/control/control-provider";
import { isConnectDirectMcpServerName } from "@/react-app/domains/connections/cloud-mcp-user-state";
import { attemptSilentMcpReauth } from "@/react-app/domains/connections/mcp-silent-reauth";
import type {
  CloudMcpSubmissionGateState,
  CloudMcpSubmissionResult,
} from "@/react-app/domains/connections/cloud-mcp-submit-readiness";
import { ReactSessionComposer } from "./composer/composer";
import { sessionComposerDiagnosticReasons } from "./composer/composer-diagnostics";
import { NativeApprovalControl } from "./composer/native-command-access";
import { SessionHeaderComputerPicker } from "./composer/session-computer-header";
import { useSessionComputer } from "./composer/use-session-computer";
import { cloudComposerConnectorAvailable } from "../chat/cloud-composer-options";
import { WorkspaceRunModeMenu } from "./composer/workspace-run-mode-menu";
import { useSessionModelSelection } from "./session-model-store";
import { useRestoreSessionModel } from "./use-restore-session-model";
import { getSessionAgentSelection, useSessionAgentSelection } from "./session-mode-memory";
import type { ProviderCatalog } from "./use-model-behavior";
import type { ModelAvailability } from "./model-availability";
import { isComputerTarget } from "./composer/computer-mentions";
import { decodeComposerMentionValue, encodeComposerMentionValue, type ComposerMentionKind } from "./composer/mention-encoding";
import { openDesktopUrl } from "@/app/lib/desktop";
import { parseSlashCommandInvocation } from "./composer/slash-command";
import { resolveChatCommand } from "../sync/unknown-command";
import type { SentMessageDraft } from "./composer/sent-message-tokens";
import { COMPOSER_DRAFT_TOKEN_RE, COMPOSER_PILL_TOKEN_GLOBAL_RE, composerPillText, parseComposerPillToken } from "./composer/composer-pills";
import { addFolder, attachmentTokens, type FolderReview, type FolderSource } from "./composer/folder-attachments";
import { createPastedTextChip, insertDraftToken, resolvePastedTextPlaceholders, type PasteTextOptions } from "./composer/pasted-text";
import { parseUserMarkdownLinks } from "./composer/html-paste-links";
import {
  canAdmitNextQueuedItem,
  claimQueuedSend,
  dispatchQueuedDrain,
  getQueuedDrainState,
  getQueuedSendGeneration,
  nextObservationProbeAt,
  subscribeQueuedDrain,
} from "./queued-drain-machine";
import { DevProfiler } from "@/react-app/shell/dev-profiler";
import { useShellConfig } from "@/react-app/shell/shell-config";
import { useReactRenderWatchdog } from "@/react-app/shell/react-render-watchdog";
import { SessionDebugPanel } from "./debug-panel";
import { useSessionSnapshotFailureEval, useSessionSurfaceEvals } from "./session-surface-evals";
import { runSessionBranchAction, useSessionBranchAction } from "./session-branch-action";
import { deriveComposerHistory, deriveRenderedSessionMessages, resolveRenderedSessionSnapshot } from "./session-render-state";
import { pendingDraftTextParts, pendingMessageParts, useDisplayedMessages } from "./use-displayed-messages";
import {
  ADMISSION_OUTCOME_GRACE_MS,
  createSingleFlight,
  messageHasVisibleAssistantOutput,
  resolveAdmissionOutcome,
} from "./session-admission-outcome";
import { describeOpencodeSessionError, interruptedTaskRecoveryPrompt, latestSessionErrorMessage, presentOpencodeSessionError, sessionErrorPresentationFromUIMessage } from "@/react-app/domains/session/sync/session-error";
import { ModelRecoveryContext, TaskRecovery } from "@/components/chat/task-recovery";
import { SignInHandoffNotice } from "@/react-app/domains/cloud/sign-in-handoff-notice";
import { RemoteAccessAsk } from "@/react-app/domains/devices/remote-access-ask";
import { autoAccessRefreshEvent, autoAccessWallFromError, preflightAutoSubmission, type AutoAccessBlock } from "@/app/lib/inference-access";
import { isAutoModel, isRetiredStarterModel } from "@/react-app/domains/models/model-catalog";
import { modelRefKey, useModelPickerCatalogStore } from "../models/model-collections-store";
import { recoveryChoice, useModelContinuation } from "./model-recovery";
import { useLocal } from "@/react-app/kernel/local-provider";
import { useGatewayUsage } from "../../cloud/use-gateway-usage";
import { SessionErrorCard, type SessionErrorCardError } from "./session-error-card";
import { routeSessionRetry } from "./session-retry-routing";
import { GatewayUsageApprovalNotice, GatewayUsageNotice } from "../../cloud/gateway-usage-panel";
import { gatewayUsageCanSwitchProvider, gatewayUsageForProvider, gatewayUsageNoticeCoverage, gatewayUsageNoticeState, gatewayUsageRefreshKey, isGatewayUsageModel } from "../../cloud/gateway-usage-state";
import { resolveAttachmentFileMetadata } from "@/react-app/domains/session/sync/attachment-file-part";
import { deriveSessionRenderModel } from "@/react-app/domains/session/sync/transition-controller";
import { clearQueuedSendContext, setQueuedSendContext, type QueuedSendContext } from "@/react-app/domains/session/sync/queued-send-context";
import { useSessionScrollController } from "./scroll-controller";
import { getSessionScrollState, useSessionScrollStore } from "./scroll-store";
import { LATEST_HISTORY_WINDOW, sessionHistoryIdentity, SessionHistoryBoundary, SessionHistoryStatus, useOpeningSessionHistory, type OpeningHistoryWindow } from "./session-history";
import { SessionScrollOverlay } from "./scroll-overlay";
import { SessionFindBar } from "./find-bar";
import { useSessionFindStore } from "./find-store";
import { getSessionActivityStatusLabel, useSessionActivityStore, type SessionActivityStatus } from "@/react-app/domains/session/status/session-activity-store";
import { useSessionManagementStore } from "../sidebar/session-management-store";
import { PermissionApprovalPanel } from "@/react-app/domains/session/chat/permission-approval-modal";
import { ComputerRequestPanel } from "@/react-app/domains/session/computer/computer-request-panel";
import { PrivateValueKeysPill } from "@/react-app/domains/session/computer/private-value-keys-pill";
import { compactActivityLayout } from "./compact-activity";
import { clearPrivateInput, useComputerRequest, useComputerStore } from "@/react-app/domains/session/computer/computer-store";
import { QuestionPanel, typedQuestionAnswers } from "@/react-app/domains/session/modals/question-modal";
import { AgentFormCard } from "@/react-app/domains/session/modals/agent-form-card";
import { ComposerSubagentTracker, useComposerRemoteTasks, useComposerSubagentParts } from "@/react-app/domains/session/surface/composer/composer-subagent-tracker";
import { NO_RUNNING_JOBS } from "@/app/lib/background-shell-tasks";
import { composerBackgroundTasks, ComposerBackgroundTasks } from "@/react-app/domains/session/surface/composer/composer-background-tasks";
import { sessionBackgroundShells, settleBackgroundShell, useBackgroundShellStore } from "@/react-app/domains/session/status/background-shell-store";
import { useDesktopFeature } from "@/react-app/domains/session/status/use-desktop-feature";
import { useFollowUpDeliveryStore } from "@/react-app/domains/session/status/follow-up-delivery-store";
import { useFollowUpSuggestion } from "./composer/use-follow-up-suggestion";
import { QueuedMessagesPanel } from "@/react-app/domains/session/modals/queued-messages-panel";
import { createSessionTargetSelector, sameOpenTargets, type OpenTarget } from "@/react-app/domains/session/artifacts/open-target";
import { usePanelTabStore } from "@/react-app/domains/session/panel/panel-tab-store";
import {
  markSessionSnapshotFetchStart,
  recentSessionRejection,
  sessionMetadataKey,
  reconcileFailureDegradedThreshold,
  refreshWorkspaceRunningJobs,
  seedSessionState,
  seedSessionStatus,
  sessionHistoryCredential,
  sessionJobsKey,
  statusKey as reactStatusKey,
  transcriptKey as reactTranscriptKey,
  useWorkspaceSyncStreamStore,
  workspaceSyncStreamKey,
} from "@/react-app/domains/session/sync/session-sync";
import { resolveForkBoundaryId } from "@/react-app/domains/session/sync/transcript-reconcile";
import { settleStoppedSessionQuestions, submitAfterDismissingSessionQuestions } from "@/react-app/domains/session/sync/session-question-dismissal";
import {
  claimComposerSessionDraftScope,
  composerDraftNeedsHydration,
  composerSessionHasContent,
  consumeFailedComposer,
  failedComposerLocation,
  restoreFailedComposer,
  getComposerAttachments,
  getComposerDraft,
  getComposerMentions,
  getComposerPasteParts,
  getComposerQueuedDrafts,
  getNextComposerQueuedDraft,
  getComposerRevertMessageId,
  getComposerSessionDraftScope,
  releaseComposerSessionDraftScope,
  persistableComposerDraftText,
  snapshotComposerSessionState,
  type ComposerSessionState,
  useComposerStateStore,
} from "./composer-state-store";
import { deleteInboxItem, refreshDurableInbox, inboxComposerItems, restoreUndeliveredInput, useDurableInbox, verifyPromptAdmission, type DurablePrompt } from "../sync/durable-inbox";
import { ActivityLayoutContext, MessageList } from "@/components/chat/message-list";
import { MessageListProvider, type DispatchAction } from "@/components/chat/message-list-provider";
import { createPortableReplyCopyAdapter } from "./message-copy-actions";
import { TaskOutcomeFeedback } from "./task-outcome-feedback";
import type { PersonalProviderTest } from "@openwork/types/personal-provider-test";
import { PersonalProviderTestDialog } from "@/react-app/design-system/personal-provider-test";
import { ProviderTestContext } from "@/components/chat/task-recovery";
import { NoCreatedSkillSharing, type CreatedSkillSharingProviderProps } from "@/react-app/kernel/created-skill-sharing";
import { AUTOMATION_SESSION_TITLE_PREFIX, useSessionExtensions } from "@/react-app/kernel/session-extensions";
import { personalAgentProposalsInParts } from "@/components/tools/openwork-automation-proposal";
import type { ComponentType, ReactNode } from "react";
import type {
  ChatToolReconnectAction,
  ChatToolReconnectProgress,
  ChatToolReconnectResult,
} from "@/components/tools/error-attribution";
import { MarkdownTableExpand } from "@/components/markdown/markdown";
import { ChatMedia } from "./chat-media/chat-media";
import {
  isChatMcpReconnectScopeCurrent,
  isCurrentChatConnectionDecision,
  isLatestTurnToolCall,
  CHAT_CONNECTION_CONTINUE_PROMPT,
  nativeChatConnectionDecision,
  composerQuestionForConnectionDecision,
  type ChatConnectionDecisionBinding,
  authenticateChatConnection,
  type ChatMcpReconnectScope,
} from "./mcp-chat-reconnect";
import { OpenTargetProvider, useOfficeVisualReview, type OpenTargetOptions } from "@/lib/target-provider";
import { createFileActionController, fileActionDesktopOs, fileActionRuntimeKey } from "../artifacts/file-actions/run-file-action";
import { RAN_COMMAND_NOTE_SOURCE, commandDraft, ranCommandNote } from "./run-command-prompt";
import { fileOriginForRuntime, verifySessionOpenTargets } from "../artifacts/resolve-open-target";
import { createMarkdownDeliveryTracker, markdownDeliveryTarget, resolveMarkdownDelivery } from "../artifacts/markdown-delivery";
import type { ThreadStatus } from "@/lib/messages";
import {
  EnvironmentVariableProvider,
  type ApplyEnvironmentChangesResult,
} from "@/react-app/domains/settings/pages/environment-variable-provider";
import {
  clearCloudInventoryCache,
  CLOUD_INVENTORY_CHANGED_EVENT,
  loadSessionConnectCapabilities,
  readCachedConnectCapabilities,
  readCloudInventoryScope,
} from "@/react-app/domains/connections/cloud-inventory-cache";
import { connectPluginsForComposer, EMPTY_CONNECT_CAPABILITY_INVENTORY } from "@/react-app/domains/session/surface/connect-capability-inventory";
import {
  composerAutoSendMarkedAt,
  consumeComposerAutoSend,
  consumeComposerAutoSendPayload,
  type ComposerAutoSendPayload,
  getComposerAutoSendPayload,
  hasComposerAutoSend,
} from "./composer-auto-send";
import { useOrgMcpConnections } from "@/react-app/domains/connections/use-org-mcp-connections";
import { buildConnectorToolIdentities } from "@/react-app/kernel/connector-tool-identity";

const NO_WAITING_FOLLOW_UPS: readonly string[] = [];

const EMPTY_TRANSCRIPT: UIMessage[] = [];
const IDLE_STATUS: SessionStatus = { type: "idle" };
const DEFAULT_COMPOSER_CONTROL_TEXT = "Help me outline the next OpenWork task.";
const COMPUTER_CONTINUE_PROMPT = "I'm done with the computer. Go ahead.";
const SESSION_SURFACE_SELECTOR = "[data-session-surface-id]";

function sanitizedInspectorDiagnosticText(value: string) {
  return value
    .replace(/https?:\/\/[^\s"'<>]+/gi, "[url]")
    .replace(/\b(Bearer|Basic)\s+[^\s"'<>]+/gi, "$1 [redacted]")
    .replace(/\b(authorization|ownerToken|clientToken|openworkToken|accessToken|apiKey|token)\b\s*[=:]\s*[^\s,;]+/gi, "$1=[redacted]")
    .replace(/[\r\n\t]+/g, " ")
    .slice(0, 240);
}

const MESSAGE_NOT_SENT = "Message not sent. Your text was kept so you can send it again.";

type ProviderRejection = NonNullable<ReturnType<typeof recentSessionRejection>>;
type DraftSessionRetry = { kind: "draft"; rejection?: ProviderRejection; draft: ComposerSessionState; persistent?: ComposerDraft["persistent"] };
type DirectSessionRetry = DraftSessionRetry | { kind: "resume"; rejection?: ProviderRejection; prompt: string };
type SessionError = SessionErrorCardError & { retry?: DirectSessionRetry };

export type SessionSurfaceProps = CloudCatalogControls & {
  onFindShortcut?: () => void;
  client: OpenworkServerClient | null;
  environmentClient?: OpenworkServerClient | null;
  workspaceId: string;
  workspaceRoot: string;
  workspaceType?: string;
  sandboxBackend?: string | null;
  sessionId: string;
  draftScope: string | null;
  isControlTarget: boolean;
  chatPane?: "primary" | "secondary";
  opencodeBaseUrl: string;
  openworkToken: string;
  developerMode: boolean;
  modelLabel: string;
  onModelClick: (sessionId?: string) => void;
  modelPickerOpen: boolean;
  modelUnavailable?: boolean;
  modelUnavailableMessage?: string | null;
  modelRecoveryScope?: string;
  resolveModelAvailability?: (model: ModelRef | null) => ModelAvailability;
  mediaAnalysisModelFor?: QueuedSendContext["mediaAnalysisModelFor"];
  organizationModelsEmpty?: boolean;
  selectedModel: ModelRef;
  providerCatalog?: ProviderCatalog;
  gatewayProviderIds?: ReadonlySet<string>;
  gatewayCloudProviderIds?: ReadonlyMap<string, string>;
  gatewayUsageProviderScope?: number | null;
  openWorkModelsEntitled?: boolean;
  openWorkModelsSyncing?: boolean;
  onRefreshOrganizationModels?: () => void | Promise<void>;
  modelOptions?: readonly ModelOption[];
  onModelPickerOpenChange: (open: boolean) => void;
  onModelChange: (model: ModelRef, variant?: string | null) => void;
  archived?: boolean;
  readOnlyChildSessions?: boolean;
  preserveQueuedDraftsOnStop?: boolean;
  onRestoreSession?: () => Promise<void>;
  onSendDraft: (draft: ComposerDraft, sessionId: string, onPrepared?: (text?: string) => void, agent?: string | null, origin?: TaskTurnOrigin, onTurnStarted?: (turn: TrackedTaskTurn) => void, delivery?: DurablePrompt, preparation?: SendPreparation) => Promise<CloudMcpSubmissionResult>;
  readPromptBindingRevision?: () => string | null | undefined;
  cloudMcpSubmissionState: CloudMcpSubmissionGateState;
  onOpenConnect: () => void;
  onDraftChange: (draft: ComposerDraft) => void;
  attachmentsEnabled: boolean;
  attachmentsDisabledReason: string | null;
  folderAttachments?: FolderReview;
  modelVariantLabel: string;
  modelVariant: string | null;
  modelBehaviorOptions?: { value: string | null; label: string }[];
  onModelVariantChange: (value: string | null) => void;
  agentLabel: string;
  selectedAgent: string | null;
  listAgents: () => Promise<import("@opencode-ai/sdk/v2/client").Agent[]>;
  onSelectAgent: (agent: string | null) => void;
  listCommands: () => Promise<import("@/app/types").SlashCommandOption[]>;
  recentFiles: string[];
  computerFiles?: ArtifactFileService | null;
  searchFiles: (query: string) => Promise<string[]>;
  todos?: TodoItem[];
  activePermission?: PendingPermission | null;
  activePermissionSourceTitle?: string | null;
  permissionScope?: "once";
  cloudRunModeControl?: ReactNode;
  permissionReplyBusy?: boolean;
  respondPermission?: (requestID: string, reply: "once" | "always" | "reject", remember?: "always") => void;
  activeQuestion?: PendingQuestion | null;
  questionReplyBusy?: boolean;
  respondQuestion?: (requestID: string, answers: string[][] | null) => void | Promise<void>;
  safeStringify?: (value: unknown) => string;
  onChangeModel?: (model: { providerID: string; modelID: string }) => void;
  providerConnectedCount?: number;
  onTestProvider?: PersonalProviderTest;
  onConnectFailedModel?: (authorization: GatewayModelAuthorization) => void;
  onOpenSettingsSection?: ((section: ComposerSettingsSection) => void) | undefined;
  onOpenLibraryDetail?: ((detailId: string) => void) | undefined;
  skillSharingProvider?: ComponentType<CreatedSkillSharingProviderProps>;
  onRevertToMessage?: (messageId: string, sessionId: string) => Promise<boolean>;
  onRestoreRevertedSession?: (sessionId: string) => Promise<boolean>;
  onForkAtMessage?: (messageId: string | null, sessionId: string, isCurrent: () => boolean) => Promise<void>;
  onOpenSubagentSession?: (sessionId: string) => void;
  onOpenRemoteTask?: (threadKey: string) => void;
  onReturnToParent?: () => void;
  parentSessionTitle?: string;
  sessionTitle?: string;

  onOpenTarget?: (target: OpenTarget, options?: OpenTargetOptions, sessionId?: string) => void;
  onMarkdownDelivery?: (target: OpenTarget) => void;
  environmentRuntimeKey?: string | null;
  onApplyEnvironmentChanges?: () => Promise<ApplyEnvironmentChangesResult>;
};

function messageToReadableText(message: UIMessage) {
  const header = message.role === "user" ? "You" : message.role === "assistant" ? "OpenWork" : message.role;
  const body = message.parts
    .flatMap((part) => {
      if (part.type === "text") return [part.text];
      if (part.type === "reasoning") return [part.text];
      if (part.type === "file") {
        const name = part.filename?.trim() || "file";
        const url = part.url.startsWith("data:")
          ? `data:${part.mediaType || "application/octet-stream"};base64,…`
          : part.url;
        return [`[file:${name}] ${url}`];
      }
      if (part.type === "dynamic-tool") {
        if (part.state === "output-error") return [`[tool:${part.toolName}] ${part.errorText}`];
        if (part.state === "output-available") return [`[tool:${part.toolName}] ${JSON.stringify(part.output)}`];
        return [`[tool:${part.toolName}] ${JSON.stringify(part.input)}`];
      }
      return [];
    })
    .join("\n\n");
  return `${header}\n${body}`.trim();
}

function transcriptToText(messages: UIMessage[]) {
  return messages
    .flatMap((message) => {
      const text = messageToReadableText(message);
      return text ? [text] : [];
    })
    .join("\n\n---\n\n");
}

function isSessionSurfaceMounted(sessionId: string) {
  for (const surface of document.querySelectorAll(SESSION_SURFACE_SELECTOR)) {
    if (surface.getAttribute("data-session-surface-id") === sessionId) return true;
  }
  return false;
}

function firstMountedSessionSurfaceId() {
  return document.querySelector(SESSION_SURFACE_SELECTOR)?.getAttribute("data-session-surface-id") ?? null;
}

function resolveFindOwnerSessionId() {
  const focusedRoot = document.activeElement?.closest(SESSION_SURFACE_SELECTOR);
  const focusedSessionId = focusedRoot?.getAttribute("data-session-surface-id") ?? null;
  if (focusedSessionId) return focusedSessionId;

  const lastFocusedSessionId = useSessionFindStore.getState().lastFocusedSessionId;
  if (lastFocusedSessionId && isSessionSurfaceMounted(lastFocusedSessionId)) {
    return lastFocusedSessionId;
  }

  return firstMountedSessionSurfaceId();
}

function statusLabel(status: SessionStatus, busy: boolean) {
  if (busy) return "Running...";
  if (status.type === "busy") return "Running...";
  if (status.type === "retry") return `Retrying: ${status.message}`;
  return "Ready";
}

function controlTextArgument(args: unknown) {
  if (typeof args === "string") return args;
  if (args && typeof args === "object" && "text" in args) {
    const text = (args as { text?: unknown }).text;
    if (typeof text === "string") return text;
  }
  return DEFAULT_COMPOSER_CONTROL_TEXT;
}

const waitForControl = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));

function useSharedQueryState<T>(queryKey: readonly unknown[], fallback: T) {
  const query = useQuery<T, Error, T, readonly unknown[]>({
    queryKey,
    queryFn: async () => fallback,
    enabled: false,
  });
  return query.data ?? fallback;
}

function AdmissionOutcomeUnknownCard(props: { checking: boolean; onCheck: () => void }) {
  return (
    <TaskRecovery state="paused" testId="admission-outcome-unknown" title={t("session.admission_outcome_unknown")}
      description="It may already be running. Checking won’t send it again."
      onRetry={props.onCheck} retryLabel="Check status" retryDisabled={props.checking} retryTestId="admission-outcome-check" />
  );
}

function TodoPanel(props: { todos: TodoItem[] }) {
  const [expanded, setExpanded] = useState(false);
  const todos = props.todos.filter((todo) => todo.content.trim());
  const completedTodos = todos.filter((todo) => todo.status === "completed").length;
  const progressLabel = t("session.todo_progress_label");
  const label = expanded ? progressLabel : `${progressLabel} · ${completedTodos}/${todos.length}`;

  if (todos.length === 0) return null;

  return (
    <div
      className="overflow-hidden border-b border-dls-border bg-transparent"
      data-todo-progress-panel
      data-todo-progress-completed={completedTodos}
      data-todo-progress-total={todos.length}
    >
        <button
          type="button"
          className="flex w-full items-center justify-between px-4 py-3 text-xs text-gray-9 transition-colors hover:bg-gray-2/50"
          onClick={() => setExpanded((current) => !current)}
        >
          <div className="flex items-center gap-2">
            <span className="font-medium text-gray-11">{label}</span>
          </div>
          <Minimize2 size={12} className={`text-gray-8 transition-transform ${expanded ? "" : "rotate-180"}`} />
        </button>
        {expanded ? (
          <div className="max-h-60 space-y-2.5 overflow-auto border-t border-dls-border px-4 pb-3">
            {todos.map((todo, index) => {
              const done = todo.status === "completed";
              const cancelled = todo.status === "cancelled";
              const active = todo.status === "in_progress";
              return (
                <div key={todo.id} className="flex items-start gap-2.5 pt-2.5 first:pt-2.5">
                  <div className="flex items-center gap-1.5 pt-0.5">
                    <div
                      className={`flex size-4.5 items-center justify-center rounded-full border ${
                        done
                          ? "border-green-6 bg-green-2 text-green-11"
                          : active
                            ? "border-amber-6 bg-amber-2 text-amber-11"
                            : cancelled
                              ? "border-gray-6 bg-gray-2 text-gray-8"
                              : "border-gray-6 bg-gray-1 text-gray-8"
                      }`}
                    >
                      {done ? <Check size={10} /> : active ? <span className="size-1.5 rounded-full bg-amber-9" /> : null}
                    </div>
                  </div>
                  <div className={`flex-1 text-sm leading-relaxed ${cancelled ? "text-gray-9 line-through" : "text-gray-12"}`}>
                    <span className="mr-1.5 text-gray-9">{index + 1}.</span>
                    {todo.content}
                  </div>
                </div>
              );
            })}
          </div>
        ) : null}
    </div>
  );
}

const STARTER_MODEL_WAIT_MS = 20_000;

function parseSessionError(thrown: unknown, failedModel?: { providerID: string; modelID: string }): SessionError {
  const raw = thrown instanceof Error ? thrown.message : String(thrown);
  let structured: unknown = thrown;
  try {
    const parsed = JSON.parse(raw);
    structured = parsed;
    if (parsed?.name === "ProviderModelNotFoundError" && parsed?.data) {
      const { providerID, modelID, suggestions } = parsed.data;
      return {
        message: `Model ${providerID}/${modelID} is not available.`,
        kind: "model-not-found",
        suggestions: Array.isArray(suggestions) ? suggestions : [],
      };
    }
  } catch {
  }
  const presentation = presentOpencodeSessionError(structured, undefined, failedModel);
  if (presentation.gatewayFailure) return { message: presentation.title, presentation };
  if (/ProviderModelNotFoundError/i.test(raw) || /model.*not found/i.test(raw)) {
    return { message: raw, kind: "model-not-found" };
  }
  return { message: raw || "Failed to send prompt.", presentation };
}

function RevertedMessagesBanner(props: { hiddenCount: number; restoring: boolean; onRestore: () => void }) {
  return (
    <div
      className="mb-3 flex items-center gap-3 rounded-2xl border border-dls-border bg-dls-hover px-4 py-3 text-sm text-dls-text"
      data-testid="reverted-messages-banner"
      role="status"
    >
      <span className="min-w-0 flex-1 font-medium">
        {t("session.reverted_messages_hidden", { count: props.hiddenCount })}
      </span>
      <button
        type="button"
        className="shrink-0 rounded-full border border-amber-7/50 bg-dls-surface px-3 py-1.5 text-xs font-medium text-dls-text transition-colors hover:bg-dls-hover disabled:opacity-50"
        disabled={props.restoring}
        onClick={props.onRestore}
      >
        {props.restoring ? t("session.restoring") : t("session.restore")}
      </button>
    </div>
  );
}

function restoreStoppedQueue(sessionId: string) {
  const composerState = useComposerStateStore.getState();
  const stoppedQueue = getComposerQueuedDrafts(composerState, sessionId);
  if (stoppedQueue.length > 0) {
    const restoredText = [
      getComposerDraft(composerState, sessionId),
      ...stoppedQueue.map(({ draft: queued }) =>
        /\[pasted text [^\]]+\]/.test(queued.text) ? queued.resolvedText ?? queued.text : queued.text),
    ].filter((text) => text.trim().length > 0).join("\n\n");
    const referenced = new Set([...restoredText.matchAll(/\[attachment ([^\]]+)\]/g)].map((match) => match[1]));
    const restoredAttachments = stoppedQueue.flatMap((item) => item.draft.attachments);
    restoredAttachments.filter((attachment) => !referenced.has(attachment.id)).forEach(revokeAttachmentPreview);
    composerState.setDraft(sessionId, restoredText);
    composerState.setAttachments(sessionId, [
      ...getComposerAttachments(composerState, sessionId),
      ...restoredAttachments.filter((attachment) => referenced.has(attachment.id)),
    ]);
  }
  composerState.clearQueuedDrafts(sessionId);
  dispatchQueuedDrain(sessionId, { type: "queue_cleared" });
}

function discardPendingInboxDraft(owner: string, id: string) {
  const state = useComposerStateStore.getState();
  const pending = state.pendingMessages[owner] ?? [];
  const target = pending.find((item) => item.draft.messageId === id);
  if (!target) return;
  useComposerStateStore.setState({ pendingMessages: { ...state.pendingMessages, [owner]: pending.filter((item) => item !== target) } });
  revokeUnownedAttachmentPreviews(target.draft.attachments);
}

function revokeAttachmentPreview(attachment: { previewUrl?: string | undefined }) {
  if (!attachment.previewUrl) return;
  URL.revokeObjectURL(attachment.previewUrl);
}

function revokeUnownedAttachmentPreviews(attachments: ComposerAttachment[]) {
  const state = useComposerStateStore.getState();
  const retained = [
    ...Object.values(state.sessions),
    ...Object.values(state.failedDrafts).flat(),
    ...Object.values(state.queuedDrafts).flat().map((item) => item.draft),
    ...Object.values(state.pendingMessages).flat().map((item) => item.draft),
  ].flatMap((item) => item.attachments);
  for (const attachment of attachments) {
    if (!retained.some((item) => item.previewUrl === attachment.previewUrl)) revokeAttachmentPreview(attachment);
  }
}

function draftWithEditedText(draft: ComposerDraft, text: string): ComposerDraft {
  return {
    ...draft,
    text,
    resolvedText: text,
    parts: [{ type: "text", text }],
    command: undefined,
  };
}

function withoutRevertTarget(draft: ComposerDraft | null): ComposerDraft | null {
  if (!draft || !draft.revertMessageId) return draft;
  return { ...draft, revertMessageId: undefined };
}

function hiddenMessageCount(snapshot: OpenworkSessionHistory, revertMessageId: string): number {
  const index = snapshot.messages.findIndex((message) => message.info.id === revertMessageId);
  return index < 0 ? snapshot.messages.length : snapshot.messages.length - index;
}

function uncopiedChatReason(error: unknown): string | undefined {
  return error instanceof Error && "code" in error && error.code === "engine_chat_not_copied" ? error.message : undefined;
}

export const SessionSurface = memoWithLatestHandlers(SessionSurfaceContent);

function SessionSurfaceContent(props: SessionSurfaceProps) {
  const extensions = useSessionExtensions();
  return extensions.renderStandingChat?.(props.sessionId) ?? <WorkspaceSessionSurface {...props} />;
}

function WorkspaceSessionSurface(props: SessionSurfaceProps) {
  const SkillSharingProvider = props.skillSharingProvider ?? NoCreatedSkillSharing;
  const extensions = useSessionExtensions();
  const extensionOwnsSession = extensions.ownedSessionIds.has(props.sessionId);
  const approvalsEnabled = !extensionOwnsSession && extensions.renderChatApprovalDock !== undefined;
  const completedAt = useSessionActivityStore((state) => {
    if (!approvalsEnabled) return 0;
    const record = state.recordsByWorkspaceId[props.workspaceId]?.[props.sessionId];
    return record && !record.runActive && record.runStartedAt > 0 ? record.runStatusAt : 0;
  });
  const local = useLocal();
  const { config: shellConfig } = useShellConfig();
  const showThinking = local.prefs.showThinking;
  const findOpen = useSessionFindStore((state) => state.open);
  const findSessionId = useSessionFindStore((state) => state.sessionId);
  const findAppliedQuery = useSessionFindStore((state) => state.appliedQuery);
  const setFindLastFocused = useSessionFindStore((state) => state.setLastFocused);
  const findOwned = findOpen && findSessionId === props.sessionId;
  const findHighlightQuery = findOwned && findAppliedQuery.trim().length >= 2 ? findAppliedQuery : "";
  const sessionActivityStatus = useSessionActivityStore(
    (state) => state.statusesByWorkspaceId[props.workspaceId]?.[props.sessionId] ?? "idle",
  );
  const draft = useComposerStateStore((state) => getComposerDraft(state, props.sessionId));
  const editing = useComposerStateStore((state) => Boolean(getComposerRevertMessageId(state, props.sessionId)));
  const attachments = useComposerStateStore((state) => getComposerAttachments(state, props.sessionId));
  const [attachmentsUploading, setAttachmentsUploading] = useState(false);
  const mentions = useComposerStateStore((state) => getComposerMentions(state, props.sessionId));
  const pasteParts = useComposerStateStore((state) => getComposerPasteParts(state, props.sessionId));
  const setComposerDraft = useComposerStateStore((state) => state.setDraft);
  const replaceComposerDraft = useComposerStateStore((state) => state.replaceDraft);
  const hydrateComposerDraft = useComposerStateStore((state) => state.hydrateDraft);
  const clearComposerRevertTarget = useComposerStateStore((state) => state.clearRevertTarget);
  const setComposerAttachments = useComposerStateStore((state) => state.setAttachments);
  const setComposerMentions = useComposerStateStore((state) => state.setMentions);
  const setComposerPasteParts = useComposerStateStore((state) => state.setPasteParts);
  const clearComposerSession = useComposerStateStore((state) => state.clearSession);
  const {
    scopeKey: persistedDraftKey,
    snapshot: persistedDraftSnapshot,
    save: persistDraft,
    clear: clearPersistedDraft,
  } = useSessionDraftState(props.draftScope, props.workspaceId, props.sessionId);
  const appliedPersistedDraftRef = useRef<{
    scopeKey: string;
    snapshot: typeof persistedDraftSnapshot;
  } | null>(null);
  const [hydratedDraftScopeKey, setHydratedDraftScopeKey] = useState<string | null>(null);

  useLayoutEffect(() => {
    const applied = appliedPersistedDraftRef.current;
    if (applied?.scopeKey === persistedDraftKey && applied.snapshot === persistedDraftSnapshot) return;

    if (!persistedDraftKey) {
      appliedPersistedDraftRef.current = { scopeKey: persistedDraftKey, snapshot: persistedDraftSnapshot };
      return;
    }

    const claimedScopeKey = getComposerSessionDraftScope(props.sessionId);
    if (claimedScopeKey && claimedScopeKey !== persistedDraftKey) {
      releaseComposerSessionDraftScope(props.sessionId, claimedScopeKey);
      clearQueuedSendContext(props.sessionId);
      useComposerStateStore.getState().clearQueuedDrafts(props.sessionId);
      dispatchQueuedDrain(props.sessionId, { type: "queue_cleared" });
    }
    claimComposerSessionDraftScope(props.sessionId, persistedDraftKey);
    appliedPersistedDraftRef.current = {
      scopeKey: persistedDraftKey,
      snapshot: persistedDraftSnapshot,
    };

    const currentState = useComposerStateStore.getState();
    const currentDraft = getComposerDraft(currentState, props.sessionId);
    const storedDraft = persistedDraftSnapshot?.text ?? "";
    const restoredQueue = getComposerQueuedDrafts(currentState, props.sessionId).length === 0
      ? persistedDraftSnapshot?.queued ?? []
      : [];
    const nextDraft = restoredQueue.length > 0
      ? [...restoredQueue, storedDraft].filter((text) => text.length > 0).join("\n\n")
      : storedDraft;
    const needsHydration = restoredQueue.length > 0 || composerDraftNeedsHydration({
      claimedScopeKey,
      nextScopeKey: persistedDraftKey,
      currentText: currentDraft,
      storedText: nextDraft,
      currentHasAttachments: getComposerAttachments(currentState, props.sessionId).length > 0,
    });

    if (restoredQueue.length > 0) {
      persistDraft({ text: nextDraft, mode: persistedDraftSnapshot?.mode ?? "prompt", queued: [] });
      toast.info(t("composer.queue_restored_as_draft", { count: restoredQueue.length }));
    }
    if (needsHydration) {
      for (const attachment of getComposerAttachments(currentState, props.sessionId)) {
        revokeAttachmentPreview(attachment);
      }
      const recovered = restoreWebDraft(persistedDraftKey, storedDraft);
      if (recovered) {
        recovered.draft = [...restoredQueue, recovered.draft].filter(Boolean).join("\n\n");
        useComposerStateStore.setState(state => ({ sessions: { ...state.sessions, [props.sessionId]: recovered } }));
      } else hydrateComposerDraft(props.sessionId, nextDraft);
    } else {
      const liveText = persistableComposerDraftText(currentDraft);
      if (liveText !== storedDraft) persistDraft({ text: liveText, mode: persistedDraftSnapshot?.mode ?? "prompt" });
    }
    setHydratedDraftScopeKey(persistedDraftKey);
  }, [hydrateComposerDraft, persistDraft, persistedDraftKey, persistedDraftSnapshot, props.sessionId]);
  const queryClient = useQueryClient();
  const rejectedDenBaseUrl = readDenSettings().baseUrl;
  const localRejectedRuntime = props.client !== null && isDesktopRuntime() && isLoopbackOpenworkServerUrl(props.client.baseUrl);
  const rejectedOwner = useMemo(() => rejectedTurnOwner({ draftScope: props.draftScope, denBaseUrl: rejectedDenBaseUrl,
    opencodeBaseUrl: props.opencodeBaseUrl, workspaceId: props.workspaceId, sessionId: props.sessionId, localRuntime: localRejectedRuntime,
  }), [props.draftScope, rejectedDenBaseUrl, props.opencodeBaseUrl, props.workspaceId, props.sessionId, localRejectedRuntime]);
  const rejectedTurns = useRejectedTurns(rejectedOwner);
  const localQueuedItems = useComposerStateStore((state) => getComposerQueuedDrafts(state, props.sessionId));
  const sessionAgent = useSessionAgentSelection({
    sessionId: props.sessionId,
    fallbackAgent: props.selectedAgent,
    onFallbackAgentChange: props.onSelectAgent,
  });
  useEffect(() => {
    if (!props.client) {
      clearQueuedSendContext(props.sessionId);
      return;
    }
    if (localQueuedItems.length === 0) return;
    const identity = readDenSettings();
    setQueuedSendContext(props.sessionId, {
      owner: sessionHistoryIdentity({ draftScope: props.draftScope, opencodeBaseUrl: props.opencodeBaseUrl,
        runtimeWorkspaceId: props.workspaceId, sessionId: props.sessionId }).owner,
      rejectedOwner,
      localRuntime: localRejectedRuntime,
      isCurrent: () => readDenSettings().authToken === identity.authToken && readDenSettings().activeOrgId === identity.activeOrgId
        && readDenSettings().baseUrl === identity.baseUrl && getComposerSessionDraftScope(props.sessionId) === persistedDraftKey,
      afterMessageId: () => queryClient.getQueryData<UIMessage[]>(reactTranscriptKey(props.workspaceId, props.sessionId))?.at(-1)?.id ?? null,
      workspaceId: props.workspaceId,
      workspaceRoot: props.workspaceRoot,
      workspaceType: props.workspaceType,
      opencodeBaseUrl: props.opencodeBaseUrl,
      openworkToken: props.openworkToken,
      client: props.client,
      agent: sessionAgent.selectedAgent,
      variant: props.modelVariant,
      model: props.selectedModel,
      mediaAnalysisModelFor: props.mediaAnalysisModelFor,
      environmentRuntimeKey: props.environmentRuntimeKey ?? null,
    });
  }, [
    props.client,
    props.draftScope,
    props.environmentRuntimeKey,
    props.mediaAnalysisModelFor,
    props.modelVariant,
    props.opencodeBaseUrl,
    props.openworkToken,
    sessionAgent.selectedAgent,
    props.selectedModel,
    props.sessionId,
    props.workspaceId,
    props.workspaceRoot,
    props.workspaceType,
    localQueuedItems.length,
    rejectedOwner,
    localRejectedRuntime,
    persistedDraftKey,
    queryClient,
  ]);
  const appendQueuedDraft = useComposerStateStore((state) => state.appendQueuedDraft);
  const removeQueuedDraftFromStore = useComposerStateStore((state) => state.removeQueuedDraft);
  const updateQueuedDraftInStore = useComposerStateStore((state) => state.updateQueuedDraft);
  const reorderQueuedDrafts = useComposerStateStore((state) => state.reorderQueuedDrafts);
  const sessionModel = useSessionModelSelection({
    sessionId: props.sessionId,
    fallbackModel: props.selectedModel,
    fallbackModelLabel: props.modelLabel,
    fallbackVariant: props.modelVariant,
    fallbackVariantLabel: props.modelVariantLabel,
    fallbackBehaviorOptions: props.modelBehaviorOptions,
    providerCatalog: props.providerCatalog,
    onFallbackVariantChange: props.onModelVariantChange,
  });
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const handleModelPickerOpenChange = useCallback((open: boolean) => {
    setModelPickerOpen(open);
    props.onModelPickerOpenChange(open);
  }, [props.onModelPickerOpenChange]);
  const handleModelChange = useCallback((nextModel: ModelRef, variant?: string | null) => {
    sessionModel.setModel(nextModel, variant);
    featureAnalytics.modelChanged(sessionModel.selectedModel, nextModel, true);
    props.onModelChange(nextModel, variant);
    setModelPickerOpen(false);
  }, [props.onModelChange, sessionModel]);
  const handleModelVariantChange = useCallback((value: string | null) => {
    sessionModel.setVariant(value);
  }, [sessionModel]);
  const handleOpenModelPicker = useCallback(() => {
    props.onModelClick(props.sessionId);
  }, [props.onModelClick, props.sessionId]);
  const sessionModelUnavailable = props.resolveModelAvailability
    ? props.resolveModelAvailability(sessionModel.selectedModel).status === "unavailable"
    : Boolean(props.modelUnavailable);
  const { owner: sessionOwner, runtimeOwner, snapshotQueryKey } = useMemo(() => sessionHistoryIdentity({
    draftScope: props.draftScope,
    opencodeBaseUrl: props.opencodeBaseUrl,
    runtimeWorkspaceId: props.workspaceId,
    sessionId: props.sessionId,
  }), [props.draftScope, props.opencodeBaseUrl, props.workspaceId, props.sessionId]);
  const activeSessionOwnerRef = useRef(sessionOwner);
  activeSessionOwnerRef.current = sessionOwner;
  const autoSubmissionRef = useRef({ model: modelRefKey(sessionModel.selectedModel), client: props.client, mounted: true });
  autoSubmissionRef.current.model = modelRefKey(sessionModel.selectedModel);
  autoSubmissionRef.current.client = props.client;
  useEffect(() => {
    autoSubmissionRef.current.mounted = true;
    return () => { autoSubmissionRef.current.mounted = false; };
  }, []);
  const snapshotTargetRef = useRef<NativeSessionSnapshotTarget>({
    owner: sessionOwner,
    endpoint: { opencodeBaseUrl: props.opencodeBaseUrl, token: props.openworkToken },
    sessionId: props.sessionId,
  });
  snapshotTargetRef.current = {
    owner: sessionOwner,
    endpoint: { opencodeBaseUrl: props.opencodeBaseUrl, token: props.openworkToken },
    sessionId: props.sessionId,
  };
  const sandboxConnection = { client: props.client, workspaceId: props.workspaceId };
  const { settings: sandboxSettings } = useSandboxSettings(sandboxConnection);
  const sandboxPending = props.client !== null && sandboxSettings.data?.pending === true;
  const sandboxMode = sandboxEffectiveMode(props.client ? sandboxSettings.data : undefined);
  const observeSandbox = sandboxPending || sandboxMode !== "off";
  const { status: sandboxStatus } = useSandboxStatus(sandboxConnection, observeSandbox);
  const sandboxPill = sandboxPillView(sandboxSettings.data, sandboxStatus.data);
  const sandboxActivity = observeSandbox && sandboxStatus.data?.state === "preparing" ? sandboxCurrentStepText(sandboxStatus.data) : null;
  const [sandboxSendNotice, setSandboxSendNotice] = useState<{ owner: string; message: string } | null>(null);
  const [ownedError, setOwnedError] = useState<{ owner: string; error: SessionError } | null>(null);
  const error = ownedError?.owner === sessionOwner ? ownedError.error : null;
  const setError = useCallback((nextError: SessionError | null) => {
    if (activeSessionOwnerRef.current !== sessionOwner) return;
    setOwnedError(nextError ? { owner: sessionOwner, error: nextError } : null);
  }, [sessionOwner]);
  const [restoringRevertedMessages, setRestoringRevertedMessages] = useState(false);
  const [awaitingAssistantBaseline, setAwaitingAssistantBaseline] = useState<number | null>(null);
  const [admissionOutcomeUnresolved, setAdmissionOutcomeUnresolved] = useState(false);
  const [rendered, setRendered] = useState<{ owner: string; sessionId: string; snapshot: OpenworkSessionHistory } | null>(null);
  const [toolSkills, setToolSkills] = useState<SkillCard[]>([]);
  const [toolMcpServers, setToolMcpServers] = useState<McpServerEntry[]>([]);
  const [toolMcpStatus, setToolMcpStatus] = useState<string | null>(null);
  const [toolMcpStatuses, setToolMcpStatuses] = useState<McpStatusMap>({});
  const [toolImportedPlugins, setToolImportedPlugins] = useState<CloudImportedPlugin[]>([]);
  const orgMcpConnections = useOrgMcpConnections();
  const refreshOrgMcpConnections = orgMcpConnections.refresh;
  const connectorIdentities = useMemo(
    () => buildConnectorToolIdentities({
      mcpServers: toolMcpServers,
      orgConnections: orgMcpConnections.connections,
    }),
    [orgMcpConnections.connections, toolMcpServers],
  );
  const skillsConnectPushRef = useRef(0);
  const mcpConnectPushRef = useRef(0);
  const pluginConnectPushRef = useRef(0);
  const [steering, setSteering] = useState(false);
  const [verifiedOpenTargets, setVerifiedOpenTargets] = useState<OpenTarget[]>([]);
  const [cloudQueueRetryVersion, setCloudQueueRetryVersion] = useState(0);
  const [pendingSendSessions, setPendingSendSessions] = useState<string[]>([]);
  const pendingSendsRef = useRef(new Map<symbol, string>());
  const sending = pendingSendSessions.includes(sessionOwner);
  const pendingStopsRef = useRef(new Set<string>());
  const [pendingStopSessions, setPendingStopSessions] = useState<string[]>([]);
  const stopping = pendingStopSessions.includes(sessionOwner);

  const cloudQueueBlockedRef = useRef(false);
  const evalSnapshotFailureRef = useRef(false);
  const subscribeDrainState = useCallback(
    (listener: () => void) => subscribeQueuedDrain(props.sessionId, listener),
    [props.sessionId],
  );
  const readDrainState = useCallback(() => getQueuedDrainState(props.sessionId), [props.sessionId]);
  const queuedDrainState = useSyncExternalStore(subscribeDrainState, readDrainState);
  const lastObservationProbeAtRef = useRef<number | null>(null);
  const [observationProbeVersion, setObservationProbeVersion] = useState(0);
  const composerShellRef = useRef<HTMLDivElement>(null);
  const opencodeClient = useMemo(
    () => isOpencodeV2BaseUrl(props.opencodeBaseUrl)
      ? createClientV2(props.opencodeBaseUrl, props.workspaceRoot || undefined, { token: props.openworkToken })
      : createClient(props.opencodeBaseUrl, props.workspaceRoot.trim() || undefined, { token: props.openworkToken, mode: "openwork" }),
    [props.opencodeBaseUrl, props.openworkToken, props.workspaceRoot],
  );
  const inboxClient = isOpencodeV2Client(opencodeClient) && opencodeClient.durableInbox ? opencodeClient : null;
  const inbox = useDurableInbox(inboxClient, props.workspaceId, props.sessionId, sessionOwner);
  const interruptionClient = useMemo(
    () => createSessionInterruptionClient(props.opencodeBaseUrl, opencodeClient, props.workspaceRoot, props.openworkToken),
    [opencodeClient, props.opencodeBaseUrl, props.openworkToken, props.workspaceRoot],
  );

  const transcriptQueryKey = useMemo(
    () => reactTranscriptKey(props.workspaceId, props.sessionId),
    [props.workspaceId, props.sessionId],
  );
  const statusQueryKey = useMemo(
    () => reactStatusKey(props.workspaceId, props.sessionId),
    [props.workspaceId, props.sessionId],
  );
  const useDesktopLoopbackSnapshotRetry = isDesktopRuntime()
    && isLoopbackOpenworkServerUrl(props.opencodeBaseUrl);
  const readSnapshot = useCallback(async (signal: AbortSignal, window?: OpeningHistoryWindow, options?: { desktopTransport: "main" }) => {
      if (evalSnapshotFailureRef.current) {
        throw new Error("eval: forced session snapshot failure");
      }
      const startedAt = Date.now();
      const item = useDesktopLoopbackSnapshotRetry
        ? await opencodeSessionNative.composeNativeSessionHistoryWithRetry(
          sessionOwner,
          () => ({
            ...snapshotTargetRef.current,
            endpoint: { ...snapshotTargetRef.current.endpoint, desktopTransport: options?.desktopTransport },
          }),
          { ...window, signal },
        )
        : await opencodeSessionNative.composeNativeSessionHistory(
          { opencodeBaseUrl: props.opencodeBaseUrl, token: props.openworkToken, desktopTransport: options?.desktopTransport },
          props.sessionId,
          { ...window, signal },
        );
      markSessionSnapshotFetchStart(item, startedAt);
      return item;
  }, [props.opencodeBaseUrl, props.openworkToken, props.sessionId, sessionOwner, useDesktopLoopbackSnapshotRetry]);
  const readOpening = useCallback(async (signal: AbortSignal, window: OpeningHistoryWindow) => {
    if (evalSnapshotFailureRef.current) throw new Error("eval: forced session snapshot failure");
    const startedAt = Date.now();
    const target = { owner: sessionOwner, sessionId: props.sessionId,
      endpoint: { opencodeBaseUrl: props.opencodeBaseUrl, token: props.openworkToken } };
    const item = await opencodeSessionNative.composeNativeSessionHistoryWithRetry(sessionOwner, () => target, { ...window, signal });
    markSessionSnapshotFetchStart(item, startedAt);
    return item;
  }, [props.opencodeBaseUrl, props.openworkToken, props.sessionId, sessionOwner]);
  const readLatest = useCallback(async (signal: AbortSignal, options?: { desktopTransport: "main" }) => {
    const endpoint = { opencodeBaseUrl: props.opencodeBaseUrl, token: props.openworkToken, ...options };
    const [session, messages] = await Promise.all([
      opencodeSessionNative.getNativeSession(endpoint, props.sessionId, { signal }),
      opencodeSessionNative.getNativeSessionMessages(endpoint, props.sessionId, { signal, limit: LATEST_HISTORY_WINDOW }),
    ]);
    return { session, messages };
  }, [props.opencodeBaseUrl, props.openworkToken, props.sessionId]);
  const snapshotOwnerRef = useRef({ queryKey: snapshotQueryKey, owner: sessionOwner, authToken: props.openworkToken });
  const snapshotOwnerMatches = hashKey(snapshotOwnerRef.current.queryKey) !== hashKey(snapshotQueryKey)
    || snapshotOwnerRef.current.owner === sessionOwner && snapshotOwnerRef.current.authToken === props.openworkToken;
  const metadataQueryKey = useMemo(() => sessionMetadataKey({ workspaceId: props.workspaceId,
    baseUrl: props.opencodeBaseUrl, openworkToken: props.openworkToken }, props.sessionId),
  [props.workspaceId, props.opencodeBaseUrl, props.openworkToken, props.sessionId]);
  const openingHistory = useOpeningSessionHistory({ owner: sessionOwner, runtimeOwner, sessionId: props.sessionId, authToken: props.openworkToken,
    ignoreCached: !snapshotOwnerMatches, metadataQueryKey, snapshotQueryKey, transcriptQueryKey, readSnapshot, readOpening, readLatest });
  const snapshotQuery = useQuery<OpenworkSessionHistory>({
    queryKey: snapshotQueryKey,
    queryFn: ({ signal }) => openingHistory.readFullSnapshot(signal),
    enabled: openingHistory.backgroundReady || findOwned,
    staleTime: openingHistory.fullCurrent ? Infinity : 500,
    networkMode: useDesktopLoopbackSnapshotRetry ? "always" : undefined,
    retry: useDesktopLoopbackSnapshotRetry
      ? false
      : (failureCount) => !evalSnapshotFailureRef.current && failureCount < 3,
  });
  const historyViewOwner = JSON.stringify([sessionOwner, openingHistory.options.queryKey[2]]);
  useEffect(() => {
    const previous = snapshotOwnerRef.current;
    snapshotOwnerRef.current = { queryKey: snapshotQueryKey, owner: sessionOwner, authToken: props.openworkToken };
    if (hashKey(previous.queryKey) !== hashKey(snapshotQueryKey)
      || previous.owner === sessionOwner && previous.authToken === props.openworkToken) return;
    void queryClient.resetQueries({ queryKey: snapshotQueryKey, exact: true });
    void queryClient.resetQueries({ queryKey: transcriptQueryKey, exact: true });
  }, [queryClient, sessionOwner, props.openworkToken, snapshotQueryKey, transcriptQueryKey]);

  const fullSnapshot = snapshotOwnerMatches && snapshotQuery.data?.session.id === props.sessionId ? snapshotQuery.data : null;
  const hasFullHistory = snapshotOwnerMatches && openingHistory.complete;
  const currentSnapshot = fullSnapshot ?? (openingHistory.previewing ? null : openingHistory.snapshot);
  const snapshotSession = currentSnapshot?.session;
  useRestoreSessionModel(props.sessionId, snapshotSession);
  const sessionModelPending = !sessionModel.hasSessionOverride && snapshotSession?.id !== props.sessionId;
  useEffect(() => {
    if (snapshotSession?.id === props.sessionId) useAutoRouteStore.getState().publish(props.sessionId, autoRoutesFromSession(snapshotSession));
  }, [snapshotSession, props.sessionId]);
  const archived = Boolean(props.archived || currentSnapshot?.session.time.archived);
  const archiveStateKnown = props.archived !== undefined || currentSnapshot !== null;
  const childReadOnly = Boolean(props.readOnlyChildSessions && currentSnapshot?.session.parentID);
  const [restoringArchived, setRestoringArchived] = useState(false);
  const inspectorOpencodeBaseUrl = useMemo(() => {
    try {
      const url = new URL(props.opencodeBaseUrl);
      return { origin: url.origin, pathname: url.pathname };
    } catch {
      return { origin: null, pathname: null };
    }
  }, [props.opencodeBaseUrl]);
  const transcriptState = useSharedQueryState<UIMessage[]>(transcriptQueryKey, EMPTY_TRANSCRIPT);
  const statusQuery = useQuery<SessionStatus, Error, SessionStatus, readonly unknown[]>({
    queryKey: statusQueryKey,
    queryFn: async () => currentSnapshot?.status ?? IDLE_STATUS,
    enabled: false,
  });
  const statusState = statusQuery.data ?? currentSnapshot?.status ?? IDLE_STATUS;
  const statusIsObservedLevel = statusQuery.data !== undefined;

  useEffect(() => {
    if (!currentSnapshot) return;
    setRendered({ owner: historyViewOwner, sessionId: props.sessionId, snapshot: currentSnapshot });
  }, [historyViewOwner, props.sessionId, currentSnapshot]);

  useEffect(() => {
    evalSnapshotFailureRef.current = false;
    setSteering(false);
    setError(null);
    setRestoringRevertedMessages(false);
    setAwaitingAssistantBaseline(null);
    setAdmissionOutcomeUnresolved(false);
    setVerifiedOpenTargets([]);
  }, [sessionOwner, setError]);

  useEffect(() => () => {
    clearComposerRevertTarget(props.sessionId);
  }, [clearComposerRevertTarget, props.sessionId]);

  useEffect(() => {
    const dispose = publishInspectorSlice("composer", () => ({
      workspaceId: props.workspaceId,
      sessionId: props.sessionId,
      draft,
      draftLength: draft.length,
      attachments: attachments.map((attachment) => ({
        id: attachment.id,
        name: attachment.name,
        mimeType: attachment.mimeType,
        size: attachment.size,
        kind: attachment.kind,
      })),
      mentions,
      pasteParts: pasteParts.map((part) => ({
        id: part.id,
        label: part.label,
        lines: part.lines,
      })),
      sending,
      cloudMcpSubmission: {
        status: props.cloudMcpSubmissionState.status,
        attempt: props.cloudMcpSubmissionState.attempt,
        maxAttempts: props.cloudMcpSubmissionState.maxAttempts,
        code: props.cloudMcpSubmissionState.issue?.code ?? null,
        stage: props.cloudMcpSubmissionState.issue?.stage ?? null,
      },
      snapshotQuery: {
        status: snapshotQuery.status,
        fetchStatus: snapshotQuery.fetchStatus,
        isPaused: snapshotQuery.isPaused,
        failureCount: snapshotQuery.failureCount,
        errorName: snapshotQuery.error ? sanitizedInspectorDiagnosticText(snapshotQuery.error.name) : null,
        errorMessage: snapshotQuery.error ? sanitizedInspectorDiagnosticText(snapshotQuery.error.message) : null,
        dataSessionId: snapshotQuery.data?.session.id ?? null,
        dataMessageCount: snapshotQuery.data?.messages.length ?? null,
        currentSnapshotId: currentSnapshot?.session.id ?? null,
        intendedSessionId: props.sessionId,
        opencodeBaseUrl: inspectorOpencodeBaseUrl,
        tokenPresent: props.openworkToken.length > 0,
      },
      error,
    }));
    return dispose;
  }, [
    attachments,
    draft,
    error,
    mentions,
    pasteParts,
    currentSnapshot,
    inspectorOpencodeBaseUrl,
    props.openworkToken,
    props.sessionId,
    props.workspaceId,
    props.cloudMcpSubmissionState,
    sending,
    snapshotQuery.data,
    snapshotQuery.error,
    snapshotQuery.failureCount,
    snapshotQuery.fetchStatus,
    snapshotQuery.isPaused,
    snapshotQuery.status,
  ]);

  useEffect(() => {
    recordInspectorEvent("session.mounted", {
      workspaceId: props.workspaceId,
      sessionId: props.sessionId,
    });
  }, [props.sessionId, props.workspaceId]);

  const snapshotEngine = isOpencodeV2BaseUrl(props.opencodeBaseUrl) ? "v2" : "v1";
  useEffect(() => {
    if (!currentSnapshot) return;
    openingHistory.seedSnapshot(currentSnapshot, () => seedSessionState(props.workspaceId, currentSnapshot, {
      preview: !hasFullHistory,
      engine: snapshotEngine,
    }));
  }, [currentSnapshot, hasFullHistory, openingHistory.seedSnapshot, props.sessionId, props.workspaceId, snapshotEngine]);

  const snapshot = resolveRenderedSessionSnapshot({
    sessionId: props.sessionId,
    currentSnapshot,
    cachedRendered: rendered?.owner === historyViewOwner ? rendered : null,
  });
  const revertMessageId = snapshot?.session.revert?.messageID ?? null;
  const revertedMessageCount = snapshot && revertMessageId ? hiddenMessageCount(snapshot, revertMessageId) : 0;
  const liveStatus = statusState ?? snapshot?.status ?? IDLE_STATUS;
  const preparingCloudTools = props.cloudMcpSubmissionState.status === "checking" ||
    props.cloudMcpSubmissionState.status === "repairing";
  const needsStop = useSyncExternalStore(
    useCallback((listener) => subscribeSessionInterruption(props.opencodeBaseUrl, props.sessionId, listener), [props.opencodeBaseUrl, props.sessionId]),
    useCallback(() => sessionNeedsStop(props.opencodeBaseUrl, props.sessionId), [props.opencodeBaseUrl, props.sessionId]),
  );
  const chatStreaming = needsStop || sending || liveStatus.type === "busy" || liveStatus.type === "retry";
  const archiveHeld = useSyncExternalStore(
    useCallback((listener) => subscribeSessionInterruption(props.opencodeBaseUrl, props.sessionId, listener), [props.opencodeBaseUrl, props.sessionId]),
    useCallback(() => sessionWorkHeld(props.opencodeBaseUrl, props.sessionId), [props.opencodeBaseUrl, props.sessionId]),
  );
  const syncStreamKey = workspaceSyncStreamKey({ workspaceId: props.workspaceId, baseUrl: props.opencodeBaseUrl });
  const syncReconcileHealth = useWorkspaceSyncStreamStore(
    (state) => state.reconcileHealthByKey[syncStreamKey],
  );
  const runSyncHealth = useMemo(() => ({
    degraded: (syncReconcileHealth?.consecutiveFailures ?? 0) >= reconcileFailureDegradedThreshold,
    lastConfirmedAt: syncReconcileHealth?.lastSuccessAt ?? null,
  }), [syncReconcileHealth]);

  useEffect(() => {
    if (!chatStreaming) setSteering(false);
  }, [chatStreaming]);
  const [evalThreadStatus, setEvalThreadStatus] = useState<ThreadStatus | null>(null);
  const autoSendPayload = getComposerAutoSendPayload(props.sessionId, sessionOwner);
  const autoSendPending = Boolean(autoSendPayload) || hasComposerAutoSend(props.sessionId);
  const waitingForStarter = autoSendPending && !sessionModel.hasSessionOverride && isRetiredStarterModel(sessionModel.selectedModel);
  const autoSending = autoSendPending && (waitingForStarter || !sessionModelUnavailable);
  const sendBlockedByModel = sessionModelUnavailable && !waitingForStarter;
  const [evalMarkdownMessages, setEvalMarkdownMessages] = useState<UIMessage[]>(EMPTY_TRANSCRIPT);
  useEffect(() => {
    setEvalMarkdownMessages(EMPTY_TRANSCRIPT);
    setEvalThreadStatus(null);
  }, [props.sessionId]);

  const baseRenderedMessages = useMemo(
    () => !snapshotOwnerMatches ? EMPTY_TRANSCRIPT : openingHistory.pageMessages
      ?? deriveRenderedSessionMessages({ transcriptState, snapshot, historyComplete: hasFullHistory, latestHistory: openingHistory.latestHistory }),
    [snapshot, snapshotOwnerMatches, transcriptState, hasFullHistory, openingHistory.latestHistory, openingHistory.pageMessages],
  );
  const automationTitle = snapshot?.session.title ?? props.sessionTitle ?? "";
  const includesHistoryStart = !openingHistory.previewing && (hasFullHistory || (openingHistory.pages.ready && !openingHistory.pages.hasOlder));
  const automationPromptId = includesHistoryStart && automationTitle.startsWith(AUTOMATION_SESSION_TITLE_PREFIX)
    ? baseRenderedMessages.find((message) => message.role === "user")?.id : undefined;
  const automationPrompt = useMemo(() => automationPromptId
    ? { messageId: automationPromptId, sessionTitle: automationTitle } : undefined, [automationPromptId, automationTitle]);
  const pendingMessages = useComposerStateStore((state) => state.pendingMessages[sessionOwner]);
  const queuedItems = useMemo(() => {
    if (!inboxClient) return localQueuedItems;
    const items = inboxComposerItems(inbox.data ?? []);
    const pending = pendingMessages?.find((item) => item.heldForDelivery && !item.settled);
    if (pending && !items.some((item) => item.id === pending.draft.messageId)) {
      items.push({ id: pending.draft.messageId, draft: pending.draft });
    }
    if (!items.length) return items;
    const delivered = new Set(baseRenderedMessages.map((message) => message.id));
    return items.filter((item) => !delivered.has(item.id));
  }, [inboxClient, localQueuedItems, inbox.data, pendingMessages, baseRenderedMessages]);
  const waitingFollowUpIds = useFollowUpDeliveryStore((state) =>
    state.booksByWorkspaceId[props.workspaceId]?.[props.sessionId] ?? NO_WAITING_FOLLOW_UPS);
  const [submittedMessage, setSubmittedMessage] = useState<{ owner: string; id: string } | null>(null);
  const failedDraft = useComposerStateStore((state) => state.failedDrafts[sessionOwner]?.[0]);
  const pendingReconciliation = useMemo(() => {
    const matchedIds = new Set<string>();
    const messageIdReplacements = new Map<string, string>();
    const precedingPendingIds = new Set<string>();
    const messages = [...baseRenderedMessages];
    const remaining = (pendingMessages ?? []).flatMap((item) => {
      const { draft: pending, previousMessageIds } = item;
      if (item.autoAccessWall && hasMovedRejectedTurn(rejectedOwner, pending.messageId)) return [];
      const text = pending.resolvedText ?? pending.text;
      const acknowledgementText = item.preparedText ?? (pending.attachments.length ? undefined : text);
      const match = item.autoAccessWall ? undefined : baseRenderedMessages.find((message) => message.role === "user"
        && !matchedIds.has(message.id)
        && (message.id === (item.serverMessageId ?? pending.messageId) || (!inboxClient && !item.serverMessageId && isOpencodeV2BaseUrl(props.opencodeBaseUrl) && !previousMessageIds.includes(message.id)
          && Boolean(acknowledgementText?.trim()) && v2AcknowledgementText(message.parts) === acknowledgementText)));
      const { parts, attachmentsReady } = pendingMessageParts(text, pending.attachments, match?.parts, pendingDraftTextParts(pending.parts));
      if (!match) {
        if (inboxClient && queuedItems.some((queued) => queued.id === pending.messageId)) {
          return [item.heldForDelivery ? item : { ...item, heldForDelivery: true }];
        }
        if (item.heldForDelivery) return inboxClient ? [item] : [];
        const submissionIds = new Set(item.submissionMessageIds);
        const previousIndex = messages.findLastIndex((message) => submissionIds.has(message.id) || precedingPendingIds.has(message.id));
        messages.splice(previousIndex + 1, 0, { id: pending.messageId, role: "user", parts,
          ...(item.autoAccessWall ? { metadata: { autoAccessWall: item.autoAccessWall, unprocessed: true } } : {}),
        });
        precedingPendingIds.add(pending.messageId);
        return [item];
      }
      precedingPendingIds.add(match.id);
      matchedIds.add(match.id);
      if (match.id !== pending.messageId) messageIdReplacements.set(match.id, pending.messageId);
      messages[messages.indexOf(match)] = { ...match, parts };
      const textReady = !text.trim()
        || match.parts.some((part) => part.type === "text" && part.text.trim());
      if (attachmentsReady && textReady && item.settled) {
        if (!waitingFollowUpIds.includes(match.id)) return [];
        return [item.serverMessageId === match.id && item.heldForDelivery ? item : { ...item, serverMessageId: match.id, heldForDelivery: true }];
      }
      return [item.serverMessageId === match.id ? item : { ...item, serverMessageId: match.id }];
    });
    const acknowledgedIds = new Map([...messageIdReplacements].map(([serverId, pendingId]) => [pendingId, serverId]));
    return { messages: mergeRejectedTurns(messages, rejectedTurns, rejectedOwner), messageIdReplacements, remaining: remaining.map((item) => {
      const claimed = [...matchedIds].filter((id) => id !== item.serverMessageId && !item.previousMessageIds.includes(id));
      const submissionMessageIds = item.submissionMessageIds.some((id) => acknowledgedIds.has(id))
        ? item.submissionMessageIds.map((id) => acknowledgedIds.get(id) ?? id)
        : item.submissionMessageIds;
      return claimed.length || submissionMessageIds !== item.submissionMessageIds
        ? { ...item, submissionMessageIds, previousMessageIds: [...item.previousMessageIds, ...claimed] }
        : item;
    }) };
  }, [baseRenderedMessages, pendingMessages, props.opencodeBaseUrl, rejectedTurns, rejectedOwner, waitingFollowUpIds, inboxClient, queuedItems]);
  const inputHistory = useMemo(() => deriveComposerHistory(pendingReconciliation.messages), [pendingReconciliation.messages]);
  const remainingPendingMessages = pendingReconciliation.remaining;
  useEffect(() => {
    if (!pendingMessages || (pendingMessages.length === remainingPendingMessages.length
      && pendingMessages.every((item, index) => item === remainingPendingMessages[index]))) return;
    if (useComposerStateStore.getState().pendingMessages[sessionOwner] !== pendingMessages) return;
    useComposerStateStore.setState((state) => ({
      pendingMessages: { ...state.pendingMessages, [sessionOwner]: remainingPendingMessages },
    }));
    revokeUnownedAttachmentPreviews(pendingMessages
      .filter((item) => !remainingPendingMessages.some((remaining) => remaining.draft === item.draft))
      .flatMap((item) => item.draft.attachments));
  }, [pendingMessages, sessionOwner, remainingPendingMessages]);
  const renderedMessages = useDisplayedMessages({
    messages: pendingReconciliation.messages,
    extraMessages: evalMarkdownMessages,
    sessionId: props.sessionId,
    autoSending,
    autoSendComposer: autoSendPayload?.composer,
    composer: { draft, attachments, pasteParts },
  });
  const gatewaySelected = !isAutoModel(sessionModel.selectedModel) && isGatewayUsageModel(sessionModel.selectedModel.providerID, props.gatewayProviderIds);
  const latestUsageMessage = renderedMessages.at(-1);
  const usageError = useMemo(() => {
    const message = latestSessionErrorMessage(renderedMessages);
    return message ? { message, presentation: sessionErrorPresentationFromUIMessage(message) } : null;
  }, [renderedMessages]);
  const directRetry = error?.retry;
  const retryDraftLocation = useComposerStateStore((state) => directRetry?.kind === "draft"
    ? failedComposerLocation(state, props.sessionId, sessionOwner, directRetry.draft) : null);
  const latestUsageEvidence = usageError?.presentation?.gatewayUsage ?? null;
  const gatewayUsage = useGatewayUsage(gatewaySelected, false, gatewayUsageRefreshKey({
    sessionOwner,
    providerId: sessionModel.selectedModel.providerID,
    modelId: sessionModel.selectedModel.modelID,
    runState: liveStatus.type,
    latestMessageId: latestUsageMessage?.id,
    errorKey: JSON.stringify([error?.message ?? null, error?.presentation?.gatewayUsage ?? null, latestUsageEvidence]),
  }), liveStatus.type === "idle", props.gatewayUsageProviderScope ?? null);
  const gatewayCloudProviderId = props.gatewayCloudProviderIds?.get(sessionModel.selectedModel.providerID) ?? null;
  const gatewayScope = useMemo(
    () => gatewayUsage.data ? gatewayUsageForProvider(gatewayUsage.data, gatewayCloudProviderId) : null,
    [gatewayUsage.data, gatewayCloudProviderId],
  );
  const gatewayCanSwitchProvider = gatewayUsageCanSwitchProvider(gatewayUsage.data, gatewayCloudProviderId, props.gatewayCloudProviderIds?.values());
  const gatewayNotice = gatewayUsageNoticeState({ gatewaySelected: gatewayUsage.active, status: gatewayScope?.status });
  const { owner: retryOwner, hideTranscriptError: hideGatewayError, hideDirectError: hideDirectGatewayError } = routeSessionRetry({
    gatewayCovers: gatewayUsageNoticeCoverage(gatewayNotice, gatewayScope?.status), transcript: usageError,
    direct: directRetry ? { presentation: error?.presentation, available: directRetry.kind === "resume" || retryDraftLocation !== null } : undefined,
  });
  const visibleMessages = useMemo(() => {
    if (!hideGatewayError) return renderedMessages;
    let lastUser = -1;
    renderedMessages.forEach((message, index) => { if (message.role === "user") lastUser = index; });
    return renderedMessages.filter((message, index) => {
      if (message === usageError?.message) return false;
      if (index < lastUser) return true;
      const presentation = sessionErrorPresentationFromUIMessage(message);
      return !presentation || (presentation.kind !== "rate-limited" && presentation.kind !== "gateway-usage-limit" && !presentation.gatewayUsage);
    });
  }, [hideGatewayError, renderedMessages, usageError]);
  const renderedMessagesRef = useRef(renderedMessages);
  useEffect(() => {
    renderedMessagesRef.current = renderedMessages;
  }, [renderedMessages]);
  useSessionSurfaceEvals({
    sessionId: props.sessionId,
    workspaceId: props.workspaceId,
    isControlTarget: props.isControlTarget,
    setEvalMarkdownMessages,
    setEvalThreadStatus,
    setError,
  });
  const chatFiles = useMemo(() => isCloudEngineScope(props.workspaceId)
    ? cloudAttachmentNames(props.sessionId, baseRenderedMessages) : null, [props.workspaceId, props.sessionId, baseRenderedMessages]);
  const searchChatFiles = useCallback(async (query: string) => {
    const list = props.computerFiles?.listWorkspaceFiles;
    const revision = props.computerFiles?.revision;
    return searchCloudFiles(query, chatFiles ?? [], list && revision ? async () => (await queryClient.fetchQuery({
      queryKey: ["workspace-file-tree", props.workspaceId, revision], queryFn: () => list(props.workspaceId),
      retry: false, staleTime: 30_000, gcTime: 30_000,
    })).items : undefined);
  }, [chatFiles, queryClient, props.computerFiles, props.workspaceId]);
  const selectTargets = useMemo(createSessionTargetSelector, [sessionOwner]);
  const { openTargets, sessionFileEvidence } = useMemo(() => selectTargets(renderedMessages), [selectTargets, renderedMessages]);
  const openTargetsFingerprint = useMemo(
    () => openTargets.map((target) => `${target.kind}:${target.value}:${target.confidence}`).join("|"),
    [openTargets],
  );
  const handleOpenTarget = useCallback((target: OpenTarget, options?: OpenTargetOptions) => {
    props.onOpenTarget?.(target, { ...options, sessionTargets: sessionFileEvidence }, props.sessionId);
  }, [props.onOpenTarget, props.sessionId, sessionFileEvidence]);
  const compactActivity = useDesktopFeature("compactChatActivity");
  const inlineQuestionFlowEnabled = useDesktopFeature("inlineQuestionFlow");
  const inlineQuestionFlow = useMemo(() => inlineQuestionFlowEnabled ? { onUsed: () => markFeatureUsed("inlineQuestionFlow") } : undefined, [inlineQuestionFlowEnabled]);
  const officeVisualReview = useOfficeVisualReview();
  const deliveryTracker = useMemo(createMarkdownDeliveryTracker, [sessionOwner, props.client?.baseUrl, props.openworkToken]);
  const observeDelivery = props.client !== null && officeVisualReview && props.isControlTarget && !archived && !archiveHeld && !stopping
    && snapshotOwnerMatches && !revertMessageId && !extensionOwnsSession;
  const deliveryReady = observeDelivery && Boolean(snapshot);
  const deliveryRunning = observeDelivery && chatStreaming;
  const deliveryTranscript = observeDelivery ? baseRenderedMessages : EMPTY_TRANSCRIPT;
  const deliveryBlocked = !observeDelivery || !props.onMarkdownDelivery || Boolean(draft.trim() || attachments.length || pasteParts.length
    || queuedItems.length || failedDraft || editing || attachmentsUploading || autoSending
    || error || usageError || props.activePermission || props.activeQuestion || findOwned);
  const showMarkdownDelivery = useEffectEvent((tracker: typeof deliveryTracker, messageId: string, target: OpenTarget) => {
    const latest = baseRenderedMessages.at(-1);
    if (!autoSubmissionRef.current.mounted || tracker !== deliveryTracker || !observeDelivery || deliveryBlocked
      || chatStreaming || latest?.id !== messageId || markdownDeliveryTarget(latest)?.value !== target.value) return;
    const composer = useComposerStateStore.getState();
    if (getComposerDraft(composer, props.sessionId).trim() || getComposerAttachments(composer, props.sessionId).length
      || getComposerPasteParts(composer, props.sessionId).length || getComposerQueuedDrafts(composer, props.sessionId).length
      || getComposerRevertMessageId(composer, props.sessionId)) return;
    props.onMarkdownDelivery?.(target);
  });
  const fileActionController = useMemo(() => createFileActionController({
    officeVisualReview,
    runtimeKey: fileActionRuntimeKey(props.client, props.workspaceRoot),
    desktop: isDesktopRuntime(),
    os: fileActionDesktopOs(),
    client: props.client,
    workspaceId: props.workspaceId,
    workspaceRoot: props.workspaceRoot,
    sandboxBackend: props.sandboxBackend,
    sessionId: props.sessionId,
    sessionTargets: sessionFileEvidence,
    onPreview: (target, sourceSessionId) => props.onOpenTarget?.(target, { intent: "preview" }, sourceSessionId ?? props.sessionId),
  }), [officeVisualReview, props.client, props.workspaceId, props.workspaceRoot, props.sandboxBackend, props.sessionId, props.onOpenTarget, sessionFileEvidence]);
  const pendingSessionLoad = (!hasFullHistory && Boolean(revertMessageId))
    || (!snapshot && renderedMessages.length === 0);
  const assistantOutputAfterAwaitStart = useMemo(() => {
    if (awaitingAssistantBaseline === null) return false;
    return renderedMessages
      .slice(awaitingAssistantBaseline)
      .some(messageHasVisibleAssistantOutput);
  }, [awaitingAssistantBaseline, renderedMessages]);
  const showAssistantWaitState = awaitingAssistantBaseline !== null && !assistantOutputAfterAwaitStart;
  const showAssistantRespondingState = awaitingAssistantBaseline !== null && assistantOutputAfterAwaitStart && chatStreaming;
  const effectiveActivityStatus: SessionActivityStatus = sessionActivityStatus !== "idle"
    ? sessionActivityStatus
    : showAssistantWaitState
      ? "thinking"
      : showAssistantRespondingState
        ? "responding"
        : "idle";
  useReactRenderWatchdog("SessionSurface", {
    sessionId: props.sessionId,
    workspaceId: props.workspaceId,
    messageCount: renderedMessages.length,
    liveStatus: liveStatus.type,
    sending,
    pendingSessionLoad,
    showAssistantWaitState,
    showAssistantRespondingState,
    hasSnapshot: Boolean(snapshot),
  });

  useEffect(() => {
    let cancelled = false;
    const updateVerifiedOpenTargets = (targets: OpenTarget[]) => {
      setVerifiedOpenTargets((current) => sameOpenTargets(current, targets) ? current : targets);
    };
    async function verifyTargets() {
      if (!props.client || !openTargets.length) {
        updateVerifiedOpenTargets([]);
        return;
      }
      const nextTargets = await verifySessionOpenTargets(props.client, props.workspaceId, openTargets, props.sessionId);
      if (!cancelled) updateVerifiedOpenTargets(nextTargets);
    }
    void verifyTargets();
    return () => { cancelled = true; };
  }, [chatStreaming, openTargetsFingerprint, props.client, props.sessionId, props.workspaceId]);

  useEffect(() => {
    usePanelTabStore.getState().syncTranscriptArtifacts(props.sessionId, verifiedOpenTargets);
    const target = deliveryTracker.observe({ observing: observeDelivery, ready: deliveryReady,
      running: deliveryRunning, blocked: deliveryBlocked, messages: deliveryTranscript });
    const last = deliveryTranscript.at(-1);
    if (!props.client || !target || !last) return;
    void resolveMarkdownDelivery(props.client, props.workspaceId, target).then((file) => {
      if (file) showMarkdownDelivery(deliveryTracker, last.id, file);
    });
  }, [deliveryBlocked, deliveryReady, deliveryRunning, deliveryTracker, deliveryTranscript, observeDelivery,
    props.client, props.sessionId, props.workspaceId, verifiedOpenTargets]);

  const admissionOutcome = useMemo(() => resolveAdmissionOutcome({
    messages: renderedMessages,
    statusType: liveStatus.type,
    sending,
    hasActiveQuestion: Boolean(props.activeQuestion),
    hasActivePermission: Boolean(props.activePermission),
    hasSessionError: error !== null,
  }), [error, liveStatus.type, props.activePermission, props.activeQuestion, renderedMessages, sending]);
  const status = useMemo((): ThreadStatus => {
    if (evalThreadStatus) return evalThreadStatus;
    if (liveStatus.type === "busy") {
      return "streaming";
    }

    if (liveStatus.type === "retry") {
      return "retrying";
    }

    if (sending || autoSending || queuedDrainState.phase.kind === "sending" || (
      queuedDrainState.phase.kind === "awaiting_observation"
      && admissionOutcome === "unresolved"
      && !admissionOutcomeUnresolved
    )) {
      return "submitted";
    }

    return "ready";
  }, [admissionOutcome, admissionOutcomeUnresolved, autoSending, evalThreadStatus, liveStatus, queuedDrainState.phase.kind, sending]);
  const composerBusy = chatStreaming || status === "submitted";
  const activeVariant = composerBusy && snapshotSession ? controlSessionModel(snapshotSession)?.variant : null;
  const persistentActive = isPersistentEffort(activeVariant);
  const runModeBusy = composerBusy || preparingCloudTools || Boolean(props.activePermission || props.activeQuestion);
  const computerTarget = useSessionComputer({
    client: props.client,
    workspaceId: props.workspaceId,
    sessionId: props.sessionId ?? null,
    busy: runModeBusy,
  });
  const subagentTrackerParentActive = status === "streaming" || status === "retrying" || status === "submitted";
  const jobsQueryKey = [...sessionJobsKey(props.workspaceId, props.sessionId), runtimeOwner, sessionHistoryCredential(props.openworkToken)];
  const jobsQuery = useQuery({
    queryKey: jobsQueryKey,
    enabled: !archived && isOpencodeV2Client(opencodeClient),
    queryFn: async ({ signal }) => isOpencodeV2Client(opencodeClient)
      ? unwrap(await opencodeClient.listRunningJobs(props.sessionId, { signal })) : NO_RUNNING_JOBS,
    retry: false,
    staleTime: Infinity,
    refetchOnMount: "always",
    refetchInterval: query => query.state.data?.length ? 10_000 : false,
  });
  const runningJobs = jobsQuery.data ?? NO_RUNNING_JOBS;
  const subagentTrackerParts = useComposerSubagentParts(visibleMessages, props.workspaceId, {
    enabled: snapshotEngine === "v2",
    keepEarlier: !archived,
    jobs: runningJobs,
  });
  const subagentTrackerToolCallIds = useMemo<ReadonlySet<string>>(
    () => new Set(subagentTrackerParts.map((part) => part.toolCallId)),
    [subagentTrackerParts],
  );
  const remoteTrackerOwner = useMemo(() => ({ workspaceId: props.workspaceId, sessionId: props.sessionId }), [props.workspaceId, props.sessionId]);
  const remoteTrackerTasks = useComposerRemoteTasks(
    visibleMessages,
    remoteTrackerOwner,
    subagentTrackerParentActive,
  );
  const showLocalSubagentTracker = !archived && subagentTrackerToolCallIds.size > 0;
  const subagentTrackerShown = showLocalSubagentTracker || remoteTrackerTasks.length > 0;
  const shellBook = useBackgroundShellStore((state) => state.booksByWorkspaceId[props.workspaceId]);
  const runningShells = shellBook?.running;
  const backgroundShells = useMemo(() => sessionBackgroundShells(runningShells, props.sessionId), [runningShells, props.sessionId]);
  const dismissThreadQuestionBeforeSendRef = useRef(false);
  const answerThreadQuestionRef = useRef<((text: string) => Promise<void>) | null>(null);
  const followUpSuggestion = useFollowUpSuggestion({
    enabled: !archived && !snapshot?.session.parentID,
    client: opencodeClient,
    sessionId: props.sessionId,
    messages: renderedMessages,
    settled: !composerBusy && !error && !props.activePermission && !props.activeQuestion && queuedItems.length === 0,
    model: sessionModel.selectedModel,
  });
  const backgroundTasks = useMemo(() => composerBackgroundTasks(backgroundShells, runningJobs, shellBook?.settled), [backgroundShells, runningJobs, shellBook?.settled]);
  const backgroundTasksShown = backgroundTasks.length > 0 && !archived;
  const composerPasteLinks = useDesktopFeature("composerPasteLinks");
  const portableReplyCopyEnabled = useDesktopFeature("assistantProseClipboard");
  const portableReplyCopy = useMemo(
    () => createPortableReplyCopyAdapter({
      enabled: portableReplyCopyEnabled,
      onPortableCopy: () => markFeatureUsed("assistantProseClipboard"),
    }),
    [portableReplyCopyEnabled],
  );
  const taskOutcomeFeedbackEnabled = useDesktopFeature("taskOutcomeFeedback");
  const renderTaskOutcome = useCallback((assistantId: string) => (
    <TaskOutcomeFeedback
      key={assistantId}
      scope={taskTurnScope(props.opencodeBaseUrl, props.sessionId)}
      assistantId={assistantId}
    />
  ), [props.opencodeBaseUrl, props.sessionId]);

  useEffect(() => {
    if (!hasFullHistory || admissionOutcome !== "unresolved") {
      setAdmissionOutcomeUnresolved(false);
      return;
    }
    const id = window.setTimeout(() => {
      setAwaitingAssistantBaseline(null);
      setAdmissionOutcomeUnresolved(true);
    }, ADMISSION_OUTCOME_GRACE_MS);
    return () => window.clearTimeout(id);
  }, [admissionOutcome, hasFullHistory]);

  const model = deriveSessionRenderModel({
    intendedSessionId: props.sessionId,
    renderedSessionId: renderedMessages.length > 0 || snapshot ? props.sessionId : null,
    hasSnapshot: Boolean(snapshot) || renderedMessages.length > 0,
    isFetching: snapshotQuery.isFetching || openingHistory.openingLoading,
    isError: snapshotQuery.isError || Boolean(openingHistory.openingError),
  });
  useSessionSnapshotFailureEval(props.sessionId, props.isControlTarget, evalSnapshotFailureRef, snapshotQuery.refetch);

  const buildDraft = useCallback((
    text: string,
    nextAttachments: ComposerAttachment[],
    sourceComposer?: ComposerSessionState,
  ): ComposerDraft => {
    if (sourceComposer?.plainTextOnly) {
      return { mode: "prompt", text, resolvedText: text, parts: [{ type: "text", text }], attachments: [] };
    }
    const sourceMentions = sourceComposer?.mentions ?? mentions;
    const sourcePasteParts = sourceComposer?.pasteParts ?? pasteParts;
    const parts: ComposerPart[] = text.split(COMPOSER_DRAFT_TOKEN_RE).flatMap((segment, index, segments) => {
      if (!segment) return [] as ComposerDraft["parts"];
      const pill = parseComposerPillToken(segment);
      if (pill?.kind === "connector") return [{ type: "connector", name: pill.name } satisfies ComposerDraft["parts"][number]];
      if (pill?.kind === "connect-skill") {
        return [{ type: "connect-skill", slug: pill.slug, name: pill.name, marketplace: pill.marketplace, capability: pill.capability } satisfies ComposerDraft["parts"][number]];
      }
      if (pill?.kind === "skill") return [{ type: "skill", name: pill.name } satisfies ComposerDraft["parts"][number]];
      if (pill?.kind === "session") {
        return [{ type: "session", workspaceId: pill.workspaceId, sessionId: pill.sessionId, title: pill.title } satisfies ComposerDraft["parts"][number]];
      }
      if (pill?.kind === "personal-agent") {
        return [{ type: "personal-agent", agentId: pill.agentId, name: pill.name } satisfies ComposerDraft["parts"][number]];
      }
      if (pill?.kind === "extension-item") {
        return [{ type: "extension-item", extensionId: pill.extensionId, workspaceId: pill.workspaceId, name: pill.name } satisfies ComposerDraft["parts"][number]];
      }
      const attachmentMatch = segment.match(/^\[attachment (.+)\]$/);
      if (attachmentMatch) {
        return [] as ComposerDraft["parts"];
      }
      const pasteMatch = segment.match(/^\[pasted text (.+)\]$/);
      if (pasteMatch) {
        const target = sourcePasteParts.find((item) => item.label === pasteMatch[1]);
        if (target) {
          return [{ type: "paste", id: target.id, label: target.label, text: target.text, lines: target.lines } satisfies ComposerDraft["parts"][number]];
        }
      }
      if (segment.startsWith("@")) {
        const value = decodeComposerMentionValue(segment.slice(1));
        const kind = sourceMentions[value];
        if (isComputerTarget(value) && (!kind || kind === "computer") && (index <= 1 && !segments[0] || /\s$/.test(segments[index - 1] ?? ""))) {
          return [{ type: "computer", target: value } satisfies ComposerDraft["parts"][number]];
        }
        if (kind === "agent") return [{ type: "agent", name: value } satisfies ComposerDraft["parts"][number]];
        if (kind === "file") return [{ type: "file", path: value, label: value } satisfies ComposerDraft["parts"][number]];
      }
      return [{ type: "text", text: segment } satisfies ComposerDraft["parts"][number]];
    });
    let resolved = resolvePastedTextPlaceholders(text, sourcePasteParts);
    resolved = resolved.replace(/\[attachment [^\]]+\]/g, "");
    resolved = resolved.replace(COMPOSER_PILL_TOKEN_GLOBAL_RE, (match) => {
      const pill = parseComposerPillToken(match);
      return pill ? composerPillText(pill) : match;
    });
    for (const value of Object.keys(sourceMentions)) {
      resolved = resolved.replaceAll(`@${encodeComposerMentionValue(value)}`, `@${value}`);
    }
    const slashCommand = text.trimStart().startsWith("[connect-skill ") ? null : parseSlashCommandInvocation(resolved);
    return {
      mode: "prompt",
      parts,
      attachments: nextAttachments,
      text,
      resolvedText: resolved,
      command: slashCommand ?? undefined,
      revertMessageId: sourceComposer
        ? sourceComposer.revertMessageId ?? undefined
        : getComposerRevertMessageId(useComposerStateStore.getState(), props.sessionId) ?? undefined,
    };
  }, [mentions, pasteParts, props.sessionId]);

  const handleComposerDraftChange = useCallback((value: string, options?: { preserveAttachments?: boolean }) => {
    setComposerDraft(props.sessionId, value);
    if (options?.preserveAttachments) return;
    const idsInDraft = new Set(
      [...value.matchAll(/\[attachment ([^\]]+)\]/g)].map((match) => match[1]).filter((id): id is string => Boolean(id)),
    );
    const retained = attachments.filter((attachment) => idsInDraft.has(attachment.id));
    if (retained.length === attachments.length) return;
    for (const attachment of attachments) {
      if (!idsInDraft.has(attachment.id)) revokeAttachmentPreview(attachment);
    }
    setComposerAttachments(props.sessionId, retained);
  }, [attachments, props.sessionId, setComposerAttachments, setComposerDraft]);

  const handleCopyTranscript = async () => {
    try {
      if (hasFullHistory) {
        await navigator.clipboard.writeText(transcriptToText(renderedMessages));
        return;
      }
      await openingHistory.runWithFullSnapshot(async (full) => {
        const messages = deriveRenderedSessionMessages({
          snapshot: full,
          transcriptState: queryClient.getQueryData<UIMessage[]>(transcriptQueryKey),
          historyComplete: true,
        });
        await navigator.clipboard.writeText(transcriptToText(messages));
      });
    } catch (nextError) {
      setError({ message: nextError instanceof Error ? nextError.message : "Failed to copy transcript." });
    }
  };

  const sendDraft = useCallback(async (
    nextDraft: ComposerDraft,
    itemId: string,
    onPrepared?: (text?: string) => void,
    options: { consumeQueuedItem?: boolean; agent?: string | null; dismissQuestions?: boolean; steer?: boolean; queue?: boolean; delivery?: DurablePrompt; retryFrom?: { source: object; kind: "draft" | "resume" }; captureRetry?: (error: SessionErrorCardError) => DirectSessionRetry | undefined; onUnknownCommand?: () => void } = {},
  ): Promise<CloudMcpSubmissionResult | AutoAccessBlock | { outcome: "unknown" }> => {
    const preparation = startSendPreparation();
    const client = props.client;
    const agent = options.agent !== undefined ? options.agent : getSessionAgentSelection(props.sessionId, props.selectedAgent);
    const messageId = nextDraft.messageId ?? createPromptMessageID();
    const rememberRejection = async (wall: AutoAccessBlock["wall"]) => {
      if (!client) return;
      const queued = getComposerQueuedDrafts(useComposerStateStore.getState(), props.sessionId);
      const isQueued = queued.some((item) => item.id === itemId);
      await retainRejectedTurn({ owner: rejectedOwner, opencodeBaseUrl: props.opencodeBaseUrl, draft: { ...nextDraft, messageId }, wall,
        afterMessageId: baseRenderedMessages.at(-1)?.id ?? null,
        ...(isQueued ? { queuedItemId: itemId, remainingQueued: queued.filter((item) => item.id !== itemId).map((item) => persistableComposerDraftText(item.draft.text).trim()).filter(Boolean) } : {}),
        client, workspaceRoot: props.workspaceRoot, localRuntime: localRejectedRuntime,
      });
    };
    const generation = getQueuedSendGeneration(props.sessionId);
    const submissionId = Symbol();
    let replacement: ReturnType<typeof taskTurns.intent> | undefined;
    let turn: TrackedTaskTurn | undefined;
    const origin = nextDraft.revertMessageId ? "edit_resend" : options.steer ? "steer" : options.consumeQueuedItem || options.queue ? "queue" : "composer";
    const delivery = options.delivery ?? (inboxClient && !nextDraft.revertMessageId ? {
      delivery: options.steer ? "steer" : "queue",
      expectedBindingRevision: props.readPromptBindingRevision?.(),
    } satisfies DurablePrompt : undefined);
    if (observeDelivery && activeSessionOwnerRef.current === sessionOwner && !options.steer) {
      deliveryTracker.start(baseRenderedMessages);
    }
    pendingSendsRef.current.set(submissionId, sessionOwner);
    setPendingSendSessions([...pendingSendsRef.current.values()]);
    setError(null);
    useSessionActivityStore.getState().clearError(props.workspaceId, props.sessionId);
    setSandboxSendNotice(null);
    try {
      if (childReadOnly) return { outcome: "cancelled", reason: "context_changed" };
      if (archived || !archiveStateKnown) throw new Error("This session is read-only. Restore it before sending.");
      preparation.step = "model";
      if (sessionModelPending) throw new Error("The conversation's model is still loading. Retry shortly.");
      preparation.step = "command";
      nextDraft = await resolveChatCommand(props.opencodeBaseUrl, nextDraft, props.listCommands);
      preparation.step = "model";
      if (nextDraft.persistent && (!currentPersistentTurn(nextDraft.persistent, sessionModel.selectedModel) ||
        nextDraft.command || nextDraft.mode !== "prompt" || options.steer || options.queue)) {
        throw new Error(persistentUnavailable);
      }
      if (nextDraft.unknownCommand) options.onUnknownCommand?.();
      if (getQueuedSendGeneration(props.sessionId) !== generation) throw new Error("Send cancelled by Stop.");
      const identity = readDenSettings();
      preparation.step = "access";
      const freeBlock = !client || nextDraft.mode === "shell" ? null : isAutoModel(sessionModel.selectedModel) && props.openWorkModelsSyncing
        ? { outcome: "blocked", reason: "auto-access", wall: { state: "sync" } } satisfies AutoAccessBlock
        : await preflightAutoSubmission({ model: sessionModel.selectedModel, client,
        isCurrent: () => autoSubmissionRef.current.mounted && activeSessionOwnerRef.current === sessionOwner
          && getQueuedSendGeneration(props.sessionId) === generation
          && autoSubmissionRef.current.client === props.client
          && autoSubmissionRef.current.model === modelRefKey(sessionModel.selectedModel)
          && readDenSettings().authToken === identity.authToken && readDenSettings().activeOrgId === identity.activeOrgId
          && readDenSettings().baseUrl === identity.baseUrl,
      });
      if (freeBlock) {
        if (freeBlock.outcome === "blocked") {
          if (origin === "composer") {
            blockFirstSubmit(firstSubmitErrorReason(freeBlock.wall, "policy"), firstSubmitErrorDetail(freeBlock.wall));
          }
          await rememberRejection(freeBlock.wall);
        }
        dispatchQueuedDrain(props.sessionId, { type: "send_result", itemId, outcome: freeBlock.outcome, at: Date.now() });
        return freeBlock;
      }
      preparation.step = "history";
      const sendMessages = await openingHistory.readSendHistory({ revealLatest: true });
      if (getQueuedSendGeneration(props.sessionId) !== generation) throw new Error("Send cancelled by Stop.");
      const submit = async () => {
        if (getQueuedSendGeneration(props.sessionId) !== generation) return { outcome: "cancelled" as const, reason: "context_changed" as const };
        preparation.step = "workspace";
        return props.onSendDraft({ ...nextDraft, messageId }, props.sessionId, onPrepared, agent,
          origin, (tracked) => {
            turn = tracked;
            if (options.retryFrom) captureTaskRetry(options.retryFrom.source, tracked.turnId, options.retryFrom.kind);
          }, delivery, preparation);
      };
      const directory = props.workspaceRoot.trim() || undefined;
      const submitWithoutInterrupt = () => submitAfterInterruption(props.opencodeBaseUrl, props.sessionId, submit, messageId);
      const submitNormally = () => delivery || snapshot?.session.parentID
        ? submitWithoutInterrupt()
        : submitImmediateSessionTurn<CloudMcpSubmissionResult>(props.opencodeBaseUrl, interruptionClient, props.sessionId,
          sendMessages, submit, { directory, messageID: messageId });
      if (options.steer) replacement = taskTurns.intent(taskTurnScope(props.opencodeBaseUrl, props.sessionId), "superseded");
      preparation.step = "interruption";
      const result = options.dismissQuestions
        ? await submitAfterDismissingSessionQuestions({ client: interruptionClient, workspaceId: props.workspaceId, sessionId: props.sessionId, directory }, () => {
          if (getQueuedSendGeneration(props.sessionId) !== generation) throw new Error("Send cancelled by Stop.");
          if (sessionWorkHeld(props.opencodeBaseUrl, props.sessionId)) throw new Error("This conversation is being archived.");
        }, submitWithoutInterrupt, submitNormally)
        : await submitNormally();
      if (result.outcome === "sent" || result.outcome === "accepted") {
        replacement?.confirm();
        useSessionManagementStore.getState().noteActivity(props.sessionId);
      }
      if (result.outcome === "cancelled") turn?.cancel();
      if (result.outcome === "blocked") {
        if (origin === "composer") {
          blockFirstSubmit(firstSubmitErrorReason(result.issue), firstSubmitErrorDetail(result.issue));
        }
        turn?.reject(result.issue);
      }
      if (options.consumeQueuedItem && (result.outcome === "sent" || result.outcome === "accepted")) {
        removeQueuedDraftFromStore(props.sessionId, itemId);
      }
      if (delivery && (result.outcome === "sent" || result.outcome === "accepted")) {
        const refreshed = refreshDurableInbox(queryClient, props.workspaceId, props.sessionId);
        if (options.queue || options.steer) await refreshed;
      }
      dispatchQueuedDrain(props.sessionId, {
        type: "send_result", itemId, outcome: result.outcome, at: Date.now(),
        deferredMessageID: nextDraft.command ? messageId : undefined,
        terminalObserved: nextDraft.mode === "shell",
      });
      if (getQueuedSendGeneration(props.sessionId) !== generation) return result;
      if (result.outcome === "blocked" || result.outcome === "cancelled") return result;
      useSessionActivityStore.getState().setRunStatus(props.workspaceId, props.sessionId, { type: "busy" });
      if (activeSessionOwnerRef.current === sessionOwner) {
        setAwaitingAssistantBaseline(renderedMessages.length);
      }
      return result;
    } catch (nextError) {
      const disposition = client && !isPromptAdmissionUnknown(nextError) ? sandboxSendDisposition(nextError, sandboxPending || sandboxMode === "force") : null;
      if (disposition?.kind === "deferred" && getQueuedSendGeneration(props.sessionId) === generation) {
        if (origin === "composer") blockFirstSubmit("runtime", "send_failed");
        turn?.reject(nextError);
        dispatchQueuedDrain(props.sessionId, { type: "send_error", itemId });
        if (activeSessionOwnerRef.current === sessionOwner) {
          setSandboxSendNotice({ owner: sessionOwner, message: disposition.note });
          setAwaitingAssistantBaseline(null);
          const state = useComposerStateStore.getState();
          if (!onPrepared && !composerSessionHasContent(state.sessions[props.sessionId])) {
            useComposerStateStore.setState({ sessions: { ...state.sessions, [props.sessionId]: {
              draft: nextDraft.text,
              attachments: nextDraft.attachments,
              mentions: {},
              pasteParts: nextDraft.parts.filter((part) => part.type === "paste"),
              revertMessageId: null,
            } } });
            props.onDraftChange(nextDraft);
            if (options.consumeQueuedItem) removeQueuedDraftFromStore(props.sessionId, itemId);
          }
        }
        throw nextError;
      }
      const wall = client ? autoAccessWallFromError(nextError, sessionModel.selectedModel) : null;
      if (wall && !isPromptAdmissionUnknown(nextError)) {
        if (origin === "composer") {
          blockFirstSubmit(firstSubmitErrorReason(nextError, "policy"), firstSubmitErrorDetail(wall));
        }
        turn?.reject(nextError);
        await rememberRejection(wall);
        dispatchQueuedDrain(props.sessionId, { type: "send_result", itemId, outcome: "blocked", at: Date.now() });
        window.dispatchEvent(new Event(autoAccessRefreshEvent));
        return { outcome: "blocked", reason: "auto-access", wall };
      }
      if (isPromptAdmissionUnknown(nextError)) {
        turn?.reject(nextError);
        dispatchQueuedDrain(props.sessionId, { type: "send_unknown", itemId, messageID: messageId, at: Date.now(), deferred: Boolean(nextDraft.command) });
        if (activeSessionOwnerRef.current === sessionOwner) setAwaitingAssistantBaseline(null);
        const failure = promptAdmissionFailure(nextError);
        if (failure !== undefined && !(failure instanceof Error)) {
          const parsed = parseSessionError(typeof failure === "string" ? failure : JSON.stringify(failure));
          setError(parsed);
          useSessionActivityStore.getState().setError(props.workspaceId, props.sessionId, parsed.message);
        }
        return { outcome: "unknown" };
      }
      if (getQueuedSendGeneration(props.sessionId) !== generation) {
        turn?.cancel();
        dispatchQueuedDrain(props.sessionId, { type: "send_result", itemId, outcome: "cancelled", at: Date.now() });
        return { outcome: "cancelled", reason: "context_changed" };
      }
      dispatchQueuedDrain(props.sessionId, { type: "send_error", itemId });
      const parsed = parseSessionError(nextError, sessionModel.selectedModel);
      if (parsed.presentation?.gatewayFailure) {
        dispatchProviderCatalogChanged({ baseUrl: props.opencodeBaseUrl, directory: props.workspaceRoot, reason: "model_failure" });
      }
      if (origin === "composer") {
        const modelNotFound = parsed.kind === "model-not-found";
        blockFirstSubmit(
          modelNotFound ? "model" : firstSubmitErrorReason(nextError),
          modelNotFound ? "model_unavailable" : firstSubmitErrorDetail(nextError),
        );
      }
      parsed.retry = options.captureRetry?.(parsed);
      if (!turn) {
        turn = trackTaskTurn({ baseUrl: props.opencodeBaseUrl, sessionId: props.sessionId, origin,
          draft: { ...nextDraft, messageId }, model: sessionModel.selectedModel, preparation,
          workspaceType: props.workspaceType, textLength: (nextDraft.resolvedText ?? nextDraft.text).trim().length });
        if (options.retryFrom) captureTaskRetry(options.retryFrom.source, turn.turnId, options.retryFrom.kind);
      }
      if (parsed.retry) rememberFailedTurn(parsed.retry, turn.turnId);
      turn.reject(nextError, parsed.kind === "model-not-found" ? "model-unavailable" : parsed.presentation?.kind, sessionModel.selectedModel);
      setError(parsed);
      useSessionActivityStore.getState().setError(props.workspaceId, props.sessionId, parsed.message);
      if (activeSessionOwnerRef.current === sessionOwner) {
        setAwaitingAssistantBaseline(null);
      }
      throw nextError;
    } finally {
      replacement?.clear();
      pendingSendsRef.current.delete(submissionId);
      setPendingSendSessions([...pendingSendsRef.current.values()]);
    }
  }, [snapshot?.session.parentID, archived, archiveStateKnown, sessionModelPending, interruptionClient, openingHistory.readSendHistory, props.onSendDraft, props.opencodeBaseUrl, props.selectedAgent, props.sessionId, props.workspaceId, props.workspaceRoot, props.workspaceType, removeQueuedDraftFromStore, renderedMessages.length, sessionOwner, setError, props.client, props.openWorkModelsSyncing, sessionModel.selectedModel, rejectedOwner, localRejectedRuntime, baseRenderedMessages, deliveryTracker, observeDelivery, sandboxPending, sandboxMode, inboxClient, props.readPromptBindingRevision, queryClient, childReadOnly, props.listCommands]);

  const clearComposer = useCallback(() => {
    clearPersistedDraft();
    clearComposerSession(props.sessionId);
    props.onDraftChange(buildDraft("", []));
  }, [buildDraft, clearComposerSession, clearPersistedDraft, props.onDraftChange, props.sessionId]);

  const answerQuestionFromComposer = useCallback(async () => {
    const answer = answerThreadQuestionRef.current;
    const composer = useComposerStateStore.getState().sessions[props.sessionId];
    if (!answer || !composer || composer.attachments.length > 0 || composer.revertMessageId) return false;
    if (archived || !archiveStateKnown || sessionWorkHeld(props.opencodeBaseUrl, props.sessionId)) return false;
    const reply = buildDraft(composer.draft.trim(), [], composer);
    const text = (reply.resolvedText ?? reply.text).trim();
    if (!text || reply.command || reply.mode !== "prompt" || reply.parts.some((part) => part.type !== "text" && part.type !== "paste")) return false;
    try {
      await answer(text);
    } catch {
      return true;
    }
    if (useComposerStateStore.getState().sessions[props.sessionId] === composer
      && getComposerSessionDraftScope(props.sessionId) === persistedDraftKey) clearComposer();
    return true;
  }, [archived, archiveStateKnown, buildDraft, clearComposer, persistedDraftKey, props.opencodeBaseUrl, props.sessionId]);

  const warnBeforeResend = useCallback((retry: DirectSessionRetry) => {
    const selected = sessionModel.selectedModel;
    if (gatewaySelected || isAutoModel(selected)) return false;
    const rejection = recentSessionRejection(props.workspaceId, props.opencodeBaseUrl, selected);
    if (!rejection || rejection === retry.rejection) return false;
    const kind = "status" in rejection ? "provider-credentials" : rejection.kind;
    const [message, description, reason, detail] = ({
      "provider-credentials": ["Check your model connection", "Your provider recently rejected this connection. Your message is unsent. Reconnect or choose another provider.", "auth", "provider_credentials"],
      "provider-access-denied": ["Check access to this model", "Your provider recently denied access to this model. Your message is unsent. Choose another model or check your access.", "policy", "provider_access_denied"],
      "provider-payment-required": ["Check your provider balance", "Your provider recently required payment for this model. Your message is unsent. Check your credits or billing, or change models.", "policy", "provider_payment_required"],
      "model-unavailable": ["Choose another model", "Your provider recently reported this model was unavailable. Your message is unsent. Choose another model or check its name.", "model", "model_unavailable"],
    } as const)[kind];
    setError({
      message, retry: { ...retry, rejection },
      presentation: {
        kind, title: message, description, technicalDetails: "", recoveryPrompt: interruptedTaskRecoveryPrompt,
      },
    });
    if (retry.kind === "draft" && !retry.draft.revertMessageId) blockFirstSubmit(reason, detail);
    return true;
  }, [gatewaySelected, props.opencodeBaseUrl, props.workspaceId, sessionModel.selectedModel, setError]);

  const handleSend = useCallback(async (sourceComposer?: ComposerSessionState, steer = false, retry?: DraftSessionRetry, queue = false, firstTurn?: Pick<ComposerAutoSendPayload, "bindingRevision" | "persistent">) => {
    if (archived || !archiveStateKnown || sessionWorkHeld(props.opencodeBaseUrl, props.sessionId)) return;
    if ([...pendingSendsRef.current.values()].includes(sessionOwner)) return;
    if (!sourceComposer && !retry && !queue && answerThreadQuestionRef.current && await answerQuestionFromComposer()) return;
    const generation = getQueuedSendGeneration(props.sessionId);
    const composerState = useComposerStateStore.getState();
    const composerCheckpoint = composerState.sessions[props.sessionId];
    if (retry) {
      if (activeSessionOwnerRef.current !== sessionOwner || getComposerSessionDraftScope(props.sessionId) !== persistedDraftKey) return;
      const location = failedComposerLocation(composerState, props.sessionId, sessionOwner, retry.draft);
      if (!location) return;
      sourceComposer = location === "failedDrafts" ? retry.draft : undefined;
    }
    const submittedComposer = sourceComposer ?? composerCheckpoint;
    const originalDraft = submittedComposer?.draft ?? draft;
    const sourceAttachments = submittedComposer?.attachments ?? attachments;
    const text = originalDraft.trim();
    if (!text && sourceAttachments.length === 0) return;
    const dismissQuestions = steer || dismissThreadQuestionBeforeSendRef.current;
    const focusedComposer = document.activeElement;
    const savedComposer = snapshotComposerSessionState(submittedComposer ?? {
      draft: originalDraft, attachments: sourceAttachments, mentions, pasteParts, revertMessageId: null,
    });
    const sentAttachments = savedComposer.attachments;
    const delivery = inboxClient && !savedComposer.revertMessageId ? {
      delivery: steer ? "steer" : "queue",
      expectedBindingRevision: firstTurn?.bindingRevision ?? props.readPromptBindingRevision?.(),
    } satisfies DurablePrompt : undefined;
    const persistent = retry?.persistent ?? firstTurn?.persistent;
    const nextDraft = {
      ...buildDraft(text, sentAttachments, savedComposer),
      ...(persistent ? { persistent } : {}),
      messageId: createPromptMessageID(),
    };
    const original = retry?.draft ?? submittedComposer ?? savedComposer;
    if (!steer && !queue && !nextDraft.command && nextDraft.mode === "prompt"
      && warnBeforeResend({ kind: "draft", draft: original, persistent, rejection: retry?.rejection })) {
      if (original !== composerCheckpoint && !retry) {
        const location = restoreFailedComposer({ sessionId: props.sessionId, owner: sessionOwner, draft: original,
          cleared: composerCheckpoint, scope: persistedDraftKey });
        if (location === "composer") props.onDraftChange(nextDraft);
      }
      return;
    }
    dispatchQueuedDrain(props.sessionId, { type: "user_retry" });
    if (!claimQueuedSend(props.sessionId, nextDraft.messageId, true)) return;
    if (retry && !consumeFailedComposer(props.sessionId, sessionOwner, retry.draft)) {
      dispatchQueuedDrain(props.sessionId, { type: "send_error", itemId: nextDraft.messageId });
      return;
    }
    for (const attachment of sentAttachments) {
      if (attachment.kind === "image" && !attachment.previewUrl) attachment.previewUrl = URL.createObjectURL(attachment.file);
    }
    setSubmittedMessage({ owner: sessionOwner, id: nextDraft.messageId });
    useComposerStateStore.setState((state) => ({
      pendingMessages: {
        ...state.pendingMessages,
        [sessionOwner]: [...(state.pendingMessages[sessionOwner] ?? []), {
          draft: nextDraft,
          composer: savedComposer,
          previousMessageIds: baseRenderedMessages.map((message) => message.id),
          submissionMessageIds: [
            ...baseRenderedMessages.map((message) => message.id),
            ...(state.pendingMessages[sessionOwner] ?? []).map((item) => item.serverMessageId ?? item.draft.messageId),
          ],
          settled: false,
          ...(delivery && (queue || steer) ? { heldForDelivery: true } : {}),
        }],
      },
    }));
    if ((!sourceComposer || sourceComposer === composerCheckpoint)
      && useComposerStateStore.getState().sessions[props.sessionId] === composerCheckpoint
      && getComposerSessionDraftScope(props.sessionId) === persistedDraftKey) clearComposer();
    const clearedComposer = useComposerStateStore.getState().sessions[props.sessionId];
    const markPrepared = (preparedText?: string) => {
      setAttachmentsUploading(false);
      if (preparedText === undefined) return;
      useComposerStateStore.setState((state) => ({ pendingMessages: {
        ...state.pendingMessages,
        [sessionOwner]: (state.pendingMessages[sessionOwner] ?? []).map((item) => item.draft === nextDraft ? { ...item, preparedText } : item),
      } }));
    };
    const removePending = () => useComposerStateStore.setState((state) => ({
      pendingMessages: {
        ...state.pendingMessages,
        [sessionOwner]: (state.pendingMessages[sessionOwner] ?? []).filter((item) => item.draft !== nextDraft),
      },
    }));
    let restored = false;
    const restore = (): DirectSessionRetry | undefined => {
      if (restored) return;
      restored = true;
      removePending();
      if (getQueuedSendGeneration(props.sessionId) !== generation) return;
      const location = restoreFailedComposer({ sessionId: props.sessionId, owner: sessionOwner, draft: savedComposer,
        cleared: clearedComposer, scope: persistedDraftKey });
      if (location === "composer") props.onDraftChange(nextDraft);
      return { kind: "draft", draft: savedComposer, persistent };
    };
    let sentAsCommand = Boolean(nextDraft.command);
    if (sentAttachments.length) setAttachmentsUploading(true);
    try {
      const result = await sendDraft(nextDraft, nextDraft.messageId, markPrepared, { dismissQuestions, steer, queue, delivery, captureRetry: restore,
        retryFrom: retry && { source: retry, kind: "draft" },
        onUnknownCommand: () => { sentAsCommand = false; } });
      if ((result.outcome === "sent" || result.outcome === "accepted")
        && !isDesktopRuntime() && window.matchMedia("(max-width: 1023px)").matches
        && focusedComposer instanceof HTMLElement
        && focusedComposer.isContentEditable
        && composerShellRef.current?.contains(focusedComposer)
        && document.activeElement === focusedComposer) {
        focusedComposer.blur();
      }
      if (result.outcome === "blocked" && "wall" in result) {
        useComposerStateStore.getState().settleAutoAccessWall(sessionOwner, nextDraft.messageId, result.wall);
        setAwaitingAssistantBaseline(null);
        return;
      }
      if (result.outcome === "blocked" || result.outcome === "cancelled") {
        restore();
        if (result.outcome === "cancelled" && getQueuedSendGeneration(props.sessionId) === generation) {
          setError({ message: MESSAGE_NOT_SENT });
        }
        return;
      }
      if (result.outcome !== "unknown" && (sentAsCommand || nextDraft.mode === "shell")) {
        removePending();
        revokeUnownedAttachmentPreviews(sentAttachments);
      } else {
        useComposerStateStore.setState((state) => ({ pendingMessages: {
          ...state.pendingMessages,
          [sessionOwner]: (state.pendingMessages[sessionOwner] ?? []).map((item) => item.draft === nextDraft ? { ...item, settled: true } : item),
        } }));
      }
      return true;
    } catch {
      restore();
    } finally {
      setAttachmentsUploading(false);
    }
  }, [archived, archiveStateKnown, attachments, baseRenderedMessages, buildDraft, clearComposer, draft, mentions, pasteParts, persistedDraftKey, props.onDraftChange, props.opencodeBaseUrl, props.sessionId, sendDraft, sessionOwner, setError, inboxClient, props.readPromptBindingRevision, answerQuestionFromComposer, warnBeforeResend]);

  const [starterRecheck, recheckStarter] = useReducer((value: number) => value + 1, 0);
  useEffect(() => {
    if (model.transitionState !== "idle") return;
    if (archived || !archiveStateKnown || archiveHeld) return;
    if (chatStreaming) return;
    if (sessionModelPending) return;
    if (waitingForStarter) {
      const markedAt = composerAutoSendMarkedAt(props.sessionId, autoSendPayload ? sessionOwner : undefined);
      const remaining = (markedAt ?? 0) + STARTER_MODEL_WAIT_MS - Date.now();
      if (remaining > 0) {
        const timer = setTimeout(recheckStarter, remaining);
        return () => clearTimeout(timer);
      }
    } else if (sessionModelUnavailable) return;
    const sourceComposer = autoSendPayload?.composer;
    if (sourceComposer) {
      if (!sourceComposer.draft.trim() && !sourceComposer.attachments.length) return;
      const payload = consumeComposerAutoSendPayload(props.sessionId, sessionOwner);
      if (!payload) return;
      if (payload.persistent) rememberGatewayEffort(props.sessionId, payload.persistent);
      void handleSend(payload.composer, false, undefined, false, payload);
      return;
    }
    if (!draft.trim() && !attachments.length) return;
    if (!consumeComposerAutoSend(props.sessionId)) return;
    void handleSend();
  }, [archived, archiveStateKnown, archiveHeld, attachments.length, autoSendPayload, chatStreaming, draft, handleSend, model.transitionState, waitingForStarter, sessionModelUnavailable, sessionModelPending, starterRecheck, props.sessionId, sessionOwner]);

  const sendInlinePrompt = useCallback(async (message: string) => {
    if (!message.trim() || archived || !archiveStateKnown || sessionWorkHeld(props.opencodeBaseUrl, props.sessionId)) return false;
    const syntheticComposer: ComposerSessionState = {
      draft: message,
      plainTextOnly: true,
      attachments: [],
      mentions: {},
      pasteParts: [],
      revertMessageId: null,
    };
    if (inboxClient) return (await handleSend(syntheticComposer, false, undefined, chatStreaming || sending)) === true;
    if (chatStreaming || sending) {
      const queuedDraft = withoutRevertTarget(buildDraft(message, [], syntheticComposer));
      if (!queuedDraft) return false;
      appendQueuedDraft(props.sessionId, queuedDraft);
      return true;
    }
    return (await handleSend(syntheticComposer)) === true;
  }, [appendQueuedDraft, archived, archiveStateKnown, buildDraft, chatStreaming, handleSend, inboxClient, props.opencodeBaseUrl, props.sessionId, sending]);

  const continueAfterChatApproval = useCallback(() => {
    sendInlinePrompt("Approved — continue with the previous request.");
  }, [sendInlinePrompt]);

  const handleQueue = useCallback((steer = false) => {
    if (getComposerRevertMessageId(useComposerStateStore.getState(), props.sessionId)) {
      void handleSend();
      return;
    }
    if (archived || !archiveStateKnown || pendingStopsRef.current.has(sessionOwner)
      || sessionWorkHeld(props.opencodeBaseUrl, props.sessionId)) return;
    if (hasComposerAutoSend(props.sessionId)) return;
    if (inboxClient) {
      void handleSend(undefined, steer, undefined, !steer);
      return;
    }
    const current = useComposerStateStore.getState().sessions[props.sessionId];
    if (!current || (!current.draft.trim() && current.attachments.length === 0)) return;
    const savedComposer = snapshotComposerSessionState(current);
    const queuedDraft = withoutRevertTarget(buildDraft(savedComposer.draft.trim(), savedComposer.attachments, savedComposer));
    if (!queuedDraft) return;
    if (persistentActive && activeVariant && isDesktopRuntime() && isOpencodeV2Client(opencodeClient)) {
      const messageID = createPromptMessageID();
      appendQueuedDraft(props.sessionId, { ...queuedDraft, messageId: messageID });
      clearComposer();
      const turnID = baseRenderedMessages.findLast(message => message.role === "user")?.id;
      if (turnID) void opencodeClient.wakePersistentRest({ sessionID: props.sessionId, turnID, variant: activeVariant, messageID });
      return;
    }
    appendQueuedDraft(props.sessionId, queuedDraft, steer ? {
      owner: sessionOwner,
      generation: getQueuedSendGeneration(props.sessionId),
      agent: getSessionAgentSelection(props.sessionId, props.selectedAgent),
    } : undefined);
    clearComposer();
  }, [activeVariant, archived, archiveStateKnown, appendQueuedDraft, baseRenderedMessages, buildDraft, clearComposer, handleSend, inboxClient, opencodeClient, persistentActive, props.opencodeBaseUrl, props.selectedAgent, props.sessionId, sessionOwner]);

  const handleSteer = useCallback(async () => {
    if (pendingStopsRef.current.has(sessionOwner)) return;
    if (answerThreadQuestionRef.current && await answerQuestionFromComposer()) return;
    clearPrivateInput(props.sessionId);
    setSteering(true);
    const phase = getQueuedDrainState(props.sessionId).phase;
    if (phase.kind === "sending" || autoSending) {
      handleQueue(true);
      return;
    }
    await handleSend(undefined, true);
  }, [answerQuestionFromComposer, autoSending, handleQueue, handleSend, props.sessionId, sessionOwner]);

  const reorderQueuedItems = useCallback((ids: string[]) => {
    reorderQueuedDrafts(props.sessionId, ids);
  }, [props.sessionId, reorderQueuedDrafts]);

  const removeQueuedDraft = useCallback((id: string) => {
    const target = queuedItems.find((item) => item.id === id);
    removeQueuedDraftFromStore(props.sessionId, id);
    target?.draft.attachments.forEach(revokeAttachmentPreview);
  }, [props.sessionId, queuedItems, removeQueuedDraftFromStore]);

  const editQueuedDraft = useCallback((id: string, text: string) => {
    const target = queuedItems.find((item) => item.id === id);
    if (!target) return;
    updateQueuedDraftInStore(props.sessionId, id, draftWithEditedText(target.draft, text));
  }, [props.sessionId, queuedItems, updateQueuedDraftInStore]);

  const withdrawInboxItem = useCallback(async (id: string, restore: boolean) => {
    const item = inbox.data?.find((entry) => entry.id === id);
    if (!inboxClient || !item || archived || !archiveStateKnown) return;
    try {
      if (!await deleteInboxItem(inboxClient, props.sessionId, id)) return;
      const active = activeSessionOwnerRef.current === sessionOwner;
      if (restore) {
        restoreUndeliveredInput(props.sessionId, sessionOwner, [item], active);
        if (active && item.reason === "binding_changed") toast.info(t("composer.queue_computer_changed"));
      } else {
        discardPendingInboxDraft(sessionOwner, id);
      }
    } catch {
      if (activeSessionOwnerRef.current === sessionOwner) toast.error(t("composer.queue_update_failed"));
    } finally {
      void refreshDurableInbox(queryClient, props.workspaceId, props.sessionId);
    }
  }, [archiveStateKnown, archived, inbox.data, inboxClient, props.sessionId, props.workspaceId, queryClient, sessionOwner]);

  const sendingQueuedId = queuedDrainState.phase.kind === "sending" || queuedDrainState.phase.kind === "admission_unknown"
    ? queuedDrainState.phase.itemId
    : undefined;
  const sendingQueued = Boolean(sendingQueuedId);
  const sendQueuedDraftNow = useCallback(async (id: string) => {
    if (archived || !archiveStateKnown || pendingStopsRef.current.has(sessionOwner)
      || sessionWorkHeld(props.opencodeBaseUrl, props.sessionId)) return;
    const item = getComposerQueuedDrafts(useComposerStateStore.getState(), props.sessionId).find((queued) => queued.id === id);
    const target = withoutRevertTarget(item?.draft ?? null);
    const generation = getQueuedSendGeneration(props.sessionId);
    if (!item || !target || (item.steer && (item.steer.owner !== sessionOwner || item.steer.generation !== generation))) return;
    const drain = getQueuedDrainState(props.sessionId);
    if (drain.phase.kind !== "ready" && drain.phase.kind !== "halted" && drain.phase.itemId === id) return;
    if (item.steer && (drain.phase.kind === "sending" || drain.phase.kind === "admission_unknown")) return;
    if (item.steer && drain.phase.kind === "ready") cloudQueueBlockedRef.current = false;
    const steer = item.steer ?? { owner: sessionOwner, generation, agent: getSessionAgentSelection(props.sessionId, props.selectedAgent) };
    clearPrivateInput(props.sessionId);
    useComposerStateStore.getState().requestQueuedDraftSend(props.sessionId, id, steer);
    if (canAdmitNextQueuedItem(drain, true) || (drain.phase.kind !== "ready" && drain.phase.kind !== "halted")) return;
    if (!claimQueuedSend(props.sessionId, item.id, true)) return;
    cloudQueueBlockedRef.current = false;
    try {
      const result = await sendDraft(target, item.id, undefined, { consumeQueuedItem: true, agent: steer.agent, dismissQuestions: true, steer: true });
      if (result.outcome === "blocked" || result.outcome === "cancelled" || result.outcome === "unknown") {
        return;
      }
      target.attachments.forEach(revokeAttachmentPreview);
    } catch {
    } finally {
      if (getQueuedSendGeneration(props.sessionId) !== generation) target.attachments.forEach(revokeAttachmentPreview);
    }
  }, [
    archived,
    archiveStateKnown,
    props.opencodeBaseUrl,
    props.sessionId,
    props.selectedAgent,
    sendDraft,
    sessionOwner,
  ]);

  const handleRetryCloudSubmission = useCallback(() => {
    if (draft.trim() || attachments.length > 0) {
      void handleSend();
      return;
    }
    cloudQueueBlockedRef.current = false;
    const drain = getQueuedDrainState(props.sessionId);
    const blockedSteer = getComposerQueuedDrafts(useComposerStateStore.getState(), props.sessionId).find((item) =>
      item.id === drain.lastResolution?.itemId && item.steer?.owner === sessionOwner
      && item.steer.generation === getQueuedSendGeneration(props.sessionId));
    if (blockedSteer) {
      void sendQueuedDraftNow(blockedSteer.id);
      return;
    }
    dispatchQueuedDrain(props.sessionId, { type: "user_retry" });
    setCloudQueueRetryVersion((version) => version + 1);
  }, [attachments.length, draft, handleSend, props.sessionId, sendQueuedDraftNow, sessionOwner]);

  const cancelJob = useCallback(async (jobId: string) => {
    if (archived || !isOpencodeV2Client(opencodeClient)) throw new Error("Background tasks cannot be stopped here.");
    const result = await opencodeClient.cancelRunningJob(props.sessionId, jobId);
    if (result.error !== undefined) unwrap(result);
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: sessionJobsKey(props.workspaceId, props.sessionId) }),
      refreshWorkspaceRunningJobs({ workspaceId: props.workspaceId, baseUrl: props.opencodeBaseUrl }),
    ]);
  }, [archived, opencodeClient, props.opencodeBaseUrl, props.sessionId, props.workspaceId, queryClient]);

  const handleStopBackgroundTask = useCallback(async (id: string) => {
    if (archived || !isOpencodeV2Client(opencodeClient)) throw new Error("Background tasks cannot be stopped here.");
    const task = backgroundTasks.find(task => task.id === id);
    if (!task) throw new Error("Background task is no longer available.");
    if (task.kind !== "shell") return cancelJob(id);
    const result = await opencodeClient.removeBackgroundShell({ shellID: id, sessionID: props.sessionId });
    if (result.error !== undefined) unwrap(result);
    useBackgroundShellStore.getState().update(props.workspaceId, book => settleBackgroundShell(book, id));
    await queryClient.invalidateQueries({ queryKey: sessionJobsKey(props.workspaceId, props.sessionId) });
  }, [opencodeClient, archived, backgroundTasks, cancelJob, props.workspaceId, props.sessionId, queryClient]);

  const handleStopSubagentSession = useCallback(async (childSessionId: string) => {
    const stopClient = interruptionClient;
    const directory = props.workspaceRoot.trim() || undefined;
    await verifyChildTarget(props.sessionId, childSessionId, baseRenderedMessages,
      useSessionActivityStore.getState().recordsByWorkspaceId[props.workspaceId],
      async id => unwrap(await stopClient.session.get({ sessionID: id, directory })));
    if (!props.preserveQueuedDraftsOnStop) restoreStoppedQueue(childSessionId);
    await withTaskTurnInterruption(props.opencodeBaseUrl, childSessionId, "stopped", () =>
      interruptSessionTurn(props.opencodeBaseUrl, stopClient, childSessionId, directory, {
        onStopped: () => dispatchQueuedDrain(childSessionId, { type: "stop_confirmed" }),
        onStoppedQuestions: (sessionID, rejected, pending, snapshotStartedAt) => settleStoppedSessionQuestions(props.workspaceId, sessionID, rejected, pending, snapshotStartedAt),
      }));
  }, [baseRenderedMessages, interruptionClient, props.workspaceId, props.sessionId, props.opencodeBaseUrl, props.preserveQueuedDraftsOnStop, props.workspaceRoot]);

  const stopSubagent = useCallback((childId: string) => {
    const job = runningJobs.find(job => job.kind === "subagent" && job.childSessionId === childId);
    return job ? cancelJob(job.id) : handleStopSubagentSession(childId);
  }, [runningJobs, cancelJob, handleStopSubagentSession]);

  const handleAbort = useCallback(async () => {
    if (pendingStopsRef.current.has(sessionOwner)) return;
    const phase = getQueuedDrainState(props.sessionId).phase;
    if (!composerBusy && phase.kind !== "sending" && phase.kind !== "admission_unknown") return;
    pendingStopsRef.current.add(sessionOwner);
    setPendingStopSessions([...pendingStopsRef.current]);
    try {
      setError(null);
      restoreStoppedQueue(props.sessionId);
      let inboxWithdrawFailed = false;
      const autoSend = consumeComposerAutoSendPayload(props.sessionId, sessionOwner);
      if (autoSend) useComposerStateStore.setState((state) => ({ failedDrafts: {
        ...state.failedDrafts,
        [sessionOwner]: [...(state.failedDrafts[sessionOwner] ?? []), autoSend.composer],
      } }));
      consumeComposerAutoSend(props.sessionId);
      const stopClient = createSessionInterruptionClient(props.opencodeBaseUrl, opencodeClient, props.workspaceRoot, props.openworkToken);
      await withTaskTurnInterruption(props.opencodeBaseUrl, props.sessionId, "stopped", () =>
        interruptSessionTurn(props.opencodeBaseUrl, stopClient, props.sessionId,
          props.workspaceRoot.trim() || undefined, {
            admissionUnknown: phase.kind === "admission_unknown",
            admissionMessageID: phase.kind === "admission_unknown" ? phase.messageID : undefined,
            durableInbox: inboxClient ? {
              restore: (input) => restoreUndeliveredInput(props.sessionId, sessionOwner, input, activeSessionOwnerRef.current === sessionOwner),
              onIncomplete: () => { inboxWithdrawFailed = true; },
            } : undefined,
            onStopped: () => dispatchQueuedDrain(props.sessionId, { type: "stop_confirmed" }),
            onStoppedQuestions: (sessionID, rejected, pending, snapshotStartedAt) => settleStoppedSessionQuestions(props.workspaceId, sessionID, rejected, pending, snapshotStartedAt),
            restoreUndeliveredInput: inboxClient ? undefined : (input) => restoreUndeliveredInput(props.sessionId, sessionOwner, input),
          }));
      if (isDesktopRuntime() && !isOpencodeV2BaseUrl(props.opencodeBaseUrl)) {
        await openingHistory.refreshFullSnapshot({ desktopTransport: "main" });
      } else {
        await queryClient.refetchQueries({ queryKey: snapshotQueryKey, exact: true });
      }
      if (inboxWithdrawFailed && activeSessionOwnerRef.current === sessionOwner) toast.error(t("composer.queue_update_failed"));
      return true;
    } catch (error) {
      setError({ message: error instanceof Error ? error.message : t("session.stop_failed") });
      return false;
    } finally {
      pendingStopsRef.current.delete(sessionOwner);
      setPendingStopSessions([...pendingStopsRef.current]);
      if (inboxClient) void refreshDurableInbox(queryClient, props.workspaceId, props.sessionId);
    }
  }, [inboxClient, composerBusy, opencodeClient, openingHistory.refreshFullSnapshot, props.opencodeBaseUrl, props.openworkToken, props.sessionId, props.workspaceId, props.workspaceRoot, queryClient, sessionOwner, snapshotQueryKey, setError]);

  const checkUnknownAdmission = useCallback(async (notify = false) => {
    const phase = getQueuedDrainState(props.sessionId).phase;
    if (phase.kind !== "admission_unknown") return;
    try {
      const admission = await verifyPromptAdmission(opencodeClient, props.sessionId, phase.messageID);
      const current = getQueuedDrainState(props.sessionId).phase;
      if (activeSessionOwnerRef.current !== sessionOwner || current.kind !== "admission_unknown"
        || current.itemId !== phase.itemId || current.messageID !== phase.messageID) return;
      const scope = taskTurnScope(props.opencodeBaseUrl, props.sessionId);
      if (admission === "accepted") {
        taskTurns.user(scope, phase.messageID);
        getComposerQueuedDrafts(useComposerStateStore.getState(), props.sessionId)
          .find((item) => item.id === phase.itemId)?.draft.attachments.forEach(revokeAttachmentPreview);
        useComposerStateStore.getState().removeQueuedDraft(props.sessionId, phase.itemId);
        dispatchQueuedDrain(props.sessionId, {
          type: "admission_observed", itemId: phase.itemId, messageID: phase.messageID, at: Date.now(),
        });
        setError(null);
        useSessionActivityStore.getState().clearError(props.workspaceId, props.sessionId);
        if (notify) toast.success("Message acceptance confirmed. Nothing was resent.");
      } else if (admission === "absent") {
        taskTurns.notAdmitted(scope, phase.messageID);
        dispatchQueuedDrain(props.sessionId, { type: "admission_rejected", itemId: phase.itemId, messageID: phase.messageID });
        const state = useComposerStateStore.getState();
        const pending = (state.pendingMessages[sessionOwner] ?? []).find((item) => item.draft.messageId === phase.messageID);
        if (pending) {
          useComposerStateStore.setState({
            pendingMessages: { ...state.pendingMessages, [sessionOwner]: (state.pendingMessages[sessionOwner] ?? []).filter((item) => item !== pending) },
            failedDrafts: { ...state.failedDrafts, [sessionOwner]: [...(state.failedDrafts[sessionOwner] ?? []), pending.composer] },
          });
        }
        if (notify) toast.error(pending ? "The message was not accepted. Your unsent message is saved."
          : "The message was not accepted. Nothing was resent.");
      } else if (notify) {
        toast.info("Acceptance is still unknown. The message has not been resent; check again later.");
      }
    } catch {
      if (notify) toast.error("Could not check acceptance. The message has not been resent; check again when connected.");
    }
  }, [opencodeClient, props.opencodeBaseUrl, props.sessionId, props.workspaceId, sessionOwner, setError]);

  const handleDismissError = useCallback(() => {
    setError(null);
    useSessionActivityStore.getState().clearError(props.workspaceId, props.sessionId);
  }, [props.sessionId, props.workspaceId, setError]);

  useEffect(() => {
    if (liveStatus.type !== "idle") {
      dispatchQueuedDrain(props.sessionId, { type: "busy_observed" });
      return;
    }
    if (!statusIsObservedLevel) return;
    if (getQueuedDrainState(props.sessionId).phase.kind === "running") {
      dispatchQueuedDrain(props.sessionId, { type: "idle_reconciled", observedAt: Date.now() });
    }
  }, [liveStatus.type, props.sessionId, statusIsObservedLevel]);

  useEffect(() => {
    const probeAt = nextObservationProbeAt(queuedDrainState, lastObservationProbeAtRef.current);
    if (probeAt === null) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      const startedAt = Date.now();
      lastObservationProbeAtRef.current = startedAt;
      void (async () => {
        try {
          const phase = getQueuedDrainState(props.sessionId).phase;
          if (phase.kind === "admission_unknown") {
            await checkUnknownAdmission();
            return;
          }
          const [result, statusResult] = await Promise.all([
            snapshotQuery.refetch(),
            opencodeClient.session.status(undefined, { signal: controller.signal }),
          ]);
          if (controller.signal.aborted || snapshotTargetRef.current.owner !== sessionOwner
            || result.isError || result.data?.session.id !== props.sessionId) return;
          const statuses = unwrap(statusResult);
          const record = useSessionActivityStore.getState().recordsByWorkspaceId[props.workspaceId]?.[props.sessionId];
          if (record && record.runStatusAt >= startedAt) return;
          const probed = statuses[props.sessionId] ?? IDLE_STATUS;
          seedSessionStatus(props.workspaceId, props.sessionId, probed, {
            snapshotStartedAt: startedAt,
            engine: isOpencodeV2BaseUrl(props.opencodeBaseUrl) ? "v2" : "v1",
          });
          if (probed.type === "idle") {
            const phase = getQueuedDrainState(props.sessionId).phase;
            if (result.data) sessionHasPendingSubmission(props.opencodeBaseUrl, props.sessionId, result.data.messages);
            dispatchQueuedDrain(props.sessionId, {
              type: "idle_reconciled", observedAt: startedAt,
              terminalObserved: phase.kind === "awaiting_observation" && Boolean(phase.messageID && result.data && hasTerminalSessionReply(result.data.messages, props.sessionId, phase.messageID)),
            });
          } else {
            dispatchQueuedDrain(props.sessionId, { type: "busy_observed" });
          }
        } catch {
        } finally {
          if (!controller.signal.aborted) setObservationProbeVersion((version) => version + 1);
        }
      })();
    }, Math.max(0, probeAt - Date.now()));
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [checkUnknownAdmission, observationProbeVersion, opencodeClient, props.opencodeBaseUrl, props.sessionId, props.workspaceId, queuedDrainState, sessionOwner, snapshotQuery.refetch]);

  useEffect(() => {
    if (inboxClient || sendingQueued || sessionModelPending) return;
    if (archived || !archiveStateKnown) return;
    if (sessionWorkHeld(props.opencodeBaseUrl, props.sessionId)) return;
    if (cloudQueueBlockedRef.current) return;
    if (queuedItems.length === 0 || autoSending || stopping) return;
    const nextItem = getNextComposerQueuedDraft(useComposerStateStore.getState(), props.sessionId, sessionOwner, getQueuedSendGeneration(props.sessionId));
    if (!nextItem) return;
    if (!nextItem.steer && (chatStreaming || liveStatus.type !== "idle")) return;
    if (!canAdmitNextQueuedItem(queuedDrainState, Boolean(nextItem.steer))) return;
    const nextDraft = withoutRevertTarget(nextItem.draft);
    if (!nextDraft) return;
    if (!claimQueuedSend(props.sessionId, nextItem.id, Boolean(nextItem.steer))) return;
    const generation = getQueuedSendGeneration(props.sessionId);
    void (async () => {
      try {
        const result = await sendDraft(nextDraft, nextItem.id, undefined, { consumeQueuedItem: true, agent: nextItem.steer?.agent, dismissQuestions: Boolean(nextItem.steer), steer: Boolean(nextItem.steer) });
        if (getQueuedSendGeneration(props.sessionId) !== generation) {
          nextDraft.attachments.forEach(revokeAttachmentPreview);
          return;
        }
        if (result.outcome === "blocked") {
          cloudQueueBlockedRef.current = true;
        } else if (result.outcome !== "cancelled" && result.outcome !== "unknown") {
          nextDraft.attachments.forEach(revokeAttachmentPreview);
        }
      } catch {
      } finally {
        if (getQueuedSendGeneration(props.sessionId) !== generation) nextDraft.attachments.forEach(revokeAttachmentPreview);
      }
    })();
  }, [archived, archiveStateKnown, autoSending, chatStreaming, cloudQueueRetryVersion, liveStatus.type, props.opencodeBaseUrl, props.sessionId, queuedDrainState, queuedItems, inboxClient, sendDraft, sendingQueued, sessionModelPending, sessionOwner, stopping]);

  useEffect(() => {
    if (props.cloudMcpSubmissionState.status !== "failed") {
      cloudQueueBlockedRef.current = false;
      const drain = getQueuedDrainState(props.sessionId);
      if (drain.phase.kind === "halted" && drain.phase.reason === "needs_input") {
        dispatchQueuedDrain(props.sessionId, { type: "user_retry" });
      }
    }
  }, [props.cloudMcpSubmissionState.status, props.sessionId]);

  useEffect(() => {
    if (hydratedDraftScopeKey !== persistedDraftKey) return;
    const current = useComposerStateStore.getState();
    if (getComposerDraft(current, props.sessionId) !== draft || getComposerAttachments(current, props.sessionId) !== attachments) return;
    const nextDraft = buildDraft(draft, attachments);
    const persistableText = persistableComposerDraftText(nextDraft.text);
    persistDraft({ text: persistableText, mode: nextDraft.mode });
    props.onDraftChange(nextDraft);
  }, [attachments, buildDraft, draft, hydratedDraftScopeKey, persistDraft, persistedDraftKey, props.onDraftChange, props.sessionId]);

  const handleAttachFiles = useCallback((files: File[], draftOffset?: number) => {
    if (!props.attachmentsEnabled) {
      toast.warning(props.attachmentsDisabledReason ?? "Attachments are unavailable.");
      return;
    }
    if (!files.length) return;
    const next = files.map((file) => {
      const metadata = resolveAttachmentFileMetadata(file);
      return {
        id: `att-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
        name: file.name,
        mimeType: metadata.mime,
        size: file.size,
        kind: metadata.kind,
        file,
        previewUrl: metadata.kind === "image" ? URL.createObjectURL(file) : undefined,
      };
    });
    setComposerAttachments(props.sessionId, [...attachments, ...next]);
    setComposerDraft(
      props.sessionId,
      insertDraftToken(draft, next.map((attachment) => `[attachment ${attachment.id}]`).join(""), draftOffset),
    );
  }, [
    attachments,
    draft,
    props.attachmentsDisabledReason,
    props.attachmentsEnabled,
    props.sessionId,
    setComposerAttachments,
    setComposerDraft,
  ]);

  const handleAttachFolder = useCallback((source: FolderSource) => {
    const review = props.folderAttachments;
    const sessionId = props.sessionId;
    if (!review) return;
    void addFolder(source, {
      review,
      attached: () => getComposerAttachments(useComposerStateStore.getState(), sessionId),
      attach: (next) => {
        const current = useComposerStateStore.getState();
        setComposerAttachments(sessionId, [...getComposerAttachments(current, sessionId), ...next]);
        setComposerDraft(sessionId, insertDraftToken(getComposerDraft(current, sessionId), attachmentTokens(next)));
      },
      unreadable: () => toast.error("Couldn’t read that folder. Try again, or attach the files instead."),
    });
  }, [props.folderAttachments, props.sessionId, setComposerAttachments, setComposerDraft]);

  const handleRemoveAttachment = useCallback((id: string) => {
    const target = attachments.find((item) => item.id === id);
    if (target?.previewUrl) {
      URL.revokeObjectURL(target.previewUrl);
    }
    setComposerAttachments(props.sessionId, attachments.filter((item) => item.id !== id));
    setComposerDraft(props.sessionId, draft.replaceAll(`[attachment ${id}]`, ""));
  }, [attachments, draft, props.sessionId, setComposerAttachments, setComposerDraft]);

  const handleInsertMention = useCallback((kind: ComposerMentionKind, value: string, nextDraft?: string) => {
    if (kind === "agent") {
      setComposerDraft(props.sessionId, nextDraft ?? draft.replace(/@([^\s@]*)$/, ""));
      sessionAgent.setAgent(value);
      toast.success(t("composer.agent_selected", { agent: value }));
      return;
    }
    setComposerDraft(props.sessionId, nextDraft ?? draft.replace(/@([^\s@]*)$/, `@${encodeComposerMentionValue(value)} `));
    setComposerMentions(props.sessionId, { ...mentions, [value]: kind });
  }, [draft, mentions, sessionAgent.setAgent, props.sessionId, setComposerDraft, setComposerMentions]);

  const handlePasteText = useCallback((text: string, draftOffset?: number, restoredLinkCount?: number, options?: PasteTextOptions) => {
    const pasted = createPastedTextChip(text, restoredLinkCount, options);
    setComposerPasteParts(props.sessionId, [...pasteParts, pasted]);
    if (!options?.editorOwnsDraft) setComposerDraft(props.sessionId, insertDraftToken(draft, `[pasted text ${pasted.label}]`, draftOffset));
    return pasted;
  }, [draft, pasteParts, props.sessionId, setComposerDraft, setComposerPasteParts]);

  const handleExpandPastedText = useCallback((id: string) => {
    const part = pasteParts.find((item) => item.id === id);
    if (!part) return;
    setComposerDraft(props.sessionId, draft.replace(`[pasted text ${part.label}]`, () => part.text));
    setComposerPasteParts(props.sessionId, pasteParts.filter((item) => item.id !== id));
  }, [draft, pasteParts, props.sessionId, setComposerDraft, setComposerPasteParts]);

  const handleRemovePastedText = useCallback((id: string) => {
    const target = pasteParts.find((item) => item.id === id);
    if (!target) return;
    setComposerDraft(props.sessionId, draft.replace(`[pasted text ${target.label}]`, ""));
    setComposerPasteParts(props.sessionId, pasteParts.filter((item) => item.id !== id));
  }, [draft, pasteParts, props.sessionId, setComposerDraft, setComposerPasteParts]);

  const handleUnsupportedFileLinks = useCallback((links: string[]) => {
    if (!links.length) return;
    setComposerDraft(props.sessionId, `${draft}${draft && !draft.endsWith("\n") ? "\n" : ""}${links.join("\n")}`);
  }, [draft, props.sessionId, setComposerDraft]);

  const typeComposerText = useCallback(async (text: string, revertMessageId?: string | null) => {
    if (archived || !archiveStateKnown || sessionWorkHeld(props.opencodeBaseUrl, props.sessionId)) return;
    window.dispatchEvent(new Event("openwork:focusPrompt"));
    replaceComposerDraft(props.sessionId, text, revertMessageId);
    await waitForControl(40);
  }, [archived, archiveStateKnown, props.opencodeBaseUrl, props.sessionId, replaceComposerDraft]);

  const composerSetTextControlAction = useMemo<OpenworkControlAction>(() => ({
    id: "composer.set_text",
    label: "Type into the composer",
    description: "Replace the draft of the composer the person currently has focused and type the supplied text visibly. Focus-bound: it targets whichever pane is focused when it runs, never a session by id. To message another session use session.send.",
    effects: { data: "none", ui: "focus", external: false },
    sideEffect: "none",
    disabled: archived || !archiveStateKnown || archiveHeld,
    requiresArgs: true,
    args: [{ name: "text", type: "string", required: true, description: "Prompt text to place in the composer." }],
    previewArgs: { text: DEFAULT_COMPOSER_CONTROL_TEXT },
    targetRef: composerShellRef,
    execute: async (args, helpers) => {
      const text = controlTextArgument(args);
      helpers.setNarration(`Typing ${text.length.toLocaleString()} characters into the composer…`);
      await typeComposerText(text);
      props.onDraftChange(buildDraft(text, attachments));
      return { draftLength: text.length };
    },
  }), [archived, archiveStateKnown, archiveHeld, attachments, buildDraft, props.onDraftChange, typeComposerText]);
  useControlAction(props.isControlTarget ? composerSetTextControlAction : null);

  const composerSendControlAction = useMemo<OpenworkControlAction>(() => ({
    id: "composer.send",
    label: "Send the composer prompt",
    description: "Send the draft of the composer the person currently has focused to that session. Focus-bound: if focus moved since composer.set_text, the draft goes to the newly focused session. Disabled while that session is mid-turn. To message another session use session.send.",
    sideEffect: "mutation",
    disabled: archived || !archiveStateKnown || archiveHeld || persistentActive || sessionModelPending || sessionModelUnavailable || (!draft.trim() && attachments.length === 0) || model.transitionState !== "idle" || queuedDrainState.phase.kind === "admission_unknown",
    targetRef: composerShellRef,
    execute: async () => {
      await handleSend();
      return true;
    },
  }), [archived, archiveStateKnown, archiveHeld, attachments.length, draft, handleSend, model.transitionState, persistentActive, queuedDrainState.phase.kind, sessionModelUnavailable, sessionModelPending]);
  useControlAction(props.isControlTarget ? composerSendControlAction : null);

  const composerStopControlAction = useMemo<OpenworkControlAction>(() => ({
    id: "composer.stop",
    label: "Stop the current run",
    description: "Stop the run of the session the person currently has focused. Focus-bound: it never targets a session by id.",
    sideEffect: "mutation",
    disabled: stopping || (!composerBusy && queuedDrainState.phase.kind !== "sending" && queuedDrainState.phase.kind !== "admission_unknown"),
    targetRef: composerShellRef,
    execute: handleAbort,
  }), [composerBusy, handleAbort, queuedDrainState.phase.kind, stopping]);
  useControlAction(props.isControlTarget ? composerStopControlAction : null);

  const listSkills = useCallback(async (options?: { waitForConnect?: boolean }): Promise<SkillCard[]> => {
    const pushId = ++skillsConnectPushRef.current;
    const scope = readCloudInventoryScope();
    const cachedConnect = (scope ? readCachedConnectCapabilities(scope) : null) ?? EMPTY_CONNECT_CAPABILITY_INVENTORY;
    const connectPromise = loadSessionConnectCapabilities();
    const response = await props.client?.listSkills(props.workspaceId, { includeGlobal: true });
    const localSkills = (response?.items ?? []).map((skill) => ({
      name: skill.name,
      path: skill.path,
      description: skill.description,
      trigger: skill.trigger,
      scope: skill.scope,
      origin: "local",
    } satisfies SkillCard));
    if (options?.waitForConnect) return [...localSkills, ...(await connectPromise).skills];
    void connectPromise.then((connect) => {
      if (skillsConnectPushRef.current !== pushId) return;
      setToolSkills([...localSkills, ...connect.skills]);
    });
    const next = [...localSkills, ...cachedConnect.skills];
    setToolSkills(next);
    return next;
  }, [props.client, props.workspaceId]);

  const listMcp = useCallback(async (): Promise<{ servers: McpServerEntry[]; statuses: McpStatusMap; status: string | null }> => {
    const pushId = ++mcpConnectPushRef.current;
    const scope = readCloudInventoryScope();
    const cachedConnect = (scope ? readCachedConnectCapabilities(scope) : null) ?? EMPTY_CONNECT_CAPABILITY_INVENTORY;
    const connectPromise = loadSessionConnectCapabilities();
    const localMcpPromise = props.client?.listMcp(props.workspaceId);
    const directory = props.client ? props.workspaceRoot.trim() : "";
    const localStatusesPromise: Promise<McpStatusMap> = directory
      ? (async () => {
        try {
          return unwrap(await opencodeClient.mcp.status({ directory })) as McpStatusMap;
        } catch {
          return {};
        }
      })()
      : Promise.resolve({});
    const [response, localStatuses] = await Promise.all([localMcpPromise, localStatusesPromise]);
    const localServers = (response?.items ?? [])
      .filter((entry) => !isConnectDirectMcpServerName(entry.name))
      .map((entry) => ({
        name: entry.name,
        config: entry.config as McpServerEntry["config"],
        source: entry.source,
        origin: entry.name === "openwork-cloud" ? "openwork-connect" : "local",
      } satisfies McpServerEntry));

    void connectPromise.then((connect) => {
      if (mcpConnectPushRef.current !== pushId) return;
      const freshServers = [...localServers, ...connect.mcpServers];
      const freshStatuses = { ...connect.mcpStatuses, ...localStatuses };
      const freshStatus = freshServers.length ? null : "No connectors loaded.";
      setToolMcpServers(freshServers);
      setToolMcpStatuses(freshStatuses);
      setToolMcpStatus(freshStatus);

      if (directory && localServers.length) {
        void attemptSilentMcpReauth({
          client: opencodeClient,
          directory,
          servers: localServers,
          statuses: localStatuses,
        })
          .then(async (attempted) => {
            if (!attempted) return;
            const healed = unwrap(await opencodeClient.mcp.status({ directory })) as McpStatusMap;
            if (mcpConnectPushRef.current !== pushId) return;
            setToolMcpStatuses({ ...connect.mcpStatuses, ...healed });
          })
          .catch(() => {
          });
      }
    });

    const servers = [...localServers, ...cachedConnect.mcpServers];
    const statuses = { ...cachedConnect.mcpStatuses, ...localStatuses };
    const status = servers.length ? null : "No connectors loaded.";
    setToolMcpServers(servers);
    setToolMcpStatuses(statuses);
    setToolMcpStatus(status);

    return { servers, statuses, status };
  }, [opencodeClient, props.client, props.workspaceId, props.workspaceRoot]);

  const listImportedPlugins = useCallback(async (): Promise<CloudImportedPlugin[]> => {
    const cloudEngine = isCloudEngineBaseUrl(props.opencodeBaseUrl);
    const pushId = ++pluginConnectPushRef.current;
    const scope = readCloudInventoryScope();
    const cachedConnect = (scope ? readCachedConnectCapabilities(scope) : null) ?? EMPTY_CONNECT_CAPABILITY_INVENTORY;
    const connectPromise = loadSessionConnectCapabilities();
    void connectPromise.then((connect) => {
      if (pluginConnectPushRef.current !== pushId) return;
      setToolImportedPlugins(connectPluginsForComposer(connect.plugins, cloudEngine));
    });
    const plugins = connectPluginsForComposer(cachedConnect.plugins, cloudEngine);
    setToolImportedPlugins(plugins);
    return plugins;
  }, [props.opencodeBaseUrl]);

  const scrollRef = useRef<HTMLDivElement>(null);
  const lastViewport = useRef<HTMLDivElement>(null);
  const [viewportRevision, setViewportRevision] = useState(0);
  const attachViewport = useCallback((element: HTMLDivElement | null) => {
    scrollRef.current = element;
    if (!element || element === lastViewport.current) return;
    if (lastViewport.current) setViewportRevision(revision => revision + 1);
    lastViewport.current = element;
  }, []);
  const childNavigationScope = JSON.stringify([props.opencodeBaseUrl, props.workspaceId, props.draftScope]);
  const origin = childOrigin(childNavigationScope, props.sessionId);
  const parentID = snapshot?.session.parentID;
  const [delegatedBrief, setDelegatedBrief] = useState("");
  useEffect(() => {
    setDelegatedBrief(origin?.brief ?? "");
    if (origin?.brief || !parentID) return;
    let cancelled = false;
    void opencodeClient.session.messages({ sessionID: parentID, directory: props.workspaceRoot.trim() || undefined, limit: 50 }).then(unwrap).then(messages => {
      const task = messages.flatMap(message => message.parts).find(part => part.type === "tool" && part.tool === "task"
        && "metadata" in part.state && part.state.metadata?.sessionId === props.sessionId);
      if (!cancelled && task?.type === "tool" && typeof task.state.input.prompt === "string") {
        setDelegatedBrief(task.state.input.prompt);
      }
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [childNavigationScope, props.sessionId, parentID, origin?.brief, opencodeClient, props.workspaceRoot]);
  const openChild = useCallback((id: string) => {
    const message = baseRenderedMessages.find(message => message.parts.some(part => part.type === "dynamic-tool" && isTaskToolPart(part) && taskChildSessionId(part) === id));
    const task = message?.parts.find(part => part.type === "dynamic-tool"
      && isTaskToolPart(part) && taskChildSessionId(part) === id);
    rememberChildOrigin(childNavigationScope, id, { parentId: props.sessionId, pane: props.chatPane ?? "primary",
      anchor: id, scrollTop: scrollRef.current?.scrollTop ?? 0, title: props.sessionTitle,
      messageId: message?.id,
      brief: task?.type === "dynamic-tool" && isTaskToolPart(task) ? task.input?.prompt ?? "" : "" });
    props.onOpenSubagentSession?.(id);
  }, [baseRenderedMessages, childNavigationScope, props.sessionId, props.chatPane, props.onOpenSubagentSession, props.sessionTitle]);
  const remoteHelperScope = useRemoteHelperScope();
  const openRemoteTask = useCallback((start: RemoteThreadStart) => {
    const message = baseRenderedMessages.find(message => message.parts.some(part => part.type === "dynamic-tool" && part.toolCallId === start.toolCallId));
    rememberChildOrigin(childNavigationScope, remoteSessionRouteId(start.key), { parentId: props.sessionId, pane: props.chatPane ?? "primary",
      anchor: start.key, scrollTop: scrollRef.current?.scrollTop ?? 0, title: props.sessionTitle, brief: start.prompt ?? "", messageId: message?.id });
    const tracked = useRemoteThreadStore.getState().threads[start.key];
    const enrichedStart: RemoteThreadStart = tracked
      ? {
          ...start,
          title: tracked.status?.title && tracked.status.title !== "Remote session" ? tracked.status.title : tracked.start.title !== "Task" ? tracked.start.title : start.title,
          sessionId: tracked.status?.sessionId ?? tracked.start.sessionId ?? start.sessionId,
          workspaceId: tracked.status?.workspaceId ?? tracked.start.workspaceId ?? start.workspaceId,
          computerId: tracked.status?.computerId ?? tracked.start.computerId ?? start.computerId,
        }
      : start;
    rememberRemoteHelperOrigin({ start: enrichedStart, owner: { workspaceId: props.workspaceId, sessionId: props.sessionId }, parentTitle: props.sessionTitle ?? null }, remoteHelperScope);
    props.onOpenRemoteTask?.(start.key);
  }, [baseRenderedMessages, childNavigationScope, props.sessionId, props.chatPane, props.sessionTitle, props.workspaceId, props.onOpenRemoteTask, remoteHelperScope]);
  const handleQueueDraftPersistenceRef = useRef<(() => void) | null>(null);
  handleQueueDraftPersistenceRef.current = () => {
    const state = useComposerStateStore.getState();
    const current = buildDraft(getComposerDraft(state, props.sessionId), getComposerAttachments(state, props.sessionId));
    if (hydratedDraftScopeKey === persistedDraftKey) persistDraft({ text: persistableComposerDraftText(current.text), mode: current.mode });
  };
  useLayoutEffect(() => {
    if (!parentID) return;
    return registerChildDraftPersistence(childNavigationScope, props.sessionId, () => handleQueueDraftPersistenceRef.current?.());
  }, [childNavigationScope, props.sessionId, parentID]);
  const returnToParent = useCallback(() => {
    prepareChildReturn(childNavigationScope, props.sessionId);
    props.onReturnToParent?.();
  }, [childNavigationScope, props.sessionId, props.onReturnToParent]);
  useEffect(() => {
    if (!parentID || !props.onReturnToParent || props.isControlTarget === false) return;
    const handler = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (event.key !== "Escape" && !(event.metaKey && event.key === "[")) return;
      if ([...document.querySelectorAll<HTMLElement>('[role="dialog"], [role="menu"], [role="listbox"], [data-composer-menu-open="true"]')]
        .some(element => element.getClientRects().length > 0 && !element.hasAttribute("data-closed")
          && element.getAttribute("data-state") !== "closed")) return;
      event.preventDefault();
      event.stopPropagation();
      returnToParent();
    };
    document.addEventListener("keydown", handler, true);
    return () => document.removeEventListener("keydown", handler, true);
  }, [parentID, props.onReturnToParent, props.isControlTarget, returnToParent]);
  useEffect(() => {
    const restore = consumeChildReturn(childNavigationScope, props.sessionId, props.chatPane ?? "primary");
    if (!restore) return;
    let frame = 0;
    let observer: MutationObserver | undefined;
    const restoreRow = () => {
      const element = scrollRef.current;
      if (!element) return false;
      element.scrollTop = restore.scrollTop;
      const anchor = CSS.escape(restore.anchor);
      const row = element.querySelector(`[data-subagent-session-id="${anchor}"], [data-remote-thread="${anchor}"]`);
      if (row) {
        observer?.disconnect();

        frame = requestAnimationFrame(() => row.scrollIntoView({ block: "nearest" }));
        return true;
      }
      if (restore.messageId) {
        const message = element.querySelector(`[data-message-id="${CSS.escape(restore.messageId)}"]`);
        message?.querySelector<HTMLButtonElement>('[data-testid="completed-work-rail"][aria-expanded="false"]')?.click();
      }
      return false;
    };
    frame = requestAnimationFrame(() => {
      if (restoreRow() || !scrollRef.current) return;
      observer = new MutationObserver(restoreRow);
      observer.observe(scrollRef.current, { childList: true, subtree: true });
    });
    return () => { cancelAnimationFrame(frame); observer?.disconnect(); };
  }, [childNavigationScope, props.sessionId, props.chatPane]);

  const contentRef = useRef<HTMLDivElement>(null);
  const providerNoticeVisible = !childReadOnly && (props.providerConnectedCount ?? 0) === 0;
  const sessionScroll = useSessionScrollController({
    providerNoticeVisible,
    selectedSessionId: props.sessionId,
    geometryOwner: sessionOwner,
    viewOwner: viewportRevision ? JSON.stringify([historyViewOwner, viewportRevision]) : historyViewOwner,
    submittedMessageId: submittedMessage?.owner === sessionOwner ? submittedMessage.id : null,
    historyReady: (snapshot !== null || openingHistory.previewing) && !pendingSessionLoad,
    historyComplete: hasFullHistory,
    ensureFullHistory: openingHistory.ensureFullSnapshot,
    windowReady: openingHistory.pages.ready && !openingHistory.pages.anchorPending && !pendingSessionLoad,
    historyPages: !hasFullHistory && openingHistory.pages.ready ? openingHistory.pages : undefined,
    pageForAnchor: openingHistory.pages.pageForAnchor,
    renderedMessages,
    containerRef: scrollRef,
    contentRef,
  });
  const initialScroll = openingHistory.saved;
  const messageViewport = {
    sessionKey: historyViewOwner,
    scrollRef,
    anchorMessageId: initialScroll.mode === "manual" ? initialScroll.anchor?.messageId : undefined,
    scrollTop: initialScroll.mode === "manual" ? initialScroll.scrollTop : undefined,
    scrollHeight: initialScroll.geometry?.scrollHeight,
    viewportWidth: initialScroll.geometry?.viewportWidth,
    leadingHeight: openingHistory.pages.ready ? openingHistory.pages.leadingHeight
      : initialScroll.mode === "manual" ? initialScroll.geometry?.before : undefined,
    trailingHeight: openingHistory.pages.ready ? openingHistory.pages.trailingHeight
      : initialScroll.mode === "manual" ? initialScroll.geometry?.after : undefined,
    historyComplete: hasFullHistory,
    revealAll: findOwned,
    stickyBottom: () => getSessionScrollState(useSessionScrollStore.getState().sessions, props.sessionId, sessionOwner).mode === "stickyBottom",
    onReady: sessionScroll.refresh,
  };

  const handleFindBeforeJump = useCallback(() => {
    sessionScroll.markScrollGesture(scrollRef.current);
  }, [sessionScroll.markScrollGesture]);

  const handleFindSurfaceInteraction = useCallback(() => {
    setFindLastFocused(props.sessionId);
  }, [props.sessionId, setFindLastFocused]);

  const handleFindShortcut = useEffectEvent((event: KeyboardEvent) => {
    const isMac = typeof navigator !== "undefined" && /Mac/i.test(navigator.platform);
    const mod = isMac ? event.metaKey : event.ctrlKey;
    if (!mod || event.shiftKey || event.altKey || event.key?.toLowerCase() !== "f") return;

    event.preventDefault();
    if (resolveFindOwnerSessionId() === props.sessionId) {
      props.onFindShortcut?.();
      useSessionFindStore.getState().openFind({ sessionId: props.sessionId });
    }
  });

  useEffect(() => {
    const handler = (event: KeyboardEvent) => handleFindShortcut(event);
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  useEffect(() => {
    const state = useSessionFindStore.getState();
    if (state.open && state.sessionId && state.sessionId !== props.sessionId && !isSessionSurfaceMounted(state.sessionId)) {
      state.closeFind();
    }
  }, [props.sessionId]);

  const sessionIdRef = useRef(props.sessionId);
  useEffect(() => {
    sessionIdRef.current = props.sessionId;
  }, [props.sessionId]);
  useEffect(() => () => {
    const state = useSessionFindStore.getState();
    if (state.sessionId === sessionIdRef.current) {
      state.closeFind();
    }
  }, []);

  const handleMessageListDispatchAction = useCallback((action: DispatchAction) => {
    if (action.target === "gateway" && props.onConnectFailedModel) {
      props.onConnectFailedModel(action.authorization);
      return;
    }
    props.onOpenSettingsSection?.(action.target === "settings" ? action.section : "providers");
  }, [props.onConnectFailedModel, props.onOpenSettingsSection]);

  const handleMessageListSetPrompt = useCallback((prompt: string) => {
    void typeComposerText(prompt);
  }, [typeComposerText]);

  const latestAgentProposalId = useMemo(() => {
    if (!extensionOwnsSession) return null;
    return visibleMessages.flatMap((message) => message.role === "assistant" ? personalAgentProposalsInParts(message.parts) : [])
      .at(-1)?.toolCallId ?? null;
  }, [extensionOwnsSession, visibleMessages]);
  const AgentProposalCard = extensions.ProposalCard;
  const renderAgentProposal = useCallback((part: DynamicToolUIPart) => (
    <AgentProposalCard
      sessionId={props.sessionId}
      workspaceId={props.workspaceId}
      part={part}
      latest={latestAgentProposalId === null || latestAgentProposalId === part.toolCallId}
      readOnly={childReadOnly || archived || !archiveStateKnown || archiveHeld}
      setPrompt={handleMessageListSetPrompt}
      submitPrompt={sendInlinePrompt}
      submitPromptDisabled={sessionModelUnavailable || sessionModelPending || model.transitionState !== "idle"}
    />
  ), [AgentProposalCard, archived, archiveStateKnown, archiveHeld, handleMessageListSetPrompt, latestAgentProposalId, model.transitionState, props.sessionId, props.workspaceId, sendInlinePrompt, sessionModelPending, sessionModelUnavailable]);

  const resumeGuardRef = useRef(createSingleFlight());
  const [resuming, setResuming] = useState(false);
  const handleResumeInterrupted = useCallback(async (recoveryPrompt: string, confirmedRejection?: ProviderRejection, retrySource?: object) => {
    if (archived || !archiveStateKnown || sessionWorkHeld(props.opencodeBaseUrl, props.sessionId)) return;
    if (warnBeforeResend({ kind: "resume", prompt: recoveryPrompt, rejection: confirmedRejection })) return;
    await resumeGuardRef.current.run(async () => {
      const messageID = createPromptMessageID();
      dispatchQueuedDrain(props.sessionId, { type: "user_retry" });
      if (!claimQueuedSend(props.sessionId, messageID, true)) return;
      setResuming(true);
      try {
        await sendDraft({
          messageId: messageID,
          mode: "prompt",
          parts: [{ type: "text", text: recoveryPrompt }],
          attachments: [],
          text: recoveryPrompt,
        }, messageID, undefined, {
          retryFrom: retrySource && { source: retrySource, kind: "resume" },
          captureRetry: (failure) => failure.presentation?.recoveryPrompt === null ? undefined : { kind: "resume", prompt: recoveryPrompt },
        });
      } catch {
      } finally {
        setResuming(false);
      }
    });
  }, [archived, archiveStateKnown, props.opencodeBaseUrl, props.sessionId, sendDraft, warnBeforeResend]);
  const checkOutcome = useCallback(async () => {
    const startedAt = Date.now();
    try {
      const [result, statusResult] = await Promise.all([snapshotQuery.refetch(), opencodeClient.session.status()]);
      if (activeSessionOwnerRef.current !== sessionOwner) return;
      if (result.isError || result.data?.session.id !== props.sessionId) throw new Error("Missing history");
      const probed = unwrap(statusResult)[props.sessionId] ?? IDLE_STATUS;
      seedSessionStatus(props.workspaceId, props.sessionId, probed, {
        snapshotStartedAt: startedAt, engine: isOpencodeV2BaseUrl(props.opencodeBaseUrl) ? "v2" : "v1",
      });
      if (probed.type === "idle") {
        const last = result.data.messages.findLast(message => message.info.role === "user");
        if (!last || !hasTerminalSessionReply(result.data.messages, props.sessionId, last.info.id)) {
          toast.info("No reply yet. Nothing was resent.");
        }
      }
    } catch {
      if (activeSessionOwnerRef.current === sessionOwner) toast.error("Couldn’t check this chat. Nothing was resent.");
    }
  }, [snapshotQuery.refetch, opencodeClient, props.sessionId, props.workspaceId, props.opencodeBaseUrl, sessionOwner]);
  const recoveryWritable = !childReadOnly && !archived && archiveStateKnown && !archiveHeld;
  const canRetryFailedTurn = recoveryWritable && status === "ready" && !chatStreaming && !resuming && !sessionModelPending
    && !admissionOutcomeUnresolved && !props.activePermission && !props.activeQuestion
    && queuedDrainState.phase.kind !== "admission_unknown";
  const retryDirect = canRetryFailedTurn && (retryOwner === "direct" || retryOwner === "gateway-direct") && directRetry
    ? directRetry.kind === "draft" ? () => { void handleSend(undefined, false, directRetry); }
      : () => { void handleResumeInterrupted(directRetry.prompt, directRetry.rejection, directRetry); }
    : undefined;
  const gatewayPrompt = usageError?.presentation?.recoveryPrompt;
  const liveModelOptions = useModelPickerCatalogStore(state => state.bySession[props.sessionId]?.options);
  const failed = retryOwner === "direct" ? error?.presentation : retryOwner === "transcript" ? usageError?.presentation : null;
  const failedTurn = retryOwner === "direct" ? directRetry : usageError?.message.id;
  const choice = canRetryFailedTurn && failed?.gatewayFailure && !directRetry?.rejection
    && !(directRetry?.kind === "draft" && directRetry.persistent)
    ? recoveryChoice(failed, liveModelOptions ?? props.modelOptions ?? [], sessionModel.selectedModel) : null;
  const continueWith = useModelContinuation(choice && failedTurn && props.resolveModelAvailability?.(choice.model).status !== "unavailable"
    ? {
      owner: sessionOwner, turn: failedTurn, selected: sessionModel.selectedModel, target: choice.model, select: handleModelChange,
      send: () => {
        if (activeSessionOwnerRef.current !== sessionOwner || getQueuedDrainState(props.sessionId).phase.kind === "admission_unknown") return;
        if (retryOwner === "direct") retryDirect?.();
        else if (gatewayPrompt) void handleResumeInterrupted(gatewayPrompt, undefined, usageError?.message);
      },
    } : null);
  const retryGatewayError = retryOwner === "gateway-direct" ? retryDirect
    : canRetryFailedTurn && retryOwner === "gateway-transcript" && gatewayPrompt ? () => { void handleResumeInterrupted(gatewayPrompt, undefined, usageError?.message); } : undefined;

  const runCommandGuardRef = useRef(createSingleFlight());
  const handleRunCommand = useCallback((command: string) => {
    if (archived || !archiveStateKnown || sessionWorkHeld(props.opencodeBaseUrl, props.sessionId)) return;
    void runCommandGuardRef.current.run(async () => {
      const messageID = createPromptMessageID();
      dispatchQueuedDrain(props.sessionId, { type: "user_retry" });
      if (!claimQueuedSend(props.sessionId, messageID, true)) return;
      try {
        const draft = commandDraft(command, messageID, opencodeClient, props.opencodeBaseUrl);
        const result = await sendDraft(draft, messageID);
        if (draft.mode !== "shell" || !isOpencodeV2Client(opencodeClient)) return;
        if (result.outcome !== "sent" && result.outcome !== "accepted") return;
        unwrap(await opencodeClient.addSessionNote({
          sessionID: props.sessionId,
          id: createPromptMessageID(),
          text: ranCommandNote(command),
          description: "Continue from the command",
          metadata: { source: RAN_COMMAND_NOTE_SOURCE },
          resume: true,
        }));
      } catch (nextError) {
        setError({ message: nextError instanceof Error ? nextError.message : String(nextError) });
      }
    });
  }, [archived, archiveStateKnown, opencodeClient, props.opencodeBaseUrl, props.sessionId, sendDraft, setError]);

  useEffect(() => {
    const refreshConnectionInventory = () => {
      clearCloudInventoryCache();
      setToolSkills((current) => current.filter((skill) => skill.origin !== "openwork-connect"));
      setToolMcpServers((current) => current.filter((server) => server.origin !== "openwork-connect"));
      setToolMcpStatuses((current) => Object.fromEntries(
        Object.entries(current).filter(([key]) => !key.startsWith("openwork-connect:")),
      ));
    };
    const refreshImportedPlugins = () => {
      void listImportedPlugins();
    };
    window.addEventListener(denSettingsChangedEvent, refreshConnectionInventory);
    window.addEventListener(CLOUD_INVENTORY_CHANGED_EVENT, refreshImportedPlugins);
    return () => {
      window.removeEventListener(denSettingsChangedEvent, refreshConnectionInventory);
      window.removeEventListener(CLOUD_INVENTORY_CHANGED_EVENT, refreshImportedPlugins);
    };
  }, []);

  const handleMcpReconnect = useCallback(async (
    action: ChatToolReconnectAction,
    onProgress: (progress: ChatToolReconnectProgress) => void,
    isCurrent: () => boolean = () => true,
  ): Promise<ChatToolReconnectResult> => {
    if (!isCurrent()) throw new Error("This connection request is no longer pending.");
    const settings = readDenSettings();
    const token = settings.authToken?.trim() ?? "";
    const organizationId = settings.activeOrgId?.trim() ?? "";
    if (!token || !organizationId) {
      props.onOpenConnect();
      throw new Error("Sign in to OpenWork Cloud, then try reconnecting again.");
    }

    const scope: ChatMcpReconnectScope = {
      baseUrl: settings.baseUrl,
      token,
      organizationId,
    };
    const currentScope = (): ChatMcpReconnectScope => {
      const current = readDenSettings();
      return {
        baseUrl: current.baseUrl,
        token: current.authToken?.trim() ?? "",
        organizationId: current.activeOrgId?.trim() ?? "",
      };
    };
    try {
      const denClient = createDenClient({ baseUrl: settings.baseUrl, token });
      const isAuthorizationCurrent = () => isCurrent() && isChatMcpReconnectScopeCurrent(scope, currentScope());
      const connectionAuthentication = extensions.connectionAuthentication?.get(action.connectionId);
      if (connectionAuthentication) {
        return connectionAuthentication.authenticate({ client: denClient, baseUrl: settings.baseUrl, organizationId,
          isCurrent: isAuthorizationCurrent, onProgress, openUrl: openDesktopUrl });
      }
      const result = await authenticateChatConnection({
        connectionId: action.connectionId,
        connectionName: action.connectionName,
        listConnections: () => denClient.listMcpConnections(organizationId, "usable"),
        startConnect: () => denClient.startMcpConnectionConnect(organizationId, action.connectionId),
        connectPersonalKey: () => openMemberApiKeyDialog(action.connectionId, { connectionName: action.connectionName, replacing: action.label === "Replace key" }),
        openUrl: openDesktopUrl,
        isCurrent: isAuthorizationCurrent,
        onProgress,
      });
      if (!isAuthorizationCurrent()) throw new Error("The connection request or account changed.");
      void refreshOrgMcpConnections();
      recordInspectorEvent("mcp.chat_reconnect.completed", {
        workspaceId: props.workspaceId,
        sessionId: props.sessionId,
        connectionId: action.connectionId,
      });
      return result;
    } catch (error) {
      recordInspectorEvent("mcp.chat_reconnect.failed", {
        workspaceId: props.workspaceId,
        sessionId: props.sessionId,
        connectionId: action.connectionId,
        errorType: error instanceof Error ? error.name : "unknown",
      });
      throw error;
    }
  }, [extensions.connectionAuthentication, props.onOpenConnect, props.sessionId, props.workspaceId, refreshOrgMcpConnections]);

  const handleMcpReopenAuthorization = useCallback(async (
    action: ChatToolReconnectAction,
    authorizeUrl: string,
    isCurrent: () => boolean = () => true,
  ) => {
    if (!isCurrent()) throw new Error("This connection request is no longer pending.");
    await openDesktopUrl(authorizeUrl);
    if (!isCurrent()) throw new Error("This connection request is no longer pending.");
    recordInspectorEvent("mcp.chat_reconnect.authorization_reopened", {
      workspaceId: props.workspaceId,
      sessionId: props.sessionId,
      connectionId: action.connectionId,
    });
  }, [props.sessionId, props.workspaceId]);

  const nativeConnectionCandidate = props.respondQuestion && props.draftScope && props.isControlTarget && !archived && archiveStateKnown && !archiveHeld
    ? nativeChatConnectionDecision({ question: props.activeQuestion, owner: sessionOwner, sessionId: props.sessionId, messages: baseRenderedMessages })
    : null;
  const nativeConnectionRequest = nativeConnectionCandidate
    && extensions.connectionAuthentication?.get(nativeConnectionCandidate.connectionId)?.enabled !== false ? nativeConnectionCandidate : null;
  const connectionContextRef = useRef({ owner: sessionOwner, messages: baseRenderedMessages, request: nativeConnectionRequest, respond: props.respondQuestion });
  connectionContextRef.current = { owner: sessionOwner, messages: baseRenderedMessages, request: nativeConnectionRequest, respond: props.respondQuestion };
  const getConnectionDecision = useCallback((toolCallId: string): ChatConnectionDecisionBinding | null => {
    const request = connectionContextRef.current.request;
    if (!request || request.toolCallId !== toolCallId) return null;
    const account = readDenSettings();
    const isCurrent = () => {
      const context = connectionContextRef.current;
      const currentAccount = readDenSettings();
      return account.baseUrl === currentAccount.baseUrl && account.authToken === currentAccount.authToken
        && account.activeOrgId === currentAccount.activeOrgId && context.owner === sessionOwner
        && isCurrentChatConnectionDecision(request, context.owner, props.sessionId, context.messages);
    };
    const isPending = () => isCurrent() && connectionContextRef.current.request?.requestId === request.requestId
      && connectionContextRef.current.request.connectionId === request.connectionId;
    if (!isPending()) return null;
    return {
      request,
      isPending,
      respond: async response => {
        const respond = connectionContextRef.current.respond;
        if (!isPending() || !respond) throw new Error("This connection request is no longer pending.");
        const reply = respond(request.requestId, [[response.outcome === "connected" ? "Authenticate" : "Skip"]]);
        if (!reply) throw new Error("The question reply was not acknowledged.");
        await reply;
        if (!isCurrent()) throw new Error("The active conversation or account changed.");
      },
    };
  }, [props.sessionId, sessionOwner, props.activeQuestion, props.respondQuestion, baseRenderedMessages, props.isControlTarget, props.draftScope, archived, archiveStateKnown, archiveHeld]);
  const threadQuestion = composerQuestionForConnectionDecision(props.activeQuestion, nativeConnectionRequest);
  const answeringThreadQuestion = threadQuestion?.sessionID === props.sessionId;
  dismissThreadQuestionBeforeSendRef.current = answeringThreadQuestion;
  answerThreadQuestionRef.current = inlineQuestionFlow && answeringThreadQuestion && threadQuestion && !threadQuestion.form && props.respondQuestion
    && typedQuestionAnswers(threadQuestion.id, threadQuestion.questions, "")
    ? async (text) => {
      const answers = typedQuestionAnswers(threadQuestion.id, threadQuestion.questions, text);
      if (!answers) return;
      inlineQuestionFlow.onUsed();
      await props.respondQuestion?.(threadQuestion.id, answers);
    } : null;
  const threadQuestionCard = threadQuestion ? (
    <div data-composer-interaction="question" className="mx-auto w-full max-w-3xl px-2 md:px-10">
      {threadQuestion.form ? (
        <AgentFormCard
          key={threadQuestion.id}
          form={threadQuestion.form}
          busy={props.questionReplyBusy ?? false}
          onReply={(answers) => {
            void Promise.resolve(props.respondQuestion?.(threadQuestion.id, answers)).catch(() => {});
          }}
          onDismiss={props.respondQuestion ? () => {
            void Promise.resolve(props.respondQuestion?.(threadQuestion.id, null)).catch(() => {});
          } : undefined}
        />
      ) : (
        <QuestionPanel
          key={threadQuestion.id}
          variant="thread"
          inlineFlow={inlineQuestionFlow}
          questions={threadQuestion.questions}
          busy={props.questionReplyBusy ?? false}
          requestId={threadQuestion.id}
          onReply={(answers) => props.respondQuestion?.(threadQuestion.id, answers)}
          onDismiss={props.respondQuestion ? () => {
            void Promise.resolve(props.respondQuestion?.(threadQuestion.id, null)).catch(() => {});
          } : undefined}
        />
      )}
    </div>
  ) : null;
  const computerRequest = useComputerRequest(props.sessionId);
  const continueAfterConnectionRef = useRef({ status, messages: baseRenderedMessages, asking: Boolean(props.activeQuestion) });
  continueAfterConnectionRef.current = { status, messages: baseRenderedMessages, asking: Boolean(props.activeQuestion) };
  const fileRequest = !props.client && props.readPromptBindingRevision && props.isControlTarget && recoveryWritable && !childReadOnly
    ? waitingFileRequest(baseRenderedMessages) : null;
  const activeFileRequest = useRef(fileRequest);
  activeFileRequest.current = fileRequest;
  const continueFileTask: ContinueFileTask = async (messageId, revision, current) => {
    const canContinue = () => current() && autoSubmissionRef.current.mounted && activeSessionOwnerRef.current === sessionOwner
      && autoSubmissionRef.current.model === modelRefKey(sessionModel.selectedModel)
      && activeFileRequest.current === messageId && !continueAfterConnectionRef.current.asking;
    if (!canContinue() || continueAfterConnectionRef.current.status !== "ready" || sessionModelPending
      || sessionModelUnavailable || pendingSendsRef.current.size || sessionWorkHeld(props.opencodeBaseUrl, props.sessionId)) return false;
    const id = createPromptMessageID();
    const text = "Continue the file task from my last request on the selected computer. Check what already finished and don’t repeat completed actions.";
    dispatchQueuedDrain(props.sessionId, { type: "user_retry" });
    if (!claimQueuedSend(props.sessionId, id, true)) return false;
    const result = await sendDraft({ messageId: id, mode: "prompt", text, parts: [{ type: "text", text }], attachments: [] },
      id, undefined, { delivery: { delivery: "queue", expectedBindingRevision: revision, continueAfterMessageId: messageId, canContinue } });
    return result.outcome === "sent" || result.outcome === "accepted";
  };
  const continueAfterConnection = useCallback((toolCallId: string, prompt?: string) => {
    const context = continueAfterConnectionRef.current;
    if (context.status !== "ready" || context.asking || !isLatestTurnToolCall(context.messages, toolCallId)) return;
    void handleResumeInterrupted(prompt ?? CHAT_CONNECTION_CONTINUE_PROMPT);
  }, [handleResumeInterrupted]);
  const computerContinued = useComputerStore((state) => state.continued[props.sessionId] ?? 0);
  const handledComputerContinue = useRef(computerContinued);
  useEffect(() => {
    if (computerContinued === handledComputerContinue.current) return;
    handledComputerContinue.current = computerContinued;
    const context = continueAfterConnectionRef.current;
    if (context.status !== "ready" || context.asking) return;
    void handleResumeInterrupted(COMPUTER_CONTINUE_PROMPT);
  }, [computerContinued, handleResumeInterrupted]);

  const handleRevertToUserMessage = useCallback((messageId: string) => {
    if (archived || !archiveStateKnown || sessionWorkHeld(props.opencodeBaseUrl, props.sessionId)) return;
    void openingHistory.runWithFullSnapshot((full) => {
      queryClient.setQueryData(snapshotQueryKey, full);
      return props.onRevertToMessage?.(messageId, props.sessionId);
    }, { fresh: true })
      .catch((error) => setError(parseSessionError(error)));
  }, [archived, archiveStateKnown, openingHistory.runWithFullSnapshot, props.onRevertToMessage, props.opencodeBaseUrl, props.sessionId, queryClient, snapshotQueryKey, setError]);

  const branchAction = useSessionBranchAction(sessionOwner);
  const forkingMessageId = branchAction?.status === "pending" ? branchAction.messageId : undefined;
  useEffect(() => {
    if (branchAction?.status === "failed") setError(parseSessionError(branchAction.error));
  }, [branchAction, setError]);
  const branchOwnerRef = useRef<{ owner: string; controlTarget: boolean } | null>(null);
  if (branchOwnerRef.current?.owner !== sessionOwner || branchOwnerRef.current.controlTarget !== props.isControlTarget) {
    branchOwnerRef.current = { owner: sessionOwner, controlTarget: props.isControlTarget };
  }
  useEffect(() => {
    branchOwnerRef.current ??= { owner: sessionOwner, controlTarget: props.isControlTarget };
    return () => { branchOwnerRef.current = null; };
  }, []);
  const handleForkAtMessage = useCallback((messageId: string) => {
    const fork = props.onForkAtMessage;
    if (!fork) return;
    setError(null);
    const owner = branchOwnerRef.current;
    const isCurrent = () => branchOwnerRef.current === owner;
    return runSessionBranchAction(sessionOwner, messageId, () => openingHistory.runWithFullSnapshot((full) => {
      if (!isCurrent()) return;
      return fork(resolveForkBoundaryId(full.messages.map(({ info }) => info), messageId), props.sessionId, isCurrent);
    }, { fresh: true })).catch(() => {
    });
  }, [openingHistory.runWithFullSnapshot, props.onForkAtMessage, props.sessionId, sessionOwner, setError]);

  const handleEditUserMessage = useCallback((messageId: string, text: string, sent?: SentMessageDraft) => {
    if (archived) return;
    if (sent) {
      setComposerMentions(props.sessionId, { ...mentions, ...sent.mentions });
      setComposerPasteParts(props.sessionId, sent.pasteParts);
    }
    void typeComposerText(text, messageId);
  }, [archived, mentions, props.sessionId, setComposerMentions, setComposerPasteParts, typeComposerText]);

  const handleRestoreRevertedSession = useCallback(() => {
    if (archived || !archiveStateKnown || sessionWorkHeld(props.opencodeBaseUrl, props.sessionId)) return;
    if (!props.onRestoreRevertedSession || restoringRevertedMessages) return;
    setRestoringRevertedMessages(true);
    void openingHistory.runWithFullSnapshot((full) => {
      queryClient.setQueryData(snapshotQueryKey, full);
      return props.onRestoreRevertedSession?.(props.sessionId);
    }, { fresh: true })
      .catch((error) => setError(parseSessionError(error)))
      .finally(() => {
        if (activeSessionOwnerRef.current === sessionOwner) setRestoringRevertedMessages(false);
      });
  }, [archived, archiveStateKnown, openingHistory.runWithFullSnapshot, props.onRestoreRevertedSession, props.opencodeBaseUrl, props.sessionId, queryClient, snapshotQueryKey, restoringRevertedMessages, sessionOwner, setError]);

  const sessionScrollTopControlAction = useMemo<OpenworkControlAction>(() => ({
    id: "session.scroll_top",
    label: "Go to the top of the session",
    description: "Scroll the visible session transcript to the first messages.",
    effects: { data: "read", ui: "focus", external: false },
    sideEffect: "none",
    execute: async () => {
      const completed = await sessionScroll.scrollToTop();
      return completed ? { ok: true, position: "top" } : { ok: false, error: "Session navigation was cancelled" };
    },
  }), [sessionScroll.scrollToTop]);
  useControlAction(props.isControlTarget ? sessionScrollTopControlAction : null);

  const sessionScrollBottomControlAction = useMemo<OpenworkControlAction>(() => ({
    id: "session.scroll_bottom",
    label: "Go to the bottom of the session",
    description: "Scroll the visible session transcript to the newest messages and composer area.",
    effects: { data: "none", ui: "focus", external: false },
    sideEffect: "none",
    execute: () => {
      sessionScroll.jumpToLatest("smooth");
      return { ok: true, position: "bottom" };
    },
  }), [sessionScroll.jumpToLatest]);
  useControlAction(props.isControlTarget ? sessionScrollBottomControlAction : null);

  const sessionLatestMessageControlAction = useMemo<OpenworkControlAction>(() => ({
    id: "session.latest_message",
    label: "Read the latest session message",
    description: "Return the latest visible message in the current session transcript.",
    kind: "query",
    effects: { data: "read", ui: "none", external: false },
    sideEffect: "none",
    execute: () => {
      const message = renderedMessages[renderedMessages.length - 1];
      if (!message) return { ok: false, error: "No messages are visible in this session" };
      return {
        ok: true,
        sessionId: props.sessionId,
        index: renderedMessages.length - 1,
        role: message.role,
        text: messageToReadableText(message),
      };
    },
  }), [props.sessionId, renderedMessages]);
  useControlAction(props.isControlTarget ? sessionLatestMessageControlAction : null);

  const sessionReadTranscriptControlAction = useMemo<OpenworkControlAction>(() => ({
    id: "session.read_transcript",
    label: "Read the current session transcript",
    description: "Return the last messages of the session on screen (the current one only) as readable text, with its session ID and message count. To read any other session, use session.read with its sessionId.",
    kind: "query",
    effects: { data: "read", ui: "none", external: false },
    sideEffect: "none",
    args: [{ name: "count", type: "number", required: false, description: "Number of recent messages to return, from 1 to 30. Defaults to 10." }],
    execute: (args) => {
      const count = typeof args === "object" && args !== null && "count" in args && typeof (args as { count?: unknown }).count === "number"
        ? Math.min(Math.max(1, (args as { count: number }).count), 30)
        : 10;
      const total = renderedMessages.length;
      const slice = renderedMessages.slice(-count);
      if (!slice.length) return { ok: false, error: "No messages in this session" };
      return {
        ok: true,
        sessionId: props.sessionId,
        messageCount: total,
        historyComplete: hasFullHistory,
        includesNewest: hasFullHistory || openingHistory.pages.ready && !openingHistory.pages.hasNewer,
        returned: slice.length,
        messages: slice.map((message, index) => ({
          index: total - slice.length + index,
          role: message.role,
          text: messageToReadableText(message),
        })),
      };
    },
  }), [props.sessionId, renderedMessages, hasFullHistory, openingHistory.pages.ready, openingHistory.pages.hasNewer]);
  useControlAction(props.isControlTarget ? sessionReadTranscriptControlAction : null);

  const [testing, setTesting] = useState<string | null>(null);
  const testTarget = sessionModel.selectedModel;
  const testScope = JSON.stringify([sessionOwner, testTarget.providerID, testTarget.modelID]);
  const openTest = useCallback(() => setTesting(testScope), [testScope]);
  const canTest = recoveryWritable && props.onTestProvider && !gatewaySelected && !isAutoModel(testTarget)
    && !/^(?:ipr_|lpr_|openwork(?:-|$)|claude-agent$)/i.test(testTarget.providerID);
  const directErrorCard = error && !hideDirectGatewayError && !admissionOutcomeUnresolved && queuedDrainState.phase.kind !== "admission_unknown" ? <SessionErrorCard
    developerMode={props.developerMode}
    error={error}
    onDismiss={handleDismissError}
    onRetry={retryDirect}
    retryLabel={directRetry?.rejection ? "Send anyway" : directRetry?.kind === "resume" ? "Retry task" : directRetry?.persistent ? "Retry with " + (directRetry.persistent.label ?? "Persistent") : "Retry sending"}
    onChangeModel={recoveryWritable ? handleModelChange : undefined}
    onOpenModelPicker={recoveryWritable ? handleOpenModelPicker : undefined}
    dispatchAction={recoveryWritable ? handleMessageListDispatchAction : undefined}
  /> : null;
  const showDirectErrorAboveTranscript = Boolean(directErrorCard && (snapshot?.messages.length || renderedMessages.length));

  const transcript = (
      <div className="relative min-h-0 flex-1">
        <div
          ref={attachViewport}
          data-thread-scroll
          tabIndex={0}
          onWheel={(event) => {
            sessionScroll.markScrollGesture(event.target);
          }}
          onTouchStart={(event) => {
            sessionScroll.markScrollGesture(event.target);
          }}
          onTouchMove={(event) => {
            sessionScroll.markScrollGesture(event.target);
          }}
          onPointerDown={(event) => {
            if (event.target !== event.currentTarget) return;
            sessionScroll.markScrollGesture(event.currentTarget);
          }}
          onScroll={sessionScroll.handleScroll}
          className={cn("absolute inset-0 overflow-x-hidden overflow-y-auto overscroll-y-contain touch-pan-y px-3 pb-4 pt-4 [scrollbar-gutter:stable] sm:px-5",
            !isDesktopRuntime() && "max-lg:[mask-image:linear-gradient(to_bottom,transparent,black_1rem)]")}
        >
          <div ref={contentRef} className="mx-auto w-full max-w-[720px]">
            {findOwned ? <div aria-hidden className="h-12" /> : null}
            {queuedDrainState.phase.kind === "admission_unknown" ? (
              <TaskRecovery state="paused" title="Couldn’t confirm your message was received"
                description="It may already be running. Check before sending again."
                actions={<PublicPart path="chat.recovery.check" value={{ disabled: stopping }}>
                  <Button variant="ghost" size="xs" disabled={stopping} onClick={() => void checkUnknownAdmission(true)}>Check status</Button>
                </PublicPart>} />
            ) : null}
            {revertMessageId ? (
              <RevertedMessagesBanner
                hiddenCount={revertedMessageCount}
                restoring={restoringRevertedMessages}
                onRestore={handleRestoreRevertedSession}
              />
            ) : null}
            {showDirectErrorAboveTranscript ? directErrorCard : null}
            {parentID && delegatedBrief ? (
              <Collapsible key={props.sessionId} defaultOpen={false} className="px-2 py-2 text-sm text-muted-foreground" data-child-brief>
                <CollapsibleTrigger className="cursor-pointer hover:text-foreground">Original task</CollapsibleTrigger>
                <CollapsibleContent className="pt-2 whitespace-pre-wrap">{delegatedBrief}</CollapsibleContent>
              </Collapsible>
            ) : null}
            <SessionHistoryBoundary owner={sessionOwner} pending={pendingSessionLoad}
              failed={Boolean(openingHistory.openingError) || snapshotQuery.isError && !snapshotQuery.isFetching} saved={initialScroll}>
            {renderedMessages.length === 0 && effectiveActivityStatus !== "idle" && !error ? (
              <div role="status" className="px-2 py-1 text-sm text-muted-foreground md:px-10">
                <span className="ow-text-shimmer">{getSessionActivityStatusLabel(effectiveActivityStatus)}</span>
              </div>
            ) : renderedMessages.length === 0 && snapshot?.messages.length === 0 && directErrorCard ? (
              directErrorCard
            ) : props.chatPane === "secondary" && snapshot && renderedMessages.length === 0 ? (
              null
            ) : (
              <>
              {snapshot && renderedMessages.length === 0 ? <extensions.Greeting sessionId={props.sessionId} setPrompt={handleMessageListSetPrompt} /> : null}
              <DevProfiler id="MessageList">
                <OpenTargetProvider
                  client={props.client ?? undefined}
                  workspaceId={props.workspaceId}
                  workspaceRoot={props.workspaceRoot}
                  sessionId={props.sessionId}
                  isLocalWorkspace={fileOriginForRuntime({ desktop: isDesktopRuntime(), serverUrl: props.client?.baseUrl, sandboxBackend: props.sandboxBackend }) === "local"}
                  openTargets={verifiedOpenTargets}
                  sessionFileEvidence={sessionFileEvidence}
                  fileActionController={fileActionController}
                  onOpenTarget={handleOpenTarget}
                >
                  <EnvironmentVariableProvider
                    client={props.client ? props.environmentClient ?? props.client : null}
                    runtimeKey={props.environmentRuntimeKey}
                    onApplyChanges={props.client ? props.onApplyEnvironmentChanges : undefined}
                  >
                    <MessageListProvider
                      fileActionController={fileActionController}
                      uiStateOwner={props.draftScope ? sessionOwner : null}
                      client={props.client ?? undefined}
                      mcpAppEngine={isOpencodeV2BaseUrl(props.opencodeBaseUrl) ? "v2" : "v1"}
                      readOnly={childReadOnly || archived || !archiveStateKnown || archiveHeld}
                      userLinkParser={composerPasteLinks ? parseUserMarkdownLinks : undefined}
                      portableReplyCopy={portableReplyCopy}
                      renderTaskOutcome={taskOutcomeFeedbackEnabled && local.prefs.analyticsEnabled ? renderTaskOutcome : undefined}
                      waitingFollowUpIds={waitingFollowUpIds}
                      workspaceId={props.workspaceId}
                      sessionId={props.sessionId}
                      showThinking={showThinking}
                      highlightQuery={findHighlightQuery}
                      developerMode={props.developerMode}
                      displaySuggestions={!childReadOnly && !archived && !extensionOwnsSession && shellConfig.starterCards && snapshot !== null && snapshot.messages.length === 0}
                      renderAgentProposal={extensions.proposalCards ? renderAgentProposal : undefined}
                      automationCards={extensions.automationCards}
                      automationPrompt={automationPrompt}
                      providerConnectedCount={props.providerConnectedCount ?? 0}
                      connectorIdentities={connectorIdentities}
                      syncDegraded={runSyncHealth.degraded}
                      dispatchAction={handleMessageListDispatchAction}
                      setPrompt={handleMessageListSetPrompt}
                      onRevertToUserMessage={handleRevertToUserMessage}
                      onForkAtMessage={handleForkAtMessage}
                      forkingMessageId={forkingMessageId}
                      onEditUserMessage={handleEditUserMessage}
                      onOpenSubagentSession={openChild}
                      onOpenRemoteTask={props.onOpenRemoteTask ? openRemoteTask : undefined}
                      onStopSubagentSession={archived || childReadOnly ? undefined : stopSubagent}
                      composerSubagentToolCallIds={subagentTrackerToolCallIds}
                      onResumeInterrupted={canRetryFailedTurn && retryOwner === "transcript" ? (prompt) => handleResumeInterrupted(prompt, undefined, usageError?.message) : undefined}
                      onRunCommand={!childReadOnly && !archived && archiveStateKnown && !archiveHeld ? handleRunCommand : undefined}
                      onOpenLibraryDetail={props.onOpenLibraryDetail}
                      onMcpReconnect={handleMcpReconnect}
                      onMcpReopenAuthorization={handleMcpReopenAuthorization}
                      getConnectionDecision={getConnectionDecision}
                      continueAfterConnection={archived ? undefined : continueAfterConnection}
                      inlineQuestionFlow={inlineQuestionFlowEnabled}
                      connectionQuestionToolCallId={nativeConnectionRequest?.questionToolCallId ?? null}
                    >
                      <SkillSharingProvider
                        key={JSON.stringify([props.workspaceId, props.sessionId])}
                        messages={visibleMessages}
                        active={!archived && archiveStateKnown && !archiveHeld && Boolean(props.onOpenLibraryDetail)}
                      >
                        <SandboxActivityContext.Provider value={sandboxActivity}>
                          <ActivityLayoutContext.Provider value={compactActivity ? compactActivityLayout : null}>
                            <ChatMedia>
                              <MessageList
                                messageIdReplacements={pendingReconciliation.messageIdReplacements}
                                viewport={messageViewport}
                                messages={visibleMessages}
                                runningJobs={archived ? NO_RUNNING_JOBS : runningJobs}
                                hideBackgroundAgentsBanner={showLocalSubagentTracker}
                                sessionErrorHandled={hideGatewayError || hideDirectGatewayError || showDirectErrorAboveTranscript}
                                status={status}
                                activityStatus={effectiveActivityStatus}
                                retryStatus={liveStatus.type === "retry" ? liveStatus : null}
                                syncHealth={runSyncHealth}
                                trailing={threadQuestionCard}
                                trailingWaitsForPerson={Boolean(threadQuestion?.tool)}
                              />
                            </ChatMedia>
                          </ActivityLayoutContext.Provider>
                        </SandboxActivityContext.Provider>
                      </SkillSharingProvider>
                    </MessageListProvider>
                  </EnvironmentVariableProvider>
                </OpenTargetProvider>
              </DevProfiler>
              <extensions.TranscriptFooter sessionId={props.sessionId} />
              </>
            )}
            </SessionHistoryBoundary>
            {renderedMessages.length === 0 ? threadQuestionCard : null}
            {!archived && admissionOutcomeUnresolved && queuedDrainState.phase.kind !== "admission_unknown" && renderedMessages.length > 0 ? (
              <AdmissionOutcomeUnknownCard
                checking={snapshotQuery.isFetching}
                onCheck={() => void checkOutcome()}
              />
            ) : null}
          </div>
        </div>
        <SessionScrollOverlay
          sessionId={props.sessionId}
          owner={sessionOwner}
          isStreaming={chatStreaming}
          onJumpToLatest={sessionScroll.jumpToLatest}
          mobileTurnFullyVisible={sessionScroll.mobileTurnFullyVisible}
          onJumpToStartOfMessage={sessionScroll.jumpToStartOfMessage}
        />
        <SessionFindBar
          key={sessionOwner}
          sessionId={props.sessionId}
          scrollRef={scrollRef}
          historyComplete={hasFullHistory}
          onBeforeJump={handleFindBeforeJump}
        />
      </div>
  );

  const composer = childReadOnly ? null : (
      <div ref={composerShellRef} className="shrink-0 px-0 pb-2 pt-2 max-lg:pb-0">
        <GatewayUsageApprovalNotice />
        {gatewayNotice && gatewayScope ? <GatewayUsageNotice key={`${gatewayUsage.scopeKey}:${sessionOwner}:${gatewayCloudProviderId ?? ""}`} state={gatewayNotice} status={gatewayScope.status} stale={gatewayUsage.query.isError}
          providerName={gatewayScope.providerName} canSwitchProvider={gatewayCanSwitchProvider} sessionId={recoveryWritable ? props.sessionId : undefined}
          messageSaved={hideGatewayError || hideDirectGatewayError} onRetry={retryGatewayError} /> : null}
        {providerNoticeVisible ? (
          <button
            type="button"
            className="mx-3 mb-2 flex w-[calc(100%-1.5rem)] items-center gap-2 rounded-lg border border-dls-border bg-dls-hover px-3 py-2 text-left text-xs text-dls-text transition-colors hover:bg-dls-active"
            onClick={() => props.onOpenSettingsSection?.("providers")}
          >
            <span className="font-medium">No AI model connected.</span>
            <span className="text-dls-secondary">Add a provider to run tasks.</span>
          </button>
        ) : null}
        {props.cloudMcpSubmissionState.status === "failed" ? (
          <TaskRecovery testId="cloud-mcp-submission-failure"
            title={props.cloudMcpSubmissionState.issue?.message ?? "Connected service tools could not be prepared."}
            description={props.cloudMcpSubmissionState.issue?.recommendedAction}
            onRetry={props.cloudMcpSubmissionState.issue?.retryable !== false ? handleRetryCloudSubmission : undefined}
            actions={<Button variant="ghost" size="xs" onClick={props.onOpenConnect}>Open Connect</Button>} />
        ) : null}
        {archived ? (
          <Alert data-testid="archived-session">
            <AlertTitle>{t("session_management.archived_label")}</AlertTitle>
            <AlertDescription>
              {t("session_management.archived_read_only")}
              <Button variant="outline" disabled={restoringArchived || !props.onRestoreSession} onClick={() => {
                if (restoringArchived || !props.onRestoreSession) return;
                setRestoringArchived(true);
                void props.onRestoreSession().then(() => snapshotQuery.refetch())
                  .finally(() => setRestoringArchived(false));
              }}>{t("session_management.restore_session")}</Button>
            </AlertDescription>
          </Alert>
        ) : <>
        {failedDraft ? (
          <div className="mx-3 mb-2 flex items-center gap-3 text-xs text-dls-secondary">
            <span>Your unsent message is saved. Clear the current draft to restore it.</span>
            <button type="button" disabled={Boolean(draft || attachments.length)} className="font-medium disabled:opacity-50" onClick={() => {
              const state = useComposerStateStore.getState();
              if (getComposerDraft(state, props.sessionId) || getComposerAttachments(state, props.sessionId).length) return;
              if (consumeFailedComposer(props.sessionId, sessionOwner, failedDraft) !== "failedDrafts") return;
              useComposerStateStore.setState({ sessions: { ...state.sessions, [props.sessionId]: failedDraft } });
            }}>Restore unsent message</button>
          </div>
        ) : null}
        {attachmentsUploading ? <div role="status" className="mx-3 mb-2 text-xs text-muted-foreground" data-attachment-status="uploading">
          Preparing attachments...
        </div> : null}
        <RemoteAccessAsk />
        <SignInHandoffNotice workspaceId={props.workspaceId} sessionId={props.sessionId} hasDraft={Boolean(persistableComposerDraftText(draft).trim())} />
        {sandboxSendNotice?.owner === sessionOwner ? <p role="status" data-testid="sandbox-send-note" className="mx-3 mb-2 text-xs text-muted-foreground">{sandboxSendNotice.message}</p> : null}
        {!props.client && !composerBusy && !error && !usageError && !props.activePermission && !props.activeQuestion
          && (fileRequest || !draft && !attachments.length && visibleMessages.some(row => row.role === "assistant" && row.parts.some(part => part.type === "text" && part.text.trim())))
          && <SetupEntry sessionId={props.sessionId} fileTask={fileRequest ? { messageId: fileRequest, resume: continueFileTask } : undefined} />}
        <SessionHeaderComputerPicker key={props.sessionId} target={computerTarget} />
        <ReactSessionComposer
          inlineSuggestions={true}
          cloudModelCatalog={!props.client}
          cloudCatalogState={props.cloudCatalogState}
          cloudCatalogMessage={props.cloudCatalogMessage}
          cloudCatalogOutage={props.cloudCatalogOutage}
          onRetryCloudCatalog={props.onRetryCloudCatalog}
          cloudConnectorFilter={props.client ? undefined : cloudComposerConnectorAvailable}
          sandboxModeControl={props.client ? <><NativeApprovalControl key={props.sessionId} target={computerTarget} /><SandboxModePill pill={sandboxPill} onOpenPermissions={() => props.onOpenSettingsSection?.("permissions")} /><PrivateValueKeysPill sessionId={props.sessionId} /></> : null}
          runModeControl={props.client ? <WorkspaceRunModeMenu client={props.client} workspaceId={props.workspaceId} busy={runModeBusy} /> : props.cloudRunModeControl ?? null}
          computerMentions={computerTarget.visible && !computerTarget.lockedReason && !computerTarget.pending ? {
            computers: computerTarget.computers,
            selectedId: computerTarget.selectedId,
            onSelect: computerTarget.select,
          } : undefined}
          draft={autoSending && !autoSendPayload && !waitingForStarter ? "" : draft}
          mentions={mentions}
          onDraftChange={handleComposerDraftChange}
        onSend={async () => { await handleSend(); }}
        onPersistentSend={async persistent => { await handleSend(undefined, false, undefined, false, { persistent }); }}
        persistentActive={persistentActive}
        onSteer={handleSteer}
        childConversation={Boolean(snapshot?.session.parentID)}
        onQueue={handleQueue}
        onStop={async () => { await handleAbort(); }}
        busy={composerBusy}
        editing={editing}
        stopping={stopping}
        steering={steering}
        followUpDefault={local.prefs.followUpDefault}
        answeringQuestion={answeringThreadQuestion}
        questionPlaceholder={answerThreadQuestionRef.current ? t("composer.placeholder_question") : persistentActive ? "Queue a message for after this task" : undefined}
        submissionPreparing={preparingCloudTools || sending || autoSending || computerTarget.pending}
        queuedCount={queuedItems.length}
        disabled={!archiveStateKnown || archiveHeld || model.transitionState !== "idle" || sessionModelPending || sendBlockedByModel || queuedDrainState.phase.kind === "admission_unknown"}
        disabledReasons={sessionComposerDiagnosticReasons({
          archiveStateKnown,
          archiveHeld,
          modelTransitioning: model.transitionState !== "idle" || sessionModelPending,
          modelUnavailable: sendBlockedByModel,
          admissionUnknown: queuedDrainState.phase.kind === "admission_unknown",
        })}
        preparingReasons={[
          ...(preparingCloudTools ? ["send_preparing_tools" as const] : []),
          ...(sending ? ["send_submitting" as const] : []),
          ...(autoSending ? ["send_auto_sending" as const] : []),
        ]}
        modelUnavailable={sessionModelUnavailable}
        modelUnavailableMessage={sessionModelUnavailable ? props.modelUnavailableMessage : null}
        modelRecoveryScope={props.modelRecoveryScope}
        organizationModelsEmpty={props.organizationModelsEmpty}
        statusLabel={statusLabel(liveStatus, chatStreaming)}
        modelPickerOpen={modelPickerOpen}
        selectedModel={sessionModel.selectedModel}
        openWorkModelsEntitled={props.openWorkModelsEntitled}
        openWorkModelsSyncing={props.openWorkModelsSyncing}
        onRefreshOrganizationModels={props.onRefreshOrganizationModels}
        modelOptions={props.modelOptions}
        onModelPickerOpenChange={handleModelPickerOpenChange}
        onModelChange={handleModelChange}
        sessionId={props.sessionId}
        attachments={autoSending && !autoSendPayload && !waitingForStarter ? [] : attachments}
        onAttachFiles={handleAttachFiles}
        onAttachFolder={props.folderAttachments ? handleAttachFolder : undefined}
        onRemoveAttachment={handleRemoveAttachment}
        attachmentsEnabled={props.attachmentsEnabled}
        attachmentsDisabledReason={props.attachmentsDisabledReason}
        modelVariantLabel={sessionModel.modelVariantLabel}
        modelVariant={sessionModel.modelVariant}
        modelBehaviorOptions={sessionModel.modelBehaviorOptions}
        onModelVariantChange={handleModelVariantChange}
        modelSelectionPending={sessionModelPending}
        agentLabel={sessionAgent.selectedAgent === props.selectedAgent ? props.agentLabel : sessionAgent.selectedAgent ? sessionAgent.selectedAgent.charAt(0).toUpperCase() + sessionAgent.selectedAgent.slice(1) : t("session.default_agent")}
        selectedAgent={sessionAgent.selectedAgent}
        listAgents={props.listAgents}
        onSelectAgent={sessionAgent.setAgent}
        listCommands={props.listCommands}
        listSkills={listSkills}
        skills={toolSkills}
        listMcp={listMcp}
        mcpServers={toolMcpServers}
        mcpStatus={toolMcpStatus}
        mcpStatuses={toolMcpStatuses}
        listImportedPlugins={listImportedPlugins}
        importedPlugins={toolImportedPlugins}
        onOpenSettingsSection={props.onOpenSettingsSection}
        computerFileSearch={Boolean(props.computerFiles?.listWorkspaceFiles)}
        recentFiles={chatFiles ?? props.recentFiles}
        searchFiles={chatFiles ? searchChatFiles : props.searchFiles}
        onInsertMention={handleInsertMention}
        inputHistory={inputHistory}
        followUpSuggestion={followUpSuggestion}
        pasteLinks={composerPasteLinks}
        onPasteText={handlePasteText}
        onUnsupportedFileLinks={handleUnsupportedFileLinks}
        pastedText={pasteParts}
        onExpandPastedText={handleExpandPastedText}
        onRemovePastedText={handleRemovePastedText}
          compactTopSpacing={Boolean((props.todos ?? []).some((todo) => todo.content.trim()) || props.activePermission || computerRequest || queuedItems.length > 0 || subagentTrackerShown || backgroundTasksShown)}
          topAccessory={
            (approvalsEnabled && !archived) || (props.todos ?? []).some((todo) => todo.content.trim()) || props.activePermission || computerRequest || queuedItems.length > 0 || subagentTrackerShown || backgroundTasksShown ? (
              <div>
                {queuedItems.length > 0 ? (
                  <QueuedMessagesPanel
                    items={queuedItems}
                    onRemove={inboxClient ? (id) => { void withdrawInboxItem(id, false); } : removeQueuedDraft}
                    onSendNow={inboxClient || persistentActive ? undefined : sendQueuedDraftNow}
                    onReorder={inboxClient ? undefined : reorderQueuedItems}
                    onRestore={inboxClient ? (id) => { void withdrawInboxItem(id, true); } : undefined}
                    onEdit={editQueuedDraft}
                    sending={sendingQueued}
                    sendingId={sendingQueuedId}
                    requestState={inboxClient ? undefined
                      : stopping ? "stopping"
                      : queuedDrainState.phase.kind === "admission_unknown" ? "checking"
                      : sendingQueued || sending || autoSending ? "waiting"
                      : sessionModelPending ? "model"
                      : queuedDrainState.phase.kind === "halted" && queuedDrainState.phase.reason === "needs_input" ? "input"
                      : "paused"}
                  />
                ) : null}
                {subagentTrackerShown && !archived ? (
                  <ComposerSubagentTracker
                    compact={compactActivity}
                    messages={visibleMessages}
                    workspaceId={props.workspaceId}
                    parentActive={subagentTrackerParentActive}
                    syncDegraded={runSyncHealth.degraded}
                    onOpenSubagentSession={openChild}
                    onStopSubagentSession={stopSubagent}
                    jobs={runningJobs}
                    includeLocal={showLocalSubagentTracker}
                    parts={subagentTrackerParts}
                    remote={remoteTrackerTasks.length > 0 ? {
                      tasks: remoteTrackerTasks,
                      owner: remoteTrackerOwner,
                      onOpen: props.onOpenRemoteTask ? openRemoteTask : undefined,
                    } : undefined}
                  />
                ) : null}
                {backgroundTasksShown ? (
                  <ComposerBackgroundTasks
                    compact={compactActivity}
                    tasks={backgroundTasks}
                    syncDegraded={runSyncHealth.degraded}
                    belowAgents={subagentTrackerShown}
                    onStop={snapshotEngine === "v2" ? handleStopBackgroundTask : undefined}
                  />
                ) : null}
                {(props.todos ?? []).some((todo) => todo.content.trim()) ? (
                  <TodoPanel todos={props.todos ?? []} />
                ) : null}
                {computerRequest ? <ComputerRequestPanel sessionId={props.sessionId} request={computerRequest} /> : null}
                {props.activePermission ? (
                  <div data-composer-interaction="permission">
                  <PermissionApprovalPanel
                    key={props.activePermission.id}
                    permission={props.activePermission}
                    computerTarget={props.client && props.activePermission.sessionID === props.sessionId ? computerTarget : undefined}
                    sourceTitle={props.activePermissionSourceTitle ?? undefined}
                    permissionScope={props.permissionScope}
                    busy={props.permissionReplyBusy}
                    respondPermission={props.respondPermission}
                    safeStringify={props.safeStringify}
                  />
                  </div>
                ) : null}
                {approvalsEnabled && !archived && extensions.renderChatApprovalDock?.(completedAt, props.isControlTarget, continueAfterChatApproval)}
              </div>
            ) : null
          }
        />
        </>}
      </div>
  );

  return (
    <DevProfiler id="SessionSurface">
    <ModelRecoveryContext.Provider value={choice && continueWith ? {
      messageId: retryOwner === "transcript" ? usageError?.message.id : undefined, label: choice.label, ...continueWith,
    } : null}>
    <ProviderTestContext.Provider value={canTest ? openTest : null}>
    {canTest && testing === testScope && props.onTestProvider && <PublicPart path="connections.provider.test.panel" value={{ source: "chat" }}>
        <PersonalProviderTestDialog provider={testTarget.providerID}
      model={testTarget.modelID} source="chat" check={props.onTestProvider} close={() => setTesting(null)} />
      </PublicPart>}
    <MarkdownTableExpand>
    <div
      data-session-surface-id={props.sessionId}
      data-session-surface-workspace-id={props.workspaceId}
      onPointerDownCapture={handleFindSurfaceInteraction}
      onFocusCapture={handleFindSurfaceInteraction}
      className="flex h-full min-h-0 flex-col"
    >
      <SessionHistoryStatus key={sessionOwner} complete={hasFullHistory && !openingHistory.openingError} pending={pendingSessionLoad}
         failedReason={uncopiedChatReason(openingHistory.openingError) ?? uncopiedChatReason(snapshotQuery.error)}
         loading={openingHistory.openingLoading || snapshotQuery.isFetching && openingHistory.partial || openingHistory.pages.loading}
         failed={Boolean(openingHistory.openingError) || snapshotQuery.isError && !snapshotQuery.isFetching || openingHistory.pages.failed}
         onRetry={() => openingHistory.openingError ? openingHistory.retryOpening()
           : openingHistory.pages.failed ? openingHistory.pages.retry() : snapshotQuery.refetch()} />
      <PublicPart
        path="session.layout"
        required={childReadOnly ? ["transcript"] : ["transcript", "composer"]}
        value={{
          pane: props.chatPane ?? "primary",
          streaming: chatStreaming,
          readOnly: childReadOnly || archived || !archiveStateKnown || archiveHeld,
          slots: { transcript, composer },
        }}
      >
        {sessionLayout}
      </PublicPart>
      {props.developerMode && props.isControlTarget ? <SessionDebugPanel
        client={props.client} workspaceId={props.workspaceId} workspaceRoot={props.workspaceRoot}
        opencodeBaseUrl={props.opencodeBaseUrl} openworkToken={props.openworkToken}
        thread={{
          model, status: liveStatus.type, messageCount: renderedMessages.length, todoCount: props.todos?.length ?? 0,
          modelLabel: sessionModel.modelLabel, threadTitle: snapshot?.session.title ?? "Focused thread",
          selectedModel: sessionModel.selectedModel, variant: sessionModel.modelVariant, historyComplete: hasFullHistory,
          resolveAvailability: props.resolveModelAvailability, onCopyThread: handleCopyTranscript,
          waitingOn: props.activePermission ? "Permission" : props.activeQuestion ? "Your answer" : attachmentsUploading ? "Attachment upload" : preparingCloudTools ? "Connected tools" : sending ? "Send acknowledgement" : snapshotQuery.isFetching || openingHistory.openingLoading ? "Session history" : liveStatus.type === "retry" ? "Retry backoff" : liveStatus.type === "busy" ? "Assistant" : "Nothing",
          activity: [
            { label: "Conversation history", state: snapshotQuery.isError || openingHistory.openingError ? "Failed" : snapshotQuery.isFetching || openingHistory.openingLoading || openingHistory.pages.loading ? "Loading" : "Loaded" },
            { label: "Attachments", state: attachmentsUploading ? "Uploading" : "Idle" },
            { label: "Connected tools", state: props.cloudMcpSubmissionState.status === "repairing" ? "Reconnecting" : props.cloudMcpSubmissionState.status === "checking" ? "Checking" : props.cloudMcpSubmissionState.status === "failed" ? "Failed" : "Ready" },
            { label: "Prompt send", state: sending ? "Sending" : "Idle" },
            { label: "Assistant", state: liveStatus.type === "busy" ? "Running" : liveStatus.type === "retry" ? "Waiting to retry" : "Idle" },
            { label: "Queued messages", state: queuedItems.length > 0 ? `${queuedItems.length} waiting` : "Empty" },
            { label: "Your input", state: props.activePermission ? "Permission required" : props.activeQuestion ? "Answer required" : "None" },
          ],
        }}
      /> : null}
    </div>
    </MarkdownTableExpand>
    </ProviderTestContext.Provider>
    </ModelRecoveryContext.Provider>
    </DevProfiler>
  );
}
