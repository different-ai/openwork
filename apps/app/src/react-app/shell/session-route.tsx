import { useCompositionPage } from "./composition-surfaces";
import { focusPromptSoon } from "../domains/session/surface/composer/prompt-focus";
import { toggleWorkbenchArchive } from "@/react-app/domains/session/chat/workbench-archive-shortcut";
/** @jsxImportSource react */
import { cloudMcpModelContext } from "@/react-app/domains/connections/cloud-mcp-model-context";
import { freeAutoSwitchedOff, modelForNewTask, openComposerModelPickerEvent } from "@/app/lib/inference-access";
import { useAutoAccess, useObservedAutoAccessSnapshot } from "@/react-app/domains/cloud/auto-access-ui";
import { UnassignedDraftContext } from "../domains/session/chat/unassigned-draft";
import { moveNewSessionDraft } from "@/react-app/domains/session/chat/move-new-session-draft";
import { newSessionDraftSlot, newSessionDraftOwnerKey, openNewSessionDraft, openSideChatDraft } from "@/react-app/domains/session/chat/new-session-destination";
import { canSeedConnectedAppDraft, connectedAppStarter, hasOrganizationStarterPrompts, isConnectedAppReturnCurrent, isReadyStarterConnection, readyConnectedAppStarters } from "@/react-app/domains/session/chat/connected-app-starters";
import type { OrgMcpConnectionReady } from "@/react-app/domains/connections/use-org-mcp-connections";
import { sideChatCreationDisabledReason, sideChatOwner } from "@/react-app/domains/session/chat/side-chat-creation";
import { focusPaneComposerSoon } from "@/react-app/domains/session/chat/workbench-pane-focus";
import { getSessionDraft } from "@/react-app/domains/session/sync/draft-store";
import { canCloseSideChatPane, closeSideChatPane, hasSideChatDraftContent } from "@/react-app/domains/session/chat/close-side-chat-pane";
import { acknowledgePendingSession, beginPendingConversation, bindPendingConversationWorkspace, createPendingConversation, ensurePendingConversationGroup, pendingConversationAutoSendPayload, pendingConversationForRoute, publishPendingSideChat, usePendingConversationStore, withPendingSessionPublication, type PendingConversation } from "@/react-app/domains/session/chat/pending-conversation-store";
import { PendingConversationView } from "@/react-app/domains/session/chat/pending-conversation";
import { assignNewSessionGroup } from "@/react-app/domains/session/sidebar/session-management-store";
import { newChatWorkspace } from "@/react-app/domains/session/sidebar/chat-projects";
import { ProjectDialog } from "@/react-app/domains/session/sidebar/project-dialog";
import { chatHistoryStatus } from "@/react-app/domains/session/sidebar/session-feed";
import {
  startTransition,
  useCallback,
  useEffect,
  useContext,
  useMemo,
  useOptimistic,
  useReducer,
  useRef,
  useState,
} from "react";
import { useLocation, useNavigate, useParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { toast } from "@/components/ui/sonner";
import type { ProviderListResponse } from "@opencode-ai/sdk/v2/client";

import { captureAnalyticsEvent, featureAnalytics, captureOnboardingEvent } from "@/app/lib/analytics";
import { trackSessionActive, trackTaskStarted } from "@/app/lib/den-telemetry";
import { noteActivationConnectionStatuses, noteActivationRunStarted } from "../domains/cloud/activation/use-activation";
import { buildDiagnosticsBundleJson } from "@/app/lib/diagnostics-bundle";
import { downloadTextAsFile } from "@/app/lib/download";
import { canCreateWorkspaces } from "@/app/lib/workspace-creation-policy";
import { proxyFailure, sandboxTransitionNote } from "@/react-app/kernel/sandbox-transition";
import { createClient, isPromptAdmissionUnknown, unwrap } from "@/app/lib/opencode";
import { assertEngineHasModel, modelNotFoundError } from "./engine-model-check";
import { getModelBehaviorSummary, nextModelBehaviorValue, persistentUnavailable, previousModelBehaviorValue, sanitizeModelBehaviorValue, turnEffort } from "@/app/lib/model-behavior";
import { sendWithModelUnavailableRetry } from "@/react-app/domains/session/sync/model-unavailable-retry";
import { cloudPermissionChildId, useCloudPermissionChildTitle } from "@/react-app/domains/session/sync/cloud-delegation-permission";
import { createClientV2, isOpencodeV2BaseUrl, isOpencodeV2Client, v2AcknowledgementText } from "@/app/lib/opencode-v2-adapter";
import { abortSessionSafe, forkSession, listCommands, revertSession, shellInSession, unrevertSession } from "@/app/lib/opencode-session";
import { composeNativeSessionHistory } from "@/app/lib/opencode-session-native";
import { prefetchOpeningSessionHistory, sessionHistoryIdentity, sessionHistoryRuntimeOwner, useSessionHistoryRuntimeOwners } from "@/react-app/domains/session/surface/session-history";
import { useWarmRecentConversations } from "@/react-app/domains/session/surface/use-warm-recent-conversations";
import { sendSessionCommand, sessionWorkHeld } from "@/app/lib/opencode-interruption";
import { useSessionManagementStore as sessionManagementStore } from "@/react-app/domains/session/sidebar/session-management-store";
import { getDisplaySessionTitle } from "@/app/lib/session-title";
import { getSessionDescendantIds } from "@/react-app/domains/session/sidebar/utils";
import { buildOpenworkWorkspaceBaseUrl } from "@/app/lib/openwork-server";
import {
  hasServerClient,
  resolveEngineRootEndpoint,
  resolveWorkspaceEndpoint,
  type ResolvedWorkspaceEndpoint,
} from "@/app/lib/workspace-endpoint";
import { buildOpenworkEnvRuntimeKey } from "@/app/lib/openwork-env-runtime";
import {
  getDesktopHomeDir,
  joinDesktopPath,
  openworkServerInfo,
  revealDesktopItemInDir,
  pickDirectory,
  resolveWorkspaceListSelectedId,
  workspaceBootstrap,
  workspaceForget,
  workspaceSetRuntimeActive,
  workspaceSetSelected,
  type OpenworkServerInfo,
  type WorkspaceInfo,
  type WorkspaceList,
} from "@/app/lib/desktop";
import type {
  ComposerAttachment,
  ComposerDraft,
  ModelOption,
  ModelRef,
  SlashCommandOption,
  WorkspacePreset,
  WorkspaceConnectionState,
  Client,
  ProviderListItem,
  PendingPermission,
  WorkspaceDisplay,
  WorkspaceSessionGroup,
} from "@/app/types";
import { buildFeedbackUrl } from "@/app/lib/feedback";
import {
  isDesktopRuntime,
  isElectronRuntime,
  normalizeDirectoryPath,
  normalizeSessionStatus,
  resolveModelDisplayName,
  safeStringify,
} from "@/app/utils";
import { currentLocale, t } from "@/i18n";
import {
  type RouteWorkspace,
  type RouteSession,
  describeRouteError,
  describeTaskCreateFailure,
  describeTaskCreateRetry,
  describeWorkspaceCreateError,
  createRouteSession,
  createRouteSessionOnEngine,
  deleteRouteSession,
  folderNameFromPath,
  getSessionStatus,
  isActiveSessionStatus,
  isTransientStartupError,
  mapDesktopWorkspace,
  mergeRouteWorkspaces,
  orderRouteWorkspaces,
  TASK_CREATE_RETRY_DELAYS_MS,
  toSessionGroups,
  withTransientEngineRetry,
  workspaceLabel,
} from "@/react-app/shell/route-workspaces";
import { taskCreateBlocker } from "@/react-app/shell/task-create-readiness";
import { reloadEngineWithDesktopFallback } from "@/react-app/shell/engine-reload-escalation";
import { useLocal } from "@/react-app/kernel/local-provider";
import { usePlatform } from "@/react-app/kernel/platform";
import {
  SessionPage,
  type OpenSessionTab,
  type SessionPagePaneRuntime,
} from "@/react-app/domains/session/chat/session-page";
import { ActivityPage } from "@/react-app/domains/activity/activity-page";
import type { ActivityResource } from "@/react-app/kernel/activity-types";
import { encodeConnectSkillToken } from "@/react-app/domains/session/surface/composer/connect-skill-token";
import { TextComposer } from "@/react-app/domains/session/surface/composer/text-composer";
import { AutomationsPage } from "@/react-app/domains/automations/automations-page";
import { AUTOMATION_CHAT_CARDS } from "@/react-app/domains/automations/automation-chat-extension";
import { useDesktopRunSessions } from "@/react-app/domains/automations/use-desktop-run-sessions";
import { useAutomationsDenContext } from "@/react-app/domains/automations/use-automations";
import { agentPromptNoteParts } from "@/react-app/domains/agents/agent-prompt-note";
import { assertWorkspaceChat } from "@/react-app/domains/agents/agent-chat-mode";
import { agentFeatureSnapshotKey, usePersonalAgentSessionExtensions, useStandingChatFeature } from "@/react-app/domains/agents/agents-extension";
import { PersonalAgentsProvider, type AgentScope, type AgentsRuntime } from "@/react-app/domains/agents/agents-runtime";
import { rememberAgentScope, rememberedAgentScope } from "@/react-app/domains/agents/agent-offline-scope";
import { useAgentNames } from "@/react-app/domains/agents/use-agents";
import { SessionExtensionsProvider } from "@/react-app/kernel/session-extensions";
import { useOrgFeature, useOrgFeatureState } from "@/react-app/domains/cloud/use-org-feature";
import { ApprovalLoadError } from "@/react-app/design-system/composer-approval-panel";
import { ConnectionCardResolverProvider } from "@/components/chat/connection-card";
import { cloudCodingSessionSlots, isCloudCodingWebRuntime } from "./cloud-coding-session";
import { ApprovalRefresh, ChatApprovalDock, useCloudToolApprovalsScope } from "@/react-app/domains/tool-approvals/tool-approvals-stack";
import { RunApprovalSlot, useAutomationApprovals } from "@/react-app/domains/tool-approvals/run-approval-slot";
import { automationProviderCatalog } from "@/react-app/domains/automations/automation-model-options";
import { remoteThreadAttentionBySession, setRemoteSessionLiveSync, useRemoteThreadAttentionKey, useRemoteThreadWorkingSessionIds } from "@/react-app/domains/session/remote-threads/remote-thread-store";
import { CreatedSkillSharingProvider } from "./created-skill-sharing-provider";
import { ComputerAccessBridge } from "./computer-access-bridge";
import { CloudWorkspaceRunControls } from "@/react-app/domains/session/remote-threads/cloud-workspace-run-controls";
import { RemoteSessionHeader, RemoteSessionSurface } from "@/react-app/domains/session/remote-threads/remote-session-surface";
import { remoteHelperOrigin } from "@/react-app/domains/session/remote-threads/remote-helper-navigation";
import { useRemoteHelperScope } from "@/react-app/domains/session/remote-threads/use-remote-helper-scope";
import { cloudCopyTarget, CloudCopyDestination, CloudFileChip } from "@/react-app/domains/session/remote-threads/cloud-file-chip";
import { useCloudFileService } from "@/react-app/domains/session/remote-threads/cloud-file-service";
import { cloudChatBindingKey, useCloudChatComputerSelection } from "@/react-app/domains/session/remote-threads/cloud-chat-computer-picker";
import { resolveNewChatComputer } from "@/react-app/domains/session/chat/cloud-computer-preference";
import type { DurablePrompt } from "@/react-app/domains/session/sync/durable-inbox";
import { cloudInlineAttachments } from "@/react-app/domains/session/chat/cloud-draft";
import { useCloudFolderReview } from "@/react-app/domains/session/chat/cloud-folder";
import { CloudFileRenderer } from "@/components/chat/message-list";
import { isRemoteSessionRouteId, remoteSessionRouteId, remoteThreadKeyFromRouteId } from "@/lib/remote-session-route";
import { AppsPage } from "@/react-app/domains/apps/apps-page";
import { DashboardPage } from "@/react-app/domains/dashboard/dashboard-page";
import { useDashboardDeploymentAvailability } from "@/react-app/domains/dashboard/dashboard-availability";
import { useAutomationDeploymentEnabled } from "@/react-app/domains/automations/automation-availability";
import { automationsStateChangedEvent } from "@/react-app/domains/automations/automation-events";
import { automationAttentionHint } from "@/react-app/domains/automations/automation-format";
import {
  MOVE_NEW_TASK_DRAFT_EVENT,
  type NewTaskComposerContext,
  type NewTaskComposerHandoff,
} from "@/react-app/domains/session/chat/new-task-composer";
import { applyPendingSessionComputer } from "@/react-app/domains/session/surface/composer/use-session-computer";
import { applyCloudDraftComputer } from "@/react-app/domains/session/chat/cloud-draft-computer";
import { isCloudEngineBaseUrl } from "@/react-app/kernel/cloud-engine";
import { isDesktopProviderBlocked } from "@/app/cloud/desktop-app-restrictions";
import { useCheckDesktopRestriction, useOrgRestrictions } from "@/react-app/domains/cloud/desktop-config-provider";
import { newChatDefaultModel, orgDefaultModelForEngine } from "@/react-app/domains/models/org-default-model";
import { useRestrictionNotice } from "@/react-app/domains/cloud/restriction-notice-provider";
import { ReactSessionRuntime } from "@/react-app/domains/session/sync/runtime-sync";
import { carryDraftBrowser } from "@/react-app/domains/session/panel/use-browser-presentation";
import { createSessionChildIdsSelector, useSessionActivityStore, type SessionWaitingKind } from "@/react-app/domains/session/status/session-activity-store";
import { useCloudChatAccess, useDesktopFeature } from "@/react-app/domains/session/status/use-desktop-feature";
import { buildParentSideChatIndex, buildParentSideChats, enqueueSideChatOwnershipWrite, returnToParentEligibility, returnToParentMenuProps, rollUpParentSideChatAttention, sideChatExclusionsFor } from "@/react-app/domains/session/sidebar/parent-side-chats";
import { canLinkSessionTo } from "@/react-app/domains/session/sidebar/session-tree";
import { SessionReportBridge } from "@/react-app/domains/session/links/session-report-bridge";
import type { SessionLink } from "@openwork/types/session-link";
import { createWorkspaceSessionAttentionSelector, sessionAttentionLabel, sessionAttentionSidebarStatus } from "@/react-app/domains/session/status/session-attention";
import { buildOpenworkSessionSystemContext } from "@/react-app/domains/session/sync/env-context";
import {
  applySessionRevert,
  applySessionUnrevert,
  permissionKey,
  seedCreatedSessionSnapshot,
} from "@/react-app/domains/session/sync/session-sync";
import { draftToParts } from "@/react-app/domains/session/sync/draft-parts";
import { resolveMediaAnalysisModel } from "@/react-app/domains/session/sync/media-understanding";
import { useSessionInteractions } from "@/react-app/domains/session/sync/use-session-interactions";
import { useModelBehavior } from "@/react-app/domains/session/surface/use-model-behavior";
import { computeModelAvailability, createUnavailableConfirmationGate, type ModelAvailability } from "@/react-app/domains/session/surface/model-availability";
import { useModelRemovalConfirmation } from "@/react-app/domains/session/surface/use-model-removal-confirmation";
import { closestAvailableModel } from "@/react-app/domains/session/surface/model-removal";
import { modelRecoveryChatKey, useModelRecoveryStore } from "@/react-app/domains/session/surface/model-recovery-store";
import { readModelDisplayMemory, rememberModelDisplayNames } from "@/react-app/domains/session/surface/model-display-memory";
import { useSessionFindStore } from "@/react-app/domains/session/surface/find-store";
import { useModelPicker } from "@/react-app/domains/session/modals/use-model-picker";
import { ModelPickerMediaContext } from "@/react-app/kernel/model-picker-media";
import { usePreWorkspaceGatewayModels } from "@/react-app/domains/models/use-pre-workspace-gateway-models";
import { GatewayModelAccessProvider, type GatewayModelSelectionHandle } from "@/react-app/domains/connections/provider-auth/gateway-model-access";
import { hasPendingGatewayModelSelection } from "@/react-app/domains/connections/provider-auth/pending-gateway-model-selection";
import { captureFavoriteModelTarget, isFavoriteModelTargetCurrent } from "./favorite-model-shortcut";
import { getSessionModelSelection, useSessionModelStore } from "@/react-app/domains/session/surface/session-model-store";
import { getSessionAgentSelection, useSessionAgentSelection, useSessionAgentStore } from "@/react-app/domains/session/surface/session-mode-memory";
import { isSameWorkbenchSession, useWorkbenchStore, workbenchSessionKey } from "@/react-app/domains/session/chat/workbench-store";
import { setPendingChatSeed } from "@/react-app/domains/session/chat/pending-chat-seed";
import { appendQuoteToDraft } from "@/react-app/domains/session/links/selection-quote";
import { withSideChatActivity } from "@/react-app/domains/session/sidebar/side-chat-status";
import { useComputerStore } from "@/react-app/domains/session/computer/computer-store";
import { resolveWorkbenchPaneEndpoint } from "@/react-app/domains/session/chat/pane-runtime";
import {
  useModelCollectionsStore,
  useModelPickerCatalogStore,
} from "@/react-app/domains/session/models/model-collections-store";
import { ProviderAudiencePicker } from "./provider-audience-picker";
import { openModelPickerEvent, openProviderAuthEvent } from "@/react-app/shell/new-providers-listener";
import {
  markComposerAutoSend,
} from "@/react-app/domains/session/surface/composer-auto-send";
import { sendWithRevertRollback } from "@/react-app/domains/session/surface/safe-edit-resend";
import { startSendPreparation, trackTaskTurn, withTaskTurnInterruption, type TrackedTaskTurn } from "@/react-app/domains/session/sync/task-turn-analytics";
import type { TaskTurnOrigin } from "@openwork/product-analytics";
import { assertQueuedSendCurrent, getQueuedSendGeneration } from "@/react-app/domains/session/surface/queued-drain-machine";
import { CreateWorkspaceModal } from "@/react-app/domains/workspace/create-workspace-modal";
import type { CreateWorkspaceOptions } from "@/react-app/domains/workspace/types";
import {
  connectGatewayProvider,
  GATEWAY_CONNECT_TIMEOUT_MESSAGE,
  isPendingGatewaySignInConnected,
  type GatewayConnectTarget,
  isCloudManagedProviderKey,
  resolvePendingGatewaySignIns,
  resolveGatewayCloudProviderIds,
  resolveGatewayProviderIds,
} from "@/react-app/domains/connections/provider-auth/cloud-provider-config";
import { assignedModelOptions, mergeModelOptions } from "@/react-app/domains/connections/provider-auth/assigned-model-options";
import { resolveNewChatModel, runtimeModelOptions } from "@/react-app/domains/models/catalog";
import { CloudEngineCatalogContext, cloudEngineCatalogStatus } from "@/react-app/kernel/cloud-catalog-state";
import { pickerFallbackModels } from "@/react-app/domains/connections/provider-auth/live-provider-sync";
import { withImportedModelMetadata, isAutoModel, isRetiredStarterModel, shouldSelectInitialAuto, starterModel, openWorkModelsLunaReplacement, EXPLICIT_MODEL_CHOICE_KEY } from "@/react-app/domains/models/model-catalog";
import {
  filterEntitledModelOptions,
  keylessProviderIds,
  resolveOrgDefaultModelReplacement,
  type ModelEntitlementOption,
} from "@/react-app/domains/connections/provider-auth/provider-policy";
import {
  isOrganizationModelsEmpty,
  shouldAutoOpenUnavailableModelPicker,
} from "@/react-app/domains/connections/provider-auth/managed-models-recovery";
import { useSessionProviderAuth } from "@/react-app/domains/connections/provider-auth/use-session-provider-auth";
import {
  readManagedDisabledProviders,
  updateManagedDisabledProviders,
} from "@/react-app/domains/connections/managed-engine-config";
import { useMcpConnectedCount } from "@/react-app/domains/connections/use-mcp-connected-count";
import { useSessionMcpMaintenance } from "@/react-app/domains/connections/use-session-mcp-maintenance";
import { useCloudMcpSubmitReadiness } from "@/react-app/domains/connections/use-cloud-mcp-submit-readiness";
import {
  IDLE_CLOUD_MCP_SUBMISSION_GATE_STATE,
  type CloudMcpSubmissionResult,
} from "@/react-app/domains/connections/cloud-mcp-submit-readiness";
import { RenameWorkspaceModal } from "@/react-app/domains/workspace/rename-workspace-modal";
import { cloudSurfaceAvailable } from "@/react-app/domains/cloud/cloud-surface-availability";
import { SandboxTrialNotice } from "./sandbox-trial-notice";
import { useDenAuth } from "@/react-app/domains/cloud/den-auth-provider";
import {
  hasOpenWorkModelsAvailable,
  shouldShowOpenWorkModelsSyncing,
} from "@/react-app/domains/cloud/openwork-models-promo";
import { ModelPickerModal, MODEL_PICKER_UNAVAILABLE_SUBTITLE } from "@/react-app/domains/session/modals/model-picker-modal";
import { CommandPalette, type PaletteItem, type SessionGroupOption } from "./command-palette";
import { buildCommandPaletteSessions } from "./command-palette-sessions";
import { commandPaletteModelOptions, commandPaletteModelTarget, createCommandPaletteModelControls } from "./command-palette-models";
import { requestSessionDialog } from "./session-actions-bus";
import { linkCreatedChat, relinkMovedSession } from "@/react-app/domains/session/sidebar/chat-groups-section";
import { buildSessionMenuActions, chatGroupMenu, createProjectMoveMenu } from "@/react-app/domains/session/sidebar/session-menu-actions";
import { projectMoveTargets, type ProjectMoveTarget } from "@/react-app/domains/session/sidebar/chat-projects";
import { moveSessionToProject, type MoveSessionProjectDependencies } from "@/react-app/domains/session/sidebar/move-session-project";
import { sessionMenuActionsToPalette } from "./command-palette-session-actions";
import type { ThinkingModeShortcutDirection } from "./thinking-mode-shortcut";
import { SessionSearchDialog } from "./session-search-dialog";
import { useStartupComposer } from "./boot-state";
import {
  forgetWorkspaceMemory,
  readLastSessionFor,
  readWorkspaceProjectDimension,
  readWorkspaceOrderIds,
  writeActiveWorkspaceId,
  writeLastSessionFor,
  writeWorkspaceProjectDimension,
  writeWorkspaceOrderIds,
} from "./session-memory";
import {
  publishInspectorSlice,
  recordInspectorEvent,
} from "../../app/lib/app-inspector";
import {
  resolveSessionDraftScope,
  saveSessionDraft,
  sessionDraftScopeKey,
} from "@/react-app/domains/session/sync/draft-store";
import {
  claimComposerSessionDraftScope,
  persistableComposerDraftText,
  useComposerStateStore,
} from "@/react-app/domains/session/surface/composer-state-store";
import { useControlAction, type OpenworkControlAction } from "./control/control-provider";
import { useReactRenderWatchdog } from "./react-render-watchdog";

import {
  createDenClient,
  isDenOrgAdminRole,
  markFeatureUsed,
  readDenBootstrapConfig,
  readDenSettings,
  type DenOrgRole,
} from "@/app/lib/den";
import { denSessionUpdatedEvent, denSettingsChangedEvent } from "@/app/lib/den-session-events";

import { filterProviderList } from "@/app/utils/providers";
import { ensureDesktopLocalOpenworkConnection } from "./desktop-local-openwork";
import { resolveOpenworkConnection } from "./openwork-connection";
import { useReloadCoordinator } from "./reload-coordinator";
import { useShellConfig } from "./shell-config";
import { useShellShortcuts } from "./use-shell-shortcuts";
import { shortcutModelRef, type Shortcut } from "@/react-app/domains/shortcuts/model-shortcuts-store";
import { decideModelShortcut } from "@/react-app/domains/shortcuts/resolve-model-shortcut";
import { decideFastToggle } from "@/react-app/domains/shortcuts/fast-toggle";
import { useModelShortcutKeys } from "@/react-app/domains/shortcuts/use-model-shortcut-keys";
import { dispatchAppAction, type ShortcutTarget } from "@/react-app/kernel/app-actions";
import { useAppActionPaletteItems } from "./command-palette-app-actions";
import { useEngineReload } from "./use-engine-reload";
import { useCloudProjectEndpoint } from "./cloud-projects";
import { useSessionGroupSync } from "./use-session-group-sync";
import { useUiStateStore } from "./ui-state-store";
import { useWorkspaceRouteState } from "./use-workspace-route-state";
import { CloudWorkspaceBootTakeover, useCloudWorkspaceStatus } from "./cloud-workspace-overlay";
import {
  cloudWorkspaceStatusHasReadyContent,
  mapCloudWorkspaceMainContentDecision,
  shouldRefetchCloudWorkspaceOnReadyTransition,
} from "./cloud-workspace-status";
import { getReactQueryClient } from "@/react-app/infra/query-client";
import { refreshOpenwork } from "./refresh-openwork";
import { useSessionControlActions } from "@/react-app/domains/session/control/session-control-actions";
import { useSessionArchive } from "@/react-app/domains/session/sidebar/use-session-archive";
import { openComposerConfigure, isLibraryAgent, type ComposerSettingsSection } from "@/react-app/domains/settings/library";
import {
  globalExtensionsRoute,
  legacySessionRoute,
  mergeWorkspaceRouteSession,
  automationsRoute,
  dashboardRoute,
  projectSettingsPath,
  workspaceExtensionsRoute,
  workspaceSessionRoute,
  workspaceSettingsRoute,
} from "./workspace-routes";
import { WorkspaceProvider } from "./workspace-provider";
import { ArtifactWindowHost } from "./artifact-window";
import { sameOpenTargets, type OpenTarget } from "@/react-app/domains/session/artifacts/open-target";
import { SettingsSurface } from "./settings-route";
import { projectModelScope, readWorkspaceDefaultModel, rememberLastUsedModel, setWorkspaceDefaultModel, useLastUsedModel, useWorkspaceDefaultModel, workspaceModelScope, writeStoredDefaultModel } from "@/react-app/kernel/model-config";
import { useWorkspaceDefaultModelSync } from "@/react-app/kernel/workspace-default-model-sync";
import { useWorkspaceModelProfile } from "@/react-app/kernel/use-workspace-model-default";
import {
  ensureProviderListQuery,
  providerListQueryKey,
  getConnectedProviderItems,
  refreshProviderListQueries,
  useProviderListQuery,
} from "@/react-app/infra/provider-list-query";

function serializeSDKError(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  if (typeof error === "object" && error !== null) {
    try {
      return JSON.stringify(error);
    } catch {
      const msg = (error as Record<string, unknown>).message;
      return typeof msg === "string" ? msg : String(error);
    }
  }
  return String(error);
}

function describeTaskCreateError(error: unknown) {
  const message = describeRouteError(error);
  const { code } = proxyFailure(error);
  if (code === "opencode_unconfigured") {
    return "Choose a model for this workspace, then try again.";
  }
  const lower = message.toLowerCase();
  if (
    lower.includes("failed to fetch") ||
    lower.includes("connection") ||
    lower.includes("fetch failed") ||
    lower.includes("econnrefused") ||
    lower.includes("connection lost") ||
    lower.includes("internal_error") ||
    lower.includes("unexpected server error")
  ) {
    return "OpenCode is unavailable for this workspace. Retry once it restarts, or restart OpenWork if the problem continues.";
  }
  return message;
}

function providerListModelEntitlementOptions(
  providerList: ProviderListResponse | null | undefined,
): ModelEntitlementOption[] {
  return getConnectedProviderItems(providerList).flatMap((provider) =>
    Object.keys(provider.models ?? {}).map((modelID) => ({
      providerID: provider.id,
      modelID,
    })),
  );
}

function taskCreateUnavailableToastId(workspaceId: string) {
  return `opencode-unavailable:${workspaceId}`;
}

const EVAL_UNAVAILABLE_PROVIDER_ID = "eval-unavailable-provider";
const FIRST_CHAT_PROVIDER_SYNC_TIMEOUT_MS = 20_000;

function nextEvalUnavailableModel(current: ModelRef | null | undefined) {
  return {
    providerID: EVAL_UNAVAILABLE_PROVIDER_ID,
    modelID: current?.providerID === EVAL_UNAVAILABLE_PROVIDER_ID && current.modelID === "eval-unavailable-model-a"
      ? "eval-unavailable-model-b"
      : "eval-unavailable-model-a",
  } satisfies ModelRef;
}

function singlePickedDirectory(selection: string | string[] | null) {
  return typeof selection === "string"
    ? selection
    : Array.isArray(selection)
      ? selection[0] ?? null
      : null;
}

const NO_ROUTE_SESSIONS: RouteSession[] = [];

function focusedWorkbenchPaneOwner() {
  const workbench = useWorkbenchStore.getState();
  const focused = workbench.focusedPane === "secondary" ? workbench.secondary : workbench.primary;
  return focused
    ? JSON.stringify([workbench.focusedPane, focused.workspaceId, focused.sessionId])
    : null;
}

function personalAgentsOrganizationIdNow(snapshot: { scope: AgentScope; token: string } | null): AgentScope | null {
  if (!snapshot) return null;
  const { scope, token } = snapshot;
  const settings = readDenSettings();
  if (settings.activeOrgId?.trim() !== scope.organizationId || settings.baseUrl !== scope.denBaseUrl || settings.authToken?.trim() !== token) return null;
  const features = getReactQueryClient().getQueryState<Record<string, boolean>>(agentFeatureSnapshotKey(scope));
  return features?.status === "success" && features.data?.personalAgents === true ? scope : null;
}

function attachmentEndpoint(endpoint: ResolvedWorkspaceEndpoint | null) {
  if (hasServerClient(endpoint)) return { client: endpoint.client, workspaceId: endpoint.workspaceId };
  return endpoint ? cloudInlineAttachments : null;
}

export function SessionRoute() {
  const agentsDen = useAutomationsDenContext();
  const navigate = useNavigate();
  const location = useLocation();
  const appsRouteActive = /^(?:\/apps|\/dashboard\/apps)(?:\/|$)/.test(location.pathname);
  const automationsRouteRequested = /^\/automations(?:\/|$)/.test(location.pathname);
  const dashboardRouteRequested = /^\/dashboard(?:\/|$)/.test(location.pathname);
  const activityRouteRequested = location.pathname === "/activity";
  const {
    enabled: mcpAppsDashboardEnabled,
    loading: dashboardAvailabilityLoading,
  } = useDashboardDeploymentAvailability();
  const platform = usePlatform();
  const toggleSidebar = useUiStateStore((state) => state.toggleSidebar);
  const denAuth = useDenAuth();
  const artifactsLabel = "Artifacts";
  const denAuthChecking = denAuth.status === "checking";
  const dashboardSurfaceAvailable = cloudSurfaceAvailable({
    deploymentEnabled: mcpAppsDashboardEnabled,
    authChecking: denAuthChecking,
    signedIn: denAuth.isSignedIn,
  });
  const dashboardRouteActive = dashboardSurfaceAvailable && dashboardRouteRequested;
  const dashboardWorkspaceRoute = dashboardRouteRequested
    && (dashboardAvailabilityLoading || dashboardSurfaceAvailable);
  const { config: shellConfig } = useShellConfig();
  const activityRouteActive = shellConfig.notifications && activityRouteRequested;
  const local = useLocal();
  const automationDeploymentEnabled = useAutomationDeploymentEnabled();
  const automationsEnabled = automationDeploymentEnabled;
  const automationsSurfaceAvailable = cloudSurfaceAvailable({
    deploymentEnabled: automationsEnabled,
    authChecking: denAuthChecking,
    signedIn: denAuth.isSignedIn,
  });
  const automationsRouteActive = automationsSurfaceAvailable && automationsRouteRequested;
  const denSettings = readDenSettings();
  const personalAgentsIdentity = denAuth.verifiedIdentity;
  const personalAgentsToken = denSettings.authToken?.trim();
  const personalAgentsScope = useMemo<AgentScope | null>(() => {
    if (!personalAgentsToken || !(denAuth.isSignedIn || denAuth.status === "checking")) return null;
    if (personalAgentsIdentity && personalAgentsIdentity.organizationId === denSettings.activeOrgId?.trim()) {
      const verified = {
        denBaseUrl: denSettings.baseUrl,
        organizationId: personalAgentsIdentity.organizationId,
        principal: personalAgentsIdentity.principalId,
      };
      rememberAgentScope(verified, personalAgentsToken);
      return verified;
    }
    return denAuth.status === "unavailable" || denAuth.status === "checking"
      ? rememberedAgentScope({ denBaseUrl: denSettings.baseUrl, organizationId: denSettings.activeOrgId?.trim() || null, token: personalAgentsToken })
      : null;
  }, [denAuth.isSignedIn, denAuth.status, denSettings.activeOrgId, denSettings.baseUrl, personalAgentsIdentity, personalAgentsToken]);
  const standingChatFeature = useStandingChatFeature(personalAgentsScope, agentsDen.client);
  const personalAgentsEnabled = standingChatFeature === "enabled";
  const personalAgentsSnapshot = useRef<{ scope: AgentScope; token: string } | null>(null);
  personalAgentsSnapshot.current = personalAgentsScope && personalAgentsToken ? { scope: personalAgentsScope, token: personalAgentsToken } : null;
  const retainedArtifactsScope = dashboardSurfaceAvailable && denAuth.isSignedIn && denAuth.verifiedIdentity
    && denAuth.verifiedIdentity.organizationId === denSettings.activeOrgId
    ? JSON.stringify([denSettings.baseUrl, denSettings.apiBaseUrl, denAuth.verifiedIdentity.principalId, denAuth.verifiedIdentity.organizationId])
    : null;
  const pendingDraftKey = useContext(UnassignedDraftContext);
  const sessionDraftScope = resolveSessionDraftScope({
    hasCloudCredential: Boolean(denSettings.authToken?.trim()),
    verifiedIdentity: denAuth.verifiedIdentity,
  });
  const { sessionId: routeSessionId } = useParams<{ sessionId: string }>();
  const requestedRemoteKey = remoteThreadKeyFromRouteId(routeSessionId);
  const cloudChatScope = useRemoteHelperScope();
  const cloudChatAccess = useCloudChatAccess(cloudChatScope);
  const computersEnabled = useDesktopFeature("computers");
  const applyCreatedConversationComputer = useCallback(({ session, endpoint }: Awaited<ReturnType<typeof createRouteSessionOnEngine>>, draftKey: string, retry: boolean) => {
    if (isCloudEngineBaseUrl(endpoint.opencodeBaseUrl)) {
      const { client, organizationId: org } = cloudChatAccess;
      const cache = getReactQueryClient();
      return applyCloudDraftComputer(draftKey, endpoint.workspaceId, session.id, cloudChatAccess, {
        retry, scope: cloudChatScope,
        defaultComputer: computersEnabled && client && org && cloudChatScope
          ? () => resolveNewChatComputer(cache, client, org, cloudChatScope) : undefined,
        onBound: binding => cache.setQueryData(cloudChatBindingKey(org, cloudChatScope, session.id), binding),
      });
    }
    return applyPendingSessionComputer({ client: endpoint.client, workspaceId: endpoint.workspaceId, sessionId: session.id, draftKey });
  }, [cloudChatAccess, cloudChatScope, computersEnabled]);
  const cloudChatRoute = Boolean(cloudChatScope && requestedRemoteKey && remoteHelperOrigin(requestedRemoteKey, cloudChatScope)?.start.cloudChat);
  const pendingConversations = usePendingConversationStore((state) => state.conversations);
  const [requestedPendingId, showPending] = useOptimistic(cloudChatRoute ? null : new URLSearchParams(location.search).get("pendingConversation"));
  const openPending = useCallback((id: string, path: string) => {
    startTransition(() => {
      showPending(id);
      navigate(path);
    });
  }, [navigate, showPending]);
  const [automationAlert, setAutomationAlert] = useState<{ scope: string; hint: string } | null>(null);
  const automationScope = JSON.stringify([denSettings.baseUrl, denSettings.activeOrgId, denAuth.verifiedIdentity?.principalId]);
  const automationNotice = automationAlert?.scope === automationScope ? automationAlert.hint : undefined;
  useEffect(() => {
    if (activityRouteRequested && !shellConfig.notifications) navigate("/", { replace: true });
  }, [activityRouteRequested, navigate, shellConfig.notifications]);
  useEffect(() => {
    if (!automationsRouteRequested || denAuthChecking || automationsSurfaceAvailable) return;
    navigate("/", { replace: true });
  }, [automationsRouteRequested, automationsSurfaceAvailable, denAuthChecking, navigate]);
  useEffect(() => {
    if (!dashboardRouteRequested || dashboardAvailabilityLoading || denAuthChecking || dashboardSurfaceAvailable) return;
    navigate("/", { replace: true });
  }, [dashboardAvailabilityLoading, dashboardRouteRequested, dashboardSurfaceAvailable, denAuthChecking, navigate]);
  useEffect(() => {
    const authToken = denSettings.authToken?.trim();
    const organizationId = denSettings.activeOrgId?.trim();
    if (!automationsEnabled || !denAuth.isSignedIn || !authToken || !organizationId) {
      setAutomationAlert(null);
      return;
    }
    let cancelled = false;
    const client = createDenClient({ baseUrl: denSettings.baseUrl, token: authToken });
    const refreshAutomationState = () => {
      void client.listAutomations(organizationId, { limit: 100 })
        .then((result) => {
          if (cancelled) return;
          const hint = automationAttentionHint(result.items);
          setAutomationAlert(hint ? { scope: automationScope, hint } : null);
        })
        .catch(() => {
          if (cancelled) return;
          setAutomationAlert(null);
        });
    };
    refreshAutomationState();
    const interval = window.setInterval(refreshAutomationState, 5 * 60_000);
    window.addEventListener(automationsStateChangedEvent, refreshAutomationState);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
      window.removeEventListener(automationsStateChangedEvent, refreshAutomationState);
    };
  }, [
    automationsEnabled,
    automationScope,
    denAuth.isSignedIn,
    denAuth.status,
    denSettings.activeOrgId,
    denSettings.authToken,
    denSettings.baseUrl,
  ]);
  const reloadCoordinator = useReloadCoordinator();
  const checkDesktopRestriction = useCheckDesktopRestriction();
  const orgRestrictions = useOrgRestrictions();
  const orgConfiguredDefaultModel = orgRestrictions.defaultModel;
  const restrictionNotice = useRestrictionNotice();
  const [activeOrganizationRole, setActiveOrganizationRole] = useState<DenOrgRole | null>(null);
  const [openworkServerHostInfoState, setOpenworkServerHostInfoState] = useState<OpenworkServerInfo | null>(null);

  const [developerMode, setDeveloperMode] = useState(() => {
    if (typeof window === "undefined") return false;
    return window.localStorage.getItem("openwork.developerMode") === "1";
  });
  const {
    navigateToWorkspaceSession,
    projects,
    routeWorkspaceId,
    selectedSessionId,
    startupSessionPending,
    remoteThreadKey,
    loading,
    effectiveLoading,
    connectionPending,
    client,
    cloudEngine,
    baseUrl,
    token,
    workspaces,
    setWorkspaces,
    workspacesRef,
    workspaceOrderIds,
    setWorkspaceOrderIds,
    workspaceOrderIdsRef,
    sessionsByWorkspaceId,
    sessionReferenceInventories,
    isSessionReferenceCurrent,
    setSessionsByWorkspaceId,
    sessionsByWorkspaceIdRef,
    errorsByWorkspaceId,
    setErrorsByWorkspaceId,
    workspaceConnectionOverrides,
    routeError,
    setRouteError,
    legacySelectedWorkspaceId,
    setLegacySelectedWorkspaceId,
    retryingWorkspaceIds,
    failedWorkspaceIds,
    retryWorkspaceHistory,
    setRetryingWorkspaceIds,
    startupRetryTimerRef,
    selectedWorkspaceId,
    selectedWorkspace,
    selectedWorkspaceRoot,
    selectedWorkspaceEndpoint,
    selectedWorkspaceServerToken,
    opencodeBaseUrl,
    engineRoutingReady,
    opencodeClient,
    selectedWorkspaceIsLoading,
    selectedWorkspaceError,
    routeNotFoundMessage,
    endpointForWorkspace,
    endpointForSessionWorkspace,
    refreshRouteState,
    reloadWorkspaceSessions,
    previewSessionArchive,
    confirmSessionArchive,
    rememberPendingCreatedSession,
    createWorkspaceSessionMetadataCallbacks,
    handleRuntimeSessionCreated,
    handleRuntimeSessionUpdated,
    handleRuntimeSessionDeleted,
  } = useWorkspaceRouteState({
    preservePendingConversationRoute: cloudChatRoute || Boolean(requestedPendingId && pendingConversations[requestedPendingId]?.scope === sessionDraftScope),
    developerMode,
    workspaceRoute: activityRouteActive ? "activity" : appsRouteActive ? "apps" : automationsRouteActive ? "automations" : dashboardWorkspaceRoute ? "dashboard" : "session",
    onServerSettingsChanged: () => undefined,
    onHostInfo: setOpenworkServerHostInfoState,
  });
  const engineRootEndpoint = useMemo(
    () => (isDesktopRuntime() && !loading && workspaces.length === 0
      ? resolveEngineRootEndpoint({ baseUrl, token })
      : null),
    [baseUrl, loading, token, workspaces.length],
  );
  const providerAuthClient = useMemo(() => {
    if (opencodeClient || !engineRootEndpoint) return opencodeClient;
    return createClient(engineRootEndpoint.opencodeBaseUrl, undefined, { token: engineRootEndpoint.token, mode: "openwork" });
  }, [engineRootEndpoint, opencodeClient]);
  const modelProfileId = useWorkspaceModelProfile();
  const workspaceDefaultScope = workspaceModelScope({ profileId: modelProfileId,
    workspaceId: selectedWorkspaceEndpoint?.workspaceId ?? selectedWorkspaceId, opencodeBaseUrl, localRuntime: isDesktopRuntime() });
  const savedWorkspaceDefault = useWorkspaceDefaultModel(workspaceDefaultScope);
  const newChatProjectId = sessionManagementStore((state) => !projects.active || !selectedWorkspaceId || selectedWorkspaceId !== projects.homeId ? undefined
    : selectedSessionId ? state.groupsByWorkspace[selectedWorkspaceId]?.assignments[selectedSessionId]
      : new URLSearchParams(location.search).get("draftGroup") || undefined);
  const projectDefault = useWorkspaceDefaultModel(projectModelScope(workspaceDefaultScope, newChatProjectId));
  const workspaceDefault = projectDefault ?? savedWorkspaceDefault;
  const lastUsedModel = useLastUsedModel(projectModelScope(workspaceDefaultScope, newChatProjectId) ?? workspaceDefaultScope);
  const draftModelKey = JSON.stringify([location.key, modelProfileId, selectedWorkspaceId, newChatProjectId]);
  const [draftModel, setDraftModel] = useState<{ key: string; model: ModelRef; variant: string | null } | null>(null);
  const currentDraftModel = draftModel?.key === draftModelKey ? draftModel : null;
  const [unusableOrgDefaultKey, setUnusableOrgDefaultKey] = useState<string | null>(null);
  const orgNewTaskModel = useMemo(() => {
    const model = orgDefaultModelForEngine(orgConfiguredDefaultModel, opencodeBaseUrl);
    return model && `${model.providerID}/${model.modelID}` !== unusableOrgDefaultKey ? model : null;
  }, [orgConfiguredDefaultModel, opencodeBaseUrl, unusableOrgDefaultKey]);
  const appNewChatDefault = { orgDefault: orgNewTaskModel,
    appDefault: { model: local.prefs.defaultModel, variant: local.prefs.modelVariant ?? null } };
  const newChatDefault = newChatDefaultModel({ workspaceDefault, ...appNewChatDefault });
  const sharedNewChatDefault = newChatDefaultModel({ workspaceDefault: savedWorkspaceDefault, ...appNewChatDefault });
  const configuredNewTaskModel = newChatDefault.model;
  const autoAccessWorkspace = { openworkServerClient: selectedWorkspaceEndpoint?.client ?? (engineRootEndpoint ? client : null),
    workspaceId: selectedWorkspaceEndpoint?.workspaceId ?? "" };
  const observedAutoSnapshot = useObservedAutoAccessSnapshot(autoAccessWorkspace);
  const observedAutoStatus = observedAutoSnapshot?.status === "success" ? observedAutoSnapshot.data : undefined;
  const autoChecking = isDesktopRuntime() && observedAutoSnapshot?.status !== "error" && !observedAutoStatus;
  useWorkspaceDefaultModelSync({ endpoint: selectedWorkspaceEndpoint, connected: !selectedWorkspaceError,
    model: modelForNewTask(sharedNewChatDefault.model, observedAutoStatus, autoChecking), variant: sharedNewChatDefault.variant, pending: autoChecking });
  const saveNewTaskModel = useCallback((model: ModelRef, variant: string | null, projectId: string | undefined) => {
    const scope = workspaceModelScope({ profileId: modelProfileId,
      workspaceId: selectedWorkspaceEndpoint?.workspaceId ?? selectedWorkspaceId, opencodeBaseUrl, localRuntime: isDesktopRuntime() });
    if (scope) {
      if (!setWorkspaceDefaultModel(projectModelScope(scope, projectId) ?? scope, model, variant)) toast.error(`${projectId ? "Project" : "Workspace"} default could not be saved.`);
    } else if (!selectedWorkspaceId) {
      local.setPrefs((previous) => ({ ...previous, defaultModel: model, modelVariant: variant }));
    }
  }, [modelProfileId, selectedWorkspaceEndpoint?.workspaceId, selectedWorkspaceId, opencodeBaseUrl, local]);
  const changeNewTaskModel = useCallback((model: ModelRef, variant: string | null = null) => {
    setDraftModel({ key: draftModelKey, model, variant });
  }, [draftModelKey]);
  const replacedProjectId = projectDefault ? newChatProjectId : undefined;
  const replaceNewTaskModel = useCallback((model: ModelRef) => saveNewTaskModel(model, null, replacedProjectId), [saveNewTaskModel, replacedProjectId]);
  const routeNavigationRef = useRef({ locationKey: location.key, generation: 0 });
  if (routeNavigationRef.current.locationKey !== location.key) {
    routeNavigationRef.current = {
      locationKey: location.key,
      generation: routeNavigationRef.current.generation + 1,
    };
  }
  const selectedConversationRef = useRef({
    workspaceId: selectedWorkspaceId,
    sessionId: selectedSessionId,
    draftScope: sessionDraftScope,
    location: `${location.pathname}${location.search}`,
    locationKey: location.key,
    navigationGeneration: routeNavigationRef.current.generation,
  });
  selectedConversationRef.current = {
    workspaceId: selectedWorkspaceId,
    sessionId: selectedSessionId,
    draftScope: sessionDraftScope,
    location: `${location.pathname}${location.search}`,
    locationKey: location.key,
    navigationGeneration: routeNavigationRef.current.generation,
  };
  const canPrefetchSelectedWorkspace = Boolean(opencodeClient && selectedWorkspaceEndpoint && !selectedWorkspaceError);
  const prefetchRuntimeWorkspaceId = selectedWorkspaceEndpoint?.workspaceId;
  const cancelOpeningPrefetchRef = useRef<(() => void) | undefined>(undefined);
  const handlePrefetchSession = useCallback((workspaceId: string, sessionId: string) => {
    if (workspaceId !== selectedWorkspaceId || !canPrefetchSelectedWorkspace || !prefetchRuntimeWorkspaceId || !selectedWorkspaceServerToken
      || !sessionsByWorkspaceIdRef.current[workspaceId]?.some((session) => session.id === sessionId)) return;
    const endpoint = { opencodeBaseUrl: opencodeBaseUrl.trim(), token: selectedWorkspaceServerToken.trim() };
    const cancel = prefetchOpeningSessionHistory(getReactQueryClient(), {
      ...sessionHistoryIdentity({ draftScope: sessionDraftScope, opencodeBaseUrl: endpoint.opencodeBaseUrl, runtimeWorkspaceId: prefetchRuntimeWorkspaceId, sessionId }),
      sessionId,
      authToken: endpoint.token,
      readSnapshot: (signal, window) => composeNativeSessionHistory(endpoint, sessionId, { ...window, signal }),
    });
    if (cancel) cancelOpeningPrefetchRef.current = cancel;
    return cancel;
  }, [selectedWorkspaceId, canPrefetchSelectedWorkspace, prefetchRuntimeWorkspaceId, opencodeBaseUrl, selectedWorkspaceServerToken, sessionDraftScope, sessionsByWorkspaceIdRef]);
  useEffect(() => () => {
    cancelOpeningPrefetchRef.current?.();
    cancelOpeningPrefetchRef.current = undefined;
  }, [handlePrefetchSession]);
  const dashboardEndpoints = useMemo(() => {
    if (!dashboardRouteActive && !retainedArtifactsScope) return [];
    const endpoints: ResolvedWorkspaceEndpoint[] = [];
    if (selectedWorkspaceEndpoint) endpoints.push(selectedWorkspaceEndpoint);
    for (const workspace of workspaces) {
      const endpoint = endpointForWorkspace(workspace);
      if (endpoint && !endpoints.some((existing) => existing.workspaceId === endpoint.workspaceId)) {
        endpoints.push(endpoint);
      }
    }
    return endpoints;
  }, [dashboardRouteActive, retainedArtifactsScope, endpointForWorkspace, selectedWorkspaceEndpoint, workspaces]);
  const dashboardEndpoint = dashboardEndpoints[0] ?? null;
  const dashboardFallbackEndpoints = useMemo(
    () => dashboardEndpoints.slice(1).flatMap((endpoint) => hasServerClient(endpoint) ? [{
      client: endpoint.client,
      workspaceId: endpoint.workspaceId,
    }] : []),
    [dashboardEndpoints],
  );
  const cloudWorkspace = useCloudWorkspaceStatus();
  const previousCloudWorkspaceStatusRef = useRef<typeof cloudWorkspace.viewModel.variant | null>(null);
  useEffect(() => {
    const previousStatus = previousCloudWorkspaceStatusRef.current;
    previousCloudWorkspaceStatusRef.current = cloudWorkspace.viewModel.variant;
    if (!shouldRefetchCloudWorkspaceOnReadyTransition({
      previousStatus,
      nextStatus: cloudWorkspace.viewModel.variant,
      gatewayMode: cloudWorkspace.gatewayMode && cloudWorkspace.visible,
    })) return;
    void refreshRouteState({ supersede: true });
  }, [cloudWorkspace.gatewayMode, cloudWorkspace.viewModel.variant, cloudWorkspace.visible, refreshRouteState]);
  const providerBaseUrl = opencodeBaseUrl || engineRootEndpoint?.opencodeBaseUrl || "";
  const providerListQuery = useProviderListQuery({
    client: providerAuthClient,
    baseUrl: providerBaseUrl,
    directory: selectedWorkspaceRoot || undefined,
  });
  const refetchProviderList = providerListQuery.refetch;
  const retryEngineCatalog = useCallback(async () => {
    await refetchProviderList({ cancelRefetch: false });
  }, [refetchProviderList]);
  const engineCatalog = useMemo(() => {
    if (!isCloudEngineBaseUrl(opencodeBaseUrl)) return null;
    const catalog = cloudEngineCatalogStatus({
      data: providerListQuery.data,
      error: providerListQuery.error,
      isPlaceholderData: providerListQuery.isPlaceholderData,
    });
    return {
      cloudCatalogState: catalog.state,
      cloudCatalogMessage: catalog.message,
      onRetryCloudCatalog: catalog.retryable && opencodeClient ? retryEngineCatalog : undefined,
    };
  }, [opencodeBaseUrl, opencodeClient, providerListQuery.data, providerListQuery.error, providerListQuery.isPlaceholderData, retryEngineCatalog]);
  const connectSessionId = useWorkbenchStore((state) => selectedSessionId && state.focusedPane === "secondary"
    && state.secondary?.workspaceId === selectedWorkspaceId
    ? state.secondary.sessionId
    : selectedSessionId);
  const connectSessionModel = useSessionModelStore((state) =>
    connectSessionId ? state.bySessionId[connectSessionId]?.model ?? null : null);
  const connectOrgModel = useMemo(() => orgDefaultModelForEngine(orgConfiguredDefaultModel, opencodeBaseUrl),
    [orgConfiguredDefaultModel, opencodeBaseUrl]);
  const cloudMcpProviderModel = useMemo(() => cloudMcpModelContext({
    sessionModel: connectSessionModel,
    workspaceModel: workspaceDefault?.model,
    orgModel: connectOrgModel,
    globalModel: local.prefs.defaultModel,
    providerList: providerListQuery.isError ? undefined : providerListQuery.data,
  }), [connectSessionModel, workspaceDefault, connectOrgModel, local.prefs.defaultModel, providerListQuery.data, providerListQuery.isError]);
  const sessionMcpMaintenance = useSessionMcpMaintenance({
    cloudSignedIn: denAuth.isSignedIn,
    cloudAuthStatus: denAuth.status,
    client: selectedWorkspaceEndpoint?.client ?? null,
    workspaceId: selectedWorkspaceEndpoint?.workspaceId ?? null,
    opencodeClient,
    directory: selectedWorkspaceRoot,
    engineReloadBusy: reloadCoordinator.reloadBusy,
    providerModel: cloudMcpProviderModel,
  });
  const {
    state: cloudMcpSubmissionState,
    submit: submitWithCloudMcpReadiness,
    clearFailure: clearCloudMcpSubmissionFailure,
  } = useCloudMcpSubmitReadiness({
    cloudAuthStatus: denAuth.status,
    client: selectedWorkspaceEndpoint?.client ?? null,
    workspaceId: selectedWorkspaceEndpoint?.workspaceId ?? null,
    providerModel: cloudMcpProviderModel,
  });
  const newTaskAgent = local.prefs.selectedAgent;
  const setNewTaskAgent = useCallback(
    (agent: string | null) => {
      local.setPrefs((previous) => ({ ...previous, selectedAgent: agent }));
    },
    [local.setPrefs],
  );
  const agentSessionId = useWorkbenchStore((state) => selectedSessionId && state.focusedPane === "secondary" && state.secondary
    ? state.secondary.sessionId
    : selectedSessionId);
  const { selectedAgent, setAgent: setSelectedAgent } = useSessionAgentSelection({
    sessionId: agentSessionId,
    fallbackAgent: newTaskAgent,
    onFallbackAgentChange: setNewTaskAgent,
  });
  const [createWorkspaceOpen, setCreateWorkspaceOpen] = useState(false);
  const [createWorkspaceBusy, setCreateWorkspaceBusy] = useState(false);
  const [createWorkspaceError, setCreateWorkspaceError] = useState<string | null>(null);
  const [renameWorkspaceId, setRenameWorkspaceId] = useState<string | null>(null);
  const [renameWorkspaceTitle, setRenameWorkspaceTitle] = useState("");
  const [renameWorkspaceBusy, setRenameWorkspaceBusy] = useState(false);
  const [paletteAccessibleTargets, setPaletteAccessibleTargets] = useState<OpenTarget[]>([]);
  const updatePaletteAccessibleTargets = useCallback((next: OpenTarget[]) => {
    setPaletteAccessibleTargets((current) => sameOpenTargets(current, next) ? current : next);
  }, []);
  const [providers, setProviders] = useState<ProviderListItem[]>([]);
  const [providerDefaults, setProviderDefaults] = useState<Record<string, string>>({});
  const [providerConnectedIds, setProviderConnectedIds] = useState<string[]>([]);
  const [disabledProviderIds, setDisabledProviderIds] = useState<string[]>([]);
  const [denSessionVersion, setDenSessionVersion] = useState(0);
  useEffect(() => {
    const handler = () => setDenSessionVersion((v) => v + 1);
    window.addEventListener(denSessionUpdatedEvent, handler);
    window.addEventListener(denSettingsChangedEvent, handler);
    return () => {
      window.removeEventListener(denSessionUpdatedEvent, handler);
      window.removeEventListener(denSettingsChangedEvent, handler);
    };
  }, []);

  useEffect(() => {
    updatePaletteAccessibleTargets([]);
    if (selectedSessionId && !window.matchMedia("(pointer: coarse)").matches) {
      useComposerStateStore.setState({ pendingFocusSessionId: selectedSessionId });
    }
  }, [selectedSessionId, selectedWorkspaceId]);

  const activeReloadBlockingSessions = useMemo(
    () =>
      Object.values(sessionsByWorkspaceId)
        .flat()
        .flatMap((session) => {
          if (!isActiveSessionStatus(getSessionStatus(session))) return [];
          const id = String(session?.id ?? "");
          if (!id) return [];
          return [{
            id,
            title:
              String(session?.title ?? session?.slug ?? session?.id ?? "").trim() ||
              t("session.untitled"),
          }];
        }),
    [sessionsByWorkspaceId],
  );
  const selectSessionChildIds = useMemo(createSessionChildIdsSelector, []);
  const sessionChildIdsByWorkspaceId = useSessionActivityStore(selectSessionChildIds);
  const selectedInteractionSessionIds = useMemo(() => {
    const selected = selectedSessionId?.trim();
    if (!selected) return [];
    if (cloudEngine) return [selected];
    const sessions = sessionsByWorkspaceId[selectedWorkspaceId] ?? [];
    const children = sessionChildIdsByWorkspaceId[selectedWorkspaceEndpoint?.workspaceId ?? selectedWorkspaceId];
    return [selected, ...getSessionDescendantIds(sessions, selected, children)];
  }, [cloudEngine, selectedSessionId, selectedWorkspaceId, selectedWorkspaceEndpoint?.workspaceId, sessionsByWorkspaceId, sessionChildIdsByWorkspaceId]);
  const selectedReadOnlyChild = cloudEngine && Boolean(sessionsByWorkspaceId[selectedWorkspaceId]
    ?.find(session => session.id === selectedSessionId)?.parentID);
  const activeSelectedWorkspaceSessionIds = useMemo(
    () => Array.from(new Set([
      ...selectedInteractionSessionIds,
      ...(sessionsByWorkspaceId[selectedWorkspaceId] ?? []).flatMap((session) => {
        if (!isActiveSessionStatus(getSessionStatus(session))) return [];
        const id = String(session?.id ?? "").trim();
        return id ? [id] : [];
      }),
    ])),
    [selectedInteractionSessionIds, selectedWorkspaceId, sessionsByWorkspaceId],
  );
  useEffect(() => {
    if (!isDesktopRuntime() || selectedWorkspace?.workspaceType !== "local") return;
    let cancelled = false;
    let checking = false;
    const interval = window.setInterval(async () => {
      if (checking || document.visibilityState !== "visible") return;
      checking = true;
      try {
        const info = await openworkServerInfo();
        if (cancelled || !info.running || info.generation === openworkServerHostInfoState?.generation) return;
        await refreshRouteState({ supersede: true });
      } catch {
      } finally {
        checking = false;
      }
    }, 10_000);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [openworkServerHostInfoState?.generation, refreshRouteState, selectedWorkspace?.workspaceType]);

  const serverEndpointForWorkspace = useCallback((workspace: RouteWorkspace | null | undefined) => {
    const endpoint = endpointForWorkspace(workspace);
    return hasServerClient(endpoint) ? endpoint : null;
  }, [endpointForWorkspace]);
  const { engineReloadVersion, reloadWorkspaceEngineFromUi } = useEngineReload({
    client,
    opencodeBaseUrl,
    workspaceId: selectedWorkspaceId,
    workspace: selectedWorkspace,
    endpointForWorkspace: serverEndpointForWorkspace,
    activeReloadBlockingSessions,
    onError: setRouteError,
    refreshRouteState,
  });

  const environmentRuntimeKey = useMemo(
    () => buildOpenworkEnvRuntimeKey({
      baseUrl: client?.baseUrl ?? null,
      pid: openworkServerHostInfoState?.pid ?? null,
      port: openworkServerHostInfoState?.port ?? null,
    }),
    [client?.baseUrl, openworkServerHostInfoState?.pid, openworkServerHostInfoState?.port],
  );

  const handleApplyEnvironmentChanges = useCallback(async () => {
    if (!isDesktopRuntime()) {
      throw new Error(t("settings.environment.apply_unavailable"));
    }
    if (activeReloadBlockingSessions.length > 0) {
      throw new Error(t("settings.environment.apply_blocked_active_tasks"));
    }
    if (!selectedWorkspaceRoot) {
      throw new Error(t("settings.environment.apply_no_local_workspace"));
    }
    const reloaded = await reloadWorkspaceEngineFromUi();
    if (!reloaded) {
      throw new Error(t("app.error_connect_first"));
    }
  }, [activeReloadBlockingSessions.length, reloadWorkspaceEngineFromUi, selectedWorkspaceRoot]);

  const pendingConversation = pendingConversationForRoute(pendingConversations, requestedPendingId, sessionDraftScope, selectedWorkspaceId, location.pathname === "/session");
  const workspaceSessionGroups = useMemo(() => {
    const lists = withPendingSessionPublication(sessionsByWorkspaceId, pendingConversations, sessionDraftScope);
    const stalled = Boolean(routeError) && !loading && !connectionPending;
    return toSessionGroups(workspaces, lists, errorsByWorkspaceId, new Set(stalled ? [] : retryingWorkspaceIds),
      new Set(stalled ? [...failedWorkspaceIds, ...retryingWorkspaceIds] : failedWorkspaceIds));
  }, [routeError, loading, connectionPending, errorsByWorkspaceId, failedWorkspaceIds, retryingWorkspaceIds, sessionsByWorkspaceId, workspaces, pendingConversations, sessionDraftScope]);
  useEffect(() => {
    for (const entry of Object.values(pendingConversations)) {
      if (entry.scope === sessionDraftScope && entry.session && sessionsByWorkspaceId[entry.destination.workspaceId]?.some((session) => session.id === entry.sessionId)) {
        acknowledgePendingSession(sessionDraftScope, entry.destination.workspaceId, entry.session.id);
      }
    }
  }, [sessionsByWorkspaceId, sessionDraftScope, pendingConversations]);
  useEffect(() => {
    if (!pendingConversation?.sessionId) return;
    carryDraftBrowser(pendingConversation.sessionId);
    writeLastSessionFor(pendingConversation.destination.workspaceId, pendingConversation.sessionId);
    navigateToWorkspaceSession(pendingConversation.destination.workspaceId, pendingConversation.sessionId);
  }, [pendingConversation?.sessionId, pendingConversation?.destination.workspaceId, navigateToWorkspaceSession]);
  const cloudProjects = useCloudProjectEndpoint(cloudEngine && projects.available ? projects.homeId : undefined);
  useSessionGroupSync({
    workspaces,
    endpointForWorkspace: workspace => cloudProjects && workspace?.id === cloudProjects.workspaceId
      ? cloudProjects : serverEndpointForWorkspace(workspace),
  });
  const [projectDialogOpen, setProjectDialogOpen] = useState(false);
  if (projectDialogOpen && !projects.active) setProjectDialogOpen(false);
  const selectedWorkspaceGroupState = sessionManagementStore((state) => (
    selectedWorkspaceId ? state.groupsByWorkspace[selectedWorkspaceId] : undefined
  ));
  const projectGroupStates = sessionManagementStore((state) => state.groupsByWorkspace);
  const projectTargets = useMemo(
    () => projects.active ? projectMoveTargets(workspaceSessionGroups, projectGroupStates, projects.homeId) : undefined,
    [projectGroupStates, projects.active, projects.homeId, workspaceSessionGroups],
  );
  const assignSessionToGroup = sessionManagementStore((state) => state.assignGroup);
  const currentSessionPinned = sessionManagementStore((state) => (
    selectedSessionId ? state.pinnedIds.includes(selectedSessionId) : false
  ));
  const seedWorkspaceActivitySessions = useSessionActivityStore((state) => state.seedWorkspaceSessions);
  const sessionActivityByWorkspaceId = useSessionActivityStore((state) => state.statusesByWorkspaceId);
  const sessionWaitingByWorkspaceId = useSessionActivityStore((state) => state.waitingByWorkspaceId);
  const selectRuntimeAttention = useMemo(createWorkspaceSessionAttentionSelector, []);
  const selectSidebarAttention = useMemo(createWorkspaceSessionAttentionSelector, []);

  useEffect(() => {
    for (const group of workspaceSessionGroups) {
      seedWorkspaceActivitySessions(group.workspace.id, group.sessions);
    }
  }, [seedWorkspaceActivitySessions, workspaceSessionGroups]);

  const attentionLocale = currentLocale();
  const onboardingImprovement = useDesktopFeature("onboardingImprovement");
  const starterIdentity = denAuth.isSignedIn && denAuth.verifiedIdentity?.organizationId === agentsDen.organizationId
    ? denAuth.verifiedIdentity : null;
  const starterQueryKey = ["den", "connected-app-starters", denSettings.baseUrl,
    starterIdentity?.organizationId, starterIdentity?.principalId] as const;
  const showConnectedAppStarters = onboardingImprovement && Boolean(starterIdentity) && !hasOrganizationStarterPrompts(orgRestrictions.onboardingPrompts);
  const [recentStarter, setRecentStarter] = useState<{ scope: string; id: string } | null>(null);
  const starterScope = JSON.stringify(starterQueryKey);
  const { data: connectedAppSuggestions } = useQuery({
    queryKey: starterQueryKey,
    queryFn: async () => {
      if (!agentsDen.client || !starterIdentity) return [];
      return agentsDen.client.listMcpConnections(starterIdentity.organizationId, "usable");
    },
    select: connections => readyConnectedAppStarters(connections, recentStarter?.scope === starterScope ? recentStarter.id : undefined, dashboardSurfaceAvailable),
    enabled: showConnectedAppStarters && agentsDen.ready && !requestedPendingId && !selectedSessionId
      && (location.pathname === "/session" || location.pathname === workspaceSessionRoute(selectedWorkspaceId)),
    retry: false,
  });
  const identifyRuns = projects.recent ? projects.recent.scheduled !== "shown" : onboardingImprovement;
  const desktopRuns = useDesktopRunSessions(workspaceSessionGroups, automationsEnabled && identifyRuns);
  const remoteSessionLiveSyncEnabled = useDesktopFeature("remoteSessionLiveSync");
  setRemoteSessionLiveSync(remoteSessionLiveSyncEnabled);
  const remoteAttentionKey = useRemoteThreadAttentionKey();
  const remoteWorking = useRemoteThreadWorkingSessionIds(remoteSessionLiveSyncEnabled);
  const sideChats = useWorkbenchStore((state) => state.sideChats);
  const parentSideChatsEnabled = useDesktopFeature("parentSideChats");
  const promotedSideChats = sessionManagementStore(state => parentSideChatsEnabled ? state.promotedSideChatIdsByWorkspace : undefined);
  const sideChatPinnedIds = sessionManagementStore(state => parentSideChatsEnabled ? state.pinnedIds : undefined);
  const sideChatGroups = sessionManagementStore(state => parentSideChatsEnabled ? state.groupsByWorkspace : undefined);
  const sideChatExclusions = useMemo(() => ({ promoted: promotedSideChats, pinned: sideChatPinnedIds, groups: sideChatGroups }),
    [promotedSideChats, sideChatPinnedIds, sideChatGroups]);
  const parentSideChatIndex = useMemo(() => parentSideChatsEnabled ? buildParentSideChatIndex(workspaceSessionGroups, sideChatExclusions) : undefined,
    [parentSideChatsEnabled, sideChatExclusions, workspaceSessionGroups]);
  const ownedSideChatKeys = parentSideChatIndex?.keys;
  const ownedSideChatsFor = useCallback((workspaceId: string) => {
    const state = sessionManagementStore.getState();
    return buildParentSideChats(sessionsByWorkspaceIdRef.current[workspaceId] ?? [], sideChatExclusionsFor(workspaceId, {
      promoted: state.promotedSideChatIdsByWorkspace, pinned: state.pinnedIds, groups: state.groupsByWorkspace,
    }));
  }, [sessionsByWorkspaceIdRef]);
  const sideChatOwnershipQueue = useRef(new Map<string, Promise<void>>());
  const writeSideChatOwnership = useCallback((workspaceId: string, sessionId: string, parentId: string, owned: boolean) => {
    const key = workbenchSessionKey({ workspaceId, sessionId });
    return enqueueSideChatOwnershipWrite(sideChatOwnershipQueue.current, key, async () => {
      const workspace = workspacesRef.current.find(item => item.id === workspaceId);
      const endpoint = endpointForSessionWorkspace(workspace);
      if (!endpoint || !isOpencodeV2BaseUrl(endpoint.opencodeBaseUrl)) throw new Error("Side chat workspace is unavailable.");
      const engine = createClientV2(endpoint.opencodeBaseUrl, workspace?.path, { token: endpoint.token });
      if (owned) await engine.restoreSessionSideChatOwnership(sessionId, parentId);
      else await engine.clearSessionSideChatOwnership(sessionId, parentId);
      await reloadWorkspaceSessions(workspaceId).catch(() => undefined);
    });
  }, [endpointForSessionWorkspace, reloadWorkspaceSessions, workspacesRef]);
  const routeSelectionRef = useRef({ workspaceId: selectedWorkspaceId, sessionId: selectedSessionId });
  routeSelectionRef.current = { workspaceId: selectedWorkspaceId, sessionId: selectedSessionId };
  const handleMoveSessionToProject = useCallback(async (
    session: { workspaceId: string; sessionId: string },
    target: ProjectMoveTarget,
  ) => {
    const scope = projects.chatGroups?.scope;
    const ownedSideChatIds = (workspaceId: string, sessionId: string) => parentSideChatsEnabled
      ? (sessionsByWorkspaceIdRef.current[workspaceId] ?? []).filter((item) =>
        item.id !== sessionId && item.openworkSessionLink?.kind === "side"
        && item.openworkSessionLink.owned === true && item.openworkSessionLink.parentID === sessionId,
      ).map((item) => item.id)
      : [];
    const dependencies: MoveSessionProjectDependencies = {
      workspace: (workspaceId) => workspacesRef.current.find((workspace) => workspace.id === workspaceId) ?? null,
      moveOnEngine: async ({ workspaceId, sessionId, directory }) => {
        const workspace = workspacesRef.current.find((candidate) => candidate.id === workspaceId);
        if (!workspace) throw new Error(t("projects.move_project_unavailable"));
        const endpoint = endpointForSessionWorkspace(workspace);
        if (!endpoint) throw new Error(t("projects.move_project_unavailable"));
        if (!isOpencodeV2BaseUrl(endpoint.opencodeBaseUrl)) throw new Error(t("projects.move_update_required"));
        const engine = createClientV2(endpoint.opencodeBaseUrl, workspace.path, { token: endpoint.token });
        const result = await engine.moveSession({ sessionID: sessionId, directory });
        if (!result.response.ok) {
          const detail = result.error && typeof result.error === "object" && "message" in result.error
            && typeof result.error.message === "string" ? result.error.message : "";
          throw new Error(detail || t("projects.move_failed"));
        }
      },
      ownedSideChatIds,
      assignedGroupId: (workspaceId, sessionId) =>
        sessionManagementStore.getState().groupsByWorkspace[workspaceId]?.assignments[sessionId] ?? null,
      assignGroup: (workspaceId, sessionId, groupId) => {
        assignSessionToGroup(workspaceId, sessionId, groupId);
      },
      reloadWorkspaces: async (workspaceIds) => {
        await Promise.all(workspaceIds.map((workspaceId) => reloadWorkspaceSessions(workspaceId).catch(() => undefined)));
      },
      sessionListedIn: (workspaceId, sessionId) =>
        Boolean(sessionsByWorkspaceIdRef.current[workspaceId]?.some((item) => item.id === sessionId)),
    };
    const move = async (from: { workspaceId: string; sessionId: string }, to: ProjectMoveTarget) => {
      const movedIds = await moveSessionToProject({ session: from, destination: to }, dependencies);
      if (to.workspaceId !== from.workspaceId) {
        for (const movedId of movedIds) {
          relinkMovedSession(scope,
            { workspaceId: from.workspaceId, sessionId: movedId },
            { workspaceId: to.workspaceId, sessionId: movedId });
        }
      }
      return movedIds;
    };
    const previousGroups = new Map<string, string | null>();
    for (const movedId of [session.sessionId, ...ownedSideChatIds(session.workspaceId, session.sessionId)]) {
      previousGroups.set(movedId, sessionManagementStore.getState().groupsByWorkspace[session.workspaceId]?.assignments[movedId] ?? null);
    }
    const sourceWorkspace = workspacesRef.current.find((workspace) => workspace.id === session.workspaceId);
    const previousGroupLabel = previousGroups.get(session.sessionId)
      ? sessionManagementStore.getState().groupsByWorkspace[session.workspaceId]?.groups.find((group) => group.id === previousGroups.get(session.sessionId))?.label
      : undefined;
    const sourceLabel = previousGroupLabel
      || sourceWorkspace?.displayName?.trim() || sourceWorkspace?.name?.trim() || sourceWorkspace?.path?.trim()
      || t("session.workspace_fallback");
    try {
      const movedIds = await move(session, target);
      const selected = routeSelectionRef.current;
      if (selected.sessionId && selected.workspaceId === session.workspaceId && movedIds.includes(selected.sessionId)) {
        navigateToWorkspaceSession(target.workspaceId, selected.sessionId);
      }
      toast.success(t("chat_groups.moved", { name: target.label }), {
        action: {
          label: t("common.undo"),
          onClick: () => {
            void (async () => {
              try {
                const restoredIds = await move(
                  { workspaceId: target.workspaceId, sessionId: session.sessionId },
                  { workspaceId: session.workspaceId, groupId: previousGroups.get(session.sessionId) ?? null, label: sourceLabel },
                );
                for (const restoredId of restoredIds) {
                  const previousGroup = previousGroups.get(restoredId) ?? null;
                  if (previousGroup) assignSessionToGroup(session.workspaceId, restoredId, previousGroup);
                }
                const current = routeSelectionRef.current;
                if (current.sessionId && current.workspaceId === target.workspaceId && restoredIds.includes(current.sessionId)) {
                  navigateToWorkspaceSession(session.workspaceId, current.sessionId);
                }
                toast.success(t("chat_groups.moved", { name: sourceLabel }));
              } catch (error) {
                toast.error(error instanceof Error && error.message ? error.message : t("projects.move_failed"));
              }
            })();
          },
        },
      });
    } catch (error) {
      toast.error(error instanceof Error && error.message ? error.message : t("projects.move_failed"));
    }
  }, [assignSessionToGroup, endpointForSessionWorkspace, navigateToWorkspaceSession, parentSideChatsEnabled, projects.chatGroups?.scope, reloadWorkspaceSessions]);
  const applySideChatPromotion = useCallback((workspaceId: string, sessionId: string, parentId: string) => {
    sessionManagementStore.getState().promoteSideChat(workspaceId, sessionId);
    markFeatureUsed("parentSideChats");
    void writeSideChatOwnership(workspaceId, sessionId, parentId, false).catch(() => {
      if (!sideChatOwnershipQueue.current.has(workbenchSessionKey({ workspaceId, sessionId }))) {
        toast.info(t("session_management.side_chat_promotion_local"));
      }
    });
  }, [writeSideChatOwnership]);
  const restoreSideChatToParent = useCallback((workspaceId: string, sessionId: string, options?: { silent?: boolean }) => {
    if (!parentSideChatsEnabled) return;
    const workspaceSessions = sessionsByWorkspaceIdRef.current[workspaceId] ?? [];
    const eligibility = returnToParentEligibility(workspaceSessions, sessionId, ownedSideChatsFor(workspaceId));
    if (!eligibility?.eligible) return;
    const { parentId, parentTitle } = eligibility;
    const key = workbenchSessionKey({ workspaceId, sessionId });
    const store = sessionManagementStore.getState();
    const wasPinned = store.pinnedIds.includes(sessionId);
    const wasPromoted = store.promotedSideChatIdsByWorkspace[workspaceId]?.includes(sessionId);
    const priorGroupId = store.groupsByWorkspace[workspaceId]?.assignments[sessionId] ?? null;
    const restorePlacement = () => {
      const latest = sessionManagementStore.getState();
      if (wasPinned && !latest.pinnedIds.includes(sessionId)) latest.togglePin(sessionId);
      if (priorGroupId && !latest.groupsByWorkspace[workspaceId]?.assignments[sessionId]) assignSessionToGroup(workspaceId, sessionId, priorGroupId);
    };
    if (wasPinned) store.togglePin(sessionId);
    if (priorGroupId) assignSessionToGroup(workspaceId, sessionId, null);
    store.unpromoteSideChat(workspaceId, sessionId);
    markFeatureUsed("parentSideChats");

    if (selectedWorkspaceId === workspaceId && selectedSessionId === sessionId) {
      const workspace = workspacesRef.current.find(item => item.id === workspaceId);
      const workspaceTitle = workspace?.displayName?.trim() || workspace?.name?.trim() || workspace?.path?.trim() || workspaceId;
      const session = workspaceSessions.find(item => item.id === sessionId);
      const parentTab = { workspaceId, workspaceTitle, sessionId: parentId, title: parentTitle };
      const childTab = { workspaceId, workspaceTitle, sessionId, title: getDisplaySessionTitle(session?.title) };
      useWorkbenchStore.getState().openSideChatForOwner(parentTab, childTab, { activateOwner: true });
      navigateToWorkspaceSession(workspaceId, parentId);
    }

    void writeSideChatOwnership(workspaceId, sessionId, parentId, true).then(() => {
      if (options?.silent || sideChatOwnershipQueue.current.has(key)) return;
      toast(t("session_management.side_chat_returned_toast", { parent: parentTitle }), {
        action: {
          label: t("common.undo"),
          onClick: () => {
            applySideChatPromotion(workspaceId, sessionId, parentId);
            restorePlacement();
          },
        },
      });
    }, () => {
      if (sideChatOwnershipQueue.current.has(key)) return;
      if (wasPromoted) store.promoteSideChat(workspaceId, sessionId);
      restorePlacement();
      toast.info(t("session_management.side_chat_return_local"));
    });
  }, [applySideChatPromotion, assignSessionToGroup, navigateToWorkspaceSession, ownedSideChatsFor, parentSideChatsEnabled, selectedSessionId, selectedWorkspaceId, sessionsByWorkspaceIdRef, workspacesRef, writeSideChatOwnership]);
  const restoreSideChatToParentRef = useRef(restoreSideChatToParent);
  restoreSideChatToParentRef.current = restoreSideChatToParent;
  const promoteSideChat = useCallback((workspaceId: string, sessionId: string, options?: { showUndo?: boolean }) => {
    if (!parentSideChatsEnabled) return;
    const parentId = ownedSideChatsFor(workspaceId).parentById.get(sessionId);
    if (!parentId) return;
    applySideChatPromotion(workspaceId, sessionId, parentId);
    if (options?.showUndo === false) return;
    const parent = sessionsByWorkspaceIdRef.current[workspaceId]?.find(item => item.id === parentId);
    toast(t("session_management.side_chat_promoted_toast", { parent: getDisplaySessionTitle(parent?.title) }), {
      action: { label: t("common.undo"), onClick: () => restoreSideChatToParentRef.current(workspaceId, sessionId, { silent: true }) },
    });
  }, [applySideChatPromotion, ownedSideChatsFor, parentSideChatsEnabled, sessionsByWorkspaceIdRef]);
  const isOwnedSideChat = useCallback((session: { workspaceId: string; sessionId: string }) =>
    parentSideChatsEnabled && ownedSideChatsFor(session.workspaceId).parentById.has(session.sessionId), [ownedSideChatsFor, parentSideChatsEnabled]);
  const sideChatLinkFor = useCallback((parent: { workspaceId: string; sessionId: string } | null | undefined, workspaceId: string, owned = false): SessionLink | undefined => {
    if (!parent || parent.workspaceId !== workspaceId || (owned && isOwnedSideChat(parent))) return undefined;
    if (!canLinkSessionTo(sessionsByWorkspaceIdRef.current[workspaceId] ?? [], parent.sessionId)) return undefined;
    return { kind: "side", parentID: parent.sessionId, ...(owned ? { owned: true } : {}) };
  }, [isOwnedSideChat, sessionsByWorkspaceIdRef]);
  const hasPendingSideChatCreation = useCallback((workspaceId: string, parentIds: readonly string[]) =>
    Object.values(usePendingConversationStore.getState().conversations).some(entry =>
      entry.scope === sessionDraftScope && entry.destination.workspaceId === workspaceId && entry.phase !== "persisted"
      && Boolean(entry.destination.parent && parentIds.includes(entry.destination.parent.sessionId))), [sessionDraftScope]);
  const computerRequests = useComputerStore((state) => state.requests);
  const resolveBaseSessionAttention = useCallback((
    selectAttention: typeof selectRuntimeAttention, requests?: typeof computerRequests, remoteWorkingIds?: ReadonlySet<string>,
  ) => {
    const remoteAttention = remoteThreadAttentionBySession(remoteAttentionKey);
    const statusById: Record<string, string> = {};
    const labelById: Record<string, string> = {};
    const sourceById: Record<string, "child" | "descendant"> = {};
    const kindById: Record<string, SessionWaitingKind> = {};
    for (const group of workspaceSessionGroups) {
      const attention = selectAttention(group.sessions, {
        remoteWorking: remoteWorkingIds,
        statuses: sessionActivityByWorkspaceId[group.workspace.id],
        waiting: sessionWaitingByWorkspaceId[group.workspace.id],
        childIds: sessionChildIdsByWorkspaceId[group.workspace.id],
        computerRequests: requests,
      });
      for (const session of group.sessions) {
        const entry = attention.get(session.id);
        if (!entry) continue;
        statusById[session.id] = sessionAttentionSidebarStatus(entry);
        const kind = entry.blockedBy?.kind ?? (requests?.[session.id] ? "permission" : sessionWaitingByWorkspaceId[group.workspace.id]?.[session.id]);
        if (entry.status === "waiting" && kind) kindById[session.id] = kind;
        if (entry.blockedBy) {
          labelById[session.id] = sessionAttentionLabel(entry.blockedBy);
          sourceById[session.id] = entry.blockedBy.relationship;
        }
      }
      for (const session of group.sessions) {
        const remote = remoteAttention.get(session.id);
        const own = statusById[session.id];
        if (!remote || own === "waiting" || own === "error") continue;
        statusById[session.id] = "waiting";
        labelById[session.id] = sessionAttentionLabel({ sessionId: session.id, title: remote.title, kind: remote.kind });
        sourceById[session.id] = "child";
        kindById[session.id] = remote.kind;
      }
    }
    return { statusById, labelById, sourceById, kindById };
  }, [attentionLocale, remoteAttentionKey, sessionActivityByWorkspaceId, sessionWaitingByWorkspaceId, sessionChildIdsByWorkspaceId, workspaceSessionGroups]);
  const runtimeRunAttention = useMemo(() => resolveBaseSessionAttention(selectRuntimeAttention), [resolveBaseSessionAttention, selectRuntimeAttention]);
  const unrolledSidebarAttention = useMemo(() => resolveBaseSessionAttention(
    selectSidebarAttention, Object.keys(computerRequests).length ? computerRequests : undefined, remoteWorking,
  ), [computerRequests, remoteWorking, resolveBaseSessionAttention, selectSidebarAttention]);
  const sidebarSessionAttention = useMemo(() => {
    const { statusById, labelById, sourceById, kindById } = unrolledSidebarAttention;
    const sideChatErrorParentIds = new Set<string>();
    if (!parentSideChatsEnabled) return {
      ...unrolledSidebarAttention,
      statusById: withSideChatActivity(statusById, sideChats, workspaceSessionGroups),
      sideChatErrorParentIds,
    };
    const rolledUp = rollUpParentSideChatAttention(workspaceSessionGroups, sideChatExclusions, statusById);
    const labels = { ...labelById }, sources = { ...sourceById }, kinds = { ...kindById };
    for (const [parentId, child] of rolledUp.sourceByParent) {
      if (rolledUp.statusById[parentId] === "error") sideChatErrorParentIds.add(parentId);
      const kind = kindById[child.id];
      if (rolledUp.statusById[parentId] !== "waiting" || !kind) continue;
      labels[parentId] = sessionAttentionLabel({ sessionId: child.id, title: getDisplaySessionTitle(child.title), kind });
      sources[parentId] = "child";
      kinds[parentId] = kind;
    }
    return { statusById: rolledUp.statusById, labelById: labels, sourceById: sources, kindById: kinds, sideChatErrorParentIds };
  }, [parentSideChatsEnabled, sideChatExclusions, sideChats, unrolledSidebarAttention, workspaceSessionGroups]);
  const sidebarSessionStatusById = sidebarSessionAttention.statusById;
  const selectedSidebarSession = useMemo(() => {
    if (!selectedWorkspaceId || !selectedSessionId) return null;
    return workspaceSessionGroups.find((group) => group.workspace.id === selectedWorkspaceId)
      ?.sessions.find((session) => session?.id === selectedSessionId) ?? null;
  }, [selectedSessionId, selectedWorkspaceId, workspaceSessionGroups]);
  const archiveSessionRef = useRef<((sessionId: string, archived: boolean, workspaceId: string) => Promise<unknown>) | null>(null);
  const currentSessionArchived = (selectedSidebarSession?.time?.archived ?? 0) > 0;
  const currentSessionArchive = useMemo(() => {
    const sessionId = selectedSidebarSession?.id;
    const workspaceId = selectedWorkspaceId;
    if (!sessionId || !workspaceId || !opencodeClient) return undefined;
    return {
      archived: currentSessionArchived,
      toggle: () => { void archiveSessionRef.current?.(sessionId, !currentSessionArchived, workspaceId); },
    };
  }, [currentSessionArchived, opencodeClient, selectedSidebarSession?.id, selectedWorkspaceId]);

  const sidebarActiveWorkspaceId = useMemo(() => {
    const sessionId = selectedSessionId?.trim() ?? "";
    if (sessionId) {
      const owner = workspaceSessionGroups.find((group) =>
        group.sessions.some((session) => session?.id === sessionId),
      );
      if (owner?.workspace.id) return owner.workspace.id;
    }
    return selectedWorkspaceId;
  }, [selectedSessionId, selectedWorkspaceId, workspaceSessionGroups]);

  const workspaceConnectionStateById: Record<string, WorkspaceConnectionState> = workspaceConnectionOverrides;
  const conversationRuntimes = workspaces.flatMap((workspace) => {
    if (connectionPending) return [];
    const connection = workspaceConnectionStateById[workspace.id];
    const runtime = resolveWorkbenchPaneEndpoint({
      workspaceId: workspace.id,
      workspaceTitle: workspaceLabel(workspace),
      workspace,
      endpoint: endpointForSessionWorkspace(workspace),
      connectionError: connection?.status === "error" ? connection.message : errorsByWorkspaceId[workspace.id]?.trim(),
    });
    if (runtime.status === "unavailable") return [];
    return [{ opencodeBaseUrl: runtime.endpoint.opencodeBaseUrl, runtimeWorkspaceId: runtime.endpoint.workspaceId,
      token: runtime.endpoint.token, sessions: sessionsByWorkspaceId[workspace.id] ?? NO_ROUTE_SESSIONS }];
  });
  useSessionHistoryRuntimeOwners(conversationRuntimes.map(({ opencodeBaseUrl, runtimeWorkspaceId, token }) => ({
    owner: sessionHistoryRuntimeOwner({ draftScope: sessionDraftScope, opencodeBaseUrl, runtimeWorkspaceId }), authToken: token,
  })));
  const preloadRecentChats = useDesktopFeature("preloadRecentChats");
  useWarmRecentConversations({
    enabled: preloadRecentChats && !loading && !cloudEngine, draftScope: sessionDraftScope, runtimes: conversationRuntimes,
  });

  const mcpConnectedCount = useMcpConnectedCount(opencodeClient, selectedWorkspaceRoot,
    (statuses) => noteActivationConnectionStatuses(opencodeBaseUrl, statuses));
  const automationCatalog = useMemo(
    () => providerListQuery.data === undefined || providerListQuery.isError
      ? undefined
      : automationProviderCatalog(getConnectedProviderItems(filterProviderList(providerListQuery.data, disabledProviderIds))),
    [providerListQuery.data, providerListQuery.isError, disabledProviderIds],
  );
  const { providerCatalog, modelVariantLabel, modelBehaviorOptions, modelVariantValue } =
    useModelBehavior({
      providerList: providerListQuery.data,
      defaultModel: local.prefs.defaultModel,
      modelVariant: local.prefs.modelVariant ?? null,
    });
  const engineRootServer = useMemo(
    () => (engineRootEndpoint && client ? { baseUrl, token, client } : null),
    [baseUrl, client, engineRootEndpoint, token],
  );
  const {
    store: sessionProviderAuthStore,
    snapshot: sessionProviderAuthSnapshot,
    cloudProviderSyncReady,
    cloudProviderList,
    refreshCloudProviderSync,
    resyncGatewaySignIn,
    liveProviderSync,
  } = useSessionProviderAuth({
    opencodeClient: providerAuthClient,
    opencodeBaseUrl: opencodeBaseUrl || (engineRootEndpoint?.opencodeBaseUrl ?? ""),
    providers,
    providerDefaults,
    providerConnectedIds,
    disabledProviderIds,
    selectedWorkspace,
    selectedWorkspaceEndpoint,
    selectedWorkspaceRoot,
    selectedWorkspaceId,
    engineRootServer,
    localServerHostToken: openworkServerHostInfoState?.hostToken?.trim() ?? "",
    localServerGeneration: openworkServerHostInfoState?.generation ?? null,
    setProviders,
    setProviderDefaults,
    setProviderConnectedIds,
    setDisabledProviderIds,
  });
  const preWorkspaceGatewayModels = usePreWorkspaceGatewayModels({
    enabled: Boolean(engineRootEndpoint && !opencodeClient),
    sessionVersion: denSessionVersion,
  });
  const organizationAssignedModelOptions = useMemo(
    () => withImportedModelMetadata(mergeModelOptions(
      assignedModelOptions(sessionProviderAuthSnapshot.cloudOrgProviders),
      preWorkspaceGatewayModels.options,
    ), sessionProviderAuthSnapshot.importedCloudProviders),
    [preWorkspaceGatewayModels.options, sessionProviderAuthSnapshot.cloudOrgProviders, sessionProviderAuthSnapshot.importedCloudProviders],
  );
  const pickerFallbackOptions = useMemo(() => engineRootEndpoint && !opencodeClient
    ? mergeModelOptions(runtimeModelOptions(providerListQuery.data), organizationAssignedModelOptions)
    : pickerFallbackModels({
      liveProviderSync,
      engineListLoaded: Boolean(providerListQuery.data) && !providerListQuery.isPlaceholderData,
      assigned: organizationAssignedModelOptions,
    }), [engineRootEndpoint, opencodeClient, liveProviderSync, organizationAssignedModelOptions, providerListQuery.data, providerListQuery.isPlaceholderData]);
  useEffect(() => {
    if (!denAuth.isSignedIn) {
      setActiveOrganizationRole(null);
      return;
    }

    const settings = readDenSettings();
    const tokenValue = settings.authToken?.trim() ?? "";
    const activeOrgId = settings.activeOrgId?.trim() ?? "";
    const activeOrgSlug = settings.activeOrgSlug?.trim() ?? "";
    if (!tokenValue || (!activeOrgId && !activeOrgSlug)) {
      setActiveOrganizationRole(null);
      return;
    }

    let cancelled = false;
    void createDenClient({ baseUrl: settings.baseUrl, token: tokenValue })
      .listOrgs()
      .then((response) => {
        if (cancelled) return;
        const active = response.orgs.find((org) =>
          org.id === activeOrgId || org.slug === activeOrgSlug,
        );
        setActiveOrganizationRole(active?.role ?? null);
      })
      .catch(() => {
        if (!cancelled) setActiveOrganizationRole(null);
      });

    return () => {
      cancelled = true;
    };
  }, [denAuth.isSignedIn, denAuth.status, denSessionVersion]);
  const handleModelPickerOpen = useCallback(() => {
    void preWorkspaceGatewayModels.refresh().catch(() => undefined);
    void refreshCloudProviderSync("model_picker_open");
    void sessionProviderAuthStore.refreshLiveGatewaySignIns();
  }, [preWorkspaceGatewayModels.refresh, refreshCloudProviderSync, sessionProviderAuthStore]);
  const openWorkModelsEntitled = useMemo(() => {
    if (!denAuth.isSignedIn) return false;
    const fromOrg = sessionProviderAuthSnapshot.cloudOrgProviders.some(
      (provider) =>
        [provider.providerId, provider.source].some(
          (value) => value?.trim().toLowerCase() === "openwork",
        ),
    );
    const fromImport = Object.values(sessionProviderAuthSnapshot.importedCloudProviders ?? {}).some(
      (provider) =>
        [provider.providerId, provider.source, provider.sourceProviderId].some(
          (value) => value?.trim().toLowerCase() === "openwork",
        ),
    );
    return fromOrg || fromImport;
  }, [
    denAuth.isSignedIn,
    sessionProviderAuthSnapshot.cloudOrgProviders,
    sessionProviderAuthSnapshot.importedCloudProviders,
  ]);
  const gatewayProviderIds = useMemo(
    () => resolveGatewayProviderIds(sessionProviderAuthSnapshot.importedCloudProviders),
    [sessionProviderAuthSnapshot.importedCloudProviders],
  );
  const gatewayCloudProviderIds = useMemo(
    () => resolveGatewayCloudProviderIds(sessionProviderAuthSnapshot.importedCloudProviders),
    [sessionProviderAuthSnapshot.importedCloudProviders],
  );
  const gatewayConnectProviders = useMemo(
    () => resolvePendingGatewaySignIns({
      signedIn: denAuth.isSignedIn,
      liveGatewayProviders: sessionProviderAuthSnapshot.liveGatewayProviders,
      skippedProviders: sessionProviderAuthSnapshot.cloudProviderServerSync?.skippedProviders,
    }),
    [denAuth.isSignedIn, sessionProviderAuthSnapshot.liveGatewayProviders, sessionProviderAuthSnapshot.cloudProviderServerSync?.skippedProviders],
  );
  const gatewayConnectAbort = useRef<AbortController | null>(null);
  const gatewayModelSelectionRef = useRef<GatewayModelSelectionHandle | null>(null);
  useEffect(() => {
    const cancel = () => gatewayConnectAbort.current?.abort();
    window.addEventListener(denSessionUpdatedEvent, cancel);
    window.addEventListener(denSettingsChangedEvent, cancel);
    return () => {
      cancel();
      window.removeEventListener(denSessionUpdatedEvent, cancel);
      window.removeEventListener(denSettingsChangedEvent, cancel);
    };
  }, []);
  const handleConnectGatewayProvider = useCallback(async function connect(provider: GatewayConnectTarget, request?: { signal: AbortSignal; model: ModelRef }) {
    gatewayConnectAbort.current?.abort();
    const controller = new AbortController();
    gatewayConnectAbort.current = controller;
    const signal = request ? AbortSignal.any([controller.signal, request.signal]) : controller.signal;
    let synced = false;
    try {
      const connected = await connectGatewayProvider({
        provider,
        signal,
        startOAuth: sessionProviderAuthStore.startGatewayProviderOAuth,
        openUrl: (url) => platform.openLink(url),
        resync: async () => {
          synced = false;
          synced = await resyncGatewaySignIn();
        },
        isConnected: () => synced && (request
          ? sessionProviderAuthStore.isGatewayModelAvailable(provider, request.model)
          : isPendingGatewaySignInConnected(provider, sessionProviderAuthStore.getSnapshot())),
        isSignedIn: () => synced && isPendingGatewaySignInConnected(provider, sessionProviderAuthStore.getSnapshot()),
        settle: () => sessionProviderAuthStore.refreshProviders({ force: true }),
      });
      if (!connected && !signal.aborted && !request) {
        toast.error(GATEWAY_CONNECT_TIMEOUT_MESSAGE, { action: { label: "Retry sign-in", onClick: () => {
          if (!signal.aborted) void connect(provider);
        } } });
      }
      return connected && !signal.aborted;
    } catch (error) {
      if (!signal.aborted && !request) toast.error(describeRouteError(error));
      return false;
    }
  }, [platform, resyncGatewaySignIn, sessionProviderAuthStore]);
  const refreshOrganizationModelAccess = useCallback(async () => {
    await refreshCloudProviderSync("manual");
  }, [refreshCloudProviderSync]);
  useEffect(() => {
    if (!cloudProviderSyncReady || !cloudProviderList) return;
    clearCloudMcpSubmissionFailure();
  }, [clearCloudMcpSubmissionFailure, cloudProviderList, cloudProviderSyncReady]);
  const organizationModelsSettingsUrl = useMemo(() => {
    if (!isDenOrgAdminRole(activeOrganizationRole)) {
      return undefined;
    }
    return new URL("/dashboard/custom-llm-providers", readDenSettings().baseUrl).toString();
  }, [activeOrganizationRole, denSessionVersion]);
  const restrictToCloudProviders = checkDesktopRestriction({ restriction: "allowCustomProviders" });
  const entitledModelOptions = useMemo(() => {
    const runtimeOptions = providerListModelEntitlementOptions(
      cloudProviderList ?? providerListQuery.data,
    );
    return filterEntitledModelOptions(
      runtimeOptions.length > 0 ? runtimeOptions : organizationAssignedModelOptions,
      {
        restrictToCloud: restrictToCloudProviders,
        checkRestriction: checkDesktopRestriction,
      },
    );
  }, [
    checkDesktopRestriction,
    cloudProviderList,
    organizationAssignedModelOptions,
    providerListQuery.data,
    restrictToCloudProviders,
  ]);
  const newTaskLunaReplacement = openWorkModelsLunaReplacement(configuredNewTaskModel, entitledModelOptions);
  useEffect(() => {
    if (newTaskLunaReplacement) replaceNewTaskModel(newTaskLunaReplacement);
  }, [newTaskLunaReplacement?.providerID, newTaskLunaReplacement?.modelID, replaceNewTaskModel]);
  const { query: initialAutoAccess } = useAutoAccess(entitledModelOptions.some(isAutoModel) || Boolean(configuredNewTaskModel && isAutoModel(configuredNewTaskModel)), autoAccessWorkspace);
  useEffect(() => {
    if ((initialAutoAccess.isPending && initialAutoAccess.fetchStatus !== "idle") || freeAutoSwitchedOff(initialAutoAccess.data)) return;
    if (!isDesktopRuntime() || loading || selectedSessionId || workspaceDefault || workspaceSessionGroups.some((group) => group.status !== "ready")) return;
    const available = providerListModelEntitlementOptions(cloudProviderList ?? providerListQuery.data);
    try {
      if (!shouldSelectInitialAuto({ available, current: local.prefs.defaultModel ?? null,
        empty: !Object.values(sessionsByWorkspaceId).some((sessions) => sessions.length > 0),
        explicit: localStorage.getItem(EXPLICIT_MODEL_CHOICE_KEY) !== null,
      })) return;
      const starter = starterModel(available);
      if (starter) local.setPrefs((previous) => ({ ...previous, defaultModel: starter, modelVariant: null }));
    } catch {}
  }, [initialAutoAccess.isPending, initialAutoAccess.fetchStatus, initialAutoAccess.data, cloudProviderList, providerListQuery.data, loading, selectedSessionId, sessionsByWorkspaceId, workspaceSessionGroups, local, workspaceDefault]);
  const opencodeZenBlocked = checkDesktopRestriction({ restriction: "allowZenModel" });
  useEffect(() => {
    if (!opencodeZenBlocked || !providerAuthClient || !selectedWorkspaceId) return;
    void sessionProviderAuthStore.ensureProjectProviderDisabledState("opencode", true).catch((error: unknown) => {
      console.warn("[opencode-zen] failed to disable OpenCode Zen in the engine", error);
    });
  }, [opencodeZenBlocked, providerAuthClient, selectedWorkspaceId, selectedWorkspaceRoot, sessionProviderAuthStore]);
  useEffect(() => {
    if (!opencodeZenBlocked) return;
    const current = local.prefs.defaultModel;
    if (current && current.providerID !== "opencode") return;
    const usable = entitledModelOptions.filter((option) => option.providerID !== "opencode");
    const replacement = starterModel(usable) ?? usable[0];
    if (replacement) local.setPrefs((previous) => ({ ...previous, defaultModel: { providerID: replacement.providerID, modelID: replacement.modelID }, modelVariant: null }));
  }, [opencodeZenBlocked, entitledModelOptions, local]);
  const openWorkModelsAvailable = hasOpenWorkModelsAvailable({
    providerConnectedIds,
    providers,
  });
  const openWorkModelsSyncing = shouldShowOpenWorkModelsSyncing({
    entitled: openWorkModelsEntitled,
    available: openWorkModelsAvailable,
    workspaceReady: Boolean(selectedWorkspaceId && opencodeClient),
    reloadPending: sessionProviderAuthSnapshot.cloudProviderServerSync?.reloadPending === true,
  });
  const catalogOrganizationModelsEmpty = isOrganizationModelsEmpty({
    workspaceReady: Boolean(selectedWorkspaceId && opencodeClient),
    loading,
    restrictToCloud: restrictToCloudProviders,
    cloudProviderSyncReady,
    entitledModelCount: entitledModelOptions.length,
  });
  const mediaFeature = useOrgFeatureState("mediaUnderstanding");
  const mediaUnderstandingEnabled = mediaFeature.resolved && mediaFeature.enabled;
  const { data: mediaProviderCatalog, isError: mediaProviderCatalogError } = useQuery({
    queryKey: ["den", "usable-gateway-providers", readDenSettings().baseUrl,
      agentsDen.organizationId, denAuth.verifiedIdentity?.principalId, denSessionVersion],
    queryFn: () => {
      if (!agentsDen.client || !agentsDen.organizationId) throw new Error("Organization is not ready");
      return agentsDen.client.listOrgUsableGatewayProviders(agentsDen.organizationId);
    },
    enabled: mediaUnderstandingEnabled && agentsDen.ready,
    staleTime: 30_000,
    retry: false,
  });
  const modelPicker = useModelPicker({
    client: providerAuthClient,
    baseUrl: providerBaseUrl,
    workspaceRoot: selectedWorkspaceRoot,
    onOpen: handleModelPickerOpen,
    fallbackOptions: pickerFallbackOptions,
    importedProviders: sessionProviderAuthSnapshot.importedCloudProviders,
    pendingProviders: gatewayConnectProviders,
    disabledProviders: disabledProviderIds,
    gatewayProviderIds,
    cloudProvidersEnabled: denAuth.isSignedIn,
    mediaUnderstandingEnabled,
    liveGatewayProviders: mediaProviderCatalogError ? undefined : mediaProviderCatalog,
  });
  const signedOut = denAuth.status === "signed_out" && !cloudEngine;
  const liveProviders = providerAuthClient && !providerListQuery.isPlaceholderData && !providerListQuery.isError
    ? providerListQuery.data : undefined;
  const autoReady = !isDesktopRuntime() || initialAutoAccess.data?.state === "ready";
  const recent = currentDraftModel || workspaceDefault ? null : lastUsedModel;
  const preferred = currentDraftModel ?? newChatDefault;
  const { model: newTaskModel, variant: newTaskVariant } = useMemo(() => {
    const configured = { model: modelForNewTask(preferred.model, observedAutoStatus, autoChecking), variant: preferred.variant };
    if (!signedOut && !recent) return configured;
    const connected = new Map(getConnectedProviderItems(liveProviders).map(provider => [provider.id, provider.models]));
    return resolveNewChatModel({
      configured, recent, signedOut, options: modelPicker.actionOptions, autoReady,
      connected: model => Boolean(connected.get(model.providerID)?.[model.modelID]),
    });
  }, [signedOut, preferred.model, preferred.variant, recent, modelPicker.actionOptions, autoReady, liveProviders, observedAutoStatus, autoChecking]);
  const noConnectedModel = signedOut && !newTaskModel && Boolean(liveProviders)
    && !(initialAutoAccess.isPending && initialAutoAccess.fetchStatus !== "idle");
  const newTaskBehavior = useMemo(() => getModelBehaviorSummary(newTaskModel?.providerID ?? "",
    newTaskModel ? providerCatalog[newTaskModel.providerID]?.[newTaskModel.modelID] : undefined, newTaskVariant), [newTaskModel, newTaskVariant, providerCatalog]);
  const mediaAnalysisModelFor = useCallback((model: ModelRef | null | undefined) => resolveMediaAnalysisModel(
    mediaUnderstandingEnabled && !mediaProviderCatalogError && !disabledProviderIds.includes(model?.providerID ?? ""),
    model,
    mediaProviderCatalog,
  ), [disabledProviderIds, mediaUnderstandingEnabled, mediaProviderCatalog, mediaProviderCatalogError]);
  const [modelPickerSessionId, setModelPickerSessionId] = useState<string | null>(null);
  const modelPickerSelection = useSessionModelStore((state) =>
    modelPickerSessionId ? state.bySessionId[modelPickerSessionId] ?? null : null,
  );
  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ sessionId?: string }>).detail;
      setModelPickerSessionId(typeof detail?.sessionId === "string" ? detail.sessionId : null);
    };
    window.addEventListener(openModelPickerEvent, handler);
    return () => window.removeEventListener(openModelPickerEvent, handler);
  }, []);
  const entitledOrgDefaultModel = useMemo(() => {
    const runtimeProviderList = cloudProviderList ?? providerListQuery.data;
    return resolveOrgDefaultModelReplacement({
      runtimeOptions: providerListModelEntitlementOptions(runtimeProviderList).filter((option) => !isAutoModel(option)
        || (!freeAutoSwitchedOff(initialAutoAccess.data) && !(initialAutoAccess.isPending && initialAutoAccess.fetchStatus !== "idle"))),
      runtimeCatalogPending: Boolean(selectedWorkspaceId && opencodeClient) && !runtimeProviderList,
      assignedOptions: organizationAssignedModelOptions,
      currentDefault: local.prefs.defaultModel,
      restrictToCloud: restrictToCloudProviders,
      checkRestriction: checkDesktopRestriction,
    });
  }, [
    checkDesktopRestriction,
    cloudProviderList,
    initialAutoAccess.data,
    initialAutoAccess.isPending,
    initialAutoAccess.fetchStatus,
    local.prefs.defaultModel,
    opencodeClient,
    organizationAssignedModelOptions,
    providerListQuery.data,
    restrictToCloudProviders,
    selectedWorkspaceId,
  ]);
  useEffect(() => {
    if (entitledOrgDefaultModel && !hasPendingGatewayModelSelection()) writeStoredDefaultModel(entitledOrgDefaultModel);
  }, [entitledOrgDefaultModel]);
  const modelRecoveryScope = JSON.stringify([sessionDraftScope, opencodeBaseUrl, selectedWorkspaceId]);
  const selectedSessionModelSelection = useSessionModelStore((state) =>
    (selectedSessionId ? state.bySessionId[selectedSessionId] ?? null : null),
  );
  const activeComposerModel = selectedSessionModelSelection?.model ?? (selectedSessionId ? local.prefs.defaultModel : newTaskModel) ?? null;
  const recoveryChatKey = modelRecoveryChatKey(modelRecoveryScope, selectedSessionId);
  const modelDisplayScope = workspaceDefaultScope ? JSON.stringify([sessionDraftScope, workspaceDefaultScope]) : null;
  const rememberedModelTitles = useMemo(() => readModelDisplayMemory(modelDisplayScope ?? ""), [modelDisplayScope]);
  useEffect(() => {
    if (!modelDisplayScope) return;
    const selected = modelPicker.knownOptions.find((option) => option.providerID === activeComposerModel?.providerID
      && option.modelID === activeComposerModel.modelID);
    if (selected) rememberModelDisplayNames(modelDisplayScope, rememberedModelTitles, [selected]);
  }, [modelDisplayScope, rememberedModelTitles, modelPicker.knownOptions, activeComposerModel]);
  const modelAvailabilityGate = useMemo(() => createUnavailableConfirmationGate(), []);
  const [availabilityRecheckTick, bumpAvailabilityRecheck] = useReducer(
    (value: number) => value + 1,
    0,
  );
  const resolveCatalogModelAvailability = useCallback((model: ModelRef | null): ModelAvailability =>
    modelAvailabilityGate.confirm(model, computeModelAvailability(model, {
      workspaceReady: Boolean(selectedWorkspaceId && opencodeClient),
      loading: loading || providerListQuery.isPlaceholderData || providerListQuery.isError,
      signedIn: denAuth.isSignedIn,
      cloudProviderSyncReady,
      openWorkModelsSyncing,
      restrictToCloud: restrictToCloudProviders,
      checkRestriction: checkDesktopRestriction,
      cloudProviderList,
      liveProviderSync,
      providerList: providerListQuery.data,
    })), [
    availabilityRecheckTick,
    checkDesktopRestriction,
    cloudProviderList,
    cloudProviderSyncReady,
    denAuth.isSignedIn,
    loading,
    modelAvailabilityGate,
    opencodeClient,
    openWorkModelsSyncing,
    liveProviderSync,
    providerListQuery.isPlaceholderData,
    providerListQuery.isError,
    providerListQuery.data,
    restrictToCloudProviders,
    selectedWorkspaceId,
  ]);
  useEffect(() => {
    const delay = modelAvailabilityGate.nextRecheckDelay();
    if (delay === null || delay === 0) return;
    const timer = window.setTimeout(() => bumpAvailabilityRecheck(), delay + 16);
    return () => window.clearTimeout(timer);
  }, [modelAvailabilityGate, resolveCatalogModelAvailability]);
  const catalogAvailability = resolveCatalogModelAvailability(activeComposerModel);
  const modelRemovalConfirmation = useModelRemovalConfirmation({
    model: activeComposerModel,
    missing: catalogAvailability.status === "unavailable" && catalogAvailability.reason !== "provider_blocked",
    ready: !loading && cloudProviderSyncReady && !providerListQuery.isError
      && !providerListQuery.isPlaceholderData && Boolean(opencodeClient && selectedWorkspaceId),
    scope: modelRecoveryScope,
    chatKey: recoveryChatKey,
    refreshEngine: async () => {
      const refreshed = await providerListQuery.refetch();
      if (refreshed.isError || !refreshed.data || !activeComposerModel) return false;
      return computeModelAvailability(activeComposerModel, {
        workspaceReady: true, loading: false, signedIn: denAuth.isSignedIn,
        cloudProviderSyncReady, openWorkModelsSyncing: false,
        restrictToCloud: restrictToCloudProviders, checkRestriction: checkDesktopRestriction,
        cloudProviderList: refreshed.data, providerList: refreshed.data,
      }).status === "unavailable";
    },
  });
  const organizationRemovalConfirmed = modelRemovalConfirmation.confirmed;
  const resolveModelAvailability = useCallback((model: ModelRef | null): ModelAvailability => {
    const verdict = resolveCatalogModelAvailability(model);
    if (verdict.status !== "unavailable" || verdict.reason === "provider_blocked") return verdict;
    if (model && isCloudManagedProviderKey(model.providerID)
      && !(organizationRemovalConfirmed && activeComposerModel?.providerID === model.providerID
        && activeComposerModel.modelID === model.modelID)) return { status: "pending" };
    return verdict;
  }, [resolveCatalogModelAvailability, organizationRemovalConfirmed, activeComposerModel]);
  const organizationModelsEmpty = catalogOrganizationModelsEmpty
    && (!activeComposerModel || !isCloudManagedProviderKey(activeComposerModel.providerID) || organizationRemovalConfirmed);
  const selectedModelUnavailable =
    resolveModelAvailability(newTaskModel).status === "unavailable";
  const orgNewTaskModelUnavailable = Boolean(orgNewTaskModel && !workspaceDefault
    && resolveModelAvailability(orgNewTaskModel).status === "unavailable");
  useEffect(() => {
    if (orgNewTaskModelUnavailable && orgNewTaskModel) setUnusableOrgDefaultKey(`${orgNewTaskModel.providerID}/${orgNewTaskModel.modelID}`);
  }, [orgNewTaskModel, orgNewTaskModelUnavailable]);
  const activeComposerAvailability = resolveModelAvailability(activeComposerModel);
  const activeComposerTargetsSession = Boolean(selectedSessionModelSelection && selectedSessionId);
  const selectedModelUnavailableKey = activeComposerAvailability.status === "unavailable" && activeComposerModel
    ? `${activeComposerTargetsSession ? selectedSessionId : "default"}:${activeComposerModel.providerID}:${activeComposerModel.modelID}`
    : null;
  const autoOpenedUnavailableModelRef = useRef<string | null>(null);

  useEffect(() => {
    if (hasPendingGatewayModelSelection()) return;
    if (!selectedModelUnavailableKey || activityRouteActive) {
      autoOpenedUnavailableModelRef.current = null;
      return;
    }
    if (!shouldAutoOpenUnavailableModelPicker({
      selectedModelUnavailableKey,
      signedIn: denAuth.isSignedIn,
      cloudProviderSyncReady,
      entitledOrgDefaultModel: activeComposerTargetsSession || workspaceDefault ? false : Boolean(entitledOrgDefaultModel),
      organizationModelsEmpty: organizationModelsEmpty && !organizationRemovalConfirmed,
      autoOpenedUnavailableModelKey: autoOpenedUnavailableModelRef.current,
    })) return;
    if (!activeComposerTargetsSession && !workspaceDefault && entitledOrgDefaultModel) {
      writeStoredDefaultModel(entitledOrgDefaultModel);
      return;
    }

    autoOpenedUnavailableModelRef.current = selectedModelUnavailableKey;
    const targetSessionId = selectedSessionId;
    const openPicker = () => {
      const editor = document.activeElement;
      if (!targetSessionId
        && editor?.matches("[data-composer-editor]") && editor.textContent?.trim()) return;
      window.dispatchEvent(new CustomEvent(openComposerModelPickerEvent, { detail: { sessionId: targetSessionId ?? undefined, focusAlternative: true } }));
    };
    if (!organizationRemovalConfirmed) {
      openPicker();
      return;
    }
    const collections = useModelCollectionsStore.getState();
    const entitled = new Set(entitledModelOptions.filter((option) => !option.disabled).map((option) => `${option.providerID}/${option.modelID}`));
    const connected = new Set(runtimeModelOptions(cloudProviderList ?? providerListQuery.data)
      .map((option) => `${option.providerID}/${option.modelID}`));
    const assigned = new Set(modelRemovalConfirmation.assignedModels.map((model) => `${model.providerID}/${model.modelID}`));
    const candidates = modelPicker.actionOptions.filter((option) => !option.disabled && !option.gatewayAuthorization
      && entitled.has(`${option.providerID}/${option.modelID}`) && connected.has(`${option.providerID}/${option.modelID}`)
      && (!isCloudManagedProviderKey(option.providerID) || assigned.has(`${option.providerID}/${option.modelID}`)));
    const previous = activeComposerModel
      ? rememberedModelTitles.get(`${activeComposerModel.providerID}/${activeComposerModel.modelID}`) ?? activeComposerModel : null;
    const replacement = previous ? closestAvailableModel(candidates, collections.favorites, collections.recent, previous,
      (option) => resolveModelAvailability(option).status === "available") : null;
    if (!replacement) {
      openPicker();
      return;
    }
    if (targetSessionId) useSessionModelStore.getState().setModel(targetSessionId, replacement, null);
    else replaceNewTaskModel(replacement);
    if (previous) useModelRecoveryStore.getState().record(recoveryChatKey, { previous, replacement });
  }, [activityRouteActive, activeComposerModel, activeComposerTargetsSession, replaceNewTaskModel, cloudProviderList, cloudProviderSyncReady, denAuth.isSignedIn, entitledModelOptions, entitledOrgDefaultModel, providerListQuery.data, organizationModelsEmpty, resolveModelAvailability, selectedModelUnavailableKey, selectedSessionId, workspaceDefault, organizationRemovalConfirmed, recoveryChatKey, modelPicker.actionOptions, rememberedModelTitles, modelRemovalConfirmation.assignedModels]);

  const hasUsableModel = Boolean(activeComposerModel && !selectedModelUnavailable);
  const canCreateTask = Boolean(
    opencodeClient &&
      selectedWorkspaceId &&
      !loading &&
      !selectedWorkspaceError &&
      !selectedModelUnavailable,
  );

  const {
    activePermission,
    permissionReplyBusy,
    respondPermission,
    activeQuestion,
    questionReplyBusy,
    respondQuestion,
    todos,
  } = useSessionInteractions({
    client: opencodeClient,
    workspaceId: selectedWorkspaceEndpoint?.workspaceId ?? selectedWorkspaceId,
    sessionId: selectedReadOnlyChild ? null : selectedSessionId,
    interactionSessionIds: selectedInteractionSessionIds,
    rootScopedInteractions: cloudEngine,
    workspaceRoot: selectedWorkspaceRoot,
    rememberFileSend: selectedWorkspaceEndpoint?.client?.rememberFileSend,
  });
  const cloudPermissionChild = cloudEngine ? cloudPermissionChildId(activePermission?.metadata) : null;
  const permissionSourceId = cloudPermissionChild ?? activePermission?.sessionID;
  const permissionSource = (sessionsByWorkspaceId[selectedWorkspaceId] ?? []).find(session => session.id === permissionSourceId);
  const hydratedChildTitle = useCloudPermissionChildTitle(opencodeClient,
    JSON.stringify([sessionDraftScope, opencodeBaseUrl, selectedWorkspaceId]), permissionSource?.title ? null : cloudPermissionChild);
  const activePermissionSourceTitle = permissionSourceId && permissionSourceId !== selectedSessionId
    ? (cloudPermissionChild ? getDisplaySessionTitle(permissionSource?.title || hydratedChildTitle, t("session.subagent_task"))
      : String(permissionSource?.title ?? permissionSource?.slug ?? "").trim() || t("session.subagent_task"))
    : null;
  const modelUnavailableMessage = organizationModelsEmpty
    ? t("models.organization_models_empty")
    : selectedModelUnavailable
      ? t("models.model_unavailable_short")
      : null;
  const disabledProvidersEndpointClient = selectedWorkspaceEndpoint?.client ?? null;
  const disabledProvidersWorkspaceId = selectedWorkspaceEndpoint?.workspaceId ?? null;
  const disabledProvidersWorkspaceType = selectedWorkspace?.workspaceType ?? "local";
  useEffect(() => {
    if (!opencodeClient) {
      setProviders([]);
      setProviderDefaults({});
      setProviderConnectedIds([]);
      return;
    }

    let cancelled = false;

    const applyProviderState = (value: ProviderListResponse) => {
      if (cancelled) return;
      const hasCloudAuth = !!readDenSettings().authToken?.trim();
      const all = hasCloudAuth
        ? ((value.all ?? []) as ProviderListItem[])
        : ((value.all ?? []) as ProviderListItem[]).filter(
            (provider) => !isCloudManagedProviderKey(provider.id ?? ""),
          );
      const connected = hasCloudAuth
        ? (value.connected ?? [])
        : (value.connected ?? []).filter((id) => !isCloudManagedProviderKey(id));
      setProviders(all);
      setProviderConnectedIds(connected);
    };

    void (async () => {
      let disabledProviders: string[] = [];
      try {
        disabledProviders = await readManagedDisabledProviders({
          opencodeClient,
          openworkClient: disabledProvidersEndpointClient,
          workspaceId: disabledProvidersWorkspaceId,
          workspaceType: disabledProvidersWorkspaceType,
          directory: selectedWorkspaceRoot || undefined,
        });
        if (!cancelled) setDisabledProviderIds(disabledProviders);
      } catch {
      }

      try {
        applyProviderState(
          filterProviderList(
            await ensureProviderListQuery(getReactQueryClient(), {
              client: opencodeClient,
              baseUrl: opencodeBaseUrl,
              directory: selectedWorkspaceRoot || undefined,
            }),
            disabledProviders,
          ),
        );
      } catch {
        if (cancelled) return;
        setProviders([]);
        setProviderDefaults({});
        setProviderConnectedIds([]);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [opencodeBaseUrl, opencodeClient, selectedWorkspaceRoot, denSessionVersion, disabledProvidersEndpointClient, disabledProvidersWorkspaceId, disabledProvidersWorkspaceType]);

  const modelLabel = local.prefs.defaultModel
    ? resolveModelDisplayName(local.prefs.defaultModel.modelID)
    : t("session.default_model");

  const listSlashCommands = useCallback(async (): Promise<SlashCommandOption[]> => {
    void engineReloadVersion;
    if (!opencodeClient) return [];
    return listCommands(opencodeClient, selectedWorkspaceRoot || undefined);
  }, [engineReloadVersion, opencodeClient, selectedWorkspaceRoot]);

  const pluginAgents = useOrgFeature("pluginAgents");
  const listAgents = useCallback(async () => {
    void engineReloadVersion;
    if (!opencodeClient) return [];
    if (pluginAgents && isOpencodeV2Client(opencodeClient)) await opencodeClient.discoverPluginAgents();
    const list = unwrap(await opencodeClient.app.agents());
    return list.filter(isLibraryAgent);
  }, [engineReloadVersion, opencodeClient, pluginAgents]);

  const handleOpenSettings = useCallback((route = "/settings/general", workspaceId = sidebarActiveWorkspaceId) => {
    const sessionId = workspaceId === sidebarActiveWorkspaceId ? connectSessionId : null;
    const tab = route.replace(/^\/settings\/?/, "").replace(/^\/+|\/+$/g, "") || "general";
    const target = workspaceId ? workspaceSettingsRoute(workspaceId, tab) : route;
    writeActiveWorkspaceId(workspaceId || null);
    navigate(target, { state: { workspaceId, sessionId } });
  }, [navigate, connectSessionId, sidebarActiveWorkspaceId]);

  const handleOpenExtensions = useCallback((path = "", workspaceId = sidebarActiveWorkspaceId, add?: "connection" | "skill") => {
    const sessionId = workspaceId === sidebarActiveWorkspaceId ? selectedSessionId : null;
    const extensionPath = path
      .replace(/^\/settings\/extensions\/?/, "")
      .replace(/^\/extensions\/?/, "")
      .replace(/^\/+|\/+$/g, "")
      .replace(/^mcp$/, "mcps");
    const target = workspaceId
      ? workspaceExtensionsRoute(workspaceId, extensionPath)
      : globalExtensionsRoute(extensionPath);
    writeActiveWorkspaceId(workspaceId || null);
    const connectorFromNewSession = !selectedSessionId && Boolean(workspaceId) && workspaceId === selectedWorkspaceId
      && (location.pathname === "/session" || location.pathname === workspaceSessionRoute(workspaceId));
    const connectorDraftGroup = connectorFromNewSession ? new URLSearchParams(location.search).get("draftGroup") : null;
    navigate(add ? `${target}?add=${add}` : target, { state: { workspaceId, sessionId, connectorFromNewSession, connectorDraftGroup } });
  }, [location.pathname, location.search, navigate, selectedSessionId, selectedWorkspaceId, sidebarActiveWorkspaceId]);

  const appPage = useCompositionPage(location.pathname, selectedWorkspaceId);
  const extensionsMainOpen = /^\/(?:workspace\/[^/]+\/)?extensions(?:\/|$)/.test(location.pathname);
  const connectedAppReturnRef = useRef({ attempt: 0, enabled: false, mayPrefill: false });
  connectedAppReturnRef.current.enabled = onboardingImprovement && Boolean(starterIdentity);
  connectedAppReturnRef.current.mayPrefill = showConnectedAppStarters;
  const beginConnectedAppReturn = (): OrgMcpConnectionReady | undefined => {
    if (!extensionsMainOpen || !onboardingImprovement || !starterIdentity || !selectedWorkspaceId) return;
    const origin = selectedConversationRef.current;
    const attempt = { sequence: ++connectedAppReturnRef.current.attempt, navigation: origin.navigationGeneration, workspaceId: origin.workspaceId };
    const group = location.state?.connectorDraftGroup;
    const destination = { workspaceId: selectedWorkspaceId, groupId: typeof group === "string" && group ? group : undefined };
    const sameAccount = () => {
      const settings = readDenSettings();
      return connectedAppReturnRef.current.enabled && selectedConversationRef.current.draftScope === origin.draftScope
        && settings.baseUrl === denSettings.baseUrl && settings.authToken === denSettings.authToken
        && settings.activeOrgId?.trim() === starterIdentity.organizationId;
    };
    const isCurrent = () => {
      const current = selectedConversationRef.current;
      return sameAccount() && isConnectedAppReturnCurrent(attempt, {
        sequence: connectedAppReturnRef.current.attempt, navigation: current.navigationGeneration, workspaceId: current.workspaceId,
      });
    };
    return {
      isCurrent,
      complete: connection => {
        if (!isReadyStarterConnection(connection) || !sameAccount()) return;
        void getReactQueryClient().invalidateQueries({ queryKey: starterQueryKey, exact: true });
        void getReactQueryClient().invalidateQueries({ queryKey: ["den-activation"] });
        if (!isCurrent()) return;
        connectedAppReturnRef.current.attempt += 1;
        setRecentStarter({ scope: starterScope, id: connection.id });
        const composer = useComposerStateStore.getState();
        const slot = newSessionDraftSlot(destination);
        const ownerKey = newSessionDraftOwnerKey(origin.draftScope, destination);
        const live = ownerKey ? composer.sessions[ownerKey] : undefined;
        const saved = getSessionDraft(origin.draftScope, destination.workspaceId, slot);
        if (connectedAppReturnRef.current.mayPrefill && ownerKey && canSeedConnectedAppDraft({
          liveText: live?.draft, savedText: saved?.text, attachments: live?.attachments, pasteParts: live?.pasteParts, queued: saved?.queued,
        })) {
          const { prompt } = connectedAppStarter(connection, dashboardSurfaceAvailable);
          const result = saveSessionDraft(origin.draftScope, destination.workspaceId, slot, { text: prompt, mode: "prompt" });
          if (result.status !== "conflict") composer.setDraft(ownerKey, prompt);
        }
        const fromNewSession = location.state?.connectorFromNewSession === true
          && new URLSearchParams(location.search).get("add") === "connection";
        openNewSessionDraft(destination, path => fromNewSession ? navigate(-1) : navigate(path, { replace: true }));
      },
    };
  };
  const [libraryHeaderActionsTarget, setLibraryHeaderActionsTarget] = useState<HTMLDivElement | null>(null);
  const [dashboardHeaderActionsTarget, setDashboardHeaderActionsTarget] = useState<HTMLDivElement | null>(null);
  const [automationsHeaderActionsTarget, setAutomationsHeaderActionsTarget] = useState<HTMLDivElement | null>(null);

  const remoteTaskRouteActive = Boolean(remoteThreadKey) && !activityRouteActive && !pendingConversation;
  const remoteHelperNavigation = useMemo(() => ({
    scope: JSON.stringify([opencodeBaseUrl?.trim() ?? "", selectedWorkspaceEndpoint?.workspaceId || null, sessionDraftScope]),
    openParent: (sessionId: string) => navigateToWorkspaceSession(selectedWorkspaceId, sessionId),
    openThread: (threadKey: string) => navigateToWorkspaceSession(selectedWorkspaceId, remoteSessionRouteId(threadKey)),
    resolveParentTitle: (sessionId: string) => {
      for (const group of workspaceSessionGroups) {
        const match = group.sessions.find((session) => session.id === sessionId);
        if (match?.title?.trim()) return getDisplaySessionTitle(match.title);
      }
      return null;
    },
  }), [opencodeBaseUrl, selectedWorkspaceEndpoint?.workspaceId, sessionDraftScope, navigateToWorkspaceSession, selectedWorkspaceId, workspaceSessionGroups]);
  const openRemoteTask = useCallback((threadKey: string) => {
    navigateToWorkspaceSession(selectedWorkspaceId, remoteSessionRouteId(threadKey));
  }, [navigateToWorkspaceSession, selectedWorkspaceId]);
  const navigationGeneration = routeNavigationRef.current.generation;
  const openStartedCloudChat = useCallback((threadKey: string) => {
    const current = selectedConversationRef.current;
    const start = cloudChatScope ? remoteHelperOrigin(threadKey, cloudChatScope)?.start : null;
    if (current.navigationGeneration !== navigationGeneration || current.workspaceId !== selectedWorkspaceId
      || current.draftScope !== sessionDraftScope || current.sessionId || !start
      || !(start.cloudChat || (start.target === "desktop" && "commandId" in start.ref && threadKey === `command:${start.ref.commandId}`))) return;
    openRemoteTask(threadKey);
  }, [navigationGeneration, selectedWorkspaceId, sessionDraftScope, cloudChatScope, openRemoteTask]);

  const cloudOrganizationId = denSettings.activeOrgId?.trim() ?? "";
  const chatProjectId = useCallback((workspaceId: string, sessionId: string | undefined) => projects.active && workspaceId === projects.homeId && sessionId
    ? sessionManagementStore.getState().groupsByWorkspace[workspaceId]?.assignments[sessionId] : undefined, [projects.active, projects.homeId]);

  const rememberPromptModel = useCallback((workspaceId: string, runtimeId: string, baseUrl: string, sessionId: string, model: ModelRef, variant: string | null) => {
    const scope = workspaceModelScope({ profileId: modelProfileId, workspaceId: runtimeId, opencodeBaseUrl: baseUrl, localRuntime: isDesktopRuntime() });
    rememberLastUsedModel(projectModelScope(scope, chatProjectId(workspaceId, sessionId)) ?? scope, model, variant);
  }, [chatProjectId, modelProfileId]);

  const selection = useCloudChatComputerSelection(cloudEngine ? selectedSessionId : null, cloudOrganizationId);
  const cloudBindingRevision = selection.loadingInitialBinding ? null : selection.expectedBindingRevision;
  const cloudFiles = useCloudFileService(cloudEngine ? selectedSessionId : null, cloudOrganizationId);
  const cloudFolder = useCloudFolderReview();
  const surfaceProps = useMemo(() => {
    if ((!client && !cloudEngine) || !selectedWorkspaceId || !selectedSessionId || !opencodeBaseUrl || !token || !opencodeClient) {
      return null;
    }

    let sessionOwnedByOtherWorkspace = false;
    for (const [workspaceId, sessions] of Object.entries(sessionsByWorkspaceId)) {
      if (workspaceId === selectedWorkspaceId) continue;
      if ((sessions ?? []).some((session) => session?.id === selectedSessionId)) {
        sessionOwnedByOtherWorkspace = true;
        break;
      }
    }
    if (sessionOwnedByOtherWorkspace) {
      return null;
    }

    return {
      workspaceRoot: selectedWorkspaceRoot,
      workspaceType: selectedWorkspace?.workspaceType,
      draftScope: sessionDraftScope,
      developerMode,
      modelLabel,
      onModelClick: (sessionId?: string) => {
        setModelPickerSessionId(sessionId ?? null);
        modelPicker.setQuery("");
        modelPicker.setOpen(true);
      },
      providerCatalog,
      gatewayProviderIds,
      gatewayCloudProviderIds,
      gatewayUsageProviderScope: sessionProviderAuthSnapshot.gatewayUsageProviderScope ?? null,
      modelPickerOpen: modelPicker.compactOpen,
      modelOptions: modelPicker.options,
      mediaAnalysisModelFor,
      modelUnavailable: selectedModelUnavailable,
      modelUnavailableMessage,
      modelRecoveryScope,
      resolveModelAvailability,
      organizationModelsEmpty,
      selectedModel: local.prefs.defaultModel ?? { providerID: "", modelID: "" },
      openWorkModelsEntitled,
      openWorkModelsSyncing,
      onRefreshOrganizationModels: refreshOrganizationModelAccess,
      onModelPickerOpenChange: (open: boolean) => {
        modelPicker.setCompactOpen(open);
        if (open && !cloudEngine) {
          void refreshCloudProviderSync("model_picker_open");
        }
      },
      onModelChange: () => {
        modelPicker.setCompactOpen(false);
      },
      providerConnectedCount: hasUsableModel ? 1 : providerConnectedIds.length,
      onTestProvider: !cloudEngine && sessionProviderAuthStore.personalTestClient() ? sessionProviderAuthStore.testPersonalProvider : undefined,
      onConnectFailedModel: handleConnectGatewayProvider,
      onOpenSettingsSection: (section: ComposerSettingsSection) => {
        openComposerConfigure(section, {
          openLibrary: handleOpenExtensions,
          openSettings: handleOpenSettings,
        });
      },
      onOpenLibraryDetail: (detailId: string) => handleOpenExtensions(encodeURIComponent(detailId)),
      skillSharingProvider: CreatedSkillSharingProvider,
      readPromptBindingRevision: cloudEngine ? () => cloudBindingRevision : undefined,
      onSendDraft: async (draft: ComposerDraft, sessionId: string, onPrepared?: (text?: string) => void, agent?: string | null, origin: TaskTurnOrigin = "composer", onTurnStarted?: (turn: TrackedTaskTurn) => void, delivery?: DurablePrompt, preparation = startSendPreparation()): Promise<CloudMcpSubmissionResult> => {
        if (cloudEngine) preparation.step = "binding";
        if (cloudEngine && delivery && delivery.expectedBindingRevision === undefined) {
          throw new Error("Couldn’t verify the computer selection. Check it before sending again.");
        }
        const targetSessionId = sessionId.trim() || selectedSessionId;
        if (!targetSessionId) return { outcome: "cancelled", reason: "context_changed" };
        const generation = getQueuedSendGeneration(targetSessionId);
        const assertCurrent = () => {
          assertWorkspaceChat(targetSessionId);
          assertQueuedSendCurrent(targetSessionId, generation);
          if (draft.persistent && !draft.persistent.current()) throw new Error(persistentUnavailable);
          if (sessionWorkHeld(opencodeBaseUrl, targetSessionId)) throw new Error("This conversation is being archived.");
        };
        const text = (draft.resolvedText ?? draft.text).trim();
        if (!text && draft.attachments.length === 0) {
          return { outcome: "cancelled", reason: "context_changed" };
        }
        assertCurrent();
        preparation.step = "engine";
        return reloadCoordinator.withEngineReady(selectedWorkspaceId, async () => {
          assertCurrent();
          preparation.step = "group";
          await ensurePendingConversationGroup(sessionDraftScope, selectedWorkspaceId, targetSessionId, assignNewSessionGroup);
          assertCurrent();
          preparation.step = "model";
          const sessionModelSelection = getSessionModelSelection(targetSessionId);
          const sendModel = sessionModelSelection?.model ?? local.prefs.defaultModel;
          const savedEffort = sessionModelSelection ? sessionModelSelection.variant : modelVariantValue;
          const sendVariant = turnEffort(sendModel, savedEffort, draft.persistent);
          const sendAgent = agent === undefined ? getSessionAgentSelection(targetSessionId, newTaskAgent) : agent;
          if (sendModel && resolveModelAvailability(sendModel).status === "unavailable") {
            throw modelNotFoundError(sendModel);
          }
          if (draft.mode === "prompt" && !draft.command && !cloudEngine) {
            await assertEngineHasModel({
              model: sendModel,
              checkRestriction: checkDesktopRestriction,
              knownModels: getReactQueryClient().getQueryData<ProviderListResponse>(
                providerListQueryKey({ baseUrl: opencodeBaseUrl, directory: selectedWorkspaceRoot || undefined })),
              readModels: () => ensureProviderListQuery(getReactQueryClient(), {
                client: opencodeClient,
                baseUrl: opencodeBaseUrl,
                directory: selectedWorkspaceRoot || undefined,
                force: true,
              }),
              assertCurrent,
            });
          }

          return submitWithCloudMcpReadiness({
            skipGate: true,
            send: async () => {
              assertCurrent();
              const promptClient = draft.mode === "shell" || draft.command || isOpencodeV2BaseUrl(opencodeBaseUrl)
                ? opencodeClient
                : createClient(opencodeBaseUrl, selectedWorkspaceRoot || undefined,
                  { token: selectedWorkspaceServerToken, mode: "openwork" }, { desktopTransport: "main" });
              if (draft.persistent && (!isOpencodeV2Client(promptClient) || draft.command || draft.mode !== "prompt")) throw new Error(persistentUnavailable);
              preparation.step = "session";
              if (unwrap(await promptClient.session.get({ sessionID: targetSessionId })).time.archived) {
                throw new Error("This session is archived. Restore it before sending.");
              }
              assertCurrent();
              if (draft.revertMessageId) preparation.step = "edit_abort";
              await sendWithRevertRollback({
                assertCurrent,
                revertMessageId: draft.revertMessageId,
                abort: () => withTaskTurnInterruption(opencodeBaseUrl, targetSessionId, "superseded", () =>
                  abortSessionSafe(opencodeClient, targetSessionId, selectedWorkspaceRoot || undefined, {
                    source: "session.edit_resend.before_revert",
                    initiator: "user",
                    reason: "abort active run before replacing a reverted message",
                  })),
                revert: async (messageId) => {
                  preparation.step = "edit_revert";
                  const reverted = await revertSession(opencodeClient, targetSessionId, messageId);
                  applySessionRevert(selectedWorkspaceId, reverted);
                },
                prompt: async () => {
                  assertCurrent();
                  captureOnboardingEvent("onboarding_model_resolved", {
                    source: sessionModelSelection ? "session" : sendModel ? "app_default" : "none",
                  });
                  const turn = trackTaskTurn({
                    preparation,
                    baseUrl: opencodeBaseUrl, sessionId: targetSessionId, draft, model: sendModel,
                    origin: draft.revertMessageId ? "edit_resend" : origin, workspaceType: selectedWorkspace?.workspaceType, textLength: text.length,
                  });
                  onTurnStarted?.(turn);
                  const projectDimension = readWorkspaceProjectDimension(selectedWorkspaceId);
                  const modelSelection = sessionModelSelection ? "manual" : "default";
                  const telemetryDimensions = [
                    ...(projectDimension ? [{
                      type: "project",
                      label: projectDimension.label,
                    }] : []),
                    ...(sendModel ? [{
                      type: "model",
                      value: `${sendModel.providerID}/${sendModel.modelID}`,
                      label: `${sendModel.providerID}/${sendModel.modelID}`,
                    }] : []),
                    {
                      type: "model_selection",
                      value: modelSelection,
                      label: modelSelection,
                    },
                  ];
                  trackSessionActive(targetSessionId, telemetryDimensions);
                  trackTaskStarted(targetSessionId, telemetryDimensions);
                  noteActivationRunStarted(targetSessionId, draft.parts);

                  if (draft.mode === "shell") {
                    onPrepared?.();
                    await turn.send(() => shellInSession(opencodeClient, targetSessionId, text, { messageID: draft.messageId }));
                    return;
                  }

                  const command = draft.command;
                  if (command) {
                    onPrepared?.();
                    const result = await turn.send(() => sendSessionCommand(opencodeBaseUrl, opencodeClient, {
                      sessionID: targetSessionId,
                      messageID: draft.messageId,
                      command: command.name,
                      arguments: command.arguments,
                      ...(sendModel && isAutoModel(sendModel) ? { model: `${sendModel.providerID}/${sendModel.modelID}` } : {}),
                    }));
                    if (result.error) {
                      throw new Error(serializeSDKError(result.error));
                    }
                    return;
                  }

                  const mediaModel = mediaAnalysisModelFor(sendModel);
                  preparation.step = "draft";
                  const parts = await draftToParts(draft, selectedWorkspaceRoot, targetSessionId, attachmentEndpoint(selectedWorkspaceEndpoint),
                    mediaModel ? { model: mediaModel, assertCurrent } : undefined);
                  parts.push(...agentPromptNoteParts(targetSessionId, personalAgentsOrganizationIdNow(personalAgentsSnapshot.current)));
                  assertCurrent();
                  preparation.step = "system_context";
                  const system = await buildOpenworkSessionSystemContext(client, {
                    workspaceId: selectedWorkspaceId,
                    cacheKey: targetSessionId,
                    runtimeKey: environmentRuntimeKey,
                    desktopTransport: isOpencodeV2BaseUrl(opencodeBaseUrl) ? undefined : "main",
                  });
                  assertCurrent();
                  onPrepared?.(v2AcknowledgementText(parts));
                  const result = await turn.send(() => sendWithModelUnavailableRetry({
                    request: {
                      sessionID: targetSessionId,
                      messageID: draft.messageId,
                      parts,
                      model: sendModel ?? undefined,
                      agent: sendAgent ?? undefined,
                      ...(sendVariant ? { variant: sendVariant } : {}),
                      ...(draft.persistent ? { persistent: draft.persistent } : {}),
                      system,
                    },
                    send: (request) => promptClient.session.promptAsync(cloudEngine && delivery ? { ...request, ...delivery } : request),
                    refreshModels: () => ensureProviderListQuery(getReactQueryClient(), {
                      client: promptClient,
                      baseUrl: opencodeBaseUrl,
                      directory: selectedWorkspaceRoot,
                      force: true,
                    }),
                    assertCurrent,
                  }));
                  if (result.error) {
                    if (isPromptAdmissionUnknown(result.error)) throw result.error;
                    throw new Error(serializeSDKError(result.error));
                  }
                  if (sendModel && getQueuedSendGeneration(targetSessionId) === generation) {
                    useSessionModelStore.getState().setModel(targetSessionId, sendModel, savedEffort ?? null);
                    if (!cloudEngine) rememberPromptModel(selectedWorkspaceId, selectedWorkspaceEndpoint?.workspaceId ?? selectedWorkspaceId,
                      opencodeBaseUrl, targetSessionId, sendModel, savedEffort ?? null);
                  }
                },
                unrevert: async () => {
                  try {
                    await unrevertSession(opencodeClient, targetSessionId);
                  } finally {
                    applySessionUnrevert(selectedWorkspaceId, targetSessionId);
                  }
                },
                onUnrevertError: (error) => console.warn("[edit-resend] rollback failed", error),
              });
            },
          });
        });
      },
      cloudMcpSubmissionState,
      onOpenConnect: () => handleOpenExtensions(),
      onDraftChange: () => {
      },
      attachmentsEnabled: true,
      attachmentsDisabledReason: null,
      folderAttachments: cloudEngine || projects.active ? cloudFolder.review : undefined,
      readOnlyChildSessions: cloudEngine,
      preserveQueuedDraftsOnStop: cloudEngine,
      ...(cloudEngine && cloudOrganizationId ? {
        permissionScope: "once" as const,
        cloudRunModeControl: <CloudWorkspaceRunControls
          workspaceId={selectedWorkspaceEndpoint?.workspaceId ?? selectedWorkspaceId}
          sessionId={selectedSessionId}
          organizationId={cloudOrganizationId}
        />,
      } : {}),
      modelVariantLabel,
      modelVariant: modelVariantValue,
      modelBehaviorOptions,
      onModelVariantChange: (value: string | null) => {
        local.setPrefs((previous) => ({ ...previous, modelVariant: value }));
      },
      agentLabel: newTaskAgent ? newTaskAgent.charAt(0).toUpperCase() + newTaskAgent.slice(1) : t("session.default_agent"),
      selectedAgent: newTaskAgent,
      listAgents,
      onSelectAgent: setNewTaskAgent,
      listCommands: listSlashCommands,
      recentFiles: [],
      searchFiles: async (query: string) => {
        const trimmed = query.trim();
        if (!trimmed) return [];
        const result = unwrap(
          await opencodeClient.find.files({
            query: trimmed,
            dirs: "true",
            limit: 50,
            directory: selectedWorkspaceRoot || undefined,
          }),
        );
        return result;
      },
      onRevertToMessage: async (messageId: string, sessionId: string) => {
        const targetSessionId = sessionId.trim() || selectedSessionId;
        if (!targetSessionId) return false;
        try {
          const reverted = await withTaskTurnInterruption(opencodeBaseUrl, targetSessionId, "superseded", async () => {
            await abortSessionSafe(opencodeClient, targetSessionId, selectedWorkspaceRoot || undefined, {
              source: "session.revert_to_message.before_revert",
              initiator: "user",
              reason: "abort active run before reverting transcript",
            });
            return revertSession(opencodeClient, targetSessionId, messageId);
          });
          applySessionRevert(selectedWorkspaceId, reverted);
          return true;
        } catch (error) {
          console.warn("[revert] failed", error);
          toast.error(t("session.revert_failed"));
          return false;
        }
      },
      onRestoreRevertedSession: async (sessionId: string) => {
        const targetSessionId = sessionId.trim() || selectedSessionId;
        if (!targetSessionId) return false;
        try {
          await unrevertSession(opencodeClient, targetSessionId);
          applySessionUnrevert(selectedWorkspaceId, targetSessionId);
          return true;
        } catch (error) {
          console.warn("[unrevert] failed", error);
          toast.error(t("session.restore_failed"));
          return false;
        }
      },
      onForkAtMessage: async (messageId: string | null, sessionId: string, isCurrent: () => boolean) => {
        const targetSessionId = sessionId.trim() || selectedSessionId;
        if (!targetSessionId) return;
        const navigationOwner = selectedConversationRef.current;
        const paneOwner = focusedWorkbenchPaneOwner();
        const forked = await forkSession(opencodeClient, targetSessionId, messageId ?? undefined);
        if (!isCurrent()
          || selectedConversationRef.current.navigationGeneration !== navigationOwner.navigationGeneration
          || selectedConversationRef.current.workspaceId !== navigationOwner.workspaceId
          || selectedConversationRef.current.sessionId !== navigationOwner.sessionId
          || selectedConversationRef.current.draftScope !== navigationOwner.draftScope
          || focusedWorkbenchPaneOwner() !== paneOwner) return;
        const sourceSelection = getSessionModelSelection(targetSessionId);
        if (sourceSelection) useSessionModelStore.getState().setModel(forked.id, sourceSelection.model, sourceSelection.variant);
        writeLastSessionFor(selectedWorkspaceId, forked.id);
        rememberPendingCreatedSession(selectedWorkspaceId, forked.id);
        setSessionsByWorkspaceId((current) => ({
          ...current,
          [selectedWorkspaceId]: mergeWorkspaceRouteSession(current[selectedWorkspaceId] ?? [], forked),
        }));
        void reloadWorkspaceSessions(selectedWorkspaceId);
        navigateToWorkspaceSession(selectedWorkspaceId, forked.id);
        void refreshRouteState();
      },
      onChangeModel: (model: { providerID: string; modelID: string }) => {
        local.setPrefs((previous) => ({
          ...previous,
          defaultModel: model,
          modelVariant: previous.defaultModel?.providerID === model.providerID && previous.defaultModel.modelID === model.modelID
            ? previous.modelVariant
            : null,
        }));
      },
      environmentRuntimeKey,
      onApplyEnvironmentChanges: isDesktopRuntime() ? handleApplyEnvironmentChanges : undefined,
    };
  }, [
    client,
    rememberPromptModel,
    cloudEngine,
    cloudFolder.review,
    projects.active,
    cloudOrganizationId,
    cloudBindingRevision,
    selectedWorkspaceEndpoint?.workspaceId,
    modelPicker.options,
    modelPicker.compactOpen,
    mediaAnalysisModelFor,
    handleOpenExtensions,
    handleOpenSettings,
    handleConnectGatewayProvider,
    sessionProviderAuthStore,
    hasUsableModel,
    handleApplyEnvironmentChanges,
    environmentRuntimeKey,
    local,
    listAgents,
    listSlashCommands,
    modelBehaviorOptions,
    checkDesktopRestriction,
    cloudMcpSubmissionState,
    developerMode,
    modelLabel,
    modelUnavailableMessage,
    modelRecoveryScope,
    organizationModelsEmpty,
    modelVariantLabel,
    modelVariantValue,
    navigate,
    providerCatalog,
    gatewayProviderIds,
    gatewayCloudProviderIds,
    sessionProviderAuthSnapshot.gatewayUsageProviderScope,
    openWorkModelsEntitled,
    openWorkModelsSyncing,
    refreshCloudProviderSync,
    refreshOrganizationModelAccess,
    resolveModelAvailability,
    reloadWorkspaceSessions,
    reloadCoordinator.withEngineReady,
    opencodeBaseUrl,
    opencodeClient,
    providerConnectedIds,
    newTaskAgent,
    setNewTaskAgent,
    selectedSessionId,
    sessionDraftScope,
    selectedModelUnavailable,
    selectedWorkspace,
    selectedWorkspaceId,
    selectedWorkspaceRoot,
    selectedWorkspaceServerToken,
    sessionsByWorkspaceId,
    submitWithCloudMcpReadiness,
    token,
  ]);
  const resolvePaneRuntime = useCallback((session: OpenSessionTab): SessionPagePaneRuntime => {
    const candidateWorkspace = workspaces.find((candidate) => candidate.id === session.workspaceId);
    const workspaceTitle = session.workspaceTitle?.trim()
      || (candidateWorkspace ? workspaceLabel(candidateWorkspace) : session.workspaceId);
    const connection = candidateWorkspace ? workspaceConnectionStateById[candidateWorkspace.id] : undefined;
    const workspaceError = candidateWorkspace ? errorsByWorkspaceId[candidateWorkspace.id]?.trim() : undefined;
    const paneEndpoint = resolveWorkbenchPaneEndpoint({
      workspaceId: session.workspaceId,
      workspaceTitle,
      workspace: candidateWorkspace,
      endpoint: endpointForSessionWorkspace(candidateWorkspace),
      connectionError: connection?.status === "error" ? connection.message : workspaceError,
    });
    if (paneEndpoint.status === "unavailable") return paneEndpoint;
    const { endpoint, workspace } = paneEndpoint;

    if (paneEndpoint.workspaceId === selectedWorkspaceId && surfaceProps) {
      return {
        status: "ready",
        workspaceId: paneEndpoint.workspaceId,
        workspaceTitle: paneEndpoint.workspaceTitle,
        workspaceRoot: selectedWorkspaceRoot,
        workspaceType: paneEndpoint.workspaceType,
        runtimeWorkspaceId: endpoint.workspaceId,
        opencodeBaseUrl: endpoint.opencodeBaseUrl,
        openworkToken: endpoint.token,
        client: endpoint.client,
        environmentClient: client,
        surface: surfaceProps,
      };
    }

    if (!surfaceProps) {
      return {
        status: "unavailable",
        workspaceId: paneEndpoint.workspaceId,
        workspaceTitle: paneEndpoint.workspaceTitle,
        message: "The session runtime is still preparing.",
      };
    }

    const workspaceRoot = paneEndpoint.workspaceRoot;
    const createEngineClient = isOpencodeV2BaseUrl(endpoint.opencodeBaseUrl) ? createClientV2 : createClient;
    const workspaceOpencodeClient = createEngineClient(
      endpoint.opencodeBaseUrl,
      workspaceRoot || undefined,
      { token: endpoint.token, mode: "openwork" },
    );
    const scopedSurface = {
      ...surfaceProps,
      workspaceRoot,
      workspaceType: workspace.workspaceType,
      modelRecoveryScope: JSON.stringify([sessionDraftScope, endpoint.opencodeBaseUrl, workspace.id]),
      folderAttachments: projects.active || !hasServerClient(endpoint) ? cloudFolder.review : undefined,
      modelUnavailable: false,
      modelUnavailableMessage: null,
      resolveModelAvailability: undefined,
      cloudMcpSubmissionState: IDLE_CLOUD_MCP_SUBMISSION_GATE_STATE,
      onOpenSettingsSection: (section: ComposerSettingsSection) => {
        openComposerConfigure(section, {
          openLibrary: (path) => handleOpenExtensions(path, workspace.id),
          openSettings: (path) => handleOpenSettings(path, workspace.id),
        });
      },
      onOpenLibraryDetail: (detailId: string) => handleOpenExtensions(encodeURIComponent(detailId), workspace.id),
      onOpenConnect: () => handleOpenExtensions("", workspace.id),
      listCommands: async (): Promise<SlashCommandOption[]> => {
        void engineReloadVersion;
        return listCommands(workspaceOpencodeClient, workspaceRoot || undefined);
      },
      listAgents: async () => {
        void engineReloadVersion;
        return unwrap(await workspaceOpencodeClient.app.agents()).filter(isLibraryAgent);
      },
      searchFiles: async (query: string) => {
        const trimmed = query.trim();
        if (!trimmed) return [];
        return unwrap(await workspaceOpencodeClient.find.files({
          query: trimmed,
          dirs: "true",
          limit: 50,
          directory: workspaceRoot || undefined,
        }));
      },
      environmentRuntimeKey,
      onApplyEnvironmentChanges: undefined,
      onSendDraft: async (draft: ComposerDraft, sessionId: string, onPrepared?: (text?: string) => void, agent?: string | null, origin: TaskTurnOrigin = "composer", onTurnStarted?: (turn: TrackedTaskTurn) => void, _delivery?: DurablePrompt, preparation = startSendPreparation()): Promise<CloudMcpSubmissionResult> => {
        const targetSessionId = sessionId.trim() || session.sessionId;
        const generation = getQueuedSendGeneration(targetSessionId);
        const assertCurrent = () => {
          assertWorkspaceChat(targetSessionId);
          assertQueuedSendCurrent(targetSessionId, generation);
          if (draft.persistent && !draft.persistent.current()) throw new Error(persistentUnavailable);
          if (sessionWorkHeld(endpoint.opencodeBaseUrl, targetSessionId)) throw new Error("This conversation is being archived.");
        };
        const text = (draft.resolvedText ?? draft.text).trim();
        if (!targetSessionId || (!text && draft.attachments.length === 0)) {
          return { outcome: "cancelled", reason: "context_changed" };
        }
        assertCurrent();
        preparation.step = "engine";
        return reloadCoordinator.withEngineReady(workspace.id, async () => {
          assertCurrent();
          preparation.step = "group";
          await ensurePendingConversationGroup(sessionDraftScope, workspace.id, targetSessionId, assignNewSessionGroup);
          assertCurrent();
          preparation.step = "model";
          const sessionModelSelection = getSessionModelSelection(targetSessionId);
          const sendModel = sessionModelSelection?.model ?? local.prefs.defaultModel;
          const savedEffort = sessionModelSelection ? sessionModelSelection.variant : modelVariantValue;
          const sendVariant = turnEffort(sendModel, savedEffort, draft.persistent);
          const sendAgent = agent === undefined ? getSessionAgentSelection(targetSessionId, newTaskAgent) : agent;
          if (draft.mode === "prompt" && !draft.command && !isCloudEngineBaseUrl(endpoint.opencodeBaseUrl)) {
            await assertEngineHasModel({
              model: sendModel,
              checkRestriction: checkDesktopRestriction,
              knownModels: getReactQueryClient().getQueryData<ProviderListResponse>(
                providerListQueryKey({ baseUrl: endpoint.opencodeBaseUrl, directory: workspaceRoot || undefined })),
              readModels: () => ensureProviderListQuery(getReactQueryClient(), {
                client: workspaceOpencodeClient,
                baseUrl: endpoint.opencodeBaseUrl,
                directory: workspaceRoot || undefined,
                force: true,
              }),
              assertCurrent,
            });
          }
          return submitWithCloudMcpReadiness({
            skipGate: true,
            send: async () => {
              assertCurrent();
              const promptClient = draft.mode === "shell" || draft.command || isOpencodeV2BaseUrl(endpoint.opencodeBaseUrl)
                ? workspaceOpencodeClient
                : createClient(endpoint.opencodeBaseUrl, workspaceRoot || undefined,
                  { token: endpoint.token, mode: "openwork" }, { desktopTransport: "main" });
              if (draft.persistent && (!isOpencodeV2Client(promptClient) || draft.command || draft.mode !== "prompt")) throw new Error(persistentUnavailable);
              preparation.step = "session";
              if (unwrap(await promptClient.session.get({ sessionID: targetSessionId })).time.archived) {
                throw new Error("This session is archived. Restore it before sending.");
              }
              assertCurrent();
              if (draft.revertMessageId) preparation.step = "edit_abort";
              await sendWithRevertRollback({
                assertCurrent,
                revertMessageId: draft.revertMessageId,
                abort: () => withTaskTurnInterruption(endpoint.opencodeBaseUrl, targetSessionId, "superseded", () =>
                  abortSessionSafe(workspaceOpencodeClient, targetSessionId, workspaceRoot || undefined, {
                    source: "session.edit_resend.before_revert",
                    initiator: "user",
                    reason: "abort active run before replacing a reverted message",
                  })),
                revert: async (messageId) => {
                  preparation.step = "edit_revert";
                  const reverted = await revertSession(workspaceOpencodeClient, targetSessionId, messageId);
                  applySessionRevert(endpoint.workspaceId, reverted);
                },
                prompt: async () => {
                  assertCurrent();
                  captureOnboardingEvent("onboarding_model_resolved", {
                    source: sessionModelSelection ? "session" : sendModel ? "app_default" : "none",
                  });
                  const turn = trackTaskTurn({
                    preparation,
                    baseUrl: endpoint.opencodeBaseUrl, sessionId: targetSessionId, draft, model: sendModel,
                    origin: draft.revertMessageId ? "edit_resend" : origin, workspaceType: workspace.workspaceType, textLength: text.length,
                  });
                  onTurnStarted?.(turn);
                  const projectDimension = readWorkspaceProjectDimension(workspace.id);
                  const modelSelection = sessionModelSelection ? "manual" : "default";
                  const telemetryDimensions = [
                    ...(projectDimension ? [{ type: "project", label: projectDimension.label }] : []),
                    ...(sendModel ? [{
                      type: "model",
                      value: `${sendModel.providerID}/${sendModel.modelID}`,
                      label: `${sendModel.providerID}/${sendModel.modelID}`,
                    }] : []),
                    { type: "model_selection", value: modelSelection, label: modelSelection },
                  ];
                  trackSessionActive(targetSessionId, telemetryDimensions);
                  trackTaskStarted(targetSessionId, telemetryDimensions);
                  noteActivationRunStarted(targetSessionId, draft.parts);
                  if (draft.mode === "shell") {
                    onPrepared?.();
                    await turn.send(() => shellInSession(workspaceOpencodeClient, targetSessionId, text, { messageID: draft.messageId }));
                    return;
                  }
                  const command = draft.command;
                  if (command) {
                    onPrepared?.();
                    const result = await turn.send(() => sendSessionCommand(endpoint.opencodeBaseUrl, workspaceOpencodeClient, {
                      sessionID: targetSessionId,
                      messageID: draft.messageId,
                      command: command.name,
                      arguments: command.arguments,
                      ...(sendModel && isAutoModel(sendModel) ? { model: `${sendModel.providerID}/${sendModel.modelID}` } : {}),
                    }));
                    if (result.error) throw new Error(serializeSDKError(result.error));
                    return;
                  }
                  const mediaModel = mediaAnalysisModelFor(sendModel);
                  preparation.step = "draft";
                  const parts = await draftToParts(draft, workspaceRoot, targetSessionId, attachmentEndpoint(endpoint),
                    mediaModel ? { model: mediaModel, assertCurrent } : undefined);
                  parts.push(...agentPromptNoteParts(targetSessionId, personalAgentsOrganizationIdNow(personalAgentsSnapshot.current)));
                  assertCurrent();
                  preparation.step = "system_context";
                  const system = await buildOpenworkSessionSystemContext(endpoint.client, {
                    workspaceId: workspace.id,
                    cacheKey: targetSessionId,
                    runtimeKey: environmentRuntimeKey,
                    desktopTransport: isOpencodeV2BaseUrl(endpoint.opencodeBaseUrl) ? undefined : "main",
                  });
                  assertCurrent();
                  onPrepared?.(v2AcknowledgementText(parts));
                  const result = await turn.send(() => sendWithModelUnavailableRetry({
                    request: {
                      sessionID: targetSessionId,
                      messageID: draft.messageId,
                      parts,
                      model: sendModel ?? undefined,
                      agent: sendAgent ?? undefined,
                      ...(sendVariant ? { variant: sendVariant } : {}),
                      ...(draft.persistent ? { persistent: draft.persistent } : {}),
                      system,
                    },
                    send: (request) => promptClient.session.promptAsync(request),
                    refreshModels: () => ensureProviderListQuery(getReactQueryClient(), {
                      client: promptClient,
                      baseUrl: endpoint.opencodeBaseUrl,
                      directory: workspaceRoot,
                      force: true,
                    }),
                    assertCurrent,
                  }));
                  if (result.error) {
                    if (isPromptAdmissionUnknown(result.error)) throw result.error;
                    throw new Error(serializeSDKError(result.error));
                  }
                  if (sendModel && getQueuedSendGeneration(targetSessionId) === generation) {
                    useSessionModelStore.getState().setModel(targetSessionId, sendModel, savedEffort ?? null);
                    rememberPromptModel(workspace.id, endpoint.workspaceId, endpoint.opencodeBaseUrl, targetSessionId, sendModel, savedEffort ?? null);
                  }
                },
                unrevert: async () => {
                  try {
                    await unrevertSession(workspaceOpencodeClient, targetSessionId);
                  } finally {
                    applySessionUnrevert(endpoint.workspaceId, targetSessionId);
                  }
                },
                onUnrevertError: (error) => console.warn("[edit-resend] rollback failed", error),
              });
            },
          });
        });
      },
      onRevertToMessage: async (messageId: string, sessionId: string) => {
        const targetSessionId = sessionId.trim() || session.sessionId;
        try {
          const reverted = await withTaskTurnInterruption(endpoint.opencodeBaseUrl, targetSessionId, "superseded", async () => {
            await abortSessionSafe(workspaceOpencodeClient, targetSessionId, workspaceRoot || undefined, {
              source: "session.revert_to_message.before_revert",
              initiator: "user",
              reason: "abort active run before reverting transcript",
            });
            return revertSession(workspaceOpencodeClient, targetSessionId, messageId);
          });
          applySessionRevert(endpoint.workspaceId, reverted);
          return true;
        } catch (error) {
          console.warn("[revert] failed", error);
          toast.error(t("session.revert_failed"));
          return false;
        }
      },
      onRestoreRevertedSession: async (sessionId: string) => {
        const targetSessionId = sessionId.trim() || session.sessionId;
        try {
          await unrevertSession(workspaceOpencodeClient, targetSessionId);
          applySessionUnrevert(endpoint.workspaceId, targetSessionId);
          return true;
        } catch (error) {
          console.warn("[unrevert] failed", error);
          toast.error(t("session.restore_failed"));
          return false;
        }
      },
      onForkAtMessage: async (messageId: string | null, sessionId: string, isCurrent: () => boolean) => {
        const targetSessionId = sessionId.trim() || session.sessionId;
        const navigationOwner = selectedConversationRef.current;
        const paneOwner = focusedWorkbenchPaneOwner();
        const forked = await forkSession(workspaceOpencodeClient, targetSessionId, messageId ?? undefined);
        if (!isCurrent()
          || selectedConversationRef.current.navigationGeneration !== navigationOwner.navigationGeneration
          || selectedConversationRef.current.workspaceId !== navigationOwner.workspaceId
          || selectedConversationRef.current.sessionId !== navigationOwner.sessionId
          || selectedConversationRef.current.draftScope !== navigationOwner.draftScope
          || focusedWorkbenchPaneOwner() !== paneOwner) return;
        writeLastSessionFor(workspace.id, forked.id);
        rememberPendingCreatedSession(workspace.id, forked.id);
        setSessionsByWorkspaceId((current) => ({
          ...current,
          [workspace.id]: mergeWorkspaceRouteSession(current[workspace.id] ?? [], forked),
        }));
        void reloadWorkspaceSessions(workspace.id);
        navigateToWorkspaceSession(workspace.id, forked.id);
        void refreshRouteState();
      },
    };
    return {
      status: "ready",
      workspaceId: paneEndpoint.workspaceId,
      workspaceTitle: paneEndpoint.workspaceTitle,
      workspaceRoot,
      workspaceType: paneEndpoint.workspaceType,
      sandboxBackend: paneEndpoint.workspace.sandboxBackend,
      runtimeWorkspaceId: endpoint.workspaceId,
      opencodeBaseUrl: endpoint.opencodeBaseUrl,
      openworkToken: endpoint.token,
      client: endpoint.client,
      environmentClient: client,
      surface: scopedSurface,
    };
  }, [
    checkDesktopRestriction,
    client,
    rememberPromptModel,
    endpointForSessionWorkspace,
    engineReloadVersion,
    environmentRuntimeKey,
    errorsByWorkspaceId,
    handleOpenExtensions,
    handleOpenSettings,
    local.prefs.defaultModel,
    modelVariantValue,
    navigateToWorkspaceSession,
    refreshRouteState,
    reloadWorkspaceSessions,
    rememberPendingCreatedSession,
    reloadCoordinator.withEngineReady,
    newTaskAgent,
    selectedWorkspaceId,
    selectedWorkspaceRoot,
    setSessionsByWorkspaceId,
    submitWithCloudMcpReadiness,
    surfaceProps,
    projects.active,
    cloudFolder.review,
    workspaceConnectionStateById,
    workspaces,
  ]);
  const cloudContentRevealed = useRef(false);
  const cloudRoutePending = !selectedWorkspaceError && !routeNotFoundMessage &&
    (effectiveLoading || !opencodeClient || !selectedWorkspaceId);
  useEffect(() => {
    if (!cloudRoutePending && opencodeClient && selectedWorkspaceId && !selectedWorkspaceError && !routeNotFoundMessage) {
      cloudContentRevealed.current = true;
    }
  }, [cloudRoutePending, opencodeClient, selectedWorkspaceId, selectedWorkspaceError, routeNotFoundMessage]);
  const cloudWorkspaceMainContentDecision = mapCloudWorkspaceMainContentDecision({
    status: cloudWorkspace.viewModel.variant,
    hasWorkspaces: Boolean(surfaceProps),
    gatewayMode: cloudWorkspace.gatewayMode && cloudWorkspace.visible,
    startupPending: !cloudContentRevealed.current && cloudRoutePending,
  });
  const cloudWorkspaceReadyForRouteErrors =
    !cloudWorkspace.gatewayMode ||
    !cloudWorkspace.visible ||
    cloudWorkspaceStatusHasReadyContent(cloudWorkspace.viewModel.variant);
  const cloudWorkspaceMainContentTakeover = cloudWorkspaceMainContentDecision === "takeover" ? (
    <CloudWorkspaceBootTakeover
      decision={cloudWorkspaceMainContentDecision}
      onReconnect={() => void refreshRouteState({ supersede: true })}
    />
  ) : null;
  const gatedRouteNotFoundMessage = cloudWorkspaceReadyForRouteErrors ? routeNotFoundMessage : null;

  const trySkillInNewSession = useCallback((resource: ActivityResource) => {
    if (!selectedWorkspaceId || !resource.skillSlug || !resource.capability) return;
    const destination = { workspaceId: selectedWorkspaceId };
    const ownerKey = newSessionDraftOwnerKey(sessionDraftScope, destination);
    const token = encodeConnectSkillToken({
      slug: resource.skillSlug,
      name: resource.label,
      marketplace: resource.marketplaceName ?? "Library",
      capability: resource.capability,
    });
    const composer = useComposerStateStore.getState();
    const existing = (ownerKey ? composer.sessions[ownerKey]?.draft : undefined)
      || getSessionDraft(sessionDraftScope, selectedWorkspaceId, newSessionDraftSlot(destination))?.text
      || "";
    const draft = existing.includes(token)
      ? existing
      : `${existing}${existing && !/\s$/.test(existing) ? " " : ""}${token} `;
    saveSessionDraft(sessionDraftScope, selectedWorkspaceId, newSessionDraftSlot(destination), { text: persistableComposerDraftText(draft), mode: "prompt" });
    if (ownerKey) composer.setDraft(ownerKey, draft);
    openNewSessionDraft(destination, navigate);
    focusPromptSoon();
  }, [navigate, selectedWorkspaceId, sessionDraftScope]);

  const newTaskComposerContext = useMemo<NewTaskComposerContext | null>(() => {
    const query = new URLSearchParams(location.search);
    const destination = { workspaceId: selectedWorkspaceId, groupId: query.get("draftGroup") || undefined,
      sectionId: projects.active ? query.get("draftSection") || undefined : undefined };
    return {
      client,
      workspaceId: selectedWorkspaceId || null,
      destination,
      draftSessionId: newSessionDraftSlot(destination),
      draftOwnerKey: newSessionDraftOwnerKey(sessionDraftScope ?? (!selectedWorkspaceId ? pendingDraftKey : null), destination),
      projectHomeId: projects.active ? projects.homeId : undefined,
      workspaceOptions: workspaces.map((workspace) => ({
        id: workspace.id,
        label: projects.active && workspace.id === projects.homeId ? t("projects.none") : workspace.displayNameResolved,
      })),
      onChangeDestination: (source, destination, state) => {
        if (source.sectionId) destination = { ...destination, sectionId: source.sectionId };
        moveNewSessionDraft(sessionDraftScope, source, destination, state);
        if (destination.parent) {
          const workbench = useWorkbenchStore.getState();
          const tab = { workspaceId: destination.workspaceId, sessionId: newSessionDraftSlot(destination), title: "Draft", draftDestination: destination };
          const sourceTab = { workspaceId: source.workspaceId, sessionId: newSessionDraftSlot(source) };
          workbench.openTab(tab);
          const sourceIsSideChat = Object.values(workbench.sideChats).flat().some((chat) => isSameWorkbenchSession(chat, sourceTab));
          if (sourceIsSideChat) useWorkbenchStore.getState().replaceSideChat(sourceTab, tab);
          else useWorkbenchStore.getState().openSideChatForOwner(destination.parent, tab);
          useWorkbenchStore.getState().closeTab(sourceTab);
        } else {
          openNewSessionDraft(destination, navigate);
        }
      },
      draftScope: sessionDraftScope,
      selectedModel: newTaskModel ?? { providerID: "", modelID: "" },
      modelOptions: pickerFallbackOptions,
      modelUnavailable: noConnectedModel || resolveModelAvailability(newTaskModel).status === "unavailable",
      modelUnavailableMessage: noConnectedModel ? t("models.no_models_available") : modelUnavailableMessage,
      modelRecoveryScope,
      organizationModelsEmpty,
      onRefreshOrganizationModels: refreshOrganizationModelAccess,
      modelPickerOpen: modelPicker.compactOpen,
      onModelPickerOpenChange: (open: boolean) => {
        modelPicker.setCompactOpen(open);
        if (open && !cloudEngine) {
          void sessionProviderAuthStore.refreshCloudOrgProviders({ force: true }).catch(() => undefined);
          void preWorkspaceGatewayModels.refresh().catch(() => undefined);
          void refreshCloudProviderSync("model_picker_open");
        }
      },
      onModelChange: (model: ModelRef, variant?: string | null) => {
        changeNewTaskModel(model, variant !== undefined ? variant
          : newTaskModel?.providerID === model.providerID && newTaskModel.modelID === model.modelID ? newTaskVariant : null);
        featureAnalytics.modelChanged(newTaskModel, model, false);
        modelPicker.setCompactOpen(false);
      },
      openWorkModelsEntitled,
      openWorkModelsSyncing,
      modelVariantLabel: newTaskBehavior.label,
      modelVariant: newTaskBehavior.value,
      modelBehaviorOptions: newTaskBehavior.options,
      onModelVariantChange: (value: string | null) => {
        if (newTaskModel) changeNewTaskModel(newTaskModel, value);
      },
      agentLabel: newTaskAgent ? newTaskAgent.charAt(0).toUpperCase() + newTaskAgent.slice(1) : t("session.default_agent"),
      selectedAgent: newTaskAgent,
      listAgents,
      onSelectAgent: setNewTaskAgent,
      listCommands: listSlashCommands,
      inlineSuggestions: true,
      searchFiles: async (query: string) => {
        const trimmed = query.trim();
        if (!trimmed || !opencodeClient) return [];
        const result = unwrap(
          await opencodeClient.find.files({
            query: trimmed,
            dirs: "true",
            limit: 50,
            directory: selectedWorkspaceRoot || undefined,
          }),
        );
        return result;
      },
      onOpenSettingsSection: (section: ComposerSettingsSection) => {
        openComposerConfigure(section, {
          openLibrary: handleOpenExtensions,
          openSettings: handleOpenSettings,
        });
      },
      onOpenLibraryDetail: (detailId: string) => handleOpenExtensions(encodeURIComponent(detailId)),
      skillSharingProvider: CreatedSkillSharingProvider,
    };
  }, [
    projects.active,
    projects.homeId,
    client,
    cloudEngine,
    handleOpenExtensions,
    handleOpenSettings,
    listAgents,
    listSlashCommands,
    local,
    modelUnavailableMessage,
    modelRecoveryScope,
    noConnectedModel,
    newTaskModel,
    newTaskVariant,
    newTaskBehavior.label,
    newTaskBehavior.value,
    newTaskBehavior.options,
    changeNewTaskModel,
    resolveModelAvailability,
    modelPicker,
    opencodeClient,
    openWorkModelsEntitled,
    openWorkModelsSyncing,
    pickerFallbackOptions,
    organizationModelsEmpty,
    refreshCloudProviderSync,
    refreshOrganizationModelAccess,
    newTaskAgent,
    selectedModelUnavailable,
    selectedWorkspace,
    selectedWorkspaceEndpoint,
    selectedWorkspaceId,
    selectedWorkspaceRoot,
    pendingDraftKey,
    sessionDraftScope,
    sessionProviderAuthStore,
    setNewTaskAgent,
    location.search,
    navigate,
    workspaces,
  ]);

  const handleOpenCreateWorkspace = useCallback(() => {
    if (projects.active) {
      if (projects.homeId) setProjectDialogOpen(true);
      else toast.error("Reconnect chat storage before creating a project.");
      return;
    }
    if (!canCreateWorkspaces()) return;
    if (
      workspaces.length > 0 &&
      checkDesktopRestriction({ restriction: "allowMultipleWorkspaces" })
    ) {
      restrictionNotice.show({
        title: "Additional workspaces are restricted",
        message:
          "Your organization administrator has restricted access to adding additional workspaces.",
      });
      return;
    }
    setCreateWorkspaceOpen(true);
  }, [checkDesktopRestriction, restrictionNotice, workspaces.length, projects.active, projects.homeId]);

  const handleOpenRenameWorkspace = useCallback((workspaceId: string) => {
    const workspace = workspaces.find((item) => item.id === workspaceId);
    if (!workspace) return;
    setRenameWorkspaceId(workspaceId);
    setRenameWorkspaceTitle(
      workspace.displayName?.trim() ||
        workspace.name?.trim() ||
        workspace.path?.trim() ||
        "",
    );
  }, [workspaces]);

  const handleSaveRenameWorkspace = useCallback(async () => {
    if (!renameWorkspaceId) return;
    const trimmed = renameWorkspaceTitle.trim();
    if (!trimmed) return;
    setRenameWorkspaceBusy(true);
    try {
      if (!client) {
        toast.error("OpenWork server is unavailable. Reconnect the server before renaming workspaces.");
        return;
      }
      await client.updateWorkspaceDisplayName(renameWorkspaceId, trimmed);
      setRenameWorkspaceId(null);
      setRenameWorkspaceTitle("");
      await refreshRouteState();
    } catch (error) {
      toast.error("Workspace rename failed", {
        description: describeRouteError(error),
      });
    } finally {
      setRenameWorkspaceBusy(false);
    }
  }, [client, refreshRouteState, renameWorkspaceId, renameWorkspaceTitle]);

  const handleRevealWorkspace = useCallback(async (workspaceId: string) => {
    const workspace = workspaces.find((item) => item.id === workspaceId);
    const path = workspace?.path?.trim();
    if (!path || !isDesktopRuntime()) return;
    try {
      await revealDesktopItemInDir(path);
    } catch {
    }
  }, [workspaces]);

  const handleForgetWorkspace = useCallback(
    async (workspaceId: string) => {
      if (typeof window !== "undefined") {
        const message =
          t("workspace_list.remove_confirm") ||
          "Remove this workspace from the sidebar?";
        if (!window.confirm(message)) return;
      }
      if (client) {
        await client.deleteWorkspace(workspaceId).catch(() => undefined);
      }
      if (isDesktopRuntime()) {
        await workspaceForget(workspaceId).catch(() => undefined);
      }
      if (selectedWorkspaceId === workspaceId) {
        setLegacySelectedWorkspaceId("");
        writeActiveWorkspaceId(null);
        navigate(legacySessionRoute());
      }
      forgetWorkspaceMemory(workspaceId);
      sessionManagementStore.getState().forgetWorkspace(workspaceId);
      await refreshRouteState();
    },
    [client, navigate, refreshRouteState, selectedWorkspaceId],
  );


  const applyWorkspaceDefaultToSession = useCallback((sessionId: string, endpoint: ResolvedWorkspaceEndpoint, projectId?: string) => {
    if (getSessionModelSelection(sessionId)) return;
    if (newTaskModel && projectId === newChatProjectId && (endpoint.workspaceId === selectedWorkspaceEndpoint?.workspaceId || engineRootEndpoint)) {
      useSessionModelStore.getState().setModel(sessionId, newTaskModel, newTaskVariant);
      return;
    }
    const scope = workspaceModelScope({ profileId: modelProfileId, workspaceId: endpoint.workspaceId,
      opencodeBaseUrl: endpoint.opencodeBaseUrl, localRuntime: isDesktopRuntime() });
    const { model, variant } = newChatDefaultModel({ workspaceDefault: readWorkspaceDefaultModel(projectModelScope(scope, projectId)) ?? readWorkspaceDefaultModel(scope),
      orgDefault: orgDefaultModelForEngine(orgConfiguredDefaultModel, endpoint.opencodeBaseUrl),
      appDefault: { model: local.prefs.defaultModel, variant: local.prefs.modelVariant ?? null } });
    const availableModel = modelForNewTask(model, observedAutoStatus, autoChecking);
    if (availableModel?.providerID && availableModel.modelID && !isRetiredStarterModel(availableModel)) useSessionModelStore.getState().setModel(sessionId, availableModel, variant);
  }, [newTaskModel, newTaskVariant, newChatProjectId, selectedWorkspaceEndpoint?.workspaceId, engineRootEndpoint, local.prefs.defaultModel, local.prefs.modelVariant, modelProfileId, observedAutoStatus, autoChecking, orgConfiguredDefaultModel]);

  const handleCreateTaskInWorkspaceWithOpenMode = useCallback(async (
    workspaceId: string,
    openAs: "primary" | "split",
    source: "new_task" | "new_split" | "agent_chat" = openAs === "split" ? "new_split" : "new_task",
  ): Promise<string | null> => {
    const agent = newTaskAgent;
    const sideChatOwner = openAs === "split" ? useWorkbenchStore.getState().primary : null;
    if (openAs === "split" && !sideChatOwner) return null;
    const workspace = workspaces.find((item) => item.id === workspaceId);
    const endpoint = workspace ? endpointForWorkspace(workspace) : null;
    const toastId = taskCreateUnavailableToastId(workspaceId);
    const blocker = taskCreateBlocker({
      agentChat: source === "agent_chat",
      hasWorkspace: Boolean(workspace),
      hasEndpointToken: Boolean(endpoint?.token),
      refreshingWorkspaces: loading,
      loadingSessionList: retryingWorkspaceIds.includes(workspaceId),
    });
    if (blocker || !workspace || !endpoint) {
      if (source === "agent_chat" && blocker) {
        const message = blocker === "loading" ? t("agents.workspace_loading")
          : blocker === "missing_workspace" ? t("agents.workspace_missing") : t("agents.workspace_disconnected");
        toast.error(message, { id: toastId });
      }
      return null;
    }
    const attempts = TASK_CREATE_RETRY_DELAYS_MS.length + 1;
    try {
      setErrorsByWorkspaceId((current) => ({ ...current, [workspaceId]: null }));
      setRouteError(null);
      const created = await withTransientEngineRetry({
        load: () => createRouteSessionOnEngine(endpoint, workspace.path?.trim() || undefined, sideChatLinkFor(sideChatOwner, workspaceId, parentSideChatsEnabled), {
          requireSideChatLink: parentSideChatsEnabled && Boolean(sideChatOwner),
        }),
        retryDelaysMs: TASK_CREATE_RETRY_DELAYS_MS,
        onRetry: (attempt) => {
          const notice = describeTaskCreateRetry({ developerMode, attempt, attempts });
          toast.info(notice.title, {
            id: toastId,
            description: notice.description,
            duration: Infinity,
          });
        },
      });
      const { session, endpoint: sessionEndpoint } = created;
      if (workspaceId === selectedWorkspaceId) {
        void refreshCloudProviderSync("new_chat");
      }
      captureAnalyticsEvent("task_created", {
        source,
        workspace_type: workspace.workspaceType ?? "unknown",
      });
      toast.dismiss(taskCreateUnavailableToastId(workspaceId));
      toast.dismiss();
      if (openAs === "primary") {
        setLegacySelectedWorkspaceId(workspaceId);
        writeActiveWorkspaceId(workspaceId || null);
        writeLastSessionFor(workspaceId, session.id);
      }
      useComposerStateStore.setState({ pendingFocusSessionId: session.id });
      rememberPendingCreatedSession(workspaceId, session.id);
      seedCreatedSessionSnapshot(workspaceId, session);
      applyWorkspaceDefaultToSession(session.id, sessionEndpoint, chatProjectId(workspaceId, sideChatOwner?.sessionId));
      useSessionAgentStore.getState().setAgent(session.id, agent);
      setSessionsByWorkspaceId((current) => {
        const next = {
          ...current,
          [workspaceId]: mergeWorkspaceRouteSession(current[workspaceId] ?? [], session),
        };
        sessionsByWorkspaceIdRef.current = next;
        return next;
      });
      void reloadWorkspaceSessions(workspaceId);
      if (openAs === "primary") {
        navigateToWorkspaceSession(workspaceId, session.id);
      } else {
        const tab = {
          workspaceId,
          workspaceTitle: workspace.displayNameResolved.trim() || workspaceId,
          sessionId: session.id,
          title: session.title,
        };
        const workbench = useWorkbenchStore.getState();
        if (sideChatOwner) workbench.openSideChatForOwner(sideChatOwner, tab);
        else workbench.openTab(tab);
      }
      return session.id;
    } catch (error) {
      let transition = sandboxTransitionNote(error);
      if (!transition && proxyFailure(error).code === "engine_v2_preview_not_running") {
        const settings = endpoint.client ? await endpoint.client.getSandboxSettings(endpoint.workspaceId).catch(() => null) : null;
        transition = sandboxTransitionNote(error, Boolean(settings?.pending || settings?.forceSandbox || settings?.effectiveForceSandbox));
      }
      if (transition) {
        toast.info(transition, { id: toastId });
        return null;
      }
      const message = describeTaskCreateError(error);
      setRouteError(message);
      setErrorsByWorkspaceId((current) => ({ ...current, [workspaceId]: message }));
      const failure = describeTaskCreateFailure(error, attempts);
      toast.error(failure.title, {
        id: toastId,
        description: failure.description,
        action: {
          label: "Retry",
          onClick: () => void handleCreateTaskInWorkspaceWithOpenMode(workspaceId, openAs, source),
        },
        ...(failure.kind === "not_responding" && hasServerClient(endpoint)
          ? {
              cancel: {
                label: t("session.engine_reload_action"),
                onClick: () => {
                  void reloadEngineWithDesktopFallback(endpoint.client, endpoint.workspaceId)
                    .then(() => handleCreateTaskInWorkspaceWithOpenMode(workspaceId, openAs, source))
                    .catch(() => undefined);
                },
              },
            }
          : {}),
        duration: Infinity,
      });
      if (isTransientStartupError(message)) {
        setRetryingWorkspaceIds((current) => Array.from(new Set([...current, workspaceId])));
        if (startupRetryTimerRef.current === null) {
          startupRetryTimerRef.current = window.setTimeout(() => {
            startupRetryTimerRef.current = null;
            void refreshRouteState({ supersede: true });
          }, 1_000);
        }
      }
      return null;
    }
  }, [applyWorkspaceDefaultToSession, chatProjectId, developerMode, endpointForWorkspace, loading, navigateToWorkspaceSession, newTaskAgent, parentSideChatsEnabled, refreshCloudProviderSync, refreshRouteState, reloadWorkspaceSessions, rememberPendingCreatedSession, retryingWorkspaceIds, selectedWorkspaceId, sideChatLinkFor, workspaces]);

  const handleCreateTaskInWorkspace = useCallback((workspaceId: string) => {
    openNewSessionDraft({ workspaceId }, navigate);
    focusPromptSoon();
  }, [navigate]);

  const renameSessionTitle = useCallback(async (sessionId: string, nextTitle: string, workspaceId: string) => {
    const trimmed = nextTitle.trim();
    if (!trimmed) return;
    const owner = workspaces.find((workspace) => workspace.id === workspaceId
      && sessionsByWorkspaceIdRef.current[workspace.id]?.some((session) => session.id === sessionId));
    const endpoint = owner ? endpointForSessionWorkspace(owner) : null;
    if (!owner || !endpoint) throw new Error("The session's workspace is no longer connected.");
    const createEngineClient = isOpencodeV2BaseUrl(endpoint.opencodeBaseUrl) ? createClientV2 : createClient;
    const ownerClient = createEngineClient(endpoint.opencodeBaseUrl, owner.path, { token: endpoint.token, mode: "openwork" });
    unwrap(await ownerClient.session.update({ sessionID: sessionId, title: trimmed, directory: owner.path }));
    await reloadWorkspaceSessions(owner.id);
  }, [endpointForSessionWorkspace, reloadWorkspaceSessions, workspaces]);

  const agentsRuntime = useMemo<AgentsRuntime | null>(() => {
    const restoring = denAuth.status === "checking" && Boolean(agentsDen.organizationId);
    if (!personalAgentsEnabled || !(agentsDen.ready || restoring) || !agentsDen.client || !personalAgentsScope) return null;
    return {
      ...personalAgentsScope,
      client: agentsDen.client,
      workspaceId: selectedWorkspaceId,
      selectedSessionId: selectedSessionId ?? null,
      createSession: (workspaceId) => handleCreateTaskInWorkspaceWithOpenMode(workspaceId, "primary", "agent_chat"),
      openSession: (workspaceId, sessionId) => navigateToWorkspaceSession(workspaceId, sessionId),
      renameSession: (workspaceId, sessionId, title) => void renameSessionTitle(sessionId, title, workspaceId).catch(() => undefined),
      sessionState: async (workspaceId, sessionId) => {
        if (workspaceId !== selectedWorkspaceId || !opencodeClient) return "unknown";
        try {
          const found = await opencodeClient.session.get({ sessionID: sessionId });
          if (found.data) return found.data.time.archived ? "gone" : "open";
          return found.response?.status === 404 ? "gone" : "unknown";
        } catch {
          return "unknown";
        }
      },
    };
  }, [agentsDen.client, agentsDen.organizationId, agentsDen.ready, denAuth.status, handleCreateTaskInWorkspaceWithOpenMode, navigateToWorkspaceSession, opencodeClient, personalAgentsEnabled, personalAgentsScope, renameSessionTitle, selectedSessionId, selectedWorkspaceId]);
  const agentExtensions = usePersonalAgentSessionExtensions(agentsRuntime, standingChatFeature, TextComposer);
  const standingChatSlot = selectedSessionId ? agentExtensions.renderStandingChat?.(selectedSessionId) : null;
  const approvalsCandidate = useMemo(() => agentsDen.ready && agentsDen.client && personalAgentsScope
    ? { ...personalAgentsScope, client: agentsDen.client } : null, [agentsDen.client, agentsDen.ready, personalAgentsScope]);
  const approvalsScope = useCloudToolApprovalsScope(approvalsCandidate);
  const automationApprovals = useAutomationApprovals(automationsRouteActive ? approvalsScope : null);
  const cloudCodingWeb = isCloudCodingWebRuntime();
  const cloudCodingEnabled = useOrgFeature("cloudCoding", { active: cloudCodingWeb && !automationsRouteRequested && !dashboardRouteRequested && !appsRouteActive && !activityRouteRequested });
  const cloudCodingSlots = useMemo(() => cloudCodingSessionSlots(
    cloudCodingWeb && cloudCodingEnabled && agentsDen.ready && agentsDen.client && personalAgentsScope
      ? { ...personalAgentsScope, client: agentsDen.client } : null,
    personalAgentsScope ? cloudCodingEnabled : undefined,
  ), [agentsDen.client, agentsDen.ready, cloudCodingEnabled, cloudCodingWeb, personalAgentsScope]);
  const sessionExtensions = useMemo(() => ({
    ...agentExtensions,
    automationCards: AUTOMATION_CHAT_CARDS,
    connectionAuthentication: cloudCodingSlots.authentication,
    renderChatApprovalDock: approvalsScope ? (completedAt: number, active: boolean, onContinue?: () => void | Promise<void>) => <>
      <ChatApprovalDock scope={approvalsScope} completedAt={completedAt} onAllowed={active ? onContinue : undefined} />
      {cloudCodingSlots.renderChatApprovalDock?.(completedAt, active)}
    </> : cloudCodingSlots.renderChatApprovalDock,
  }), [agentExtensions, approvalsScope, cloudCodingSlots]);
  const agentNames = useAgentNames(agentsRuntime);

  const createNewChat = useCallback(() => {
    const target = newChatWorkspace({ active: projects.active, homeId: projects.homeId }, selectedWorkspaceId);
    if (!target) {
      if (projects.active) toast.error("Chat storage is unavailable. Reconnect and try again.");
      return;
    }
    if (projects.active) markFeatureUsed("chatAndProjects");
    handleCreateTaskInWorkspace(target);
  }, [handleCreateTaskInWorkspace, selectedWorkspaceId, projects.active, projects.homeId]);

  const sideChatCreateDisabledReason = sideChatCreationDisabledReason({
    parentSideChatsEnabled, engineRoutingReady, supportsOwnedSideChats: isOpencodeV2BaseUrl(opencodeBaseUrl),
  });

  const handleCreateSplitTaskInWorkspace = useCallback(
    (workspaceId: string, quote?: string) => {
      const primary = useWorkbenchStore.getState().primary;
      if (!primary || primary.workspaceId !== workspaceId) return;
      const parent = sideChatOwner(primary, parentSideChatsEnabled ? ownedSideChatsFor(workspaceId).parentById : undefined);
      if (parentSideChatsEnabled) {
        if (sideChatCreateDisabledReason) {
          toast.error(sideChatCreateDisabledReason);
          return;
        }
        if (!sideChatLinkFor(parent, workspaceId, true) || !opencodeBaseUrl || sessionWorkHeld(opencodeBaseUrl, parent.sessionId)) {
          toast.error(t("session_management.side_chat_parent_unavailable"));
          return;
        }
        markFeatureUsed("parentSideChats");
      }
      const groupId = parentSideChatsEnabled ? undefined : sessionManagementStore.getState().groupsByWorkspace[workspaceId]?.assignments[parent.sessionId];
      const activateOwner = parent.sessionId !== primary.sessionId;
      const tab = openSideChatDraft({ workspaceId, groupId, parent }, {
        activateOwner,
        reuseDraft: pane => !parentSideChatsEnabled && !hasSideChatDraftContent(pane, sessionDraftScope),
      });
      if (activateOwner) navigateToWorkspaceSession(workspaceId, parent.sessionId);
      if (quote && tab.draftDestination) {
        const key = newSessionDraftOwnerKey(sessionDraftScope, tab.draftDestination);
        if (key) setPendingChatSeed(appendQuoteToDraft("", quote), undefined, key);
      }
      focusPaneComposerSoon("secondary");
    },
    [navigateToWorkspaceSession, opencodeBaseUrl, ownedSideChatsFor, parentSideChatsEnabled, sessionDraftScope, sideChatCreateDisabledReason, sideChatLinkFor],
  );

  const handleStartSideChatWithQuote = useCallback((text: string) => {
    const workbench = useWorkbenchStore.getState();
    const parent = workbench.primary;
    if (!parent) return;
    handleCreateSplitTaskInWorkspace(parent.workspaceId, text);
  }, [handleCreateSplitTaskInWorkspace]);

  const sessionTabNavRef = useRef<{
    options: OpenSessionTab[];
    workspaceId: string;
    sessionId: string | null;
    navigate: (workspaceId: string, sessionId?: string | null) => void;
  }>({ options: [], workspaceId: "", sessionId: null, navigate: () => {} });

  const goToSessionTabByOffset = useCallback((offset: number) => {
    const { options, workspaceId, sessionId, navigate } = sessionTabNavRef.current;
    const scoped = options.filter((option) => option.workspaceId === workspaceId);
    if (scoped.length === 0) return;
    const currentIndex = sessionId
      ? scoped.findIndex((option) => option.sessionId === sessionId)
      : -1;
    const nextIndex = currentIndex === -1
      ? offset > 0 ? 0 : scoped.length - 1
      : (currentIndex + offset + scoped.length) % scoped.length;
    const target = scoped[nextIndex];
    if (!target || target.sessionId === sessionId) return;
    navigate(target.workspaceId, target.sessionId);
  }, []);

  const goToNextSessionTab = useCallback(() => goToSessionTabByOffset(1), [goToSessionTabByOffset]);
  const goToPrevSessionTab = useCallback(() => goToSessionTabByOffset(-1), [goToSessionTabByOffset]);

  const cycleThinkingMode = useCallback((direction: ThinkingModeShortcutDirection = "forward") => {
    const workbench = useWorkbenchStore.getState();
    const activeSessionId = workbench.focusedPane === "secondary" && workbench.secondary
      ? workbench.secondary.sessionId
      : selectedSessionId;
    const selection = activeSessionId ? getSessionModelSelection(activeSessionId) : null;
    const summary = selection
      ? (() => {
          const model = providerCatalog?.[selection.model.providerID]?.[selection.model.modelID];
          return model
            ? getModelBehaviorSummary(selection.model.providerID, model, selection.variant)
            : null;
        })()
      : null;
    const options = selection ? (summary?.options ?? []) : newTaskBehavior.options;
    const current = selection ? (summary?.value ?? selection.variant) : newTaskVariant;
    if (options.length < 2) return null;
    const next = direction === "reverse"
      ? previousModelBehaviorValue(options, current)
      : nextModelBehaviorValue(options, current);

    if (activeSessionId && selection) {
      useSessionModelStore.getState().setVariant(activeSessionId, next);
    } else if (newTaskModel) changeNewTaskModel(newTaskModel, next);
    return options.find((option) => option.value === next)?.label ?? next;
  }, [changeNewTaskModel, newTaskModel, newTaskBehavior.options, newTaskVariant, providerCatalog, selectedSessionId]);

  const cycleThinkingModeControlAction = useMemo<OpenworkControlAction>(() => ({
    id: "session.model_variant.cycle",
    label: "Cycle thinking mode",
    description: "Advance the focused conversation to its next available thinking or reasoning effort.",
    sideEffect: "mutation",
    execute: () => {
      const label = cycleThinkingMode();
      return label ? { ok: true, label } : { ok: false, error: "The focused model has fewer than two thinking modes." };
    },
  }), [cycleThinkingMode]);
  useControlAction(cycleThinkingModeControlAction);

  const gatewayWorkbenchScope = useWorkbenchStore((state) => JSON.stringify([state.focusedPane, state.secondary?.workspaceId, state.secondary?.sessionId]));
  const gatewayProviderScopeKey = JSON.stringify([selectedWorkspaceId, selectedWorkspaceRoot, opencodeBaseUrl, selectedWorkspaceEndpoint?.baseUrl, selectedWorkspaceEndpoint?.workspaceId, openworkServerHostInfoState?.generation, denSessionVersion]);
  const favoriteModelScope = useRef({ workspaceId: selectedWorkspaceId, sessionId: selectedSessionId, providerScopeKey: gatewayProviderScopeKey });
  favoriteModelScope.current = { workspaceId: selectedWorkspaceId, sessionId: selectedSessionId, providerScopeKey: gatewayProviderScopeKey };
  const cycleFavoriteModel = useCallback((source = false) => {
    const workbench = useWorkbenchStore.getState();
    const target = captureFavoriteModelTarget(workbench, favoriteModelScope.current);
    if (!target) return null;
    const activeSessionId = target.sessionId;
    const selection = activeSessionId ? getSessionModelSelection(activeSessionId) : null;
    const catalog = activeSessionId ? useModelPickerCatalogStore.getState().bySession[activeSessionId]?.options : null;
    const available = catalog ?? (workbench.focusedPane === "secondary" ? [] : modelPicker.actionOptions);
    let needsSignIn = false;
    const controls = createCommandPaletteModelControls({ options: available,
      current: selection?.model ?? (activeSessionId ? local.prefs.defaultModel : newTaskModel) ?? undefined,
      behavior: selection ? selection.variant : activeSessionId ? modelVariantValue : newTaskVariant,
      favorites: useModelCollectionsStore.getState().favorites,
      onSelect: (next, variant, option) => {
        needsSignIn = Boolean(option.gatewayAuthorization);
        gatewayModelSelectionRef.current?.select(option, () => {
          if (activeSessionId) useSessionModelStore.getState().setModel(activeSessionId, next, variant);
          else changeNewTaskModel(next, variant);
          featureAnalytics.modelChanged(selection?.model ?? (activeSessionId ? local.prefs.defaultModel : newTaskModel), next, Boolean(activeSessionId));
          useModelCollectionsStore.getState().recordRecent(next);
        }, () => isFavoriteModelTargetCurrent(target, useWorkbenchStore.getState(), favoriteModelScope.current)
          && (!activeSessionId || getSessionModelSelection(activeSessionId) === selection));
      },
    });
    const label = source ? controls.onCycleModelSource() : controls.onNextPinnedModel();
    return needsSignIn ? null : label;
  }, [local.prefs.defaultModel, newTaskModel, newTaskVariant, changeNewTaskModel, modelVariantValue, modelPicker.actionOptions]);

  const cycleFavoriteModelControlAction = useMemo<OpenworkControlAction>(() => ({
    id: "session.favorite_model.cycle",
    label: "Next pinned model",
    description: "Switch the focused conversation to its next accessible pinned model.",
    sideEffect: "mutation",
    execute: () => {
      const label = cycleFavoriteModel();
      return label ? { ok: true, label } : { ok: false, error: "No alternative pinned model is ready. If a sign-in dialog is open, choose Login or Cancel." };
    },
  }), [cycleFavoriteModel]);
  useControlAction(cycleFavoriteModelControlAction);

  const applyModelShortcutRef = useRef<(shortcut: Shortcut, chordLabel: string, attempt?: number) => void>(() => {});
  const applyModelShortcut = useCallback((shortcut: Shortcut, _chordLabel: string, attempt = 0) => {
    const target = captureFavoriteModelTarget(useWorkbenchStore.getState(), favoriteModelScope.current);
    if (!target) return;
    const activeSessionId = target.sessionId;
    const modelRef = shortcutModelRef(shortcut);
    const selection = activeSessionId ? getSessionModelSelection(activeSessionId) : null;
    const option = modelPicker.actionOptions.find((entry) => entry.providerID === modelRef.providerID && entry.modelID === modelRef.modelID) ?? null;
    const decision = decideModelShortcut({
      action: shortcut.action,
      option,
      availability: resolveModelAvailability(modelRef),
      current: {
        model: selection?.model ?? (activeSessionId ? local.prefs.defaultModel : newTaskModel) ?? null,
        variant: selection ? selection.variant : activeSessionId ? modelVariantValue : newTaskVariant,
      },
    });

    if (decision.kind === "pending") {
      if (attempt < 10) {
        window.setTimeout(() => applyModelShortcutRef.current(shortcut, _chordLabel, attempt + 1), 500);
      }
      return;
    }
    if (decision.kind !== "switch" || !option) return;

    const apply = () => {
      if (activeSessionId) {
        const sessionModels = useSessionModelStore.getState();
        sessionModels.setModel(activeSessionId, modelRef, decision.variant);
        sessionModels.setVariant(activeSessionId, decision.variant);
      }
      else changeNewTaskModel(modelRef, decision.variant);
      featureAnalytics.modelChanged(selection?.model ?? (activeSessionId ? local.prefs.defaultModel : newTaskModel), modelRef, Boolean(activeSessionId));
      useModelCollectionsStore.getState().recordRecent(modelRef);
    };
    const isCurrent = () => isFavoriteModelTargetCurrent(target, useWorkbenchStore.getState(), favoriteModelScope.current)
      && (!activeSessionId || getSessionModelSelection(activeSessionId) === selection);
    const gateway = gatewayModelSelectionRef.current;
    if (gateway) gateway.select(option, apply, isCurrent);
    else apply();
  }, [local.prefs.defaultModel, modelPicker.actionOptions, modelVariantValue, newTaskModel, newTaskVariant, changeNewTaskModel, resolveModelAvailability]);
  applyModelShortcutRef.current = applyModelShortcut;
  const pushToTalkEnabled = useDesktopFeature("dictationPushToTalk");
  const runShortcutTargetRef = useRef<(target: ShortcutTarget) => void>(() => {});
  const runShortcutTarget = useCallback((target: ShortcutTarget) => runShortcutTargetRef.current(target), []);
  useModelShortcutKeys(applyModelShortcut, runShortcutTarget, { pushToTalkEnabled });

  const toggleFastMode = useCallback(() => {
    const target = captureFavoriteModelTarget(useWorkbenchStore.getState(), favoriteModelScope.current);
    if (!target) return null;
    const activeSessionId = target.sessionId;
    const selection = activeSessionId ? getSessionModelSelection(activeSessionId) : null;
    const model = selection?.model ?? (activeSessionId ? local.prefs.defaultModel : newTaskModel) ?? null;
    if (!model?.providerID || !model.modelID) return null;
    const providerModel = providerCatalog?.[model.providerID]?.[model.modelID];
    const options = selection
      ? (providerModel ? getModelBehaviorSummary(model.providerID, providerModel, selection.variant).options : [])
      : activeSessionId ? modelBehaviorOptions : newTaskBehavior.options;
    const current = selection ? selection.variant : activeSessionId ? modelVariantValue : newTaskVariant;
    const decision = decideFastToggle(options, current);
    if (decision.kind === "not_offered") return null;
    if (activeSessionId && selection) useSessionModelStore.getState().setVariant(activeSessionId, decision.next);
    else if (!activeSessionId) changeNewTaskModel(model, decision.next);
    else local.setPrefs((previous) => ({ ...previous, modelVariant: decision.next }));
    return decision.fastOn ? "Fast on" : "Fast off";
  }, [local, modelBehaviorOptions, modelVariantValue, providerCatalog, newTaskModel, newTaskVariant, newTaskBehavior.options, changeNewTaskModel]);

  const toggleFastModeControlAction = useMemo<OpenworkControlAction>(() => ({
    id: "session.fast_mode.toggle",
    label: "Toggle Fast",
    description: "Turn Fast on or off for the focused conversation's model, keeping its reasoning level.",
    sideEffect: "mutation",
    execute: () => {
      const label = toggleFastMode();
      return label ? { ok: true, label } : { ok: false, error: "The focused model does not offer Fast." };
    },
  }), [toggleFastMode]);
  useControlAction(toggleFastModeControlAction);

  const toggleFocusedSessionArchive = () => toggleWorkbenchArchive({
    parentSideChats: parentSideChatsEnabled,
    main: selectedSessionId ? { workspaceId: selectedWorkspaceId, sessionId: selectedSessionId } : null,
    toggleMain: currentSessionArchive?.toggle,
    archivedInWorkspace: (workspaceId, sessionId) => {
      const session = sessionsByWorkspaceIdRef.current[workspaceId]?.find(item => item.id === sessionId);
      return session ? (session.time.archived ?? 0) > 0 : undefined;
    },
    archiveSide: (sessionId, archived, workspaceId) => {
      markFeatureUsed("parentSideChats");
      return archiveSessionRef.current?.(sessionId, archived, workspaceId);
    },
  });
  const {
    commandPaletteOpen,
    setCommandPaletteOpen,
    sessionSearchOpen,
    setSessionSearchOpen,
    terminalOpen,
    setTerminalOpen,
    sessionNumberShortcuts,
  } = useShellShortcuts({
    onCreateNewSession: createNewChat,
    onNextSessionTab: goToNextSessionTab,
    onPrevSessionTab: goToPrevSessionTab,
    onCycleThinkingMode: cycleThinkingMode,
    onCycleFavoriteModel: cycleFavoriteModel,
    onCycleModelSource: () => { cycleFavoriteModel(true); },
    onToggleFastMode: toggleFastMode,
    onToggleArchiveSession: toggleFocusedSessionArchive,
  });
  runShortcutTargetRef.current = (target) => {
    if (target.type === "skill") { dispatchAppAction(target); return; }
    switch (target.actionId) {
      case "command-palette.toggle": setCommandPaletteOpen((value) => !value); return;
      case "session.new": createNewChat(); return;
      case "session-search.open": setSessionSearchOpen((value) => !value); return;
      case "session.archive.toggle": toggleFocusedSessionArchive(); return;
      case "terminal.toggle": if (platform.capabilities.terminal) setTerminalOpen((value) => !value); return;
      case "sidebar.toggle": toggleSidebar(); return;
      case "settings.computer": handleOpenSettings("/settings/computer"); return;
      case "app.refresh":
        refreshOpenwork({ queryClient: getReactQueryClient(), workspaceIds: workspaces.map((workspace) => workspace.id), reloadWorkspaceSessions });
        return;
      default: dispatchAppAction(target);
    }
  };
  const closeCommandPalette = useCallback(() => setCommandPaletteOpen(false), [setCommandPaletteOpen]);
  const appActionPaletteItems = useAppActionPaletteItems({
    run: runShortcutTarget,
    close: closeCommandPalette,
  });
  useReactRenderWatchdog("SessionRoute", {
    selectedSessionId,
    selectedWorkspaceId,
    loading,
    workspaceCount: workspaces.length,
    sessionGroupCount: Object.keys(sessionsByWorkspaceId).length,
    commandPaletteOpen,
    modelPickerOpen: modelPicker.open,
  });

  const navigateToSessionForControl = useCallback((sessionId: string) => {
    const owner = Object.entries(sessionsByWorkspaceId).find(([, sessions]) =>
      (sessions ?? []).some((session) => session?.id === sessionId),
    )?.[0];
    navigateToWorkspaceSession(owner || selectedWorkspaceId, sessionId);
  }, [navigateToWorkspaceSession, selectedWorkspaceId, sessionsByWorkspaceId]);

  const navigateToSessionRootForControl = useCallback(() => {
    navigateToWorkspaceSession(selectedWorkspaceId);
  }, [navigateToWorkspaceSession, selectedWorkspaceId]);

  const openModelPickerForControl = useCallback(() => {
    setModelPickerSessionId(selectedSessionId || null);
    modelPicker.setOpen(true);
  }, [selectedSessionId]);

  const { archiveSession, archiveSessionInWorkspace, archiveSessionsInWorkspaces, archiveDialog } = useSessionArchive({
    workspaces,
    sessionsByWorkspaceId,
    endpointForSessionWorkspace,
    selectedWorkspaceId,
    selectedSessionId,
    navigateToWorkspaceSession,
    reloadWorkspaceSessions,
    draftScope: sessionDraftScope,
    previewArchivedChange: previewSessionArchive,
    onArchivedChange: confirmSessionArchive,
    ownedSideChatsForArchive: parentSideChatsEnabled ? (workspaceId, sessionId) => ownedSideChatsFor(workspaceId).archiveOrder(sessionId) : undefined,
    hasPendingSideChatCreation: parentSideChatsEnabled ? hasPendingSideChatCreation : undefined,
  });
  const handleArchiveSession = async (sessionId: string, archived: boolean, workspaceId: string) => {
    await archiveSessionInWorkspace(workspaceId, sessionId, archived);
  };
  archiveSessionRef.current = handleArchiveSession;

  useSessionControlActions({
    workspaces,
    sessionsByWorkspaceId,
    selectedWorkspaceId,
    selectedWorkspaceRoot,
    selectedSessionId,
    canCreateTask,
    openworkClient: client,
    opencodeClient,
    sessionStatusById: unrolledSidebarAttention.statusById,
    endpointForWorkspace,
    navigateToSession: navigateToSessionForControl,
    navigateToSessionRoot: navigateToSessionRootForControl,
    createTaskInWorkspace: (workspaceId) => {
      const { focusedPane, secondary } = useWorkbenchStore.getState();
      return handleCreateTaskInWorkspaceWithOpenMode(workspaceId, focusedPane === "secondary" && secondary ? "split" : "primary");
    },
    openModelPicker: openModelPickerForControl,
    refreshRouteState,
    reloadWorkspaceSessions,
    archiveSession,
    onPinSession: parentSideChatsEnabled ? (workspaceId, sessionId) => promoteSideChat(workspaceId, sessionId, { showUndo: false }) : undefined,
  });

  const seedUnavailableModelControlAction = useMemo<OpenworkControlAction | null>(() => {
    if (!import.meta.env.DEV) return null;
    return {
      id: "eval.model_not_available.seed",
      label: "Seed an unavailable selected model",
      description: "Dev-only eval hook that selects a missing model and returns an available model to recover with. scope=default leaves the open conversation's remembered model untouched.",
      sideEffect: "mutation",
      disabled: !opencodeClient,
      args: [{ name: "scope", type: "string", description: "default | both (default: both)" }],
      execute: async (args) => {
        if (!opencodeClient) return { ok: false, error: "OpenCode client is not connected." };
        const scope = (args && typeof args === "object" && Reflect.get(args, "scope") === "default")
          ? "default"
          : "both";

        const providerList = await ensureProviderListQuery(getReactQueryClient(), {
          client: opencodeClient,
          baseUrl: opencodeBaseUrl,
          directory: selectedWorkspaceRoot || undefined,
          force: true,
        });
        const filteredProviderList = filterProviderList(providerList, disabledProviderIds);
        const availableProvider = getConnectedProviderItems(filteredProviderList)
          .filter((provider) => !isDesktopProviderBlocked({
            providerId: provider.id,
            checkRestriction: checkDesktopRestriction,
          }))
          .find((provider) => Object.keys(provider.models ?? {}).length > 0);
        const availableModelId = availableProvider ? Object.keys(availableProvider.models ?? {})[0] : undefined;
        const availableModel = availableProvider && availableModelId
          ? availableProvider.models[availableModelId]
          : undefined;

        if (!availableProvider || !availableModelId || !availableModel) {
          return { ok: false, error: "No available connected model found for eval recovery." };
        }

        const unavailableModel = nextEvalUnavailableModel(local.prefs.defaultModel);
        modelPicker.setQuery("");
        modelPicker.setRecentProviderIds(new Set());
        local.setPrefs((previous) => ({
          ...previous,
          defaultModel: unavailableModel,
          modelVariant: null,
        }));
        if (scope === "both" && selectedSessionId) {
          useSessionModelStore.getState().setModel(selectedSessionId, unavailableModel, null);
        }

        return {
          scope,
          unavailableModel,
          availableModel: {
            providerID: availableProvider.id,
            providerName: availableProvider.name || availableProvider.id,
            modelID: availableModelId,
            title: availableModel.name || availableModelId,
          },
          sessionId: selectedSessionId,
          workspaceId: selectedWorkspaceId,
        };
      },
    };
  }, [checkDesktopRestriction, disabledProviderIds, local, modelPicker.setQuery, modelPicker.setRecentProviderIds, opencodeBaseUrl, opencodeClient, selectedSessionId, selectedWorkspaceId, selectedWorkspaceRoot]);
  useControlAction(seedUnavailableModelControlAction);

  const seedActiveSessionSidebarControlAction = useMemo<OpenworkControlAction | null>(() => {
    if (!import.meta.env.DEV) return null;
    return {
      id: "eval.session_sidebar.seed_active",
      label: "Show the selected session as active",
      description: "Dev-only eval hook that displays the selected session activity spinner.",
      sideEffect: "mutation",
      disabled: !selectedWorkspaceId || !selectedSessionId,
      execute: () => {
        if (!selectedWorkspaceId || !selectedSessionId) {
          return { ok: false, error: "No session is selected." };
        }
        useSessionActivityStore.getState().setRunStatus(selectedWorkspaceId, selectedSessionId, "running");
        return { workspaceId: selectedWorkspaceId, sessionId: selectedSessionId };
      },
    };
  }, [selectedSessionId, selectedWorkspaceId]);
  useControlAction(seedActiveSessionSidebarControlAction);

  const seedChildPermissionControlAction = useMemo<OpenworkControlAction | null>(() => {
    if (!import.meta.env.DEV) return null;
    return {
      id: "eval.child_permission.seed",
      label: "Seed a child session permission request",
      description: "Dev-only eval hook that creates a child session blocked on a permission request.",
      sideEffect: "mutation",
      disabled: !selectedWorkspaceId || !selectedSessionId,
      execute: () => {
        if (!selectedWorkspaceId || !selectedSessionId) {
          return { ok: false, error: "No session is selected." };
        }
        const parent = (sessionsByWorkspaceId[selectedWorkspaceId] ?? []).find(
          (session) => session.id === selectedSessionId,
        );
        if (!parent) return { ok: false, error: "The selected session is unavailable." };

        const childSessionId = `${selectedSessionId}:eval-child`;
        rememberPendingCreatedSession(selectedWorkspaceId, childSessionId);
        const request: PendingPermission = {
          id: `${selectedSessionId}:eval-child-permission`,
          sessionID: childSessionId,
          permission: "bash",
          patterns: ["git status --short --branch"],
          metadata: {
            command: "git status --short --branch",
            description: "Inspect the delegated task workspace",
          },
          always: [],
          receivedAt: Number.MAX_SAFE_INTEGER,
          protocol: "legacy",
          evaluation: true,
        };
        setSessionsByWorkspaceId((current) => ({
          ...current,
          [selectedWorkspaceId]: [
            ...(current[selectedWorkspaceId] ?? []).filter((session) => session.id !== childSessionId),
            {
              ...parent,
              id: childSessionId,
              title: "Investigate the deployment failure",
              parentID: selectedSessionId,
              time: { ...parent.time, created: Date.now(), updated: Date.now() },
            },
          ],
        }));
        const runtimeWorkspaceId = selectedWorkspaceEndpoint?.workspaceId ?? selectedWorkspaceId;
        getReactQueryClient().setQueryData<PendingPermission[]>(
          permissionKey(runtimeWorkspaceId, childSessionId),
          [request],
        );
        useSessionActivityStore.getState().setWaitingRequest(
          runtimeWorkspaceId,
          childSessionId,
          "permission",
          request.id,
          true,
        );
        return { childSessionId };
      },
    };
  }, [rememberPendingCreatedSession, selectedSessionId, selectedWorkspaceEndpoint?.workspaceId, selectedWorkspaceId, sessionsByWorkspaceId, setSessionsByWorkspaceId]);
  useControlAction(seedChildPermissionControlAction);

  const commandPaletteControlAction = useMemo<OpenworkControlAction>(() => ({
    id: "command_palette.open",
    label: "Open the command palette",
    description: "Open the in-app command palette so the next choice is visible.",
    effects: { data: "none", ui: "dialog", external: false },
    sideEffect: "none",
    execute: () => setCommandPaletteOpen(true),
  }), []);
  useControlAction(commandPaletteControlAction);

  const addProviderControlAction = useMemo<OpenworkControlAction>(() => ({
    id: "settings.provider.add",
    label: "Add a model provider",
    description: "Open the provider connection modal, optionally pre-filtered to a specific provider.",
    sideEffect: "mutation",
    requiresArgs: false,
    args: [
      { name: "providerId", type: "string" as const, required: false, description: "Provider id to pre-select, e.g. 'anthropic', 'openai', 'google'." },
    ],
    execute: async (rawArgs: unknown) => {
      const providerId = typeof rawArgs === "object" && rawArgs !== null
        ? (rawArgs as Record<string, unknown>).providerId
        : undefined;
      const preferred = typeof providerId === "string" ? providerId.trim() : undefined;
      if (sessionProviderAuthStore.isProviderAddRestricted(preferred)) {
        return { ok: false, error: t("providers.custom_providers_disabled") };
      }
      await sessionProviderAuthStore.openProviderAuthModal(
        preferred ? { preferredProviderId: preferred } : undefined,
      );
      return { ok: true, opened: "provider_auth_modal", preferredProviderId: preferred ?? null };
    },
  }), [sessionProviderAuthStore]);
  useControlAction(addProviderControlAction);

  const [providerOrigin, setProviderOrigin] = useState<{ sessionId?: string; resumeTeam?: boolean } | null>(null);
  const providerReturnQuery = new URLSearchParams(location.search);
  const returningToTeam = agentsDen.ready && providerReturnQuery.get("addProvider") === "team";
  providerReturnQuery.set("addProvider", "team");
  const teamReturnPath = `${location.pathname}?${providerReturnQuery}${location.hash}`;
  const handleOpenProviderAuth = useCallback(() => {
    if (sessionProviderAuthStore.isProviderAddRestricted()) {
      restrictionNotice.show({
        title: t("restrictions.add_custom_providers_disabled_title"),
        message: t("restrictions.add_custom_providers_disabled_message"),
      });
      return;
    }

    void sessionProviderAuthStore.openProviderAuthModal({ returnFocusTarget: "composer" }).catch(() => {
      setProviderOrigin(null);
      handleOpenSettings("/settings/ai");
    });
  }, [handleOpenSettings, restrictionNotice, sessionProviderAuthStore]);

  useEffect(() => {
    if (returningToTeam && providerAuthClient) {
      const query = new URLSearchParams(location.search);
      query.delete("addProvider");
      navigate({ pathname: location.pathname, search: query.toString(), hash: location.hash }, { replace: true, state: location.state });
      setProviderOrigin({ sessionId: selectedSessionId || undefined, resumeTeam: true });
      if (!sessionProviderAuthStore.getSnapshot().providerAuthModalOpen) handleOpenProviderAuth();
    }
    const handler = (event: Event) => {
      const sessionId = event instanceof CustomEvent ? event.detail?.sessionId : null;
      setProviderOrigin(!sessionProviderAuthStore.isProviderAddRestricted()
        ? { sessionId: typeof sessionId === "string" ? sessionId : undefined } : null);
      handleOpenProviderAuth();
    };
    window.addEventListener(openProviderAuthEvent, handler);
    return () => window.removeEventListener(openProviderAuthEvent, handler);
  }, [handleOpenProviderAuth, returningToTeam, location, navigate, providerAuthClient, selectedSessionId, sessionProviderAuthStore]);

  const showProviderModels = (providerId: string) => {
    if (providerOrigin) {
      window.dispatchEvent(new CustomEvent(openComposerModelPickerEvent, {
        detail: { sessionId: providerOrigin.sessionId, focusAlternative: false },
      }));
      return;
    }
    modelPicker.setRecentProviderIds(new Set([providerId]));
    modelPicker.setQuery("");
    modelPicker.setOpen(true);
  };

  const paletteSessionOptions = useMemo(
    () => buildCommandPaletteSessions(workspaces, sessionsByWorkspaceId, selectedWorkspaceId),
    [sessionsByWorkspaceId, selectedWorkspaceId, workspaces],
  );

  const paletteTargetSessionId = useWorkbenchStore((state) => commandPaletteModelTarget(state, selectedSessionId));
  const paletteSessionModelSelection = useSessionModelStore((state) => paletteTargetSessionId ? state.bySessionId[paletteTargetSessionId] ?? null : null);
  const paletteModelCatalog = useModelPickerCatalogStore((state) => paletteTargetSessionId ? state.bySession[paletteTargetSessionId]?.options : undefined);
  const paletteSelectedModel = paletteSessionModelSelection?.model
    ?? (paletteTargetSessionId ? local.prefs.defaultModel : newTaskModel)
    ?? undefined;
  const paletteSelectedModelBehavior = paletteSessionModelSelection
    ? (() => {
        const selected = paletteSessionModelSelection.model;
        const model = providerCatalog?.[selected.providerID]?.[selected.modelID];
        return model
          ? getModelBehaviorSummary(
              paletteSessionModelSelection.model.providerID,
              model,
              paletteSessionModelSelection.variant,
            ).value
          : paletteSessionModelSelection.variant;
      })()
    : paletteTargetSessionId ? modelVariantValue : newTaskVariant;

  const applySessionRouteModelSelection = useCallback((
    next: ModelRef,
    targetSessionId: string | null,
    behavior?: { value: string | null },
  ) => {
    const explicitBehavior = behavior !== undefined;
    const previous = targetSessionId ? getSessionModelSelection(targetSessionId)?.model ?? local.prefs.defaultModel : newTaskModel;
    useModelCollectionsStore.getState().recordRecent(next);
    if (targetSessionId) {
      const sessionStore = useSessionModelStore.getState();
      sessionStore.setModel(targetSessionId, next, explicitBehavior ? behavior.value : undefined);
      if (explicitBehavior) sessionStore.setVariant(targetSessionId, behavior.value);
    }
    if (!targetSessionId) changeNewTaskModel(next, explicitBehavior ? behavior.value
      : newTaskModel?.providerID === next.providerID && newTaskModel.modelID === next.modelID ? newTaskVariant : null);
    featureAnalytics.modelChanged(previous, next, Boolean(targetSessionId));
    focusPromptSoon();
  }, [changeNewTaskModel, local.prefs.defaultModel, newTaskModel, newTaskVariant]);

  sessionTabNavRef.current = {
    options: sessionTabNavRef.current.options,
    workspaceId: selectedWorkspaceId,
    sessionId: selectedSessionId,
    navigate: navigateToWorkspaceSession,
  };

  const paletteSessionGroups = useMemo<SessionGroupOption[]>(
    () => selectedWorkspaceGroupState?.groups ?? [],
    [selectedWorkspaceGroupState?.groups],
  );

  const currentSessionForGroupMove = useMemo(() => {
    if (!selectedWorkspaceId || !selectedSessionId) return null;
    return paletteSessionOptions.find(
      (session) => session.workspaceId === selectedWorkspaceId && session.sessionId === selectedSessionId,
    ) ?? null;
  }, [paletteSessionOptions, selectedSessionId, selectedWorkspaceId]);

  const paletteSideFocused = useWorkbenchStore(state => parentSideChatsEnabled && state.focusedPane === "secondary");
  const focusedPalettePane = useWorkbenchStore(state => paletteSideFocused
    && isSameWorkbenchSession(state.primary, selectedSessionId ? { workspaceId: selectedWorkspaceId, sessionId: selectedSessionId } : null)
    ? state.secondary : null);
  const paletteSessionTarget = !paletteSideFocused ? currentSessionForGroupMove
    : !focusedPalettePane || focusedPalettePane.draftDestination ? null
    : paletteSessionOptions.find(session => session.sessionId === focusedPalettePane.sessionId && session.workspaceId === focusedPalettePane.workspaceId) ?? null;
  const paletteActionWorkspaceId = focusedPalettePane?.workspaceId ?? selectedWorkspaceId;
  const paletteActionGroups = sessionManagementStore(state => state.groupsByWorkspace[paletteActionWorkspaceId]);
  const currentSessionActionPaletteItems = useMemo<PaletteItem[]>(() => {
    if (!paletteSessionTarget) return [];
    const target = paletteSessionTarget;
    const session = sessionsByWorkspaceId[target.workspaceId]?.find(item => item.id === target.sessionId);
    if (cloudEngine && session?.parentID) return [];
    const isArchived = (session?.time?.archived ?? 0) > 0;
    const actions = buildSessionMenuActions({
      ...chatGroupMenu(projects.chatGroups, [target]),
      isPinned: sessionManagementStore.getState().pinnedIds.includes(target.sessionId),
      isArchived,
      groups: [], assignedGroupId: null,
      onTogglePin: () => {
        const store = sessionManagementStore.getState();
        if (!store.pinnedIds.includes(target.sessionId)) promoteSideChat(target.workspaceId, target.sessionId, { showUndo: false });
        store.togglePin(target.sessionId);
      },
      onAssignGroup: () => {},
      onRename: opencodeClient ? () => requestSessionDialog({ action: "rename", target }) : undefined,
      onDelete: client || cloudEngine ? () => requestSessionDialog({ action: "delete", target }) : undefined,
      onArchive: opencodeClient ? async () => {
        await archiveSessionInWorkspace(target.workspaceId, target.sessionId, !isArchived);
      } : undefined,
    });
    return sessionMenuActionsToPalette(actions, target.title, () => {
      if (focusedPalettePane) markFeatureUsed("parentSideChats");
      setCommandPaletteOpen(false);
    });
  }, [archiveSessionInWorkspace, client, cloudEngine, focusedPalettePane, opencodeClient, paletteSessionTarget, projects.chatGroups, promoteSideChat, sessionsByWorkspaceId]);

  const paletteSecondarySession = useWorkbenchStore((state) => state.secondary);

  const paletteDraftDestination = useWorkbenchStore((state) => (
    state.focusedPane === "secondary" && state.secondary?.draftDestination ? state.secondary.draftDestination : null
  ));
  const paletteDraftGroupMove = useMemo(() => {
    if (!selectedWorkspaceId) return null;
    const destination = paletteDraftDestination
      ?? (selectedSessionId ? null : newTaskComposerContext?.destination);
    if (!destination || destination.workspaceId !== selectedWorkspaceId) return null;
    const draftOwnerKey = newSessionDraftOwnerKey(sessionDraftScope, destination);
    return draftOwnerKey ? { draftOwnerKey, groupId: destination.groupId ?? null } : null;
  }, [newTaskComposerContext?.destination, paletteDraftDestination, selectedSessionId, selectedWorkspaceId, sessionDraftScope]);

  const currentSessionGroupId = paletteDraftGroupMove
    ? paletteDraftGroupMove.groupId
    : paletteSessionTarget ? paletteActionGroups?.assignments[paletteSessionTarget.sessionId] ?? null : null;

  const handleMoveCurrentSessionToGroup = useCallback((groupId: string | null) => {
    if (paletteDraftGroupMove) {
      window.dispatchEvent(new CustomEvent(MOVE_NEW_TASK_DRAFT_EVENT, { detail: { draftOwnerKey: paletteDraftGroupMove.draftOwnerKey, groupId } }));
      focusPromptSoon();
      return;
    }
    if (!paletteSessionTarget) return;
    if (focusedPalettePane) markFeatureUsed("parentSideChats");
    if (groupId) promoteSideChat(paletteSessionTarget.workspaceId, paletteSessionTarget.sessionId, { showUndo: false });
    assignSessionToGroup(paletteSessionTarget.workspaceId, paletteSessionTarget.sessionId, groupId);
  }, [assignSessionToGroup, focusedPalettePane, paletteDraftGroupMove, paletteSessionTarget, promoteSideChat]);

  const currentSessionMenuActions = useMemo(() => {
    if (selectedReadOnlyChild || !selectedSessionId || !selectedWorkspaceId || !currentSessionForGroupMove) return undefined;
    const target = { workspaceId: selectedWorkspaceId, sessionId: selectedSessionId, title: currentSessionForGroupMove.title };
    const workspaceOwned = parentSideChatIndex?.byWorkspace.get(selectedWorkspaceId);
    const returnEligibility = !currentSessionArchived && workspaceOwned
      ? returnToParentEligibility(sessionsByWorkspaceId[selectedWorkspaceId] ?? [], selectedSessionId, workspaceOwned) : null;
    const assignedGroupId = selectedWorkspaceGroupState?.assignments[selectedSessionId] ?? null;
    const onAssignGroup = (groupId: string | null) => {
      if (groupId) promoteSideChat(target.workspaceId, target.sessionId, { showUndo: false });
      assignSessionToGroup(target.workspaceId, target.sessionId, groupId);
    };
    const projectMenu = createProjectMoveMenu({
      enabled: Boolean(projects.active && projects.chatGroups && projectTargets),
      allTargets: projectTargets ?? [],
      homeId: projects.homeId,
      workspaceId: selectedWorkspaceId,
      assignedGroupId,
      canMoveAcrossWorkspaces: true,
      onAssignGroup,
      onMoveSessionToProject: (destination) => handleMoveSessionToProject(target, destination),
      onCreateProject: () => requestSessionDialog({ action: "create-group", workspaceId: target.workspaceId }),
    });
    const projectMenuReplacesGroups = projectMenu?.showNone === true;
    return buildSessionMenuActions({
      ...chatGroupMenu(projects.chatGroups, [target]),
      projectMenu,
      ...(projectMenuReplacesGroups ? { groups: null } : {
        groups: paletteSessionGroups,
        assignedGroupId,
        onAssignGroup,
        onCreateGroup: () => requestSessionDialog({ action: "create-group", workspaceId: target.workspaceId }),
      }),
      isPinned: currentSessionPinned,
      isArchived: currentSessionArchived,
      onTogglePin: () => {
        const store = sessionManagementStore.getState();
        if (!store.pinnedIds.includes(target.sessionId)) promoteSideChat(target.workspaceId, target.sessionId, { showUndo: false });
        store.togglePin(target.sessionId);
      },
      onRename: opencodeClient ? () => requestSessionDialog({ action: "rename", target }) : undefined,
      onArchive: currentSessionArchive?.toggle,
      onMoveToSidebar: ownedSideChatKeys?.has(workbenchSessionKey(target)) ? () => promoteSideChat(target.workspaceId, target.sessionId) : undefined,
      ...returnToParentMenuProps(returnEligibility, () => restoreSideChatToParent(target.workspaceId, target.sessionId)),
      onDelete: client || cloudEngine ? () => requestSessionDialog({ action: "delete", target }) : undefined,
    });
  }, [assignSessionToGroup, client, cloudEngine, currentSessionArchive, currentSessionArchived, currentSessionForGroupMove, currentSessionPinned, handleMoveSessionToProject, opencodeClient, ownedSideChatKeys, paletteSessionGroups, parentSideChatIndex, projectTargets, projects.active, projects.chatGroups, projects.homeId, promoteSideChat, restoreSideChatToParent, selectedReadOnlyChild, selectedSessionId, selectedWorkspaceGroupState?.assignments, selectedWorkspaceId, sessionsByWorkspaceId]);

  const sessionSearchPaletteItem = useMemo<PaletteItem>(() => ({
    id: "session-search.open",
    title: "Search sessions",
    detail: "Find a session by title in any workspace",
    meta: "Cmd/Ctrl+Shift+F",
    searchText: "search find sessions titles history",
    action: () => {
      setCommandPaletteOpen(false);
      setSessionSearchOpen(true);
    },
  }), []);

  const paletteFindId = paletteSideFocused ? paletteSessionTarget?.sessionId : selectedSessionId;
  const sessionFindPaletteItem = useMemo<PaletteItem | null>(() => {
    if (!paletteFindId) return null;
    return {
      id: "session-find.open",
      title: t("session_management.find_in_conversation"),
      detail: "Search within the current conversation",
      meta: "Cmd/Ctrl+F",
      searchText: "find search current conversation session messages transcript",
      action: () => {
        setCommandPaletteOpen(false);
        useSessionFindStore.getState().openFind({ sessionId: paletteFindId });
      },
    };
  }, [paletteFindId]);

  const terminalPaletteItems = useMemo<PaletteItem[]>(() => platform.capabilities.terminal ? [
    {
      id: "terminal.toggle",
      title: terminalOpen ? "Hide terminal" : "Show terminal",
      detail: "Toggle the integrated terminal panel for this workspace",
      meta: "Cmd/Ctrl+J",
      searchText: "terminal shell command line console show hide toggle",
      action: () => {
        setCommandPaletteOpen(false);
        setTerminalOpen((value) => !value);
      },
    },
  ] : [], [platform.capabilities.terminal, terminalOpen]);

  const developerModePaletteItem = useMemo<PaletteItem>(() => ({
    id: "developer-mode.toggle",
    title: developerMode ? t("settings.disable_developer_mode") : t("settings.enable_developer_mode"),
    detail: t("settings.developer_mode_desc"),
    meta: developerMode ? "On" : "Off",
    searchText: "developer dev mode debug diagnostics toggle enable disable",
    action: () => {
      setCommandPaletteOpen(false);
      setDeveloperMode((current) => {
        const next = !current;
        try { window.localStorage.setItem("openwork.developerMode", next ? "1" : "0"); } catch {}
        return next;
      });
    },
  }), [developerMode]);

  const buildCommandDiagnosticsBundle = useCallback(() => buildDiagnosticsBundleJson({
    anyActiveRuns: activeReloadBlockingSessions.length > 0,
    canReloadWorkspace: reloadCoordinator.canReloadWorkspaceEngine,
    clientConnected: canCreateTask,
    developerMode,
    hostInfo: openworkServerHostInfoState,
    openworkServerStatus: client ? "connected" : "disconnected",
    openworkServerUrl: baseUrl,
    runtimeWorkspaceId: selectedWorkspaceEndpoint?.workspaceId ?? null,
  }), [
    activeReloadBlockingSessions.length,
    baseUrl,
    canCreateTask,
    client,
    developerMode,
    openworkServerHostInfoState,
    reloadCoordinator.canReloadWorkspaceEngine,
    selectedWorkspaceEndpoint?.workspaceId,
  ]);

  const diagnosticsCopyPaletteItem = useMemo<PaletteItem>(() => ({
    id: "diagnostics.copy",
    title: t("session.cmd_diagnostics_copy_title"),
    detail: t("session.cmd_diagnostics_copy_detail"),
    searchText: "logs share diagnostics debug support bundle troubleshoot copy report issue",
    action: async () => {
      setCommandPaletteOpen(false);
      try {
        const json = await buildCommandDiagnosticsBundle();
        await navigator.clipboard.writeText(json);
        toast.success(t("session.diagnostics_copied"));
      } catch (error) {
        toast.error(t("session.diagnostics_failed"), { description: describeRouteError(error) });
      }
    },
  }), [buildCommandDiagnosticsBundle]);

  const diagnosticsExportPaletteItem = useMemo<PaletteItem>(() => ({
    id: "diagnostics.export",
    title: t("session.cmd_diagnostics_export_title"),
    detail: t("session.cmd_diagnostics_export_detail"),
    searchText: "logs export diagnostics debug support bundle save file json download",
    action: async () => {
      setCommandPaletteOpen(false);
      try {
        const json = await buildCommandDiagnosticsBundle();
        const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
        downloadTextAsFile(`openwork-diagnostics-${timestamp}.json`, json, "application/json");
        toast.success(t("session.diagnostics_exported"));
      } catch (error) {
        toast.error(t("session.diagnostics_failed"), { description: describeRouteError(error) });
      }
    },
  }), [buildCommandDiagnosticsBundle]);

  const nextSessionTabPaletteItem = useMemo<PaletteItem>(() => ({
    id: "session-tab.next",
    title: "Next session tab",
    detail: "Switch to the next session in this workspace",
    meta: "Cmd/Ctrl+T",
    searchText: "next session tab switch forward",
    action: () => {
      setCommandPaletteOpen(false);
      goToNextSessionTab();
    },
  }), [goToNextSessionTab]);

  const prevSessionTabPaletteItem = useMemo<PaletteItem>(() => ({
    id: "session-tab.previous",
    title: "Previous session tab",
    detail: "Switch to the previous session in this workspace",
    meta: "Cmd/Ctrl+Shift+T",
    searchText: "previous session tab switch back",
    action: () => {
      setCommandPaletteOpen(false);
      goToPrevSessionTab();
    },
  }), [goToPrevSessionTab]);

  const reloadConfigPaletteItem = useMemo<PaletteItem>(() => ({
    id: "reload-opencode-config",
    title: t("session.cmd_reload_config_title"),
    detail: t("session.cmd_reload_config_detail"),
    meta: reloadCoordinator.canReloadWorkspaceEngine
      ? t("config.reload_engine")
      : t("system.reload_unavailable"),
    searchText: "reload opencode config providers models mcp jsonc refresh re-read engine restart",
    action: () => {
      setCommandPaletteOpen(false);
      if (!reloadCoordinator.canReloadWorkspaceEngine) return;
      void reloadCoordinator.reloadWorkspaceEngine();
    },
  }), [reloadCoordinator.canReloadWorkspaceEngine, reloadCoordinator.reloadWorkspaceEngine]);

  const handleReorderWorkspaces = useCallback((workspaceIds: string[]) => {
    const activeWorkspaceIds = new Set(workspacesRef.current.map((workspace) => workspace.id));
    const nextOrderIds: string[] = [];
    const nextOrderIdSet = new Set<string>();

    for (const id of workspaceIds) {
      if (!activeWorkspaceIds.has(id) || nextOrderIdSet.has(id)) continue;
      nextOrderIds.push(id);
      nextOrderIdSet.add(id);
    }

    for (const workspace of workspacesRef.current) {
      if (nextOrderIdSet.has(workspace.id)) continue;
      nextOrderIds.push(workspace.id);
      nextOrderIdSet.add(workspace.id);
    }

    workspaceOrderIdsRef.current = nextOrderIds;
    setWorkspaceOrderIds(nextOrderIds);
    writeWorkspaceOrderIds(nextOrderIds);
    setWorkspaces((current) => orderRouteWorkspaces(current, nextOrderIds));
  }, []);

  const publishCreatedConversation = useCallback((pending: PendingConversation, { session, endpoint }: Awaited<ReturnType<typeof createRouteSessionOnEngine>>, agent: string | null, workspaceTitle?: string) => {
    const workspaceId = pending.destination.workspaceId;
    if (isCloudEngineBaseUrl(endpoint.opencodeBaseUrl) && !pending.bindingRevision) {
      getReactQueryClient().setQueryData(cloudChatBindingKey(cloudOrganizationId, pending.scope, session.id),
        { computerId: null, revision: null, folder: null, label: null });
    }
    seedCreatedSessionSnapshot(endpoint.workspaceId, session);
    useSessionAgentStore.getState().setAgent(session.id, agent);
    if (workspaceId === selectedWorkspaceId) void refreshCloudProviderSync("new_chat");
    claimComposerSessionDraftScope(session.id, sessionDraftScopeKey(pending.scope, endpoint.workspaceId, session.id));
    markComposerAutoSend(session.id, pendingConversationAutoSendPayload(pending, endpoint, session.id));
    useComposerStateStore.setState({ pendingFocusSessionId: session.id });
    rememberPendingCreatedSession(workspaceId, session.id);
    applyWorkspaceDefaultToSession(session.id, endpoint, projects.active && workspaceId === projects.homeId
      ? pending.destination.groupId ?? chatProjectId(workspaceId, pending.destination.parent?.sessionId) : undefined);
    const next = { ...sessionsByWorkspaceIdRef.current, [workspaceId]: mergeWorkspaceRouteSession(sessionsByWorkspaceIdRef.current[workspaceId] ?? [], session) };
    sessionsByWorkspaceIdRef.current = next;
    setSessionsByWorkspaceId(next);
    void reloadWorkspaceSessions(workspaceId);
    publishPendingSideChat(pending, session, workspaceTitle);
  }, [applyWorkspaceDefaultToSession, chatProjectId, projects.active, projects.homeId, cloudOrganizationId, refreshCloudProviderSync, reloadWorkspaceSessions, rememberPendingCreatedSession, selectedWorkspaceId, sessionsByWorkspaceIdRef, setSessionsByWorkspaceId]);

  type PreparedChatWorkspace = { workspaceId: string; title: string; path: string; endpoint: ResolvedWorkspaceEndpoint };
  const handleCreateWorkspace = useCallback(async (
    preset: WorkspacePreset,
    folder: string | null,
    options?: CreateWorkspaceOptions & { projectName?: string },
    onPrepared?: (workspace: PreparedChatWorkspace) => void,
  ) => {
    if (!folder) return;
    const agent = newTaskAgent;
    const projectLabel = options?.projectLabel?.trim() ?? "";
    captureOnboardingEvent("onboarding_workspace_started", { choice: onPrepared ? "default_chat" : "folder" });
    setCreateWorkspaceBusy(true);
    setCreateWorkspaceError(null);
    try {
      const workspaceName = options?.projectName ?? folderNameFromPath(folder);
      let list: WorkspaceList | null = null;
      let createdOnServer = false;
      if (client) {
        list = await client
          .createLocalWorkspace({ folderPath: folder, name: workspaceName, preset })
          .then((serverList) => {
            createdOnServer = true;
            return serverList;
          })
          .catch(() => null);
      }
      if (!list) {
        throw new Error("OpenWork server is unavailable. Start or reconnect the server before creating a workspace.");
      }
      const createdId = resolveWorkspaceListSelectedId(list) || list.workspaces[list.workspaces.length - 1]?.id || "";
      let targetWorkspaceId = createdId;
      let targetWorkspace = list.workspaces.find((workspace: WorkspaceInfo) => workspace.id === createdId) ?? null;
      if (createdId) {
        await workspaceSetSelected(createdId).catch(() => undefined);
        await workspaceSetRuntimeActive(createdId).catch(() => undefined);
      }
      let sessionBaseUrl = baseUrl;
      let sessionToken = token;
      if (targetWorkspace && isDesktopRuntime()) {
        await ensureDesktopLocalOpenworkConnection({
          route: "session",
          workspace: targetWorkspace,
          allWorkspaces: list.workspaces,
        }).catch(() => undefined);
        const fresh = await resolveOpenworkConnection().catch(() => null);
        if (fresh?.normalizedBaseUrl && fresh.resolvedToken) {
          sessionBaseUrl = fresh.normalizedBaseUrl;
          sessionToken = fresh.resolvedToken;
        }
      }
      setCreateWorkspaceOpen(false);
      local.setPrefs((prev) => ({ ...prev, hasCompletedOnboarding: true }));
      await refreshRouteState();
      if (onPrepared) {
        const endpoint = targetWorkspace ? resolveWorkspaceEndpoint(targetWorkspace, { baseUrl: sessionBaseUrl, token: sessionToken }) : null;
        if (!targetWorkspaceId || !endpoint) throw new Error("Created workspace is unavailable. Reconnect and retry.");
        captureAnalyticsEvent("workspace_created", { workspace_type: "local" });
        onPrepared({ workspaceId: targetWorkspaceId, title: workspaceName, path: targetWorkspace?.path?.trim() || folder, endpoint });
        return;
      }
      if (targetWorkspaceId) {
        const workspacePath = targetWorkspace?.path?.trim() || folder;
        const firstTaskPrompt = options?.firstTaskPrompt?.trim() ?? "";
        const firstTaskAttachments = options?.firstTaskAttachments ?? [];
        const session = createdOnServer && sessionBaseUrl && sessionToken && (firstTaskPrompt || firstTaskAttachments.length > 0)
          ? await createClient(
              `${(buildOpenworkWorkspaceBaseUrl(sessionBaseUrl, targetWorkspaceId) ?? sessionBaseUrl).replace(/\/+$/, "")}/opencode`,
              workspacePath || undefined,
              { token: sessionToken, mode: "openwork" },
            ).session.create({ directory: workspacePath || undefined })
              .then((result) => unwrap(result))
          : null;
        setLegacySelectedWorkspaceId(targetWorkspaceId);
        writeActiveWorkspaceId(targetWorkspaceId);
        if (projectLabel) {
          writeWorkspaceProjectDimension(targetWorkspaceId, {
            label: projectLabel,
          });
        }
        captureAnalyticsEvent("workspace_created", { workspace_type: "local" });
        if (session?.id) {
          useSessionAgentStore.getState().setAgent(session.id, agent);
          captureAnalyticsEvent("task_created", { source: "workspace_created", workspace_type: "local" });
          if (firstTaskPrompt || firstTaskAttachments.length) {
            saveSessionDraft(sessionDraftScope, targetWorkspaceId, session.id, { text: firstTaskPrompt.replace(/\[attachment [^\]]+\]/g, "").trim(), mode: "prompt" });
            claimComposerSessionDraftScope(
              session.id,
              sessionDraftScopeKey(sessionDraftScope, targetWorkspaceId, session.id),
            );
            useComposerStateStore.getState().setDraft(session.id, firstTaskPrompt);
            if (firstTaskAttachments.length) {
              useComposerStateStore.getState().setAttachments(session.id, firstTaskAttachments);
            }
            markComposerAutoSend(session.id);
          }
          writeLastSessionFor(targetWorkspaceId, session.id);
          rememberPendingCreatedSession(targetWorkspaceId, session.id);
          setSessionsByWorkspaceId((current) => {
            const next = {
              ...current,
              [targetWorkspaceId]: mergeWorkspaceRouteSession(current[targetWorkspaceId] ?? [], session),
            };
            sessionsByWorkspaceIdRef.current = next;
            return next;
          });
          void reloadWorkspaceSessions(targetWorkspaceId);
        }
        navigateToWorkspaceSession(targetWorkspaceId, session?.id ?? null, { replace: true });
        if (session?.id) focusPromptSoon();
      }
    } catch (error) {
      captureOnboardingEvent("onboarding_workspace_failed", { reason: "workspace_setup_failed" });
      setCreateWorkspaceError(describeWorkspaceCreateError(error));
      if (onPrepared || options?.projectName || options?.firstTaskPrompt || options?.firstTaskAttachments?.length) throw error;
    } finally {
      setCreateWorkspaceBusy(false);
    }
  }, [baseUrl, client, local, navigateToWorkspaceSession, newTaskAgent, refreshRouteState, reloadWorkspaceSessions, rememberPendingCreatedSession, token]);

  const handleChatFirstTask = useCallback(async (prompt: string, attachments?: ComposerAttachment[], handoff?: NewTaskComposerHandoff) => {
    const pending = beginPendingConversation({ scope: sessionDraftScope, destination: { workspaceId: "" },
      ...(handoff?.persistent ? { persistent: handoff.persistent } : {}),
      submitted: handoff?.submitted ?? { draft: prompt, attachments: attachments ?? [], mentions: {}, pasteParts: [], revertMessageId: null } });
    handoff?.consume?.();
    openPending(pending.id, `/session?pendingConversation=${pending.id}`);
    let prepared: PreparedChatWorkspace | undefined;
    void createPendingConversation(pending.id, async () => {
      if (!prepared) {
        const available = projects.active
          ? workspacesRef.current.find((workspace) => workspace.id === projects.homeId && workspace.chatHome)
          : workspacesRef.current.find((workspace) => workspace.id === selectedConversationRef.current.workspaceId) ?? workspacesRef.current[0];
        const endpoint = available ? endpointForWorkspace(available) : null;
        if (projects.active && (!available || !endpoint)) throw new Error("Chat storage is unavailable. Reconnect and retry.");
        if (available && endpoint) prepared = { workspaceId: available.id, title: available.displayNameResolved, path: available.path?.trim() || "", endpoint };
      }
      if (!prepared) {
        if (!isDesktopRuntime()) {
          if (canCreateWorkspaces()) handleOpenCreateWorkspace();
          throw new Error("Choose a workspace before retrying this message.");
        }
        if (newTaskModel && isCloudManagedProviderKey(newTaskModel.providerID)) {
          await new Promise<void>((resolve) => {
            const timer = window.setTimeout(resolve, FIRST_CHAT_PROVIDER_SYNC_TIMEOUT_MS);
            void sessionProviderAuthStore.runCloudProviderSync("new_chat").finally(() => {
              window.clearTimeout(timer);
              resolve();
            });
          });
        }
        const home = await getDesktopHomeDir().catch(() => "");
        const folder = home ? await joinDesktopPath(home, "OpenWork Chat").catch(() => "") : "";
        if (!folder) throw new Error("Choose a workspace before retrying this message.");
        await handleCreateWorkspace("starter", folder, undefined, (workspace) => { prepared = workspace; });
      }
      if (!prepared) throw new Error("Workspace is unavailable. Reconnect and retry.");
      bindPendingConversationWorkspace(pending.id, prepared.workspaceId);
      const refreshed = workspacesRef.current.find((workspace) => workspace.id === prepared?.workspaceId);
      return createRouteSessionOnEngine((refreshed && endpointForWorkspace(refreshed)) || prepared.endpoint, prepared.path || undefined);
    }, (created) => {
      const current = usePendingConversationStore.getState().conversations[pending.id];
      if (current) publishCreatedConversation(current, created, newTaskAgent, prepared?.title);
    }, applyCreatedConversationComputer);
  }, [applyCreatedConversationComputer, endpointForWorkspace, handleCreateWorkspace, handleOpenCreateWorkspace, openPending, newTaskAgent, newTaskModel, projects.active, projects.homeId, publishCreatedConversation, sessionDraftScope, sessionProviderAuthStore, workspacesRef]);

  const createWorkspaceControlAction = useMemo<OpenworkControlAction>(() => ({
    id: "workspace.create",
    label: "Create a local workspace",
    description: "Create a workspace at the given folder path without showing the file picker dialog, optionally labeling its project for analytics.",
    sideEffect: "mutation",
    requiresArgs: true,
    args: [
      { name: "path", type: "string", required: true, description: "Absolute folder path for the new workspace." },
      { name: "projectLabel", type: "string", required: false, description: "Optional project name used to group the workspace's sessions in analytics." },
    ],
    execute: async (args) => {
      if (!canCreateWorkspaces()) return { ok: false, error: "workspace creation is unavailable" };
      const parsed = args as { path?: string; projectLabel?: string } | undefined;
      const folder = parsed?.path?.trim();
      if (!folder) return { ok: false, error: "path is required" };
      const trimmedLabel = parsed?.projectLabel?.trim() ?? "";
      await handleCreateWorkspace("starter", folder, trimmedLabel ? { projectLabel: trimmedLabel } : undefined);
      return { path: folder };
    },
  }), [handleCreateWorkspace]);
  useControlAction(createWorkspaceControlAction);

  const reloadWorkspaceSessionsControlAction = useMemo<OpenworkControlAction>(() => ({
    id: "workspace.reload_sessions",
    label: "Reload a workspace's sessions",
    description: "Refetch the session list of one workspace so sessions created outside this window appear in the sidebar.",
    sideEffect: "mutation",
    requiresArgs: true,
    args: [
      { name: "workspaceId", type: "string", required: true, description: "Workspace id whose session list should be refetched." },
    ],
    execute: async (args) => {
      const candidate = typeof args === "object" && args !== null && "workspaceId" in args ? args.workspaceId : undefined;
      const workspaceId = typeof candidate === "string" ? candidate.trim() : "";
      if (!workspaceId) return { ok: false, error: "workspaceId is required" };
      if (!workspaces.some((workspace) => workspace.id === workspaceId)) {
        return { ok: false, error: `No workspace matched ${workspaceId}` };
      }
      await reloadWorkspaceSessions(workspaceId);
      return { workspaceId };
    },
  }), [reloadWorkspaceSessions, workspaces]);
  useControlAction(reloadWorkspaceSessionsControlAction);

  const startAppConversation = async (prompt: string) => {
    const sessionId = await handleCreateTaskInWorkspaceWithOpenMode(selectedWorkspaceId, "primary");
    if (!sessionId) throw new Error("Could not start a conversation. Check that your workspace is connected.");
    saveSessionDraft(sessionDraftScope, selectedWorkspaceId, sessionId, { text: prompt, mode: "prompt" });
    focusPromptSoon();
  };

  const workspaceTakeover = cloudChatRoute ? null : cloudWorkspaceMainContentTakeover;
  const startupComposerRef = useStartupComposer(
    isElectronRuntime() &&
    !startupSessionPending && !selectedSessionId && !routeSessionId &&
    !cloudEngine && !cloudChatRoute && !workspaceTakeover &&
    Boolean(selectedWorkspaceId && selectedWorkspaceRoot && sessionDraftScope) &&
    selectedWorkspace?.workspaceType === "local" &&
    (denAuth.isSignedIn || (denAuth.status === "signed_out" && !readDenBootstrapConfig().requireSignin)),
  );

  return (
    <WorkspaceProvider
      client={opencodeClient}
      opencodeBaseUrl={opencodeBaseUrl}
      openworkServerClient={selectedWorkspaceEndpoint?.client ?? null}
      workspaceId={selectedWorkspaceEndpoint?.workspaceId ?? ""}
      projectId={newChatProjectId}
      selectedWorkspaceRoot={selectedWorkspaceRoot}
    >
    <ModelPickerMediaContext.Provider value={modelPicker.mediaCapabilities}>
    <GatewayModelAccessProvider
      providers={gatewayConnectProviders}
      disabledProviders={disabledProviderIds}
      selectionRef={gatewayModelSelectionRef}
      scopeKey={JSON.stringify([gatewayProviderScopeKey, gatewayWorkbenchScope, selectedSessionId, modelPickerSessionId, local.prefs.defaultModel, local.prefs.modelVariant, selectedSessionModelSelection, modelPickerSelection])}
      login={(provider, signal, model) => handleConnectGatewayProvider(provider, { signal, model })}
    >
    {opencodeClient && selectedWorkspaceEndpoint && opencodeBaseUrl && selectedWorkspaceServerToken ? (
      <ReactSessionRuntime
        workspaceId={selectedWorkspaceEndpoint.workspaceId}
        sessionId={selectedSessionId}
        activeSessionIds={activeSelectedWorkspaceSessionIds}
        opencodeBaseUrl={opencodeBaseUrl}
        openworkToken={selectedWorkspaceServerToken}
        onSessionCreated={handleRuntimeSessionCreated}
        onSessionUpdated={handleRuntimeSessionUpdated}
        onSessionDeleted={handleRuntimeSessionDeleted}
      />
    ) : null}
    {selectedWorkspaceId && opencodeBaseUrl && isOpencodeV2BaseUrl(opencodeBaseUrl) ? (
      <SessionReportBridge
        sessions={sessionsByWorkspaceId[selectedWorkspaceId] ?? NO_ROUTE_SESSIONS}
        statuses={sessionActivityByWorkspaceId[selectedWorkspaceId]}
        engine={{ baseUrl: opencodeBaseUrl, directory: selectedWorkspaceRoot || undefined, token: selectedWorkspaceServerToken || undefined }}
      />
    ) : null}
    <PersonalAgentsProvider value={agentsRuntime}>
    <ConnectionCardResolverProvider value={cloudCodingSlots.resolveCard}>
    <SessionExtensionsProvider value={sessionExtensions}>
    <ComputerAccessBridge>
    {cloudEngine || projects.active ? cloudFolder.dialog : null}
    <CloudCopyDestination.Provider value={cloudCopyTarget(selection)}>
      <CloudFileRenderer.Provider value={cloudEngine ? CloudFileChip : null}>
    <CloudEngineCatalogContext.Provider value={engineCatalog}>
    <ArtifactWindowHost>
    <SessionPage
      sandboxTrialNotice={<SandboxTrialNotice />}
      startupComposerRef={startupComposerRef}
      currentSessionArchive={currentSessionArchive}
      currentSessionMenuActions={currentSessionMenuActions}
      parentSideChatIndex={parentSideChatIndex}
      sideChatStatusById={unrolledSidebarAttention.statusById}
      sideChatCreateDisabledReason={sideChatCreateDisabledReason}
      onPromoteSideChat={promoteSideChat}
      onReturnSideChatToParent={parentSideChatsEnabled ? restoreSideChatToParent : undefined}
      sessionReferenceInventories={sessionReferenceInventories}
      createWorkspaceSessionMetadataCallbacks={createWorkspaceSessionMetadataCallbacks}
      isSessionReferenceCurrent={isSessionReferenceCurrent}
      sessionNumberShortcuts={sessionNumberShortcuts}
      selectedSessionId={selectedSessionId}
      selectedWorkspaceId={selectedWorkspaceId}
      selectedWorkspaceDisplay={selectedWorkspace ? {
        id: selectedWorkspace.id,
        name: selectedWorkspace.name ?? undefined,
        displayName: selectedWorkspace.displayNameResolved,
        workspaceType: selectedWorkspace.workspaceType,
        sandboxBackend: selectedWorkspace.sandboxBackend,
      } : { workspaceType: "local" }}
      selectedWorkspaceRoot={selectedWorkspaceRoot}
      selectedWorkspaceError={selectedWorkspaceError}
      runtimeWorkspaceId={selectedWorkspaceEndpoint?.workspaceId || null}
      opencodeBaseUrl={opencodeBaseUrl}
      workspaces={workspaces}
      clientConnected={canCreateTask}
      openworkServerStatus={client || cloudEngine ? "connected" : "disconnected"}
      openworkServerClient={selectedWorkspaceEndpoint?.client ?? client}
      serverlessWorkspace={cloudEngine}
      fileService={cloudFiles}
      environmentClient={client}
      openworkServerToken={selectedWorkspaceServerToken}
      developerMode={developerMode}
      headerStatus={
        canCreateTask || (activeComposerTargetsSession && !selectedWorkspaceError && activeComposerAvailability.status === "available")
          ? t("status.connected")
          : (modelUnavailableMessage ?? t("session.loading_detail"))
      }
      busyHint={activityRouteActive || workspaceTakeover || cloudChatRoute ? null : organizationModelsEmpty ? t("models.organization_models_empty") : effectiveLoading ? t("session.loading_detail") : null}
      startupPhase={effectiveLoading ? "nativeInit" : "ready"}
      providerConnectedIds={providerConnectedIds}
      hasUsableModel={hasUsableModel}
      providers={providers}
      mcpConnectedCount={mcpConnectedCount}
      onSendFeedback={() => {
        platform.openLink(
          buildFeedbackUrl({
            entrypoint: "status-bar",
          }),
        );
      }}
      onOpenSettings={() => handleOpenSettings("/settings/general")}
      onOpenExtensions={() => handleOpenExtensions()}
      onLibraryStart={onboardingImprovement && denAuth.isSignedIn ? (kind) => {
        markFeatureUsed("onboardingImprovement");
        handleOpenExtensions("", selectedWorkspaceId || sidebarActiveWorkspaceId, kind);
      } : undefined}
      connectedAppSuggestions={showConnectedAppStarters ? connectedAppSuggestions : undefined}
      onOpenProviderAuth={handleOpenProviderAuth}
      onChatFirstTask={handleChatFirstTask}
      chatFirstBusy={createWorkspaceBusy}
      newTaskComposer={newTaskComposerContext}
      onOpenCloudChat={cloudChatAccess.enabled && !cloudEngine && !pendingConversation ? openStartedCloudChat : undefined}
      providerAuthModal={sessionProviderAuthSnapshot.providerAuthModalOpen ? {
        open: true,
        renderPicker: picker => <ProviderAudiencePicker {...picker}
          key={JSON.stringify([denSettings.baseUrl, denSettings.apiBaseUrl, denAuth.user?.id, denSettings.activeOrgId, selectedWorkspaceId, providerOrigin?.resumeTeam])}
          startOnTeam={!!providerOrigin?.resumeTeam}
          teamReturnPath={teamReturnPath}
          onAccount={() => handleOpenSettings("/settings/cloud-account")}
          allowed={providerId => !isDesktopProviderBlocked({ providerId, checkRestriction: checkDesktopRestriction })}
          onLocalModels={checkDesktopRestriction({ restriction: "allowLocalModels" }) ? undefined : () => {
            setProviderOrigin(null);
            sessionProviderAuthStore.closeProviderAuthModal();
            handleOpenSettings("/settings/ollama");
          }}
          onAdded={sessionProviderAuthStore.syncSharedDeviceProvider}
        />,
        onConnected: showProviderModels,
        loading: false,
        submitting: sessionProviderAuthSnapshot.providerAuthBusy,
        error: sessionProviderAuthSnapshot.providerAuthError,
        preferredProviderId: sessionProviderAuthSnapshot.providerAuthPreferredProviderId,
        providers: sessionProviderAuthSnapshot.providerAuthProviders.filter(
          (provider) => !isDesktopProviderBlocked({ providerId: provider.id, checkRestriction: checkDesktopRestriction }),
        ),
        connectedProviderIds: providerConnectedIds,
        keylessProviderIds: keylessProviderIds(providers),
        gatewayProviderIds,
        authMethods: Object.fromEntries(
          Object.entries(sessionProviderAuthSnapshot.providerAuthMethods).filter(
            ([providerId]) => !isDesktopProviderBlocked({ providerId, checkRestriction: checkDesktopRestriction }),
          ),
        ),
        claudeAgent: sessionProviderAuthSnapshot.claudeAgent,
        onConnectClaudeAgent: sessionProviderAuthStore.connectClaudeAgent,
        onSignInClaudeAgent: sessionProviderAuthStore.signInClaudeAgent,
        onCancelClaudeAgentSignIn: sessionProviderAuthStore.cancelClaudeAgentSignIn,
        onCheckClaudeAgentInstalled: sessionProviderAuthStore.checkClaudeAgentInstalled,
        onSelect: sessionProviderAuthStore.startProviderAuth,
        onTestProvider: sessionProviderAuthStore.personalTestClient() ? sessionProviderAuthStore.testPersonalProvider : undefined,
        onSubmitApiKey: async (providerId, apiKey, answer, testedModel, saveRefusedKey) => {
          const result = await sessionProviderAuthStore.submitProviderApiKey(providerId, apiKey, answer, undefined, testedModel, saveRefusedKey);
          return result;
        },
        onSubmitOAuth: sessionProviderAuthStore.completeProviderAuthOAuth,
        onRefreshProviders: sessionProviderAuthStore.refreshProviders,
        onClose: () => {
          setProviderOrigin(null);
          sessionProviderAuthStore.closeProviderAuthModal();
        },
      } : null}
      settingsSlot={
        <SettingsSurface
          embedded
          initialPath="extensions"
          workspaceId={selectedWorkspaceId}
          onClose={() => {
            try {
              window.dispatchEvent(new CustomEvent("openwork-close-right-pane"));
            } catch {
            }
          }}
        />
      }
      primaryTitle={activityRouteActive ? t("activity.title") : appsRouteActive ? artifactsLabel : automationsRouteActive ? "Automations" : dashboardRouteActive ? artifactsLabel : undefined}
      primarySurface={activityRouteActive || dashboardRouteActive || automationsRouteActive || extensionsMainOpen || appPage ? "flat" : undefined}
      primarySlotIsConversation={!activityRouteActive && Boolean(standingChatSlot || pendingConversation || remoteTaskRouteActive)}
      primaryHeader={remoteTaskRouteActive && remoteThreadKey ? <RemoteSessionHeader key={remoteThreadKey} threadKey={remoteThreadKey} navigation={remoteHelperNavigation} /> : undefined}
      onOpenRemoteTask={openRemoteTask}
      onStartSideChatWithQuote={handleStartSideChatWithQuote}
      retainedArtifactSlot={retainedArtifactsScope ? {
        scope: retainedArtifactsScope,
        active: dashboardRouteActive && !appsRouteActive,
        content: <WorkspaceProvider
          client={opencodeClient}
          opencodeBaseUrl={opencodeBaseUrl}
          openworkServerClient={dashboardEndpoint?.client ?? null}
          workspaceId={dashboardEndpoint?.workspaceId ?? ""}
          selectedWorkspaceRoot={selectedWorkspaceRoot}
        >
          <DashboardPage
            showSavedTrackers={onboardingImprovement}
            active={dashboardRouteActive && !appsRouteActive}
            fallbackEndpoints={dashboardFallbackEndpoints}
            onCreateApp={startAppConversation}
            headerActionsTarget={dashboardRouteActive && !appsRouteActive ? dashboardHeaderActionsTarget : null}
            onSignIn={() => handleOpenSettings("/settings/cloud-account")}
          />
        </WorkspaceProvider>,
      } : undefined}
      primarySlot={activityRouteActive ? <ActivityPage onTrySkill={trySkillInNewSession} /> : remoteTaskRouteActive && remoteThreadKey ? (
        <RemoteSessionSurface key={remoteThreadKey} threadKey={remoteThreadKey} navigation={{ ...remoteHelperNavigation, cloudFiles: newTaskComposerContext }} />
      ) : standingChatSlot ?? (pendingConversation ? <PendingConversationView conversation={pendingConversation} composer={newTaskComposerContext} /> : appsRouteActive ? (
        <WorkspaceProvider
          client={opencodeClient}
          opencodeBaseUrl={opencodeBaseUrl}
          openworkServerClient={dashboardEndpoint?.client ?? null}
          workspaceId={dashboardEndpoint?.workspaceId ?? ""}
          selectedWorkspaceRoot={selectedWorkspaceRoot}
        >
          <AppsPage onNewApp={startAppConversation} fallbackEndpoints={dashboardFallbackEndpoints} />
        </WorkspaceProvider>
      ) : automationsRouteActive ? (
        <AutomationsPage
          groupDesktop={onboardingImprovement}
          providerCatalog={automationCatalog}
          executionTranscriptEnabled={personalAgentsEnabled}
          agentNames={agentNames}
          approvals={approvalsScope ? {
            pending: automationApprovals.pending,
            renderForRun: ({ selectedRunId, ...input }) => <RunApprovalSlot
              key={JSON.stringify([approvalsScope.denBaseUrl, approvalsScope.organizationId, approvalsScope.principal, input.automationId, selectedRunId, "runId" in input.placement])}
              scope={approvalsScope} items={automationApprovals.items} claimRestart={automationApprovals.claimRestart} {...input} />,
            renderStatus: (completedAt) => <>
              {completedAt > 0 && <ApprovalRefresh key={completedAt} scope={approvalsScope} completedAt={completedAt} />}
              {automationApprovals.isError && <ApprovalLoadError onRetry={() => void automationApprovals.refetch()} />}
            </>,
          } : undefined}
          workspaceId={selectedWorkspaceId}
          headerActionsTarget={automationsHeaderActionsTarget}
          onSignIn={() => handleOpenSettings("/settings/cloud-account")}
        />
      ) : dashboardRouteActive && retainedArtifactsScope ? <></> : dashboardRouteActive ? (
        <WorkspaceProvider
          client={opencodeClient}
          opencodeBaseUrl={opencodeBaseUrl}
          openworkServerClient={dashboardEndpoint?.client ?? null}
          workspaceId={dashboardEndpoint?.workspaceId ?? ""}
          selectedWorkspaceRoot={selectedWorkspaceRoot}
        >
          <DashboardPage
            showSavedTrackers={onboardingImprovement}
            fallbackEndpoints={dashboardFallbackEndpoints}
            onCreateApp={startAppConversation}
            headerActionsTarget={dashboardHeaderActionsTarget}
            onSignIn={() => handleOpenSettings("/settings/cloud-account")}
          />
        </WorkspaceProvider>
      ) : undefined)}
      terminalOpen={terminalOpen}
      onTerminalOpenChange={setTerminalOpen}
      onSessionTabsChange={(tabs) => {
        sessionTabNavRef.current = { ...sessionTabNavRef.current, options: tabs };
      }}
      runtimeSessionStatusById={runtimeRunAttention.statusById}
      sidebar={{
        projects,
        onNewChat: createNewChat,
        onConnectFolder: projects.active && isDesktopRuntime() ? async () => {
          if (checkDesktopRestriction({ restriction: "allowMultipleWorkspaces" })) {
            toast.info(t("projects.restricted"));
            return;
          }
          try {
            const folder = singlePickedDirectory(await pickDirectory({ title: t("onboarding.authorize_folder") }));
            if (!folder) return;
            const existing = workspacesRef.current.find(item => normalizeDirectoryPath(item.path) === normalizeDirectoryPath(folder));
            if (existing) {
              openNewSessionDraft({ workspaceId: existing.id }, navigate);
              return;
            }
            await handleCreateWorkspace("starter", folder, { projectName: folderNameFromPath(folder) });
          } catch (error) {
            toast.error(describeWorkspaceCreateError(error));
          }
        } : undefined,
        workspaceSessionGroups,
        chatHistoryStatus: chatHistoryStatus(workspaceSessionGroups, { selectedWorkspaceId, workspacesLoading: loading }),
        onRetryChatHistory: () => void retryWorkspaceHistory(workspaceSessionGroups
          .filter((group) => group.status === "error").map((group) => group.workspace.id)),
        desktopRuns,
        selectedWorkspaceId,
        selectedSessionId,
        developerMode: false,
        sessionStatusById: sidebarSessionStatusById,
        sideChatErrorParentIds: sidebarSessionAttention.sideChatErrorParentIds,
        sessionAttentionLabelById: sidebarSessionAttention.labelById,
        sessionAttentionSourceById: sidebarSessionAttention.sourceById,
        sessionAttentionKindById: sidebarSessionAttention.kindById,
        connectingWorkspaceId: null,
        workspaceConnectionStateById,
        newTaskDisabled: !canCreateTask,
        sidebarHydratedFromCache: Object.values(sessionsByWorkspaceId).some((list) => list.length > 0),
        startupPhase: effectiveLoading ? "nativeInit" : "ready",
        automationsActive: automationsRouteActive,
        automationsNeedAttention: Boolean(automationNotice),
        automationNotice: onboardingImprovement ? automationNotice : undefined,
        onOpenAutomations: automationsSurfaceAvailable
          ? () => {
              navigate(automationsRoute());
            }
          : undefined,
        dashboardActive: dashboardRouteActive || appsRouteActive,
        dashboardLabel: artifactsLabel,
        onOpenDashboard: dashboardSurfaceAvailable
          ? () => {
              navigate(dashboardRoute());
            }
          : undefined,
        onSelectWorkspace: async (workspaceId) => {
          if (workspaceId === selectedWorkspaceId) return true;
          setLegacySelectedWorkspaceId(workspaceId);
          writeActiveWorkspaceId(workspaceId || null);
          const remembered = readLastSessionFor(workspaceId);
          if (remembered && remembered !== selectedSessionId) {
            const known = sessionsByWorkspaceId[workspaceId];
            if (known?.some((session) => session?.id === remembered && !session.time.archived)) {
              navigateToWorkspaceSession(workspaceId, remembered);
            } else {
              navigateToWorkspaceSession(workspaceId);
            }
          } else {
            navigateToWorkspaceSession(workspaceId);
          }
          return true;
        },
        onOpenSession: (workspaceId, sessionId) => {
          setLegacySelectedWorkspaceId(workspaceId);
          writeActiveWorkspaceId(workspaceId || null);
          if (!isRemoteSessionRouteId(sessionId)) writeLastSessionFor(workspaceId, sessionId);
          navigateToWorkspaceSession(workspaceId, sessionId);
        },
        onPrefetchSession: handlePrefetchSession,
        onCreateTaskInWorkspace: (workspaceId, groupId, sectionId) => {
          openNewSessionDraft({ workspaceId, groupId, sectionId }, navigate);
          focusPromptSoon();
        },
        onCreateSplitTaskInWorkspace: handleCreateSplitTaskInWorkspace,
        onCreateTaskWithPrompt: async (
          workspaceId,
          prompt,
          attachments,
          handoff?: NewTaskComposerHandoff,
        ) => {
          const destination = handoff?.destination ?? { workspaceId };
          workspaceId = destination.workspaceId;
          const requiresHome = projects.active && workspaceId === projects.homeId;
          if (projects.active && !workspacesRef.current.some(item => item.id === workspaceId && (!requiresHome || item.chatHome))) {
            throw new Error("This chat location is no longer available. Choose a destination and try again.");
          }
          const agent = newTaskAgent;
          const pending = beginPendingConversation({
            scope: sessionDraftScope, destination,
            ...(handoff?.persistent ? { persistent: handoff.persistent } : {}),
            submitted: handoff?.submitted ?? { draft: prompt, attachments: attachments ?? [], mentions: {}, pasteParts: [], revertMessageId: null },
          }, handoff?.draftKey);
          handoff?.consume?.();
          if (destination.parent) {
            const workbench = useWorkbenchStore.getState();
            const tab = { workspaceId, sessionId: newSessionDraftSlot(destination), title: prompt.trim() || "New session", draftDestination: destination, pendingConversationId: pending.id };
            workbench.openSideChatForOwner(destination.parent, tab);
          } else {
            const query = new URLSearchParams({ pendingConversation: pending.id });
            if (destination.groupId) query.set("draftGroup", destination.groupId);
            if (destination.sectionId) query.set("draftSection", destination.sectionId);
            openPending(pending.id, `${workspaceSessionRoute(workspaceId)}?${query}`);
          }
          const workspace = workspaces.find((item) => item.id === workspaceId);
          void createPendingConversation(pending.id, async () => {
            const currentWorkspace = workspacesRef.current.find((item) => item.id === workspaceId) ?? (projects.active ? undefined : workspace);
            if (!currentWorkspace) throw new Error("Workspace is unavailable. Try again.");
            if (projects.active && (workspace?.path !== currentWorkspace.path || (requiresHome && !currentWorkspace.chatHome))) {
              throw new Error("The chat location has changed. Reconnect and try again.");
            }
            const workspaceEndpoint = endpointForWorkspace(currentWorkspace);
            if (!workspaceEndpoint?.token) throw new Error("Workspace is disconnected. Reconnect and try again.");
            if (destination.parent && isOwnedSideChat(destination.parent)) throw new Error(t("session_management.side_chat_needs_top_level_parent"));
            const link = sideChatLinkFor(destination.parent, workspaceId, parentSideChatsEnabled && !destination.groupId);
            if (parentSideChatsEnabled && destination.parent && !link) throw new Error(t("session_management.side_chat_parent_unavailable"));
            return createRouteSessionOnEngine(workspaceEndpoint, currentWorkspace.path?.trim() || undefined, link, {
              requireSideChatLink: parentSideChatsEnabled && Boolean(destination.parent),
            });
          }, (created) => {
            const current = usePendingConversationStore.getState().conversations[pending.id];
            if (current && destination.sectionId && projects.chatGroups) {
              linkCreatedChat(projects.chatGroups.scope, destination.sectionId, workspaceId, created.session.id);
            }
            if (current) publishCreatedConversation(current, created, agent, workspace?.displayNameResolved);
          }, applyCreatedConversationComputer);
        },
        onOpenRenameWorkspace: handleOpenRenameWorkspace,
        onRevealWorkspace: (id) => void handleRevealWorkspace(id),
        onOpenProjectSettings: projects.active && !checkDesktopRestriction({ restriction: "allowControlSettings" }) ? (workspaceId, groupId) => {
          navigate(workspaceSettingsRoute(workspaceId, projectSettingsPath(groupId)), { state: {
            workspaceId: sidebarActiveWorkspaceId, sessionId: connectSessionId, groupId: groupId ?? null,
            draftGroup: new URLSearchParams(location.search).get("draftGroup"),
          } });
        } : undefined,
        onMoveSessionToProject: projects.active ? handleMoveSessionToProject : undefined,
        onRetryWorkspace: (workspaceId) => reloadWorkspaceSessions(workspaceId),
        onForgetWorkspace: (id) => void handleForgetWorkspace(id),
        onOpenCreateWorkspace: handleOpenCreateWorkspace,
        onOpenSessionSearch: () => setSessionSearchOpen(true),
        onReorderWorkspaces: handleReorderWorkspaces,
      }}
      surface={surfaceProps}
      resolvePaneRuntime={resolvePaneRuntime}
      history={{
        canUndo: false,
        canRedo: false,
        busyAction: null,
        onUndo: () => {},
        onRedo: () => {},
      }}
      todos={todos}
      sessionLoadingById={(sessionId) => effectiveLoading && Boolean(sessionId && sessionId === selectedSessionId)}
      activePermission={activePermission}
      activePermissionSourceTitle={activePermissionSourceTitle}
      permissionReplyBusy={permissionReplyBusy}
      respondPermission={respondPermission}
      activeQuestion={activeQuestion}
      questionReplyBusy={questionReplyBusy}
      respondQuestion={respondQuestion}
      safeStringify={safeStringify}
      onRenameSession={opencodeClient ? renameSessionTitle : undefined}
      onDeleteSession={
        (client || cloudEngine) && selectedWorkspaceId
          ? async (sessionId, workspaceId) => {
              const owner = workspaces.find((workspace) => workspace.id === workspaceId
                && sessionsByWorkspaceId[workspace.id]?.some((session) => session.id === sessionId));
              const endpoint = owner ? endpointForWorkspace(owner) : null;
              if (!owner || !endpoint) throw new Error("The session's workspace is no longer connected.");
              if (parentSideChatsEnabled && (hasPendingSideChatCreation(workspaceId, [sessionId])
                || ownedSideChatsFor(workspaceId).childrenOf(sessionId).length)) {
                throw new Error(t("session_management.delete_parent_with_side_chats"));
              }
              await deleteRouteSession(endpoint, sessionId);
              if (parentSideChatsEnabled) useWorkbenchStore.getState().archiveTab({ workspaceId, sessionId });
              if (selectedWorkspaceId === workspaceId && selectedSessionId === sessionId) {
                navigateToWorkspaceSession(workspaceId);
              }
              await reloadWorkspaceSessions(workspaceId);
            }
          : undefined
      }
      onArchiveSession={opencodeClient ? handleArchiveSession : undefined}
      onArchiveSessions={opencodeClient ? async (sessions, archived) => { await archiveSessionsInWorkspaces(sessions, archived); } : undefined}
      statusBar={{
        reloadBusy: reloadCoordinator.reloadBusy,
        reloadError: reloadCoordinator.reloadError,
        openWorkConnectState: sessionMcpMaintenance,
        onOpenDiagnostics: () => handleOpenSettings(developerMode ? "/settings/debug" : "/settings/advanced/agent-access"),
      }}
      notFoundMessage={activityRouteActive || standingChatSlot || cloudChatRoute ? null : gatedRouteNotFoundMessage}
      mainContentTakeover={
        activityRouteActive ? null : appPage ? appPage.content : extensionsMainOpen ? (
          <SettingsSurface
            standaloneExtensions
            libraryHeaderActionsTarget={libraryHeaderActionsTarget}
            beginConnectedAppReturn={beginConnectedAppReturn}
            workspaceId={selectedWorkspaceId || undefined}
          />
        ) : standingChatSlot ? null : workspaceTakeover
      }
      mainContentTitle={appPage ? appPage.title : extensionsMainOpen ? t("settings.tab_extensions") : workspaceTakeover && !standingChatSlot ? "Cloud workspace" : undefined}
      mainContentHeaderActionsRef={extensionsMainOpen ? setLibraryHeaderActionsTarget
        : workspaceTakeover ? undefined
        : dashboardRouteActive ? setDashboardHeaderActionsTarget
        : automationsRouteActive ? setAutomationsHeaderActionsTarget
        : undefined}
      extensionsActive={extensionsMainOpen}
      onAccessibleTargetsChange={updatePaletteAccessibleTargets}
    />
    </ArtifactWindowHost>
    </CloudEngineCatalogContext.Provider>
      </CloudFileRenderer.Provider>
    </CloudCopyDestination.Provider>
    </ComputerAccessBridge>
    </SessionExtensionsProvider>
    </ConnectionCardResolverProvider>
    </PersonalAgentsProvider>
    {projectDialogOpen && projects.active && projects.homeId && <ProjectDialog
      homeId={projects.homeId}
      onClose={() => setProjectDialogOpen(false)}
      openGroup={(groupId) => {
        if (projects.homeId) openNewSessionDraft({ workspaceId: projects.homeId, groupId }, navigate);
      }}
    />}
    <CreateWorkspaceModal
      open={createWorkspaceOpen}
      onClose={() => {
        setCreateWorkspaceOpen(false);
        setCreateWorkspaceError(null);
      }}
      onConfirm={handleCreateWorkspace}
      onPickFolder={async () => singlePickedDirectory(await pickDirectory({ title: t("onboarding.authorize_folder") }))}
      submitting={createWorkspaceBusy}
      localError={createWorkspaceError}
      localDisabled={!platform.capabilities.nativeFilePicker}
      localDisabledReason={
        platform.capabilities.nativeFilePicker
          ? undefined
          : t("app.local_disabled_reason")
      }
    />
    <RenameWorkspaceModal
      open={renameWorkspaceId !== null}
      title={renameWorkspaceTitle}
      busy={renameWorkspaceBusy}
      canSave={!renameWorkspaceBusy && renameWorkspaceTitle.trim().length > 0}
      onClose={() => {
        if (renameWorkspaceBusy) return;
        setRenameWorkspaceId(null);
        setRenameWorkspaceTitle("");
      }}
      onSave={() => void handleSaveRenameWorkspace()}
      onTitleChange={setRenameWorkspaceTitle}
    />
    <CommandPalette
      engineClient={client}
      open={commandPaletteOpen}
      onClose={() => setCommandPaletteOpen(false)}
      developerMode={developerMode}
      projects={projects.active}
      onCreateNewSession={createNewChat}
      newSplitDisabledReason={parentSideChatsEnabled ? sideChatCreateDisabledReason : undefined}
      onCreateNewSplitSession={() => {
        if (selectedWorkspaceId) {
          void handleCreateSplitTaskInWorkspace(selectedWorkspaceId);
        }
      }}
      onOpenSession={(workspaceId, sessionId) => navigateToWorkspaceSession(workspaceId, sessionId)}
      currentSession={selectedSessionId ? { workspaceId: selectedWorkspaceId, sessionId: selectedSessionId } : null}
      secondarySession={paletteSecondarySession}
      onCloseSplitSession={paletteSecondarySession && canCloseSideChatPane(paletteSecondarySession, parentSideChatsEnabled) ? () => {
        if (!parentSideChatsEnabled) useWorkbenchStore.getState().setSplit(null);
        else closeSideChatPane(paletteSecondarySession, {
          parentSideChats: parentSideChatsEnabled, owned: ownedSideChatKeys?.has(workbenchSessionKey(paletteSecondarySession)), draftScope: sessionDraftScope,
        });
      } : undefined}
      onOpenSessionInSplit={(workspaceId, sessionId) => {
        const option = paletteSessionOptions.find((candidate) => (
          candidate.workspaceId === workspaceId && candidate.sessionId === sessionId
        ));
        const tab = {
          workspaceId,
          sessionId,
          title: option?.title,
          workspaceTitle: option?.workspaceTitle ?? workspaceId,
        };
        const workbench = useWorkbenchStore.getState();
        if (workbench.primary) workbench.openSideChatForOwner(workbench.primary, tab);
      }}
      onOpenSettings={(route) => handleOpenSettings(route ?? "/settings/general")}
      onOpenExtensions={(section) => handleOpenExtensions(section)}
      onToggleSidebar={toggleSidebar}
      onOpenAutomations={() => navigate(automationsRoute())}
      onOpenDashboard={() => navigate(dashboardRoute())}
      dashboardLabel={artifactsLabel}
      onCreateWorkspace={handleOpenCreateWorkspace}
      modelOptions={commandPaletteModelOptions(paletteModelCatalog, modelPicker.actionOptions)}
      selectedModel={paletteSelectedModel}
      selectedModelBehavior={paletteSelectedModelBehavior}
      onSelectModel={(next, behavior) => {
        applySessionRouteModelSelection(next, paletteTargetSessionId || null, behavior === undefined ? undefined : { value: behavior });
      }}
      accessibleTargets={paletteAccessibleTargets}
      onOpenAccessibleTarget={(target) => {
        try {
          window.dispatchEvent(new CustomEvent("openwork-open-accessible-target", { detail: target }));
        } catch {
        }
      }}
      onHideAccessibleTarget={(target) => {
        try {
          window.dispatchEvent(new CustomEvent("openwork-hide-accessible-target", { detail: target }));
        } catch {
        }
      }}
      sessions={paletteSessionOptions}
      sessionGroups={paletteActionGroups?.groups ?? []}
      assignmentKind={projects.active ? paletteActionWorkspaceId === projects.homeId ? "project" : "folder" : undefined}
      currentSessionForGroupMove={paletteDraftGroupMove ? { title: "this new task" } : paletteSessionTarget}
      currentSessionGroupId={currentSessionGroupId}
      onMoveCurrentSessionToGroup={handleMoveCurrentSessionToGroup}
      onCreateGroup={paletteActionWorkspaceId ? () => requestSessionDialog({ action: "create-group", workspaceId: paletteActionWorkspaceId }) : undefined}
      extraItems={[...currentSessionActionPaletteItems, ...appActionPaletteItems, ...(sessionFindPaletteItem ? [sessionFindPaletteItem] : []), sessionSearchPaletteItem, ...terminalPaletteItems, ...(checkDesktopRestriction({ restriction: "allowControlSettings" }) ? [] : [developerModePaletteItem]), diagnosticsCopyPaletteItem, diagnosticsExportPaletteItem, nextSessionTabPaletteItem, prevSessionTabPaletteItem, reloadConfigPaletteItem]}
      listAgents={listAgents}
      selectedAgent={selectedAgent}
      onSelectAgent={setSelectedAgent}
    />
    {archiveDialog}
    <SessionSearchDialog
      open={sessionSearchOpen}
      onClose={() => setSessionSearchOpen(false)}
      sessions={paletteSessionOptions}
      onOpenSession={(workspaceId, sessionId) => navigateToWorkspaceSession(workspaceId, sessionId)}
    />
    <ModelPickerModal
      open={modelPicker.open}
      options={modelPicker.options}
      knownOptions={modelPicker.knownOptions}
      organizationModelsEmpty={organizationModelsEmpty}
      organizationModelsSettingsUrl={organizationModelsSettingsUrl}

      query={modelPicker.query}
      setQuery={modelPicker.setQuery}
      subtitle={
        resolveModelAvailability(
          modelPickerSelection?.model
            ?? (modelPickerSessionId ? local.prefs.defaultModel : newTaskModel)
            ?? null,
        ).status === "unavailable"
          ? MODEL_PICKER_UNAVAILABLE_SUBTITLE
          : undefined
      }
      target={modelPickerSessionId ? "session" : "default"}
      currentBehaviorValue={modelPickerSelection
        ? modelPickerSelection.variant
        : modelPickerSessionId ? modelVariantValue : newTaskVariant}
      current={
        modelPickerSelection?.model
          ?? (modelPickerSessionId ? local.prefs.defaultModel : newTaskModel)
          ?? ({ providerID: "", modelID: "" } satisfies ModelRef)
      }
      onSelect={(next: ModelRef) => {
        applySessionRouteModelSelection(next, modelPickerSessionId);
        setModelPickerSessionId(null);
        modelPicker.setOpen(false);
      }}
      disabledProviders={disabledProviderIds}
      gatewayProviderIds={gatewayProviderIds}
      gatewayConnectProviders={gatewayConnectProviders}
      onConnectGatewayProvider={(provider) => { void handleConnectGatewayProvider(provider); }}
      onBehaviorChange={(model, value) => {
        if (modelPickerSessionId) {
          const store = useSessionModelStore.getState();
          store.setModel(modelPickerSessionId, model, value);
          store.setVariant(modelPickerSessionId, value);
        } else changeNewTaskModel(model, value);
      }}
      onToggleProvider={async (providerId, enable) => {
        if (!opencodeClient) return;
        try {
          const current = await readManagedDisabledProviders({
            opencodeClient,
            openworkClient: disabledProvidersEndpointClient,
            workspaceId: disabledProvidersWorkspaceId,
            workspaceType: disabledProvidersWorkspaceType,
          });
          const next = enable
            ? current.filter((id: string) => id !== providerId)
            : [...current, providerId];
          const result = await updateManagedDisabledProviders({
            opencodeClient,
            openworkClient: disabledProvidersEndpointClient,
            workspaceId: disabledProvidersWorkspaceId,
            workspaceType: disabledProvidersWorkspaceType,
            disabledProviders: next,
            markReloadRequired: () => {
              reloadCoordinator.markReloadRequired("config", {
                type: "config",
                name: "runtime-opencode-config.json",
                action: "updated",
              });
            },
          });
          setDisabledProviderIds(result.disabledProviders);
        } catch {}
      }}
      onOpenSettings={() => {
        modelPicker.setOpen(false);
        handleOpenProviderAuth();
      }}
      onClose={() => { modelPicker.setOpen(false); modelPicker.setRecentProviderIds(new Set()); setModelPickerSessionId(null); }}
      openWorkModelsEntitled={openWorkModelsEntitled}
      openWorkModelsSyncing={openWorkModelsSyncing}
      onRefreshOrganizationModels={refreshOrganizationModelAccess}
      catalogState={modelPicker.catalogState}
      restrictToCloud={restrictToCloudProviders}
    />
    </GatewayModelAccessProvider>
    </ModelPickerMediaContext.Provider>
    </WorkspaceProvider>
  );
}
