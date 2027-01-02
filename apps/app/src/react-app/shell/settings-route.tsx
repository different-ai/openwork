/** @jsxImportSource react */
import { GatewayProviderQuota } from "./gateway-provider-quota";
import { useChatEngineClient } from "@/react-app/domains/models/use-chat-engine-client";
import { usePersonalDefaultOptions } from "@/react-app/domains/models/use-pre-workspace-gateway-models";
import { cloudMcpModelContext } from "@/react-app/domains/connections/cloud-mcp-model-context";
import { newChatDefaultModel, orgDefaultModelForEngine } from "@/react-app/domains/models/org-default-model";
import { modelTitle } from "@/react-app/domains/models/model-catalog";
import { ChatModelContext } from "@/react-app/kernel/chat-model-context";
import { useChatModelSettingsValue } from "@/react-app/domains/cloud/use-chat-model-settings";
import { useSessionModelStore } from "@/react-app/domains/session/surface/session-model-store";
import { projectModelScope, setWorkspaceDefaultModel, useWorkspaceDefaultModel, workspaceModelScope } from "@/react-app/kernel/model-config";
import { workspaceDefaultModelPayload } from "@/react-app/kernel/workspace-default-model-sync";
import { useWorkspaceModelProfile } from "@/react-app/kernel/use-workspace-model-default";
import { useProviderListQuery } from "@/react-app/infra/provider-list-query";
import { useAutoAccess } from "@/react-app/domains/cloud/auto-access-ui";
import { freeAutoSwitchedOff } from "@/app/lib/inference-access";
import { openNewSessionDraft } from "@/react-app/domains/session/chat/new-session-destination";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Navigate, useLocation, useNavigate, useParams } from "react-router";
import { toast } from "@/components/ui/sonner";
import { denSessionUpdatedEvent, denSettingsChangedEvent } from "@/app/lib/den-session-events";

import {
  SUGGESTED_PLUGINS,
  filterOpenWorkExtensionCatalogForPlatform,
  resolveOpenWorkExtensionCatalogPlatform,
} from "@/app/constants";
import type { EnablementContext } from "@/app/enablement";
import { buildDiagnosticsBundleJson } from "@/app/lib/diagnostics-bundle";
import { createClient, unwrap } from "@/app/lib/opencode";
import {
  createOpenworkServerClient,
  isLoopbackOpenworkServerUrl,
  readOpenworkServerSettings,
  type OpenworkCloudMcpHealth,
  type OpenworkServerCapabilities,
  type OpenworkServerClient,
  type OpenworkWorkspaceInfo,
  type DesktopFreePreferences,
} from "@/app/lib/openwork-server";
import { saveFreePreference } from "@/react-app/domains/settings/state/free-preference";
import { buildOpenworkEnvRuntimeKey } from "@/app/lib/openwork-env-runtime";
import {
  collectAgentContextDiagnosticObservations,
  resolveOrganizationConnectionsProbe,
} from "@/app/lib/agent-context-diagnostics";
import {
  getInitialThemeMode,
  setThemeMode as setAppThemeMode,
  type ThemeMode,
} from "@/app/theme";
import type {
  Client,
  ProviderListItem,
  SettingsTab,
  WorkspaceConnectionState,
  WorkspaceDisplay,
  WorkspaceSessionGroup,
} from "@/app/types";
import { currentLocale, t, setLocale, type Language } from "@/i18n";
import { useModelPicker } from "@/react-app/domains/session/modals/use-model-picker";
import { GatewayModelAccessProvider } from "@/react-app/domains/connections/provider-auth/gateway-model-access";
import {
  type RouteWorkspace,
  type RouteSession,
  describeRouteError,
  getSessionStatus,
  isActiveSessionStatus,
  listRouteSessions,
  mapDesktopWorkspace,
  mergeRouteWorkspaces,
  orderRouteWorkspaces,
  readRouteSessionsWithRetry,
  toSessionGroups,
  workspaceLabel,
} from "@/react-app/shell/route-workspaces";
import {
  commitRouteWorkspaceSelection,
  createRouteRefreshLifecycle,
  mapRouteWorkspaceLoads,
  publishSettingsShellAndLoadHistory,
  routeWorkspaceSelectionCommitter,
} from "@/react-app/shell/route-refresh-control";
import { createConnectionsStore, useConnectionsStoreSnapshot } from "@/react-app/domains/connections/store";
import { cleanupOpenworkCloudMcpAfterSignOut } from "@/react-app/domains/connections/cloud-mcp-reconciler";
import { useOrgMcpConnections, type OrgMcpConnectionReady } from "@/react-app/domains/connections/use-org-mcp-connections";
import { createOpenworkServerStore, useOpenworkServerStoreSnapshot } from "@/react-app/domains/connections/openwork-server-store";
import {
  connectGatewayProvider,
  GATEWAY_CONNECT_TIMEOUT_MESSAGE,
  gatewayConnectProviderKey,
  isLiveGatewaySetConnected,
  isPendingGatewaySignInConnected,
  type GatewayConnectProvider,
  resolveGatewayProviderIds,
  resolveLiveGatewayImportedProviders,
  resolvePendingGatewaySignIns,
} from "@/react-app/domains/connections/provider-auth/cloud-provider-config";
import { resyncAfterGatewaySignIn } from "@/react-app/domains/connections/provider-auth/live-provider-sync";
import { createProviderAuthStore, useProviderAuthStoreSnapshot } from "@/react-app/domains/connections/provider-auth/store";
import ProviderAuthModal, { PROVIDER_LABELS } from "@/react-app/domains/connections/provider-auth/provider-auth-modal";
import { keylessProviderIds } from "@/react-app/domains/connections/provider-auth/provider-policy";
import ConnectionsModals from "@/react-app/domains/connections/modals";
import { ProviderAudiencePicker } from "./provider-audience-picker";
import { CloudModelSettings } from "@/react-app/shell/cloud-model-settings";
import { useHostedWebRuntime } from "@/react-app/kernel/hosted-web-runtime";
import { AiSettingsView } from "@/react-app/domains/settings/pages/ai-view";
import { ORG_OPENWORK_MODELS_PROVIDER_ID, planOpenWorkModelsRow } from "@/react-app/domains/settings/pages/openwork-models-row";
import { useProviderAccounts } from "@/react-app/infra/provider-accounts";
import { deviceProviders, useLocalProviderEngineStates } from "@/react-app/domains/connections/provider-auth/local-provider-engine-state";
import { captureAnalyticsEvent } from "@/app/lib/analytics";
import { personalTestSummary, type PersonalTestReceipt } from "@/react-app/design-system/personal-provider-test";
import { LocalModelsBlocked, OllamaConfig } from "@/react-app/domains/settings/ollama-config";
import "@/react-app/domains/settings/browser-extension-config";
import { useSettingsExtensionController } from "@/react-app/domains/settings/settings-extension-controller";
import { buildExtensionItems } from "@/react-app/domains/settings/extension-items";
import { isOpenWorkExtensionEnabled, OPENWORK_EXTENSION_STATE_CHANGED } from "@/react-app/domains/settings/extension-state";
import { PreferencesView } from "@/react-app/domains/settings/pages/preferences-view";
import { GeneralSettingsView } from "@/react-app/domains/settings/pages/general-view";
import { OpencodeConnectionsImport } from "@/react-app/domains/connections/opencode-connections-import";
import { ProjectSettingsView } from "@/react-app/domains/settings/pages/project-settings-view";
import { AuthorizedFoldersPanel } from "@/react-app/domains/settings/panels/authorized-folders-panel";
import { SandboxPanel } from "@/react-app/domains/settings/panels/sandbox-panel";
import { EffectivePermissionsPanel } from "@/react-app/domains/settings/panels/effective-permissions-panel";
import { SettingsNotice, SettingsStack } from "@/react-app/domains/settings/settings-section";
import { SETTINGS_DISCOVERY_TIMEOUT_MS, settingsWorkspaceState, type WorkspaceRegistryState } from "@/react-app/domains/settings/state/workspace-discovery";
import { SETTINGS_FIND_LABEL } from "@/react-app/domains/settings/find/settings-find";
import { useSettingsFindStore } from "@/react-app/domains/settings/find/settings-find-store";
import { AdvancedView } from "@/react-app/domains/settings/pages/advanced-view";
import { ClaudeImportView } from "@/react-app/domains/settings/pages/claude-import-view";
import { AppearanceView } from "@/react-app/domains/settings/pages/appearance-view";
import { useChatProjects } from "./use-chat-projects";
import { cloudWorkspaceConnection } from "./cloud-workspace-connection";
import { useCloudProjectEndpoint } from "./cloud-projects";
import { useSettingsProject } from "./use-settings-project";
import { newChatWorkspace } from "@/react-app/domains/session/sidebar/chat-projects";
import { KeyboardShortcutsView } from "@/react-app/domains/settings/pages/keyboard-shortcuts-view";
import { ComputerUseView } from "@/react-app/domains/settings/pages/computer-use-view";
import { PrivateValues, RememberedFileSends, RememberedFileSharing } from "@/react-app/domains/settings/pages/computer-use-view";
import { DevicesView } from "@/react-app/domains/settings/pages/devices-view";
import { ComputerSharingSection } from "@/react-app/domains/devices/computer-sharing-section";
import { useOrgFeature, useOrgFeatureState } from "@/react-app/domains/cloud/use-org-feature";
import { createClientV2, isOpencodeV2Client } from "@/app/lib/opencode-v2-adapter";
import { useCloudChatAccess, useDesktopFeature } from "@/react-app/domains/session/status/use-desktop-feature";
import { useRemoteHelperScope } from "@/react-app/domains/session/remote-threads/use-remote-helper-scope";
import { CloudAccountView, DenSignedOutPanel } from "@/react-app/domains/settings/pages/cloud-account-view";
import {
  connectPluginsForComposer,
  EMPTY_CONNECT_CAPABILITY_INVENTORY,
  type ConnectCapabilityInventory,
} from "@/react-app/domains/session/surface/connect-capability-inventory";
import {
  CLOUD_INVENTORY_CHANGED_EVENT,
  loadConnectCapabilities,
  readCachedConnectCapabilities,
} from "@/react-app/domains/connections/cloud-inventory-cache";
import { createOpaqueDiagnosticsScopeKey } from "@/react-app/domains/settings/pages/agent-context-diagnostics-section";
import { CloudProvidersView } from "@/react-app/domains/settings/pages/cloud-providers-view";
import { GatewayUsageSettingsView } from "@/react-app/domains/cloud/gateway-usage-panel";
import { DebugView } from "@/react-app/domains/settings/pages/debug-view";
import { EnvironmentView } from "@/react-app/domains/settings/pages/environment-view";
import { ExtensionsView, sectionForFilter, type ExtensionsSection } from "@/react-app/domains/settings/pages/extensions-view";
import { McpView } from "@/react-app/domains/settings/pages/mcp-view";
import { buildLibraryModelProviders } from "@/react-app/shell/library-model-providers";
import { RecoveryView } from "@/react-app/domains/settings/pages/recovery-view";
import { UpdatesView } from "@/react-app/domains/settings/pages/updates-view";
import { useDebugViewModel } from "@/react-app/domains/settings/state/debug-view-model";
import { useDesktopUpdater } from "@/react-app/domains/settings/state/desktop-updater-provider";
import { CloudSessionProvider, useCloudSession } from "@/react-app/domains/settings/cloud/cloud-session-provider";
import { useDenSession } from "@/react-app/domains/settings/cloud/use-den-session";
import { useDeviceProviderShareFlow } from "@/react-app/domains/settings/provider-share/use-device-provider-share-flow";
import { useControlAction, type OpenworkControlAction } from "./control/control-provider";
import { useBootState } from "./boot-state";
import { SettingsShell } from "@/react-app/domains/settings/shell/settings-shell";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { createExtensionsStore, useExtensionsStoreSnapshot } from "@/react-app/domains/settings/state/extensions-store";
import { usePlatform } from "@/react-app/kernel/platform";
import { useLocal } from "@/react-app/kernel/local-provider";
import {
  openworkServerInfo,
  openworkServerRestart,
  engineStart,
  resolveWorkspaceListSelectedId,
  workspaceBootstrap,
  workspaceForget,
  workspaceSetRuntimeActive,
  workspaceSetSelected,
  readDesktopDistributionInfo,
  type WorkspaceInfo,
  type WorkspaceList,
  revealDesktopItemInDir,
} from "@/app/lib/desktop";
import {
  SETTINGS_TAB_WITHOUT_CONTROL,
  desktopRestrictionNotice,
  isDesktopProviderBlocked,
  isSettingsTabAllowed,
} from "@/app/cloud/desktop-app-restrictions";
import { useCloudSignIn } from "@/react-app/domains/cloud/sign-in-return";
import { useCheckDesktopRestriction, useDesktopConfig } from "@/react-app/domains/cloud/desktop-config-provider";
import { useRestrictionNotice } from "@/react-app/domains/cloud/restriction-notice-provider";
import { useCloudProviderAutoSync } from "@/react-app/domains/cloud/use-cloud-provider-auto-sync";
import {
  hasOpenWorkModelsAvailable,
  shouldShowOpenWorkModelsSyncing,
} from "@/react-app/domains/cloud/openwork-models-promo";
import {
  isDesktopRuntime,
  isElectronRuntime,
  isMacPlatform,
  normalizeDirectoryPath,
  resolveModelDisplayName,
  resolveProviderDisplayName,
  safeStringify,
} from "@/app/utils";
import { RenameWorkspaceModal } from "@/react-app/domains/workspace/rename-workspace-modal";
import { ModelPickerModal } from "@/react-app/domains/session/modals/model-picker-modal";
import type { ModelRef } from "@/app/types";
import { workspaceSwatchColor } from "@/react-app/domains/session/sidebar/utils";
import { recordInspectorEvent } from "../../app/lib/app-inspector";
import {
  ensureDesktopLocalOpenworkConnection,
  shouldAttemptDesktopLocalReconnect,
} from "./desktop-local-openwork";
import { reloadEngineWithDesktopFallback } from "./engine-reload-escalation";
import { resolveOpenworkConnection } from "./openwork-connection";
import { abortSessionSafe, listCommands } from "@/app/lib/opencode-session";
import { notifyAlert } from "./notifications";
import { useReloadCoordinator } from "./reload-coordinator";
import { CommandPalette, type PaletteItem } from "./command-palette";
import { applyDefaultModelPreference } from "./command-palette-models";
import { buildCommandPaletteSessions } from "./command-palette-sessions";
import { useCommandPaletteShortcut, useNewSessionShortcut } from "./use-shell-shortcuts";
import { buildFeedbackUrl } from "@/app/lib/feedback";
import { getDenInferenceUrl, isDenOrgAdminRole, readDenSettings, type DenSettings } from "@/app/lib/den";
import { denDashboardUrl } from "@/app/lib/den-dashboard-links";
import { useOpenOrganizationPage } from "@/react-app/infra/organization-navigation";
import { readActiveWorkspaceId, writeActiveWorkspaceId } from "./session-memory";
import { useUiStateStore } from "./ui-state-store";
import {
  automationsRoute,
  globalExtensionsRoute,
  projectSettingsPath,
  projectSettingsReturnRoute,
  settingsReturnRoute,
  workspaceExtensionsRoute,
  workspaceSessionRoute,
  workspaceSettingsRoute,
} from "./workspace-routes";
import { getReactQueryClient } from "@/react-app/infra/query-client";
import { refreshProviderListQueries } from "@/react-app/infra/provider-list-query";
import {
  createWorkspaceServerClientResolver,
  useWorkspaceServerClient,
} from "@/react-app/infra/workspace-server-client";
import { resolveEngineRootEndpoint } from "@/app/lib/workspace-endpoint";
import {
  buildLocalProviderInstallPatch,
  buildLocalProviderSyncPatch,
  type LocalProviderInstallInput,
  type LocalProviderSyncInput,
} from "@/react-app/domains/settings/openai-image-extension";
import {
  libraryAgentsFromOpencode,
  libraryCommandsFromSlashOptions,
  type LibraryAgentItem,
  type LibraryCommandItem,
} from "@/react-app/domains/settings/library";

const ROUTE_OPENWORK_CAPABILITIES: OpenworkServerCapabilities = {
  skills: { read: true, write: true, source: "openwork" },
  plugins: { read: true, write: true },
  mcp: { read: true, write: true },
  commands: { read: true, write: true },
  config: { read: true, write: true },
};

async function reloadEngineOrRestartDesktop(
  client: Pick<OpenworkServerClient, "reloadEngine">,
  workspaceId: string,
  afterRestart?: () => Promise<void>,
): Promise<void> {
  const { restartedEngine } = await reloadEngineWithDesktopFallback(client, workspaceId);
  if (restartedEngine) {
    await afterRestart?.();
  }
}

function isOpenWorkCloudProvider(provider: {
  providerId?: string | null;
  source?: string | null;
  sourceProviderId?: string | null;
}) {
  return [provider.providerId, provider.source, provider.sourceProviderId].some(
    (value) => value?.trim().toLowerCase() === "openwork",
  );
}

function reconcileSelectedWorkspaceId(
  currentId: string,
  serverList: { activeId?: string | null },
  desktopList: WorkspaceList | null,
  workspaces: RouteWorkspace[],
) {
  const current = currentId.trim();
  const serverIds = new Set(workspaces.map((workspace) => workspace.id));
  if (current && serverIds.has(current)) return current;

  const desktopSelectedId = resolveWorkspaceListSelectedId(desktopList);
  const desktopSelected = desktopSelectedId
    ? desktopList?.workspaces?.find((workspace) => workspace.id === desktopSelectedId)
    : null;
  const currentDesktop = current
    ? desktopList?.workspaces?.find((workspace) => workspace.id === current)
    : null;
  const selectedPath = normalizeDirectoryPath((currentDesktop ?? desktopSelected)?.path ?? "");

  if (selectedPath) {
    const pathMatch = workspaces.find(
      (workspace) => normalizeDirectoryPath(workspace.path ?? "") === selectedPath,
    );
    if (pathMatch) return pathMatch.id;
  }

  return serverList.activeId?.trim() || desktopSelectedId || workspaces[0]?.id || "";
}

const SETTINGS_HIDE_TITLEBAR_KEY = "openwork.react.settings.hide-titlebar";

export function parseSettingsPath(pathname: string): {
  tab: SettingsTab;
  redirectPath: string | null;
  advancedSection?: string;
  extensionsSection?: ExtensionsSection;
  extensionDetailId?: string;
  projectGroupId?: string;
} {
  const trimmed = pathname
    .replace(/^\/workspace\/[^/]+\/settings\/?/, "")
    .replace(/^\/settings\/?/, "")
    .replace(/^\/+|\/+$/g, "");
  if (!trimmed) {
    return { tab: "general", redirectPath: "general" };
  }

  const [head, tail] = trimmed.split("/");
  switch (head) {
    case "general":
    case "ai":
    case "ollama":
    case "preferences":
    case "permissions":
    case "appearance":
    case "shortcuts":
    case "computer":
    case "devices":
    case "environment":
    case "updates":
    case "debug":
    case "import":
      return { tab: head, redirectPath: null };
    case "project":
      return { tab: "project", redirectPath: null, projectGroupId: tail ? decodeURIComponent(tail) : undefined };
    case "advanced":
      return { tab: "advanced", redirectPath: null, advancedSection: tail };
    case "cloud-account":
    case "cloud-providers":
    case "usage":
      return { tab: head, redirectPath: null };
    case "connect":
      return { tab: "extensions", redirectPath: "extensions", extensionsSection: "all" };
    case "recovery":
      return { tab: "advanced", redirectPath: "advanced" };
    case "skills":
      return { tab: "extensions", redirectPath: "extensions/skills", extensionsSection: "skills" };
    case "mcp":
      return { tab: "extensions", redirectPath: "extensions/mcps", extensionsSection: "mcps" };
    case "cloud-marketplaces":
      return { tab: "extensions", redirectPath: "extensions", extensionsSection: "all" };
    case "den":
    case "cloud-workers":
      return { tab: "cloud-account", redirectPath: "cloud-account" };
    case "extensions":
      if (tail === "mcp") return { tab: "extensions", redirectPath: "extensions/mcps", extensionsSection: "mcps" };
      if (
        tail === "apps"
        || tail === "connections"
        || tail === "mcps"
        || tail === "skills"
        || tail === "commands"
        || tail === "agents"
        || tail === "plugins"
        || tail === "models"
        || tail === "needs-sign-in"
        || tail === "needs-admin-setup"
        || tail === "ready"
      ) {
        return { tab: "extensions", redirectPath: null, extensionsSection: tail };
      }
      if (tail) {
        return {
          tab: "extensions",
          redirectPath: null,
          extensionsSection: "all",
          extensionDetailId: decodeURIComponent(tail),
        };
      }
      return { tab: "extensions", redirectPath: null, extensionsSection: "all" };
    default:
      return { tab: "general", redirectPath: "general" };
  }
}

export function parseExtensionsPath(pathname: string): ReturnType<typeof parseSettingsPath> {
  const extensionPath = pathname
    .replace(/^\/workspace\/[^/]+\/extensions\/?/, "")
    .replace(/^\/extensions\/?/, "")
    .replace(/^\/+|\/+$/g, "");
  return parseSettingsPath(`/settings/extensions${extensionPath ? `/${extensionPath}` : ""}`);
}

function readStoredBoolean(key: string, fallback: boolean) {
  if (typeof window === "undefined") return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    if (raw == null) return fallback;
    return raw === "1";
  } catch {
    return fallback;
  }
}

function writeStoredBoolean(key: string, value: boolean) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, value ? "1" : "0");
  } catch {
  }
}

function readNavigationWorkspaceId(state: unknown): string | null {
  if (!state || typeof state !== "object") return null;
  const value = (state as { workspaceId?: unknown }).workspaceId;
  return typeof value === "string" ? value.trim() || null : null;
}

function readNavigationSessionId(state: unknown): string | null {
  if (!state || typeof state !== "object") return null;
  const value = (state as { sessionId?: unknown }).sessionId;
  return typeof value === "string" ? value.trim() || null : null;
}

function readNavigationGroup(state: unknown, key: "groupId" | "draftGroup"): string | null | undefined {
  const value: unknown = state && typeof state === "object" ? Reflect.get(state, key) : undefined;
  return value === null || typeof value === "string" ? value : undefined;
}

export function settingsDeveloperModePaletteItem(
  developerMode: boolean,
  action: () => void,
): PaletteItem {
  return {
    id: "developer-mode.toggle",
    title: developerMode ? t("settings.disable_developer_mode") : t("settings.enable_developer_mode"),
    detail: t("settings.developer_mode_desc"),
    meta: developerMode ? "On" : "Off",
    searchText: "developer dev mode debug diagnostics toggle enable disable",
    action,
  };
}

function findSessionWorkspaceId(
  sessionId: string | null,
  entries: Array<{ workspaceId: string; sessions: any[] }>,
) {
  const id = sessionId?.trim();
  if (!id) return null;
  return entries.find((entry) => entry.sessions.some((session) => session?.id === id))?.workspaceId ?? null;
}

export function settingsPathForRoute(route: ReturnType<typeof parseSettingsPath>) {
  if (route.tab === "advanced" && route.advancedSection) return `advanced/${route.advancedSection}`;
  if (route.tab === "project") return projectSettingsPath(route.projectGroupId);
  if (route.tab === "extensions" && route.extensionDetailId) {
    return `extensions/${encodeURIComponent(route.extensionDetailId)}`;
  }
  if (route.tab === "extensions" && route.extensionsSection && route.extensionsSection !== "all") {
    return `extensions/${route.extensionsSection}`;
  }
  return route.tab;
}

export function extensionsPathForRoute(route: ReturnType<typeof parseSettingsPath>) {
  if (route.extensionDetailId) {
    return encodeURIComponent(route.extensionDetailId);
  }
  if (route.extensionsSection && route.extensionsSection !== "all") {
    return route.extensionsSection;
  }
  return "";
}

export type SettingsSurfaceProps = {
  embedded?: boolean;
  standaloneExtensions?: boolean;
  libraryHeaderActionsTarget?: HTMLDivElement | null;
  beginConnectedAppReturn?: () => OrgMcpConnectionReady | undefined;
  initialPath?: string;
  workspaceId?: string;
  onClose?: () => void;
};

function PermissionsRouteStart() {
  const marked = useRef(false);
  const markStart = useCallback((element: HTMLSpanElement | null) => {
    if (!element || marked.current) return;
    marked.current = true;
    performance.mark("openwork:permissions:route-start");
  }, []);
  return <span hidden ref={markStart} />;
}

function DevicesSettingsPanel() {
  const computersEnabled = useOrgFeature("computers");
  const cloudChats = useOrgFeatureState("cloudChats", { active: computersEnabled });
  return <DevicesView computersEnabled={computersEnabled} cloudChatsEnabled={cloudChats.resolved && cloudChats.enabled} SharingSection={ComputerSharingSection} />;
}

function SettingsRouteContent(props: SettingsSurfaceProps = {}) {
  const navigate = useNavigate();
  const toggleSidebar = useUiStateStore((state) => state.toggleSidebar);
  const location = useLocation();
  const params = useParams<{ workspaceId?: string; sessionId?: string }>();
  const routeWorkspaceId = props.workspaceId?.trim() || params.workspaceId?.trim() || "";
  const routeWorkspaceIdRef = useRef(routeWorkspaceId);
  routeWorkspaceIdRef.current = routeWorkspaceId;
  const local = useLocal();
  const platform = usePlatform();
  const pushToTalkEnabled = useDesktopFeature("dictationPushToTalk");
  const checkDesktopRestriction = useCheckDesktopRestriction();
  const signInToCloud = useCloudSignIn();
  const localConnectorSharing = useDesktopFeature("localConnectorSharing");
  const credentialHealthEnabled = useDesktopFeature("modelCredentialHealth");
  const hostedRuntime = useHostedWebRuntime();
  const restrictionNotice = useRestrictionNotice();
  const desktopConfig = useDesktopConfig();
  const reloadCoordinator = useReloadCoordinator();
  const [pane, setPane] = useState(() => ({ paths: [props.initialPath ?? "general"], index: 0 }));
  const embeddedPath = pane.paths[pane.index];
  const setEmbeddedPath = useCallback((path: string) => {
    setPane(current => current.paths[current.index] === path ? current : {
      paths: [...current.paths.slice(0, current.index + 1), path],
      index: current.index + 1,
    });
  }, []);
  const route = props.embedded
    ? parseSettingsPath(`/settings/${embeddedPath}`)
    : props.standaloneExtensions
      ? parseExtensionsPath(location.pathname)
      : parseSettingsPath(location.pathname);
  const navigationWorkspaceId = readNavigationWorkspaceId(location.state);
  const navigationSessionId = readNavigationSessionId(location.state);
  const onboardingImprovement = useDesktopFeature("onboardingImprovement");
  const cloudChats = useCloudChatAccess(useRemoteHelperScope()).enabled;
  const requestedAdd = props.standaloneExtensions ? new URLSearchParams(location.search).get("add") : null;

  const permissionsTabRef = useRef(route.tab === "permissions");
  permissionsTabRef.current = route.tab === "permissions";
  const [loading, setLoading] = useState(true);
  const [workspaceRegistry, setWorkspaceRegistry] = useState<WorkspaceRegistryState>("pending");
  const [discoveryDeadlineReached, setDiscoveryDeadlineReached] = useState(false);
  const [discoveryRetry, setDiscoveryRetry] = useState(0);
  const [workspaces, setWorkspaces] = useState<RouteWorkspace[]>([]);
  const [sessionsByWorkspaceId, setSessionsByWorkspaceId] = useState<Record<string, RouteSession[]>>({});
  const [errorsByWorkspaceId, setErrorsByWorkspaceId] = useState<Record<string, string | null>>({});
  const [workspaceConnectionOverrides, setWorkspaceConnectionOverrides] = useState<Record<string, WorkspaceConnectionState>>({});
  const [legacySelectedWorkspaceId, setLegacySelectedWorkspaceId] = useState(() => navigationWorkspaceId ?? readActiveWorkspaceId() ?? "");
  const selectedWorkspaceId = routeWorkspaceId || legacySelectedWorkspaceId;
  const [returnToModels, setReturnToModels] = useState(false);
  const settingsTabBlocked = !props.standaloneExtensions
    && !isSettingsTabAllowed({ tab: route.tab, checkRestriction: checkDesktopRestriction });

  useEffect(() => {
    if (!props.embedded) return;
    if (route.redirectPath) {
      setEmbeddedPath(route.redirectPath);
      return;
    }
    if (settingsTabBlocked) setEmbeddedPath(SETTINGS_TAB_WITHOUT_CONTROL);
  }, [props.embedded, route.redirectPath, settingsTabBlocked]);

  const navigateSettingsPath = useCallback((path: string) => {
    if (props.embedded) {
      setEmbeddedPath(path);
      return;
    }
    if (props.standaloneExtensions && (path === "extensions" || path.startsWith("extensions/"))) {
      const extensionPath = path.replace(/^extensions\/?/, "");
      navigate(
        selectedWorkspaceId
          ? workspaceExtensionsRoute(selectedWorkspaceId, extensionPath)
          : globalExtensionsRoute(extensionPath),
        { state: location.state },
      );
      return;
    }
    navigate(
      selectedWorkspaceId ? workspaceSettingsRoute(selectedWorkspaceId, path) : `/settings/${path}`,
      { state: location.state },
    );
  }, [location.state, navigate, props.embedded, props.standaloneExtensions, selectedWorkspaceId]);
  const [baseUrl, setBaseUrl] = useState("");
  const [token, setToken] = useState("");
  const [openworkClient, setOpenworkClient] = useState<OpenworkServerClient | null>(null);
  const [activeClient, setActiveClient] = useState<Client | null>(null);
  const [busy, setBusy] = useState(false);
  const [busyLabel, setBusyLabel] = useState<string | null>(null);
  const workspacesRef = useRef<RouteWorkspace[]>([]);
  const lastRequestedRouteWorkspaceIdRef = useRef("");
  const refreshLifecycleRef = useRef(createRouteRefreshLifecycle());
  const serverActiveWorkspaceIdRef = useRef("");
  const reconnectAttemptedWorkspaceIdRef = useRef("");
  const refreshMcpServersRef = useRef<(() => void | Promise<void>) | null>(null);
  const notifyMcpReloadingRef = useRef<(() => void) | null>(null);
  const pollMcpServersAfterReloadRef = useRef<(() => void | Promise<void>) | null>(null);
  const [providers, setProviders] = useState<ProviderListItem[]>([]);
  const [providerDefaults, setProviderDefaults] = useState<Record<string, string>>({});
  const [providerConnectedIds, setProviderConnectedIds] = useState<string[]>([]);
  const [disabledProviders, setDisabledProviders] = useState<string[]>([]);
  const [developerMode, setDeveloperMode] = useState(() => {
    if (typeof window === "undefined") return false;
    return window.localStorage.getItem("openwork.developerMode") === "1";
  });
  const toggleDeveloperMode = useCallback(() => {
    setDeveloperMode((current) => {
      const next = !current;
      try { window.localStorage.setItem("openwork.developerMode", next ? "1" : "0"); } catch {}
      return next;
    });
  }, []);
  const [themeMode, setThemeModeState] = useState<ThemeMode>(getInitialThemeMode);
  const [hideTitlebar, setHideTitlebar] = useState(() => readStoredBoolean(SETTINGS_HIDE_TITLEBAR_KEY, false));
  const [configActionStatus, setConfigActionStatus] = useState<string | null>(null);
  const [enablingProviderId, setEnablingProviderId] = useState<string | null>(null);
  const [permissionsRefreshToken, setPermissionsRefreshToken] = useState(0);
  const [revealConfigBusy, setRevealConfigBusy] = useState(false);
  const [resetConfigBusy, setResetConfigBusy] = useState(false);
  const [renameWorkspaceId, setRenameWorkspaceId] = useState<string | null>(null);
  const [renameWorkspaceTitle, setRenameWorkspaceTitle] = useState("");
  const [renameWorkspaceBusy, setRenameWorkspaceBusy] = useState(false);
  const [autoCompactContext, setAutoCompactContext] = useState(true);
  const [autoCompactContextBusy, setAutoCompactContextBusy] = useState(false);
  const [autoCompactContextEditable, setAutoCompactContextEditable] = useState(false);
  const [localProviderBusy, setLocalProviderBusy] = useState(false);
  const [localProviderStatus, setLocalProviderStatus] = useState<string | null>(null);
  const [localProviderError, setLocalProviderError] = useState<string | null>(null);
  const [extensionStateVersion, setExtensionStateVersion] = useState(0);
  const [userEnvKeys, setUserEnvKeys] = useState<string[]>([]);
  const [cloudMcpHealthResult, setCloudMcpHealthResult] = useState<{
    workspaceId: string;
    health: OpenworkCloudMcpHealth;
  } | null>(null);
  const emptyWorkspaceDisplay = useMemo<WorkspaceDisplay>(
    () => ({
      id: "",
      name: t("session.workspace_fallback"),
      path: "",
      preset: "starter",
      workspaceType: "local",
    }),
    [],
  );

  const routeStateRef = useRef({
    checkDesktopRestriction,
    chatDefaultsEnabled: Boolean(desktopConfig.config.chatModelDefaults),
    activeClient: null as Client | null,
    providerClient: activeClient,
    providerBaseUrl: "",
    selectedWorkspaceId: "",
    selectedWorkspaceRoot: "",
    selectedWorkspaceType: "local" as const,
    runtimeWorkspaceId: null as string | null,
    openworkServerClient: null as OpenworkServerClient | null,
    selectedWorkspaceOpenworkClient: null as OpenworkServerClient | null,
    openworkServerStatus: "disconnected" as "connected" | "disconnected",
    openworkServerCapabilities: null as OpenworkServerCapabilities | null,
    selectedWorkspaceDisplay: emptyWorkspaceDisplay as WorkspaceDisplay,
    providerItems: [] as ProviderListItem[],
    providerDefaults: {} as Record<string, string>,
    providerConnectedIds: [] as string[],
    disabledProviders: [] as string[],
    developerMode: false,
  });

  const selectedWorkspace = useMemo(
    () => workspaces.find((workspace) => workspace.id === selectedWorkspaceId) ?? (selectedWorkspaceId ? null : workspaces[0] ?? null),
    [selectedWorkspaceId, workspaces],
  );
  const workspaceConnectionStateById: Record<string, WorkspaceConnectionState> = workspaceConnectionOverrides;
  const selectedWorkspaceRoot = selectedWorkspace?.path?.trim() || "";
  const selectedWorkspaceDisplay = useMemo<WorkspaceDisplay>(
    () =>
      selectedWorkspace
        ? {
            id: selectedWorkspace.id,
            name: selectedWorkspace.name ?? selectedWorkspace.displayNameResolved,
            path: selectedWorkspace.path ?? "",
            preset: "starter",
            workspaceType: selectedWorkspace.workspaceType ?? "local",
            displayName: selectedWorkspace.displayNameResolved,
          }
        : emptyWorkspaceDisplay,
    [emptyWorkspaceDisplay, selectedWorkspace],
  );
  const cloudEngine = hostedRuntime === "cloud";
  const workspaceServerClientResolver = useMemo(
    () => createWorkspaceServerClientResolver({ baseUrl, token, cloudEngine }),
    [baseUrl, token, cloudEngine],
  );
  const workspaceSelectionCommitRef = useRef<(workspaceId: string) => Promise<void>>(async () => undefined);
  workspaceSelectionCommitRef.current = async (workspaceId) => {
    await commitRouteWorkspaceSelection({
      workspaceId,
      desktopRuntime: isDesktopRuntime(),
      setDesktopSelected: workspaceSetSelected,
      setDesktopRuntimeActive: workspaceSetRuntimeActive,
      activateWorkspace: async (selectedId) => {
        const workspace = workspacesRef.current.find((item) => item.id === selectedId) ?? null;
        const endpoint = workspaceServerClientResolver(workspace);
        if (!endpoint) throw new Error(`Workspace endpoint unavailable for ${selectedId}.`);
        if (workspace?.workspaceType === "local" && serverActiveWorkspaceIdRef.current === selectedId) return;
        const registry = openworkClient?.baseUrl === endpoint.baseUrl ? openworkClient : endpoint.client;
        await registry?.activateWorkspace(endpoint.workspaceId, { persist: true });
        if (workspace?.workspaceType === "local") serverActiveWorkspaceIdRef.current = selectedId;
      },
    });
  };
  const selectedWorkspaceEndpoint = useWorkspaceServerClient(selectedWorkspace, { baseUrl, token, cloudEngine });
  const engineRootEndpoint = useMemo(
    () => (isDesktopRuntime() && !loading && workspaces.length === 0
      ? resolveEngineRootEndpoint({ baseUrl, token })
      : null),
    [baseUrl, loading, token, workspaces.length],
  );
  const opencodeBaseUrl = selectedWorkspaceEndpoint?.opencodeBaseUrl ?? engineRootEndpoint?.opencodeBaseUrl ?? "";

  const opencodeClient = useMemo(() => {
    if (!selectedWorkspaceEndpoint) {
      return engineRootEndpoint
        ? createClient(engineRootEndpoint.opencodeBaseUrl, undefined, { token: engineRootEndpoint.token, mode: "openwork" })
        : null;
    }
    if (!selectedWorkspaceEndpoint.token) return null;
    if (!selectedWorkspaceEndpoint.client) return createClientV2(selectedWorkspaceEndpoint.opencodeBaseUrl, undefined, { token: selectedWorkspaceEndpoint.token });
    return createClient(
      selectedWorkspaceEndpoint.opencodeBaseUrl,
      selectedWorkspaceRoot || undefined,
      {
        token: selectedWorkspaceEndpoint.token,
        mode: "openwork",
      },
    );
  }, [engineRootEndpoint, selectedWorkspaceEndpoint, selectedWorkspaceRoot]);

  const chatEngine = useChatEngineClient({
    endpoint: selectedWorkspaceEndpoint,
    engineRoot: engineRootEndpoint,
    serverClient: openworkClient,
    workspaceRoot: selectedWorkspaceRoot,
    fallback: { client: opencodeClient, baseUrl: opencodeBaseUrl },
  });

  routeStateRef.current = {
    checkDesktopRestriction,
    chatDefaultsEnabled: Boolean(desktopConfig.config.chatModelDefaults),
    activeClient,
    providerClient: chatEngine.client,
    providerBaseUrl: chatEngine.baseUrl,
    selectedWorkspaceId,
    selectedWorkspaceRoot,
    selectedWorkspaceType: selectedWorkspace?.workspaceType ?? "local",
    runtimeWorkspaceId: selectedWorkspace?.id ?? null,
    openworkServerClient: openworkClient,
    selectedWorkspaceOpenworkClient: openworkClient,
    openworkServerStatus: openworkClient ? "connected" : "disconnected",
    openworkServerCapabilities: openworkClient ? ROUTE_OPENWORK_CAPABILITIES : null,
    selectedWorkspaceDisplay,
    providerItems: providers,
    providerDefaults,
    providerConnectedIds,
    disabledProviders,
    developerMode,
  };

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

  const openworkServerStore = useMemo(
    () =>
      createOpenworkServerStore({
        startupPreference: () => {
          if (!isDesktopRuntime()) return "server";
          const stored = readOpenworkServerSettings();
          const storedUrl = stored.urlOverride?.trim() ?? "";
          return storedUrl && !isLoopbackOpenworkServerUrl(storedUrl) ? "server" : "local";
        },
        documentVisible: () => typeof document === "undefined" || document.visibilityState === "visible",
        developerMode: () => routeStateRef.current.developerMode,
        runtimeWorkspaceId: () => routeStateRef.current.runtimeWorkspaceId,
      }),
    [],
  );
  const connectionsStore = useMemo(
    () =>
      createConnectionsStore({
        checkDesktopAppRestriction: (input) => routeStateRef.current.checkDesktopRestriction(input),
        client: () => routeStateRef.current.activeClient,
        chatClient: () => routeStateRef.current.providerClient,
        setClient: setActiveClient,
        projectDir: () => routeStateRef.current.selectedWorkspaceRoot,
        selectedWorkspaceId: () => routeStateRef.current.selectedWorkspaceId,
        selectedWorkspaceRoot: () => routeStateRef.current.selectedWorkspaceRoot,
        workspaceType: () => routeStateRef.current.selectedWorkspaceType,
        openworkServer: openworkServerStore,
        runtimeWorkspaceId: () => routeStateRef.current.runtimeWorkspaceId,
        ensureRuntimeWorkspaceId: async () =>
          routeStateRef.current.runtimeWorkspaceId?.trim() ||
          routeStateRef.current.selectedWorkspaceId.trim() ||
          null,
        developerMode: () => routeStateRef.current.developerMode,
        markReloadRequired: reloadCoordinator.markReloadRequired,
      }),
    [openworkServerStore, reloadCoordinator.markReloadRequired],
  );
  refreshMcpServersRef.current = connectionsStore.refreshMcpServers;
  notifyMcpReloadingRef.current = connectionsStore.notifyMcpReloading;
  pollMcpServersAfterReloadRef.current = connectionsStore.pollMcpServersAfterReload;
  const readMcpConfigFile = useCallback(
    (scope: "project" | "global") => connectionsStore.readMcpConfigFile(scope),
    [connectionsStore],
  );
  const providerAuthStore = useMemo(
    () =>
      createProviderAuthStore({
        nativeOpenworkClient: () => routeStateRef.current.selectedWorkspaceOpenworkClient,
        nativeWorkspaceId: () => routeStateRef.current.runtimeWorkspaceId,
        client: () => routeStateRef.current.providerClient,
        providers: () => routeStateRef.current.providerItems,
        providerDefaults: () => routeStateRef.current.providerDefaults,
        providerConnectedIds: () => routeStateRef.current.providerConnectedIds,
        disabledProviders: () => routeStateRef.current.disabledProviders,
        checkDesktopAppRestriction: checkDesktopRestriction,
        chatDefaultsEnabled: () => routeStateRef.current.chatDefaultsEnabled,
        providerBaseUrl: () => routeStateRef.current.providerBaseUrl,
        selectedWorkspaceDisplay: () => routeStateRef.current.selectedWorkspaceDisplay,
        selectedWorkspaceRoot: () => routeStateRef.current.selectedWorkspaceRoot,
        runtimeWorkspaceId: () => routeStateRef.current.runtimeWorkspaceId,
        ensureRuntimeWorkspaceId: async () =>
          routeStateRef.current.runtimeWorkspaceId?.trim() ||
          routeStateRef.current.selectedWorkspaceId.trim() ||
          null,
        openworkServer: openworkServerStore,
        setProviders,
        setProviderDefaults,
        setProviderConnectedIds,
        setDisabledProviders,
        markOpencodeConfigReloadRequired: () => {
          setConfigActionStatus(t("settings.config_updated"));
          reloadCoordinator.markReloadRequired("config", {
            type: "config",
            name: "opencode.json",
            action: "updated",
          });
        },
      }),
    [checkDesktopRestriction, openworkServerStore, reloadCoordinator.markReloadRequired],
  );
  const extensionsStore = useMemo(
    () =>
      createExtensionsStore({
        checkDesktopAppRestriction: (input) => routeStateRef.current.checkDesktopRestriction(input),
        client: () => routeStateRef.current.activeClient,
        projectDir: () => routeStateRef.current.selectedWorkspaceRoot,
        selectedWorkspaceId: () => routeStateRef.current.selectedWorkspaceId,
        selectedWorkspaceRoot: () => routeStateRef.current.selectedWorkspaceRoot,
        workspaceType: () => routeStateRef.current.selectedWorkspaceType,
        openworkServer: openworkServerStore,
        openworkServerConnection: () => ({
          openworkServerClient: routeStateRef.current.openworkServerClient,
          openworkServerStatus: routeStateRef.current.openworkServerStatus,
          openworkServerCapabilities: routeStateRef.current.openworkServerCapabilities,
        }),
        runtimeWorkspaceId: () => routeStateRef.current.runtimeWorkspaceId,
        ensureRuntimeWorkspaceId: async () =>
          routeStateRef.current.runtimeWorkspaceId?.trim() ||
          routeStateRef.current.selectedWorkspaceId.trim() ||
          null,
        setBusy,
        setBusyLabel,
        setBusyStartedAt: () => {},
        setError: (message) => {
          if (message) {
            toast.error(message);
          }
        },
        markReloadRequired: reloadCoordinator.markReloadRequired,
      }),
    [openworkServerStore, reloadCoordinator.markReloadRequired],
  );
  const openworkServerSnapshot = useOpenworkServerStoreSnapshot(openworkServerStore);
  const connectionsSnapshot = useConnectionsStoreSnapshot(connectionsStore);
  const providerAuthSnapshot = useProviderAuthStoreSnapshot(providerAuthStore);
  const personalTest = providerAuthStore.personalTestClient() ? providerAuthStore.testPersonalProvider : undefined;
  const cloudSession = useCloudSession();
  const libraryAdd = cloudSession.isSignedIn && cloudSession.hasActiveOrg
    && (requestedAdd === "connection" || (onboardingImprovement && requestedAdd === "skill")) ? requestedAdd : undefined;
  const liveGatewayProviders = cloudSession.isSignedIn ? providerAuthSnapshot.liveGatewayProviders : null;
  const chatModelSettings = useChatModelSettingsValue({ providers: liveGatewayProviders, allowLocal: useDesktopFeature("chatModelDefaults") });
  const settingsImportedCloudProviders = useMemo(
    () => liveGatewayProviders === null
      ? providerAuthSnapshot.importedCloudProviders
      : {
          ...Object.fromEntries(Object.entries(providerAuthSnapshot.importedCloudProviders).filter(([, provider]) =>
            provider.source !== "openwork_gateway" && !/^ipr_/i.test(provider.cloudProviderId),
          )),
          ...resolveLiveGatewayImportedProviders(liveGatewayProviders),
        },
    [liveGatewayProviders, providerAuthSnapshot.importedCloudProviders],
  );
  const gatewayProviderIds = useMemo(
    () => resolveGatewayProviderIds(settingsImportedCloudProviders),
    [settingsImportedCloudProviders],
  );
  const gatewayConnectProviders = useMemo(
    () => resolvePendingGatewaySignIns({
      signedIn: cloudSession.isSignedIn,
      liveGatewayProviders,
      skippedProviders: providerAuthSnapshot.cloudProviderServerSync?.skippedProviders,
    }),
    [cloudSession.isSignedIn, liveGatewayProviders, providerAuthSnapshot.cloudProviderServerSync?.skippedProviders],
  );
  const [connectingGatewayProviderId, setConnectingGatewayProviderId] = useState<string | null>(null);
  const gatewayConnectAbort = useRef<AbortController | null>(null);
  const cancelGatewayConnect = useCallback(() => {
    gatewayConnectAbort.current?.abort();
    setConnectingGatewayProviderId(null);
    toast.info("Stopped waiting. Browser sign-in was not revoked. Refresh AI Providers after finishing, or Connect again to retry.");
  }, []);
  useEffect(() => {
    const cancel = () => {
      gatewayConnectAbort.current?.abort();
      setConnectingGatewayProviderId(null);
    };
    window.addEventListener(denSessionUpdatedEvent, cancel);
    window.addEventListener(denSettingsChangedEvent, cancel);
    return () => {
      gatewayConnectAbort.current?.abort();
      window.removeEventListener(denSessionUpdatedEvent, cancel);
      window.removeEventListener(denSettingsChangedEvent, cancel);
    };
  }, []);
  const handleConnectGatewayProvider = useCallback(async function connect(provider: GatewayConnectProvider, request?: { signal: AbortSignal; model: ModelRef }) {
    gatewayConnectAbort.current?.abort();
    const controller = new AbortController();
    gatewayConnectAbort.current = controller;
    const signal = request ? AbortSignal.any([controller.signal, request.signal]) : controller.signal;
    let synced = false;
    setConnectingGatewayProviderId(gatewayConnectProviderKey(provider));
    try {
      const orgId = cloudSession.activeOrganization?.id;
      if (provider.repair) {
        if (!cloudSession.isSignedIn || !orgId || !provider.credentialSetId) return false;
        const client = cloudSession.client;
        const connected = await connectGatewayProvider({
          provider, signal,
          startOAuth: (id, set, signal) => client.startGatewayProviderOAuth(orgId, id, set, signal),
          openUrl: url => platform.openLink(url),
          resync: async () => {
            const inventory = await client.listOrgUsableGatewayProviders(orgId);
            synced = isLiveGatewaySetConnected(provider, inventory);
          },
          isConnected: () => synced,
        });
        if (signal.aborted) return false;
        if (!connected) {
          toast.error("Couldn’t confirm the new connection. Check AI Providers and try again.");
          return false;
        }
        const queryClient = getReactQueryClient();
        await Promise.all([
          !cloudEngine && providerAuthStore.runCloudProviderSync("manual", { refreshGatewayCatalog: true }),
          desktopConfig.refreshFresh(),
          refreshProviderListQueries(queryClient),
          queryClient.invalidateQueries({ queryKey: ["den", "cloud-chat-composer"] }),
        ]);
        return !signal.aborted;
      }
      const connected = await connectGatewayProvider({
        provider,
        signal,
        startOAuth: providerAuthStore.startGatewayProviderOAuth,
        openUrl: (url) => platform.openLink(url),
        resync: async () => {
          synced = false;
          synced = await resyncAfterGatewaySignIn({
            runSync: () => providerAuthStore.runCloudProviderSync("manual", { refreshGatewayCatalog: true }),
            refreshProviders: () => providerAuthStore.refreshProviders({ force: true }),
            gatewayUsageProviderScope: () => providerAuthStore.getSnapshot().gatewayUsageProviderScope,
          });
        },
        isConnected: () => {
          if (!synced) return false;
          if (request) return providerAuthStore.isGatewayModelAvailable(provider, request.model);
          return isPendingGatewaySignInConnected(provider, providerAuthStore.getSnapshot());
        },
        isSignedIn: () => synced && isPendingGatewaySignInConnected(provider, providerAuthStore.getSnapshot()),
        settle: () => providerAuthStore.refreshProviders({ force: true }),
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
    } finally {
      if (gatewayConnectAbort.current === controller) setConnectingGatewayProviderId(null);
    }
  }, [platform, providerAuthStore, cloudEngine, cloudSession.activeOrganization?.id, cloudSession.isSignedIn, cloudSession.client, desktopConfig.refreshFresh]);
  const syncGatewayProvidersManually = useCallback(
    (reason: "manual") => providerAuthStore.runCloudProviderSync(reason, { refreshGatewayCatalog: true }),
    [providerAuthStore],
  );
  const cloudGatewayProps = {
    credentialHealthEnabled,
    gatewayConnectProviders,
    connectingGatewayProviderId,
    onConnectGatewayProvider: (provider: GatewayConnectProvider) => { void handleConnectGatewayProvider(provider); },
    onCancelGatewayConnect: cancelGatewayConnect,
    liveGatewayProviders,
    renderProviderQuota: (connectionId: string) => <GatewayProviderQuota connectionId={connectionId} providerScope={providerAuthSnapshot.gatewayUsageProviderScope ?? null} />,
    liveGatewaySyncedAt: providerAuthSnapshot.liveGatewaySyncedAt,
    runCloudProviderSync: syncGatewayProvidersManually,
  };
  const libraryModelProviders = useMemo(
    () => cloudSession.isSignedIn
      ? buildLibraryModelProviders({
          liveGatewayProviders,
          importedCloudProviders: settingsImportedCloudProviders,
          gatewayConnectProviders,
        })
      : null,
    [cloudSession.isSignedIn, liveGatewayProviders, settingsImportedCloudProviders, gatewayConnectProviders],
  );
  const extensionsSnapshot = useExtensionsStoreSnapshot(extensionsStore);
  const orgMcpConnections = useOrgMcpConnections();

  const openworkServerStatusForMcp = openworkServerSnapshot.openworkServerStatus;
  useEffect(() => {
    if (openworkServerStatusForMcp !== "connected") return;
    void connectionsStore.refreshMcpServers();
  }, [connectionsStore, openworkServerStatusForMcp]);

  useEffect(() => {
    if (openworkServerStatusForMcp !== "connected") return;
    void providerAuthStore.refreshImportedCloudProviders();
  }, [openworkServerStatusForMcp, providerAuthStore]);

  const cleanupCloudMcpForSignOut = useCallback(async (settings: DenSettings) => {
    const client = routeStateRef.current.selectedWorkspaceOpenworkClient;
    const workspaceId = routeStateRef.current.runtimeWorkspaceId?.trim() ?? "";
    const orgId = settings.activeOrgId?.trim() ?? "";
    if (!client || !workspaceId || !orgId) return;
    await cleanupOpenworkCloudMcpAfterSignOut({
      context: {
        denBaseUrl: settings.baseUrl,
        serverBaseUrl: client.baseUrl,
        workspaceId,
        orgId,
      },
      openworkClient: client,
      opencodeClient: routeStateRef.current.activeClient,
      directory: routeStateRef.current.selectedWorkspaceRoot,
    });
    setCloudMcpHealthResult(null);
    await refreshMcpServersRef.current?.();
  }, []);
  const denSession = useDenSession({
    developerMode,
    onBeforeSignedOut: cleanupCloudMcpForSignOut,
    openLink: (url) => platform.openLink(url),
  });
  const connectScope = useMemo(
    () => ({
      baseUrl: cloudSession.baseUrl,
      organizationId: cloudSession.activeOrganization?.id?.trim() ?? "",
    }),
    [cloudSession.activeOrganization?.id, cloudSession.baseUrl],
  );
  const [connectCapabilities, setConnectCapabilities] = useState<ConnectCapabilityInventory>(
    () => readCachedConnectCapabilities(connectScope) ?? EMPTY_CONNECT_CAPABILITY_INVENTORY,
  );
  const [connectCapabilitiesLoading, setConnectCapabilitiesLoading] = useState(false);
  const [connectCapabilitiesError, setConnectCapabilitiesError] = useState<string | null>(null);
  const connectCapabilitiesRequestRef = useRef(0);
  const refreshConnectCapabilities = useCallback(async (options?: { force?: boolean }) => {
    const requestId = connectCapabilitiesRequestRef.current + 1;
    connectCapabilitiesRequestRef.current = requestId;
    if (!cloudSession.isSignedIn || !connectScope.organizationId) {
      setConnectCapabilities(EMPTY_CONNECT_CAPABILITY_INVENTORY);
      setConnectCapabilitiesLoading(false);
      setConnectCapabilitiesError(null);
      return;
    }
    const cached = readCachedConnectCapabilities(connectScope);
    if (cached) setConnectCapabilities(cached);
    setConnectCapabilitiesLoading(!cached);
    setConnectCapabilitiesError(null);
    try {
      const inventory = await loadConnectCapabilities({
        client: cloudSession.client,
        scope: connectScope,
        maxAgeMs: options?.force ? 0 : undefined,
      });
      if (connectCapabilitiesRequestRef.current === requestId) {
        setConnectCapabilities(inventory);
      }
    } catch {
      if (connectCapabilitiesRequestRef.current === requestId) {
        if (!cached) setConnectCapabilities(EMPTY_CONNECT_CAPABILITY_INVENTORY);
        setConnectCapabilitiesError(t("extensions.cloud_unavailable"));
      }
    } finally {
      if (connectCapabilitiesRequestRef.current === requestId) setConnectCapabilitiesLoading(false);
    }
  }, [cloudSession.client, cloudSession.isSignedIn, connectScope]);

  useEffect(() => {
    void refreshConnectCapabilities({ force: true });
  }, [refreshConnectCapabilities]);
  const refreshOrgMcpConnections = orgMcpConnections.refresh;
  useEffect(() => {
    const refresh = () => {
      void refreshConnectCapabilities({ force: true });
      void refreshOrgMcpConnections();
    };
    window.addEventListener(CLOUD_INVENTORY_CHANGED_EVENT, refresh);
    return () => window.removeEventListener(CLOUD_INVENTORY_CHANGED_EVENT, refresh);
  }, [refreshConnectCapabilities, refreshOrgMcpConnections]);

  const hasOpenWorkCloudProvider = useMemo(
    () =>
      providerAuthSnapshot.cloudOrgProviders.some(isOpenWorkCloudProvider) ||
      Object.values(providerAuthSnapshot.importedCloudProviders ?? {}).some(isOpenWorkCloudProvider),
    [providerAuthSnapshot.cloudOrgProviders, providerAuthSnapshot.importedCloudProviders],
  );
  const openWorkModelsEntitled = cloudSession.isSignedIn && hasOpenWorkCloudProvider;
  const openWorkModelsAvailable = hasOpenWorkModelsAvailable({
    providerConnectedIds,
    providers,
  });
  const showOpenWorkModelsSyncing = !chatModelSettings.save && shouldShowOpenWorkModelsSyncing({
    entitled: openWorkModelsEntitled,
    available: openWorkModelsAvailable,
    workspaceReady: Boolean(selectedWorkspaceId && activeClient),
    reloadPending: providerAuthSnapshot.cloudProviderServerSync?.reloadPending === true,
  });
  const manage = useOpenOrganizationPage(platform.openLink);
  const openGateway = useCallback(() => {
    manage(cloudSession.baseUrl, "gatewayProviders", props.embedded ? props.onClose : undefined);
  }, [cloudSession.baseUrl, manage, props.embedded, props.onClose]);
  const autoClient = isDesktopRuntime() && openworkServerSnapshot.openworkServerClient && isLoopbackOpenworkServerUrl(openworkServerSnapshot.openworkServerClient.baseUrl) ? openworkServerSnapshot.openworkServerClient : null;
  const [autoPreferences, setAutoPreferences] = useState<DesktopFreePreferences | null>(null);
  const { query: autoAccessQuery } = useAutoAccess(Boolean(autoPreferences), {
    openworkServerClient: autoClient, workspaceId: selectedWorkspaceId ?? "",
  });
  const autoSwitchedOff = (autoAccessQuery.isPending && autoAccessQuery.fetchStatus !== "idle") || freeAutoSwitchedOff(autoAccessQuery.data);
  const visibleAutoPreferences = autoSwitchedOff ? null : autoPreferences;
  const [autoBusy, setAutoBusy] = useState(false);
  const [autoError, setAutoError] = useState<string | null>(null);
  const [autoNotice, setAutoNotice] = useState<string | null>(null);
  const autoGeneration = useRef(0);
  useEffect(() => {
    const generation = ++autoGeneration.current;
    setAutoNotice(null);
    setAutoPreferences(null);
    setAutoBusy(false);
    setAutoError(null);
    if (autoClient) void autoClient.desktopFreePreferences().then((value) => {
      if (generation === autoGeneration.current) setAutoPreferences(value);
    }).catch(() => {
      if (generation === autoGeneration.current) setAutoError("Could not verify OpenWork Free on this device. Reopen settings to retry.");
    });
    return () => { autoGeneration.current++; };
  }, [autoClient]);
  const setAutoEnabled = useCallback(async (enabled: boolean) => {
    if (!autoClient || autoBusy) return;
    const generation = autoGeneration.current;
    setAutoBusy(true);
    setAutoError(null);
    setAutoNotice(null);
    try {
      const value = await saveFreePreference(autoClient, enabled);
      if (generation !== autoGeneration.current) return;
      setAutoPreferences(value);
      if (!value) {
        setAutoError("Could not check OpenWork Free on this device. Reopen settings to check its status.");
        return;
      }
      setDisabledProviders((current) => [...current.filter((id) => id !== "openwork-free"), ...(value.enabled ? [] : ["openwork-free"])]);
      if (value.enabled !== enabled) {
        setAutoError(`OpenWork Free is still ${value.enabled ? "on" : "off"}. Try again.`);
        return;
      }
      if (value.refresh === "deferred") setAutoNotice("Preference saved. The model list will update when the engine is ready.");
      try {
        await providerAuthStore.refreshProviders({ force: true });
      } catch {
        if (generation === autoGeneration.current) setAutoNotice("Preference saved. Reopen settings to refresh the model list.");
      }
      return true;
    } finally {
      if (generation === autoGeneration.current) setAutoBusy(false);
    }
  }, [autoClient, autoBusy, providerAuthStore]);
  const openWorkModelsRow = planOpenWorkModelsRow({
    fromOrganization: openWorkModelsEntitled,
    managedByOrganization: checkDesktopRestriction({ restriction: "allowCustomProviders" }),
    isOrganizationAdmin: isDenOrgAdminRole(cloudSession.activeOrganization?.role),
    disabledProviders,
  });
  const [openWorkModelsBusy, setOpenWorkModelsBusy] = useState(false);
  const setOrgOpenWorkModelsEnabled = useCallback(async (enabled: boolean) => {
    if (openWorkModelsBusy) return;
    setOpenWorkModelsBusy(true);
    try {
      if (enabled) await providerAuthStore.enableProvider(ORG_OPENWORK_MODELS_PROVIDER_ID);
      else await providerAuthStore.disableProvider(ORG_OPENWORK_MODELS_PROVIDER_ID);
      if (autoPreferences && autoPreferences.enabled !== enabled && (!enabled || autoPreferences.canEnable)) {
        if (!await setAutoEnabled(enabled)) return;
      }
      setConfigActionStatus(enabled ? "OpenWork Models turned on" : "OpenWork Models turned off");
    } catch {
    } finally {
      setOpenWorkModelsBusy(false);
    }
  }, [openWorkModelsBusy, providerAuthStore, autoPreferences, setAutoEnabled]);
  const clearingStaleOpenWorkModelsTurnOff = useRef(false);
  useEffect(() => {
    if (!openWorkModelsRow.clearStaleTurnOff || clearingStaleOpenWorkModelsTurnOff.current) return;
    clearingStaleOpenWorkModelsTurnOff.current = true;
    void providerAuthStore.enableProvider(ORG_OPENWORK_MODELS_PROVIDER_ID)
      .catch(() => {
      })
      .finally(() => {
        clearingStaleOpenWorkModelsTurnOff.current = false;
      });
  }, [openWorkModelsRow.clearStaleTurnOff, providerAuthStore]);
  const organizationProviderIds = useMemo(() => new Set([
    ...Object.values(settingsImportedCloudProviders).map((provider) => provider.sourceProviderId),
    ...providerAuthSnapshot.cloudOrgProviders.map((provider) => provider.providerId),
  ]), [settingsImportedCloudProviders, providerAuthSnapshot.cloudOrgProviders]);

  const [replacement, setReplacement] = useState<{
    provider: string;
    id: string;
    label: string;
    workspace: string | null;
    baseUrl: string;
  } | null>(null);
  const handleOpenProviderAuth = useCallback((preferredProviderId?: string) => {
    setReplacement(null);
    if (providerAuthStore.isProviderAddRestricted()) {
      restrictionNotice.show({
        title: t("restrictions.add_custom_providers_disabled_title"),
        message: t("restrictions.add_custom_providers_disabled_message"),
      });
      return;
    }

    void providerAuthStore.openProviderAuthModal(preferredProviderId ? { preferredProviderId } : undefined);
  }, [providerAuthStore, restrictionNotice]);

  useEffect(() => {
    if (!activeClient || !selectedWorkspaceId) return;
    if (!checkDesktopRestriction({ restriction: "allowZenModel" })) return;

    void providerAuthStore
      .ensureProjectProviderDisabledState("opencode", true)
      .catch((error) => {
        console.warn("[desktop-app-restrictions] failed to sync Zen restriction", error);
      });
  }, [activeClient, checkDesktopRestriction, providerAuthStore, selectedWorkspaceId, selectedWorkspaceRoot]);

  const debugViewProps = useDebugViewModel({
    developerMode,
    openworkServerStore,
    openworkServerSnapshot,
    runtimeWorkspaceId: selectedWorkspace?.id ?? null,
    selectedWorkspaceRoot,
    setRouteError: (message) => {
      if (message) {
        toast.error(message);
      }
    },
  });
  const electronUpdaterState = useDesktopUpdater();
  const { updateAutoCheck, setUpdateAutoCheck, updateAutoDownload, setUpdateAutoDownload } = electronUpdaterState;

  const workspaceSessionGroups = useMemo(
    () => toSessionGroups(workspaces, sessionsByWorkspaceId, errorsByWorkspaceId,
      new Set(workspaces.filter((workspace) => !(workspace.id in sessionsByWorkspaceId)).map((workspace) => workspace.id))),
    [errorsByWorkspaceId, sessionsByWorkspaceId, workspaces],
  );

  const runtimeWorkspaceId = selectedWorkspaceEndpoint?.workspaceId ?? selectedWorkspace?.id ?? null;
  const opencodeConnectionsImport = useMemo(() => {
    if (!openworkClient || !runtimeWorkspaceId) return undefined;
    return {
      workspaceId: runtimeWorkspaceId,
      preview: () => openworkClient.previewOpencodeConnections(runtimeWorkspaceId),
      importConnections: (names: string[]) => openworkClient.importOpencodeConnections(runtimeWorkspaceId, names),
      onImported: () => {
        void refreshMcpServersRef.current?.();
        window.setTimeout(() => void refreshMcpServersRef.current?.(), 4_000);
      },
    };
  }, [openworkClient, runtimeWorkspaceId]);
  routeStateRef.current.runtimeWorkspaceId = runtimeWorkspaceId;
  routeStateRef.current.selectedWorkspaceOpenworkClient = selectedWorkspaceEndpoint?.client ?? openworkClient;
  const cloudMcpHealth = cloudMcpHealthResult?.workspaceId === runtimeWorkspaceId
    ? cloudMcpHealthResult.health
    : null;
  const handleCloudMcpHealthChange = useCallback((health: OpenworkCloudMcpHealth | null) => {
    const workspaceId = runtimeWorkspaceId?.trim() ?? "";
    if ((routeStateRef.current.runtimeWorkspaceId?.trim() ?? "") !== workspaceId) return;
    setCloudMcpHealthResult(health && workspaceId ? { workspaceId, health } : null);
  }, [runtimeWorkspaceId]);

  useEffect(() => {
    setActiveClient(opencodeClient);
  }, [opencodeClient]);

  const [libraryCommands, setLibraryCommands] = useState<LibraryCommandItem[]>([]);
  const [libraryAgents, setLibraryAgents] = useState<LibraryAgentItem[]>([]);
  const pluginAgents = useOrgFeature("pluginAgents");
  const agentClient = chatEngine.client ?? opencodeClient;
  const loadLibraryLists = useCallback(async () => {
    if (opencodeClient && agentClient) {
      try {
        const [commands, agents] = await Promise.all([
          listCommands(opencodeClient, selectedWorkspaceRoot || undefined),
          (async () => {
            if (pluginAgents && isOpencodeV2Client(agentClient)) await agentClient.refreshPluginAgents();
            return unwrap(await agentClient.app.agents());
          })()
            .catch(() => []),
        ]);
        setLibraryCommands(libraryCommandsFromSlashOptions(commands));
        setLibraryAgents(libraryAgentsFromOpencode(Array.isArray(agents) ? agents : []));
      } catch {
        setLibraryCommands([]);
        setLibraryAgents([]);
      }
    } else {
      setLibraryCommands([]);
      setLibraryAgents([]);
    }
    await refreshConnectCapabilities({ force: true });
  }, [agentClient, opencodeClient, pluginAgents, refreshConnectCapabilities, selectedWorkspaceRoot]);
  useEffect(() => {
    void loadLibraryLists();
  }, [loadLibraryLists]);

  const handleModelPickerLoadError = useCallback((error: unknown) => {
    toast.error(error instanceof Error ? error.message : t("app.unknown_error"));
  }, []);
  const handleModelPickerOpen = useCallback(() => {
    void providerAuthStore.runCloudProviderSync("model_picker_open");
  }, [providerAuthStore]);
  const modelPicker = useModelPicker({
    client: chatEngine.client,
    baseUrl: chatEngine.baseUrl,
    loadForSettings: route.tab === "shortcuts" || (route.tab === "preferences" && Boolean(chatModelSettings.save)),
    keepFreeChoice: Boolean(chatModelSettings.save),
    workspaceRoot: selectedWorkspaceRoot,
    onOpen: handleModelPickerOpen,
    onLoadError: handleModelPickerLoadError,
    pendingProviders: gatewayConnectProviders,
    disabledProviders,
    gatewayProviderIds,
    cloudProvidersEnabled: cloudSession.isSignedIn,
    importedProviders: providerAuthSnapshot.importedCloudProviders,
    gatewayInventory: liveGatewayProviders,
  });
  const personalOptions = usePersonalDefaultOptions({
    enabled: route.tab === "preferences" && hostedRuntime === "workspace" && Boolean(chatModelSettings.save) && !chatModelSettings.localOnly,
    inventory: providerAuthSnapshot.liveGatewaySyncedAt === null ? null : liveGatewayProviders,
    options: modelPicker.actionOptions,
    disabledProviders,
  });
  const modelProfileId = useWorkspaceModelProfile();
  const workspaceDefaultScope = workspaceModelScope({
    profileId: modelProfileId,
    workspaceId: runtimeWorkspaceId ?? "",
    opencodeBaseUrl: chatEngine.baseUrl,
    localRuntime: isDesktopRuntime(),
  });
  const workspaceDefault = useWorkspaceDefaultModel(workspaceDefaultScope);
  const connectSessionId = navigationWorkspaceId === selectedWorkspaceId ? navigationSessionId : null;
  const connectSessionModel = useSessionModelStore((state) =>
    connectSessionId ? state.bySessionId[connectSessionId]?.model ?? null : null);
  const providerListQuery = useProviderListQuery({
    client: chatEngine.client,
    baseUrl: chatEngine.baseUrl,
    directory: selectedWorkspaceRoot || undefined,
  });
  const orgModel = useMemo(() => orgDefaultModelForEngine(desktopConfig.config.defaultModel, chatEngine.baseUrl),
    [desktopConfig.config.defaultModel, chatEngine.baseUrl]);
  const currentCloudMcpModel = useMemo(() => cloudMcpModelContext({
    sessionModel: connectSessionModel,
    workspaceModel: workspaceDefault?.model,
    orgModel,
    globalModel: local.prefs.defaultModel,
    providerList: providerListQuery.isError ? undefined : providerListQuery.data,
  }), [connectSessionModel, workspaceDefault, orgModel, local.prefs.defaultModel, providerListQuery.data, providerListQuery.isError]);
  const refreshCloudMcpHealth = useCallback(async () => {
    const client = selectedWorkspaceEndpoint?.client ?? openworkClient;
    const workspaceId = runtimeWorkspaceId?.trim() ?? "";
    if (!client || !workspaceId) {
      setCloudMcpHealthResult(null);
      return null;
    }
    const health = await client.getOpenworkCloudMcpHealth(workspaceId, currentCloudMcpModel ?? undefined, { probe: true });
    if (routeStateRef.current.runtimeWorkspaceId?.trim() !== workspaceId) return null;
    setCloudMcpHealthResult({ workspaceId, health });
    return health;
  }, [currentCloudMcpModel, openworkClient, runtimeWorkspaceId, selectedWorkspaceEndpoint]);
  const copyDiagnosticsReport = useCallback(async () => {
    try {
      const report = await buildDiagnosticsBundleJson({
        clientConnected: Boolean(opencodeClient),
        developerMode,
        openworkServerStatus: openworkServerSnapshot.openworkServerStatus,
        openworkServerUrl: openworkClient?.baseUrl ?? "",
        runtimeWorkspaceId,
        cloudMcpHealth,
      });
      await navigator.clipboard.writeText(report);
      toast.success(t("session.diagnostics_copied"));
    } catch (error) {
      toast.error(t("session.diagnostics_failed"), { description: describeRouteError(error) });
    }
  }, [cloudMcpHealth, developerMode, opencodeClient, openworkClient, openworkServerSnapshot.openworkServerStatus, runtimeWorkspaceId]);
  const { commandPaletteOpen, setCommandPaletteOpen } = useCommandPaletteShortcut(!props.embedded);
  const developerModePaletteItem = useMemo(
    () => settingsDeveloperModePaletteItem(developerMode, () => {
      setCommandPaletteOpen(false);
      toggleDeveloperMode();
    }),
    [developerMode, setCommandPaletteOpen, toggleDeveloperMode],
  );
  const settingsFindPaletteItem = useMemo<PaletteItem>(() => ({
    id: "settings-find.open",
    title: SETTINGS_FIND_LABEL,
    detail: "Search the settings page you have open",
    meta: "Cmd/Ctrl+F",
    searchText: "find search text settings page",
    action: () => {
      setCommandPaletteOpen(false);
      useSettingsFindStore.getState().openFind();
    },
  }), [setCommandPaletteOpen]);
  const paletteSessionOptions = useMemo(
    () => buildCommandPaletteSessions(workspaces, sessionsByWorkspaceId, selectedWorkspaceId),
    [sessionsByWorkspaceId, selectedWorkspaceId, workspaces],
  );
  useEffect(() => {
    if (!modelPicker.open) return;
    void providerAuthStore.refreshProviders();
  }, [modelPicker.open, providerAuthStore]);

  useEffect(() => {
    const refresh = () => setExtensionStateVersion((value) => value + 1);
    window.addEventListener(OPENWORK_EXTENSION_STATE_CHANGED, refresh);
    window.addEventListener("storage", refresh);
    return () => {
      window.removeEventListener(OPENWORK_EXTENSION_STATE_CHANGED, refresh);
      window.removeEventListener("storage", refresh);
    };
  }, []);

  useEffect(() => {
    if (!openworkClient) {
      setUserEnvKeys([]);
      return;
    }
    let cancelled = false;
    void openworkClient.listUserEnvKeys()
      .then((response) => { if (!cancelled) setUserEnvKeys(response.keys); })
      .catch(() => { if (!cancelled) setUserEnvKeys([]); });
    return () => { cancelled = true; };
  }, [openworkClient]);

  const applyLocalProviderPatch = useCallback(async (
    patch: Parameters<OpenworkServerClient["patchConfig"]>[1],
    done: { status: string; defaultModel?: { providerID: string; modelID: string } },
  ) => {
    const client = selectedWorkspaceEndpoint?.client ?? openworkClient;
    const workspaceId = runtimeWorkspaceId?.trim() ?? "";
    if (!client || !workspaceId) {
      setLocalProviderError("OpenWork server is not connected for this workspace.");
      return false;
    }

    setLocalProviderBusy(true);
    setLocalProviderStatus(null);
    setLocalProviderError(null);
    try {
      await client.patchConfig(workspaceId, patch);
      const defaultModel = done.defaultModel;
      if (defaultModel) {
        local.setPrefs((previous) => ({ ...previous, defaultModel, modelVariant: null }));
      }
      reloadCoordinator.markReloadRequired("config", { type: "config", name: "opencode.json", action: "updated" });
      try {
        await reloadEngineOrRestartDesktop(client, workspaceId);
      } catch {
      }
      await refreshProviderListQueries(getReactQueryClient());
      try {
        window.dispatchEvent(new CustomEvent("openwork-server-settings-changed"));
      } catch {
      }
      setLocalProviderStatus(done.status);
      return true;
    } catch (error) {
      setLocalProviderError(describeRouteError(error));
      return false;
    } finally {
      setLocalProviderBusy(false);
    }
  }, [local, openworkClient, reloadCoordinator, runtimeWorkspaceId, selectedWorkspaceEndpoint]);

  const installLocalProvider = useCallback(async (input: LocalProviderInstallInput, test?: PersonalTestReceipt) => {
    const modelId = input.modelId.trim();
    if (!modelId) {
      setLocalProviderError("Model ID is required.");
      return;
    }
    const saved = await applyLocalProviderPatch(buildLocalProviderInstallPatch({ ...input, modelId }), {
      status: `Added ${input.name} with ${modelId}.`,
      ...(input.setDefault ? { defaultModel: { providerID: input.providerId, modelID: modelId } } : {}),
    });
    if (saved && test && test.model === modelId) captureAnalyticsEvent("personal_provider_saved", personalTestSummary(input.providerId, test));
  }, [applyLocalProviderPatch]);

  const syncLocalProvider = useCallback(async (input: LocalProviderSyncInput) => {
    if (input.models.length === 0) {
      setLocalProviderError(`${input.name} has no models to sync.`);
      return;
    }
    const count = input.models.length;
    await applyLocalProviderPatch(buildLocalProviderSyncPatch(input), {
      status: `Synced ${count} model${count === 1 ? "" : "s"} from ${input.name}.`,
    });
  }, [applyLocalProviderPatch]);

  useEffect(() => {
    local.setUi((previous) => ({ ...previous, view: "settings", tab: route.tab }));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- local is stable via context
  }, [route.tab]);

  useEffect(() => {
    setAppThemeMode(themeMode);
  }, [themeMode]);

  useEffect(() => {
    writeStoredBoolean(SETTINGS_HIDE_TITLEBAR_KEY, hideTitlebar);
  }, [hideTitlebar]);

  const {
    markRouteReady: markBootRouteReady,
    phase: bootPhase,
    routeReady: bootRouteReady,
  } = useBootState();
  const refreshRouteState = useMemo(() => async (options?: { supersede?: boolean }) => {
    const attempt = refreshLifecycleRef.current.begin(options);
    if (!attempt) return;
    setLoading(true);
    let desktopList: WorkspaceList | null = null;
    let desktopWorkspaces = workspacesRef.current;
    try {
      if (isDesktopRuntime()) {
        try {
          desktopList = await workspaceBootstrap();
          desktopWorkspaces = (desktopList.workspaces ?? []).map(mapDesktopWorkspace);
        } catch (error) {
          const message = describeRouteError(error);
          console.error("[settings-route] workspaceBootstrap failed", error);
          recordInspectorEvent("route.workspace_bootstrap.error", {
            route: "settings",
            message,
            preservedWorkspaceCount: workspacesRef.current.length,
          });
          desktopWorkspaces = workspacesRef.current;
        }
      }
      if (!attempt.isCurrent()) return;

      const connection = await resolveOpenworkConnection();
      if (!attempt.isCurrent()) return;
      const { normalizedBaseUrl, resolvedToken, resolvedHostToken } = connection;
      const cloud = connection.source === "cloud-engine" ? cloudWorkspaceConnection(readDenSettings()) : null;
      if (cloud) {
        setWorkspaceRegistry("listed");
        setOpenworkClient(null);
        setBaseUrl(cloud.server.baseUrl);
        setToken(cloud.server.token);
        setWorkspaces([cloud.workspace]);
        setSessionsByWorkspaceId({});
        setErrorsByWorkspaceId({});
        setLegacySelectedWorkspaceId(cloud.workspace.id);
        return;
      }

      if (!normalizedBaseUrl || !resolvedToken) {
        setWorkspaceRegistry(isDesktopRuntime() ? "pending" : "unreachable");
        setOpenworkClient(null);
        setBaseUrl("");
        setToken("");
        setWorkspaces(desktopWorkspaces);
        setSessionsByWorkspaceId({});
        setErrorsByWorkspaceId({});
        setLegacySelectedWorkspaceId((current) => {
          const next = current || readActiveWorkspaceId() || resolveWorkspaceListSelectedId(desktopList) || desktopWorkspaces[0]?.id || "";
          writeActiveWorkspaceId(next || null);
          return next;
        });
        return;
      }

      const client = createOpenworkServerClient({
        baseUrl: normalizedBaseUrl,
        token: resolvedToken,
        hostToken: resolvedHostToken || undefined,
      });
      const list = await client.listWorkspaces();
      if (!attempt.isCurrent()) return;
      serverActiveWorkspaceIdRef.current = list.activeId ?? "";
      const serverWorkspaceIds = new Set(list.items.map((workspace) => workspace.id));
      const nextWorkspaces = mergeRouteWorkspaces(list.items, desktopWorkspaces);
      const routeWorkspaceServerClientResolver = createWorkspaceServerClientResolver({
        baseUrl: normalizedBaseUrl,
        token: resolvedToken,
      });
      const routedWorkspaceId = routeWorkspaceIdRef.current;
      let selection: Promise<void> | undefined;
      if (routedWorkspaceId && nextWorkspaces.some((workspace) => workspace.id === routedWorkspaceId)) {
        setLegacySelectedWorkspaceId(routedWorkspaceId);
        writeActiveWorkspaceId(routedWorkspaceId);
        lastRequestedRouteWorkspaceIdRef.current = routedWorkspaceId;
        routeWorkspaceSelectionCommitter.request(routedWorkspaceId, async (workspaceId) => {
          await commitRouteWorkspaceSelection({
            workspaceId,
            desktopRuntime: isDesktopRuntime(),
            setDesktopSelected: workspaceSetSelected,
            setDesktopRuntimeActive: workspaceSetRuntimeActive,
            activateWorkspace: async (selectedId) => {
              const workspace = nextWorkspaces.find((item) => item.id === selectedId) ?? null;
              const endpoint = routeWorkspaceServerClientResolver(workspace);
              if (!endpoint) throw new Error(`Workspace endpoint unavailable for ${selectedId}.`);
              if (workspace?.workspaceType === "local" && serverActiveWorkspaceIdRef.current === selectedId) return;
              const registry = client?.baseUrl === endpoint.baseUrl ? client : endpoint.client;
              await registry?.activateWorkspace(endpoint.workspaceId, { persist: true });
              if (workspace?.workspaceType === "local") serverActiveWorkspaceIdRef.current = selectedId;
            },
          });
        });
        selection = routeWorkspaceSelectionCommitter.settled();
        if (!permissionsTabRef.current) await selection;
        if (!attempt.isCurrent()) return;
      }
      void publishSettingsShellAndLoadHistory({
        isCurrent: attempt.isCurrent,
        publishShell: () => {
          setWorkspaceRegistry("listed");
          setOpenworkClient(client);
          setBaseUrl(normalizedBaseUrl);
          setToken(resolvedToken);
          setWorkspaces(nextWorkspaces);
          setLegacySelectedWorkspaceId((current) => {
            const preferred = routeWorkspaceIdRef.current || navigationWorkspaceId || current || readActiveWorkspaceId() || "";
            const next = reconcileSelectedWorkspaceId(preferred, list, desktopList, nextWorkspaces);
            writeActiveWorkspaceId(next || null);
            return next;
          });
        },
        loadHistory: async () => {
          await selection;
          if (!attempt.isCurrent()) return [];
          return mapRouteWorkspaceLoads(nextWorkspaces, async (workspace): Promise<{ workspaceId: string; sessions: RouteSession[]; error: string | null }> => {
            const endpoint = routeWorkspaceServerClientResolver(workspace);
            if (!endpoint || !serverWorkspaceIds.has(workspace.id)) {
              return { workspaceId: workspace.id, sessions: [], error: null };
            }
            try {
              const response = await readRouteSessionsWithRetry({
                load: () => listRouteSessions(endpoint),
                retryDelaysMs: [250, 750, 1_500],
              });
              const root = normalizeDirectoryPath(workspace.path ?? "");
              const sessions = root ? response.filter((session) => normalizeDirectoryPath(session?.directory ?? "") === root) : response;
              return { workspaceId: workspace.id, sessions, error: null };
            } catch (error) {
              return { workspaceId: workspace.id, sessions: [], error: describeRouteError(error) };
            }
          });
        },
        publishHistory: (entries) => {
          setSessionsByWorkspaceId(Object.fromEntries(entries.map((entry) => [entry.workspaceId, entry.sessions])));
          setErrorsByWorkspaceId(Object.fromEntries(entries.map((entry) => [entry.workspaceId, entry.error])));
          setWorkspaceConnectionOverrides((current) => {
            const next = { ...current };
            for (const entry of entries) if (next[entry.workspaceId]?.status === "error") delete next[entry.workspaceId];
            return next;
          });
          const sessionWorkspaceId = findSessionWorkspaceId(navigationSessionId, entries);
          if (sessionWorkspaceId && !routeWorkspaceIdRef.current) {
            setLegacySelectedWorkspaceId(sessionWorkspaceId);
            writeActiveWorkspaceId(sessionWorkspaceId);
          }
        },
      }).catch((error) => console.error("[settings-route] session history failed", error));
    } catch (error) {
      if (!attempt.isCurrent()) return;
      const message = describeRouteError(error);
      console.error("[settings-route] refreshRouteState failed", error);
      recordInspectorEvent("route.refresh.error", {
        route: "settings",
        message,
        preservedWorkspaceCount: desktopWorkspaces.length,
      });
      setWorkspaceRegistry(message === "Request timed out." ? "pending" : "unreachable");
      if (!permissionsTabRef.current) {
        notifyAlert({
          kind: "system",
          title: t("notifications.refresh_failed"),
          body: message,
          dedupeKey: "settings-route-refresh",
        });
      }
      if (desktopWorkspaces.length > 0) {
        setWorkspaces(desktopWorkspaces);
        setLegacySelectedWorkspaceId((current) => {
          const next = current || readActiveWorkspaceId() || resolveWorkspaceListSelectedId(desktopList) || desktopWorkspaces[0]?.id || "";
          writeActiveWorkspaceId(next || null);
          return next;
        });
      }
    } finally {
      attempt.finish();
      if (attempt.isCurrent()) {
        setLoading(false);
        markBootRouteReady();
      }
    }
  }, [markBootRouteReady, navigationSessionId, navigationWorkspaceId, routeWorkspaceId]);

  const projects = useChatProjects(workspaces, openworkClient, refreshRouteState);
  const cloudProjects = useCloudProjectEndpoint(cloudEngine && projects.available ? projects.homeId : undefined);
  const project = useSettingsProject({
    projects,
    workspace: selectedWorkspace,
    workspacesListed: workspaceRegistry === "listed",
    endpoint: selectedWorkspaceEndpoint?.client ? { ...selectedWorkspaceEndpoint, client: selectedWorkspaceEndpoint.client } : cloudProjects,
    groupId: route.tab === "project" ? route.projectGroupId ?? null : props.embedded ? undefined : readNavigationGroup(location.state, "groupId"),
    sessionId: props.embedded ? params.sessionId : navigationSessionId,
  });
  const appWorkspace = project ? workspaces.find((workspace) => workspace.id === projects.homeId) ?? selectedWorkspace : selectedWorkspace;
  const appWorkspaceEndpoint = useWorkspaceServerClient(appWorkspace, { baseUrl, token, cloudEngine });
  const appWorkspaceId = appWorkspaceEndpoint?.workspaceId ?? appWorkspace?.id ?? null;
  const appScope = project ? t("project_settings.scope") : undefined;
  const projectDefaultScope = projectModelScope(workspaceDefaultScope, project?.groupId);
  const projectDefault = useWorkspaceDefaultModel(projectDefaultScope);
  const defaultModel = project && route.tab === "project"
    ? newChatDefaultModel({ workspaceDefault: projectDefault ?? workspaceDefault, orgDefault: orgModel,
      appDefault: { model: local.prefs.defaultModel, variant: local.prefs.modelVariant ?? null } })
    : { model: local.prefs.defaultModel, variant: local.prefs.modelVariant ?? null };
  const changeDefaultModel = (model: ModelRef, behavior?: string | null) => {
    if (desktopConfig.config.chatModelDefaults?.locked) return;
    const option = modelPicker.actionOptions.find(item => item.providerID === model.providerID && item.modelID === model.modelID);
    if (option?.problem || option?.disabled || option?.gatewayAuthorization || (chatModelSettings.save && !option)) {
      toast.error("Choose an available model for your default.");
      return;
    }
    if (!project || route.tab !== "project") {
      if (chatModelSettings.save) {
        if (option) void chatModelSettings.save(option);
        return;
      }
      local.setPrefs((previous) => applyDefaultModelPreference(previous, model, behavior));
      return;
    }
    const { modelVariant } = applyDefaultModelPreference({ defaultModel: defaultModel.model, modelVariant: defaultModel.variant }, model, behavior);
    if (!setWorkspaceDefaultModel(project.groupId ? projectDefaultScope : workspaceDefaultScope, model, modelVariant)) {
      toast.error(t("project_settings.default_model_failed"));
      return;
    }
    if (!project.groupId && selectedWorkspaceEndpoint?.client) {
      void selectedWorkspaceEndpoint.client.setWorkspaceDefaultModel(selectedWorkspaceEndpoint.workspaceId, workspaceDefaultModelPayload(model, modelVariant))
        .catch((error: unknown) => console.warn("[workspace-default-model] sync failed", error));
    }
  };
  const openModelPicker = () => {
    modelPicker.setQuery("");
    modelPicker.setRecentProviderIds(new Set());
    modelPicker.setOpen(true);
  };
  const handleCreatePaletteSession = () => {
    const workspaceId = newChatWorkspace(projects, readActiveWorkspaceId() || selectedWorkspaceId);
    if (workspaceId) openNewSessionDraft({ workspaceId }, navigate);
    else if (projects.active) toast.error("Chat storage is unavailable. Reconnect and try again.");
    else navigate("/session");
  };

  useNewSessionShortcut(!props.embedded && projects.active ? handleCreatePaletteSession : undefined);

  const reloadWorkspaceEngineFromUi = useCallback(async () => {
    const workspaceId = routeStateRef.current.runtimeWorkspaceId?.trim() || selectedWorkspaceId.trim();
    if (!openworkClient || !workspaceId) {
      toast.error(t("app.error_connect_first"));
      return false;
    }

    await reloadEngineOrRestartDesktop(openworkClient, workspaceId, refreshRouteState);
    await refreshProviderListQueries(getReactQueryClient());

    try {
      window.dispatchEvent(new CustomEvent("openwork-server-settings-changed"));
    } catch {
    }

    void pollMcpServersAfterReloadRef.current?.();

    return true;
  }, [openworkClient, refreshRouteState, selectedWorkspaceId]);

  useEffect(() => {
    return reloadCoordinator.registerWorkspaceReloadControls({
      workspaceId: selectedWorkspace?.id || selectedWorkspaceId || "",
      applyLiveChanges: async () => {
        const status = await openworkClient?.getEngineV2PreviewStatus();
        if (!status?.enabled || !status.chatRouting) return false;
        await refreshProviderListQueries(getReactQueryClient()).catch(() => undefined);
        return true;
      },
      canReloadWorkspaceEngine: () => Boolean(openworkClient && (selectedWorkspace?.id || selectedWorkspaceId)),
      reloadWorkspaceEngine: reloadWorkspaceEngineFromUi,
      activeSessions: () => activeReloadBlockingSessions,
      stopSession: async (sessionId) => {
        if (!activeClient) return;
        await abortSessionSafe(activeClient, sessionId, undefined, {
          source: "settings.reload_workspace.stop_session",
          initiator: "user",
          reason: "stop active session before workspace engine reload",
        });
      },
    });
  }, [
    activeClient,
    activeReloadBlockingSessions,
    openworkClient,
    reloadCoordinator,
    reloadWorkspaceEngineFromUi,
    selectedWorkspace?.id,
    selectedWorkspaceId,
  ]);

  useEffect(() => {
    workspacesRef.current = workspaces;
  }, [workspaces]);

  useEffect(() => {
    if (!routeWorkspaceId || lastRequestedRouteWorkspaceIdRef.current === routeWorkspaceId) return;
    if (!workspaces.some((workspace) => workspace.id === routeWorkspaceId)) return;
    setLegacySelectedWorkspaceId(routeWorkspaceId);
    writeActiveWorkspaceId(routeWorkspaceId);
    lastRequestedRouteWorkspaceIdRef.current = routeWorkspaceId;
    routeWorkspaceSelectionCommitter.request(
      routeWorkspaceId,
      (workspaceId) => workspaceSelectionCommitRef.current(workspaceId),
    );
  }, [routeWorkspaceId, workspaces]);

  useEffect(() => {
    const activeWorkspaceIds = new Set(workspaces.map((workspace) => workspace.id));
    setWorkspaceConnectionOverrides((current) => {
      let changed = false;
      const next: Record<string, WorkspaceConnectionState> = {};
      for (const [workspaceId, state] of Object.entries(current)) {
        if (activeWorkspaceIds.has(workspaceId)) {
          next[workspaceId] = state;
        } else {
          changed = true;
        }
      }
      return changed ? next : current;
    });
  }, [workspaces]);

  useEffect(() => {
    if (openworkClient) {
      reconnectAttemptedWorkspaceIdRef.current = "";
    }
    if (
      !shouldAttemptDesktopLocalReconnect({
        desktopRuntime: isDesktopRuntime(),
        bootPhase,
        bootRouteReady,
        routeLoading: loading,
        hasClient: Boolean(openworkClient),
        connectionPending: false,
        workspaceType: selectedWorkspace?.workspaceType ?? null,
      })
    ) {
      return;
    }
    if (!selectedWorkspace) return;
    const workspaceId = selectedWorkspace.id?.trim() ?? "";
    if (!workspaceId || reconnectAttemptedWorkspaceIdRef.current === workspaceId) return;
    reconnectAttemptedWorkspaceIdRef.current = workspaceId;

    void ensureDesktopLocalOpenworkConnection({
      route: "settings",
      workspace: selectedWorkspace,
      allWorkspaces: workspaces,
    }).catch((error) => {
      const message = error instanceof Error ? error.message : describeRouteError(error);
      notifyAlert({
        kind: "system",
        title: t("notifications.reconnect_failed"),
        body: message,
        dedupeKey: "server-reconnect",
      });
    });
  }, [bootPhase, bootRouteReady, loading, openworkClient, selectedWorkspace, workspaces]);

  useEffect(() => {
    setDiscoveryDeadlineReached(false);
    const deadline = window.setTimeout(() => setDiscoveryDeadlineReached(true), SETTINGS_DISCOVERY_TIMEOUT_MS);
    void refreshRouteState({ supersede: true });
    const handleSettingsChange = () => {
      void refreshRouteState({ supersede: true });
    };
    window.addEventListener("openwork-server-settings-changed", handleSettingsChange);
    return () => {
      window.clearTimeout(deadline);
      window.removeEventListener("openwork-server-settings-changed", handleSettingsChange);
    };
  }, [refreshRouteState, discoveryRetry]);

  const compactionWorkspaceId = appWorkspaceId?.trim() || selectedWorkspaceId;
  useEffect(() => {
    setAutoCompactContextEditable(false);
    if (!openworkClient || !compactionWorkspaceId) return;
    let cancelled = false;
    (async () => {
      try {
        const config = await openworkClient.getConfig(compactionWorkspaceId);
        if (cancelled) return;
        setAutoCompactContext(config.autoCompactDefault ?? true);
        setAutoCompactContextEditable(typeof config.autoCompactDefault === "boolean" && !config.autoCompactManaged);
      } catch {
        if (!cancelled) setAutoCompactContextEditable(false);
      }
    })();
    return () => { cancelled = true; };
  }, [openworkClient, compactionWorkspaceId]);

  const toggleAutoCompactContext = useCallback(async () => {
    if (autoCompactContextBusy || !autoCompactContextEditable) return;
    const workspaceId = compactionWorkspaceId;
    if (!openworkClient || !workspaceId) return;
    const next = !autoCompactContext;
    setAutoCompactContext(next);
    setAutoCompactContextBusy(true);
    try {
      await openworkClient.patchConfig(workspaceId, {
        opencode: { compaction: { auto: next } },
      });
      reloadCoordinator.markReloadRequired("config", {
        type: "config",
        name: "opencode.json",
        action: "updated",
      });
    } catch (error) {
      setAutoCompactContext(!next);
      toast.error(describeRouteError(error));
    } finally {
      setAutoCompactContextBusy(false);
    }
  }, [autoCompactContext, autoCompactContextBusy, autoCompactContextEditable, openworkClient, reloadCoordinator, compactionWorkspaceId]);

  useEffect(() => {
    openworkServerStore.start();
    connectionsStore.start();
    providerAuthStore.start();
    extensionsStore.start();

    return () => {
      extensionsStore.dispose();
      providerAuthStore.dispose();
      connectionsStore.dispose();
      openworkServerStore.dispose();
    };
  }, [connectionsStore, extensionsStore, openworkServerStore, providerAuthStore]);

  const refreshMarketplaceAction = useMemo<OpenworkControlAction>(() => ({
    id: "extensions.refresh-marketplace",
    label: "Refresh marketplace extensions",
    description: "Force a fresh sync of organization marketplace plugins from the cloud.",
    sideEffect: "mutation",
    execute: async () => {
      await extensionsStore.refreshCloudOrgMarketplaces({ force: true });
      return { marketplaceCount: extensionsStore.cloudOrgMarketplaces().length };
    },
  }), [extensionsStore]);
  useControlAction(refreshMarketplaceAction);

  useCloudProviderAutoSync(providerAuthStore.runCloudProviderSync);

  useCloudProviderAutoSync(() => connectionsStore.syncCloudControlMcp());

  useEffect(() => {
    providerAuthStore.syncFromOptions();
  }, [
    providerAuthStore,
    openworkServerSnapshot.openworkServerStatus,
    openworkServerSnapshot.openworkServerCapabilities?.providerSync,
    openworkServerSnapshot.openworkServerClient,
    openworkServerSnapshot.openworkServerHostInfo?.generation,
  ]);

  useEffect(() => {
    openworkServerStore.syncFromOptions();
    connectionsStore.syncFromOptions();
    providerAuthStore.syncFromOptions();
    extensionsStore.syncFromOptions();
  }, [
    activeClient,
    chatEngine.baseUrl,
    chatEngine.client,
    connectionsStore,
    extensionsStore,
    openworkServerStore,
    providerAuthStore,
    selectedWorkspace?.id,
    selectedWorkspace?.workspaceType,
    selectedWorkspaceRoot,
  ]);

  useEffect(() => {
    if (route.tab !== "cloud-providers" && route.tab !== "ai") return;
    void providerAuthStore.runCloudProviderSync("settings_cloud_opened");
  }, [chatEngine.baseUrl, providerAuthStore, route.tab]);

  useEffect(() => {
    if (!chatEngine.client) {
      setProviders([]);
      setProviderDefaults({});
      setProviderConnectedIds([]);
      setDisabledProviders([]);
      return;
    }
    void providerAuthStore.refreshProviders();
  }, [chatEngine.baseUrl, chatEngine.client, providerAuthStore, selectedWorkspace?.id]);

  useEffect(() => {
    if (activeClient) void connectionsStore.refreshMcpServers();
  }, [activeClient, connectionsStore, selectedWorkspace?.id]);

  const selectedWorkspaceName = selectedWorkspace?.displayNameResolved ?? t("session.workspace_fallback");
  const workspaceOptions = workspaces.map((workspace) => ({
    id: workspace.id,
    name: workspace.displayNameResolved,
    color: workspaceSwatchColor(workspace.id),
  }));
  const selectedWorkspaceColor = workspaceSwatchColor(selectedWorkspaceId);
  const defaultModelLabel = local.prefs.defaultModel
    ? (() => {
        const provider = providers.find((item) => item.id === local.prefs.defaultModel?.providerID);
        const model = provider?.models?.[local.prefs.defaultModel.modelID];
        const providerLabel = provider?.name ?? resolveProviderDisplayName(local.prefs.defaultModel.providerID);
        const modelLabel = model?.name ?? resolveModelDisplayName(local.prefs.defaultModel.modelID);
        return `${providerLabel} - ${modelLabel}`;
      })()
    : t("session.default_model");
  const defaultModelRef = local.prefs.defaultModel
    ? `${local.prefs.defaultModel.providerID}/${local.prefs.defaultModel.modelID}`
    : t("settings.default_label");
  const defaultModelVariantLabel = local.prefs.modelVariant ?? t("settings.default_label");
  const providerStatusLabel = providerConnectedIds.length > 0 ? t("status.connected") : t("status.disconnected_label");
  const providerStatusStyle = providerConnectedIds.length > 0
    ? "bg-green-7/10 text-green-11 border-green-7/20"
    : "bg-gray-4/60 text-gray-11 border-gray-7/50";
  const providerSummary = providerConnectedIds.length > 0
    ? t("status.providers_connected", { count: providerConnectedIds.length })
    : t("settings.no_providers_connected");
  const providerConnectedIdSet = new Set(providerConnectedIds);
  const disabledProviderIdSet = new Set(
    disabledProviders.map((id) => id.trim().toLowerCase()).filter(Boolean),
  );
  const localProviderStates = useLocalProviderEngineStates(
    selectedWorkspaceEndpoint?.client ?? openworkClient,
    `${providerAuthSnapshot.providerLoadState.status}\n${providerConnectedIds.join("\n")}`,
  );
  const providerAccounts = useProviderAccounts(
    chatEngine.client, selectedWorkspace?.id ?? null, route.tab === "ai" || providerAuthSnapshot.providerAuthModalOpen,
  );
  const connectedProviders = deviceProviders({
    connected: providers.flatMap((provider) =>
      (providerConnectedIdSet.has(provider.id) || !!providerAccounts?.get(provider.id)?.accounts.length) &&
      !disabledProviderIdSet.has(provider.id.trim().toLowerCase())
        ? [{
            id: provider.id,
            name: provider.name ?? provider.id,
            source: provider.source,
          }]
        : [],
    ),
    engine: localProviderStates,
    hidden: disabledProviderIdSet,
    nameFor: (id) => providers.find((provider) => provider.id === id)?.name ?? PROVIDER_LABELS[id.toLowerCase()] ?? id,
  }).map(provider => {
    const access = providerAccounts?.get(provider.id);
    if (!access) return provider;
    const source = access.accounts.length ? provider.source : ("env" as const);
    return { ...provider, ...access, source };
  });
  const hiddenProviders = [...new Set(disabledProviders.map((id) => id.trim()).filter(Boolean))].flatMap((id) =>
    isDesktopProviderBlocked({ providerId: id, checkRestriction: checkDesktopRestriction }) || openWorkModelsRow.hideFromDisabledList.has(id)
      ? []
      : [{ id, name: providers.find((provider) => provider.id === id)?.name ?? PROVIDER_LABELS[id.toLowerCase()] ?? id }],
  );
  const deviceShare = useDeviceProviderShareFlow({
    providers: selectedWorkspace && selectedWorkspace.workspaceType !== "local" ? [] : connectedProviders,
    runtimeWorkspaceId,
    organizationName: cloudSession.activeOrgName,
    share: providerAuthStore.shareDeviceProvider,
    guided: {
      confirmArrival: providerAuthStore.syncSharedDeviceProvider,
      removeDeviceKey: async (providerId, organizationProviderId) => {
        const current = local.prefs.defaultModel;
        if (current?.providerID === providerId) {
          const name = providers.find((provider) => provider.id === providerId)?.models?.[current.modelID]?.name?.trim().toLowerCase();
          const organizationModels = providers.find((provider) => provider.id === organizationProviderId)?.models ?? {};
          const match = name ? Object.values(organizationModels).find((model) => model.name?.trim().toLowerCase() === name) : undefined;
          if (match) local.setPrefs((previous) => ({ ...previous, defaultModel: { providerID: organizationProviderId, modelID: match.id } }));
        }
        await providerAuthStore.disconnectProvider(providerId);
      },
      showOrganizationProviders: () => {
        requestAnimationFrame(() => document.querySelector('[data-provider-scope="organization"]')?.scrollIntoView({ block: "center", behavior: "smooth" }));
      },
    },
  });
  const openProviderCloudPage = deviceShare.resolved && !deviceShare.canShare ? undefined : openGateway;
  const [startOnTeam, setStartOnTeam] = useState(false);
  const teamReturnPath = `${selectedWorkspaceId ? workspaceSettingsRoute(selectedWorkspaceId, "ai") : "/settings/ai"}?add=team`;
  const returningToTeam = route.tab === "ai" && cloudSession.isSignedIn && cloudSession.hasActiveOrg && new URLSearchParams(location.search).get("add") === "team";
  const shareRequested = route.tab === "ai" && new URLSearchParams(location.search).get("share") === "1";
  useEffect(() => {
    if (returningToTeam && !loading && activeClient && providerAuthSnapshot.providerLoadState.status === "ready") {
      navigate({ pathname: location.pathname }, { replace: true, state: location.state });
      setStartOnTeam(true);
      if (!providerAuthSnapshot.providerAuthModalOpen) handleOpenProviderAuth();
      return;
    }
    if (!shareRequested || loading || !activeClient || providerAuthSnapshot.providerLoadState.status !== "ready" || !deviceShare.resolved) return;
    navigate({ pathname: location.pathname }, { replace: true, state: location.state });
    if (deviceShare.firstShareable) deviceShare.open(deviceShare.firstShareable);
    else if (deviceShare.canShare) openGateway();
  }, [returningToTeam, handleOpenProviderAuth, providerAuthSnapshot.providerAuthModalOpen, shareRequested, loading, activeClient, providerAuthSnapshot.providerLoadState.status, deviceShare.resolved, deviceShare.firstShareable, deviceShare.canShare, deviceShare.open, location.pathname, location.state, navigate, openGateway]);
  const openworkCloudMcpUrl = connectionsSnapshot.mcpServers.find(
    (server) => server.name === "openwork-cloud",
  )?.config.url ?? null;

  const enablementContext = useMemo<EnablementContext>(() => {
    const mcpConfigured = new Set(connectionsSnapshot.mcpServers.map((s) => s.name));
    const connectedProviders = new Set(providerConnectedIds);
    const configuredEnvKeys = new Set(userEnvKeys);

    return {
      mcpStatuses: connectionsSnapshot.mcpStatuses,
      mcpConfigured,
      connectedProviders,
      configuredEnvKeys,
      isToggleEnabled: (ref: string) => {
        const catalog = connectionsStore.quickConnect;
        const match = catalog.find((e: { id?: string; serverName?: string }) => (e.id ?? e.serverName) === ref);
        return match ? isOpenWorkExtensionEnabled(match) : false;
      },
    };
  }, [connectionsSnapshot, extensionStateVersion, providerConnectedIds, userEnvKeys]);
  const allowManageExtensions = !checkDesktopRestriction({ restriction: "allowManageExtensions" });
  const builtInExtensionsDisabled = checkDesktopRestriction({ restriction: "allowBuiltInExtensions" });
  const restartExtensionLocalServer = useCallback(async () => {
    if (!isDesktopRuntime()) return false;
    try {
      await openworkServerRestart({ diagnosticsCause: "settings" });
      await openworkServerStore.reconnectOpenworkServer();
      await refreshRouteState();
      return true;
    } catch {
      return false;
    }
  }, [openworkServerStore, refreshRouteState]);
  const extensionController = useSettingsExtensionController({
    openworkServerClient: selectedWorkspaceEndpoint?.client ?? openworkClient,
    hostOpenworkServerClient: openworkClient,
    enablementContext,
    restartLocalServer: restartExtensionLocalServer,
    localProvider: {
      onTestProvider: personalTest,
      busy: localProviderBusy,
      status: localProviderStatus,
      error: localProviderError,
      onInstall: installLocalProvider,
      onSync: syncLocalProvider,
    },
  });
  const extensionCatalogPlatform = resolveOpenWorkExtensionCatalogPlatform(platform.platform, platform.os);
  const quickConnectCatalog = useMemo(
    () => filterOpenWorkExtensionCatalogForPlatform(connectionsStore.quickConnect, extensionCatalogPlatform),
    [connectionsStore.quickConnect, extensionCatalogPlatform],
  );
  const extensionItems = useMemo(
    () => buildExtensionItems({
      quickConnect: quickConnectCatalog,
      mcpServers: connectionsSnapshot.mcpServers,
      installedSkills: extensionsStore.skills(),
      importedCloudPlugins: extensionsSnapshot.importedCloudPlugins,
      pendingCloudPluginChanges: extensionsSnapshot.pendingCloudPluginChanges,
      cloudMarketplaces: extensionsSnapshot.cloudOrgMarketplaces,
      orgMcpConnections: orgMcpConnections.connections,
      enablementContext,
      isBuiltInConnected: extensionController.isConnected,
    }),
    [connectionsSnapshot.mcpServers, enablementContext, extensionController.isConnected, extensionsSnapshot, extensionsStore, orgMcpConnections.connections, quickConnectCatalog],
  );
  const orgMcpConnectionItems = extensionItems.orgMcpConnectionItems;
  const librarySkills = useMemo(
    () => [
      ...extensionItems.installedSkills,
      ...connectCapabilities.skills.filter(
        (skill) => !extensionItems.installedSkills.some(
          (installed) => installed.name.toLowerCase() === skill.name.toLowerCase(),
        ),
      ),
    ],
    [connectCapabilities.skills, extensionItems.installedSkills],
  );
  const libraryConnectMcpServers = useMemo(
    () => connectCapabilities.mcpServers.filter(
      (entry) => !orgMcpConnectionItems.some((item) =>
        item.name.localeCompare(entry.name, undefined, { sensitivity: "accent" }) === 0
      ),
    ),
    [connectCapabilities.mcpServers, orgMcpConnectionItems],
  );
  const libraryConnectPlugins = useMemo(
    () => connectPluginsForComposer(connectCapabilities.plugins),
    [connectCapabilities.plugins],
  );
  const readLibrarySkill = useCallback(
    (name: string) => extensionsStore.readSkill(name),
    [extensionsStore],
  );
  const organizationConnectionsProbe = resolveOrganizationConnectionsProbe({
    signedIn: cloudSession.isSignedIn,
    activeOrganizationId: cloudSession.activeOrganization?.id,
    loading: orgMcpConnections.loading,
    loaded: orgMcpConnections.loaded,
    error: orgMcpConnections.error,
  });
  const diagnosticsClient = selectedWorkspaceEndpoint?.client ?? openworkClient;
  const diagnosticsAvailable = Boolean(
    diagnosticsClient
    && runtimeWorkspaceId?.trim()
    && selectedWorkspace,
  );
  const diagnosticsScopeKey = useMemo(() => createOpaqueDiagnosticsScopeKey({
    client: diagnosticsClient,
    workspaceCredential: selectedWorkspaceEndpoint?.token ?? token,
    workspaceId: runtimeWorkspaceId?.trim() ?? "",
    workspaceType: "local",
    denBaseUrl: cloudSession.baseUrl,
    denCredential: cloudSession.authToken,
    denSignedIn: cloudSession.isSignedIn,
    organizationId: cloudSession.activeOrganization?.id ?? "signed-out",
    principalId: cloudSession.user?.id ?? "signed-out",
  }), [
    cloudSession.activeOrganization?.id,
    cloudSession.authToken,
    cloudSession.baseUrl,
    cloudSession.isSignedIn,
    cloudSession.user?.id,
    diagnosticsClient,
    runtimeWorkspaceId,
    selectedWorkspaceEndpoint?.token,
    token,
  ]);
  const runAgentContextDiagnostics = useCallback(async () => {
    const client = selectedWorkspaceEndpoint?.client ?? openworkClient;
    const workspaceId = runtimeWorkspaceId?.trim() ?? "";
    if (
      !client
      || !workspaceId
      || !selectedWorkspace
    ) {
      throw new Error("Agent diagnostics require a connected workspace.");
    }
    const observations = await collectAgentContextDiagnosticObservations({
      organizationConnections: orgMcpConnections.connections,
      organizationConnectionsProbe,
    });
    return client.runAgentContextDiagnostics(workspaceId, observations);
  }, [
    openworkClient,
    organizationConnectionsProbe,
    orgMcpConnections.connections,
    runtimeWorkspaceId,
    selectedWorkspace,
    selectedWorkspaceEndpoint,
  ]);
  const routeOpenworkStatus = openworkClient ? "connected" : "disconnected";
  const permissionsWorkspaceState = settingsWorkspaceState({
    registry: workspaceRegistry,
    workspaceFound: Boolean(appWorkspace),
    deadlineReached: discoveryDeadlineReached,
  });
  const retryPermissionsDiscovery = () => {
    setWorkspaceRegistry("pending");
    setDiscoveryDeadlineReached(false);
    setDiscoveryRetry((retry) => retry + 1);
  };
  const notFoundRouteError = permissionsWorkspaceState === "missing" && routeWorkspaceId
    ? "Workspace was not found. Select a new workspace from the sidebar."
    : null;
  useEffect(() => {
    if (notFoundRouteError) {
      notifyAlert({
        kind: "system",
        title: notFoundRouteError,
        dedupeKey: "workspace-not-found",
      });
    }
  }, [notFoundRouteError]);
  const routeOpenworkCapabilities: OpenworkServerCapabilities | null = openworkClient
    ? ROUTE_OPENWORK_CAPABILITIES
    : null;
  const environmentRuntimeKey = buildOpenworkEnvRuntimeKey({
    baseUrl: openworkServerSnapshot.openworkServerBaseUrl || openworkServerSnapshot.openworkServerUrl,
    pid: openworkServerSnapshot.openworkServerHostInfo?.pid ?? null,
    port: openworkServerSnapshot.openworkServerHostInfo?.port ?? null,
  });

  const handleApplyEnvironmentChanges = async () => {
    if (!isDesktopRuntime()) {
      throw new Error(t("settings.environment.apply_unavailable"));
    }
    if (activeReloadBlockingSessions.length > 0) {
      throw new Error(t("settings.environment.apply_blocked_active_tasks"));
    }
    if (!selectedWorkspaceRoot) {
      throw new Error(t("settings.environment.apply_no_local_workspace"));
    }
    const workspacePaths = Array.from(
      new Set(
        workspaces.flatMap((workspace) => {
          const path = workspace.path?.trim() ?? "";
          return path ? [path] : [];
        }),
      ),
    );
    const workspacePathSet = new Set(workspacePaths);
    if (!workspacePathSet.has(selectedWorkspaceRoot)) {
      workspacePaths.unshift(selectedWorkspaceRoot);
    }
    await engineStart(selectedWorkspaceRoot, {
      preferSidecar: true,
      runtime: "direct",
      workspacePaths,
      forceRestart: true,
    });
    const reconnected = await openworkServerStore.reconnectOpenworkServer();
    if (!reconnected) {
      await refreshRouteState().catch(() => {});
      return { statusMessage: t("settings.environment.apply_refresh_failed") };
    }
    await refreshRouteState();
  };

  const handleSelectSettingsWorkspace = useCallback((workspaceId: string) => {
    if (workspaceId === selectedWorkspaceId) return;
    setLegacySelectedWorkspaceId(workspaceId);
    writeActiveWorkspaceId(workspaceId);
    lastRequestedRouteWorkspaceIdRef.current = workspaceId;
    routeWorkspaceSelectionCommitter.request(
      workspaceId,
      (selectedId) => workspaceSelectionCommitRef.current(selectedId),
    );
    navigate(
      props.standaloneExtensions
        ? workspaceExtensionsRoute(workspaceId, extensionsPathForRoute(route))
        : workspaceSettingsRoute(workspaceId, settingsPathForRoute(route)),
      { state: location.state },
    );
  }, [location, navigate, props.standaloneExtensions, route, selectedWorkspaceId]);

  const handleOpenRenameWorkspace = useCallback((workspaceId: string) => {
    const workspace = workspaces.find((item) => item.id === workspaceId);
    if (!workspace) return;
    setRenameWorkspaceId(workspaceId);
    setRenameWorkspaceTitle(workspaceLabel(workspace));
  }, [workspaces]);

  const handleSaveRenameWorkspace = useCallback(async () => {
    if (!renameWorkspaceId) return;
    const trimmed = renameWorkspaceTitle.trim();
    if (!trimmed) return;
    setRenameWorkspaceBusy(true);
    try {
      if (!openworkClient) {
        toast.error("OpenWork server is unavailable. Reconnect the server before renaming workspaces.");
        return;
      }
      await openworkClient.updateWorkspaceDisplayName(renameWorkspaceId, trimmed);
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
  }, [openworkClient, refreshRouteState, renameWorkspaceId, renameWorkspaceTitle]);

  const handleRevealWorkspace = useCallback(async (workspaceId: string) => {
    const workspace = workspaces.find((item) => item.id === workspaceId);
    const path = workspace?.path?.trim();
    if (!path || !isDesktopRuntime()) return;
    await revealDesktopItemInDir(path).catch(() => undefined);
  }, [workspaces]);

  const handleForgetWorkspace = useCallback(async (workspaceId: string) => {
    if (typeof window !== "undefined") {
      const message = t("workspace_list.remove_confirm") || "Remove this workspace from the sidebar?";
      if (!window.confirm(message)) return;
    }
    if (openworkClient) {
      await openworkClient.deleteWorkspace(workspaceId).catch(() => undefined);
    }
    if (isDesktopRuntime()) {
      await workspaceForget(workspaceId).catch(() => undefined);
    }
    if (selectedWorkspaceId === workspaceId) {
      const nextWorkspace = workspaces.find((workspace) => workspace.id !== workspaceId);
      const nextId = nextWorkspace?.id ?? "";
      setLegacySelectedWorkspaceId(nextId);
      if (nextId) {
        await workspaceSetSelected(nextId).catch(() => undefined);
      }
    }
    await refreshRouteState();
  }, [openworkClient, refreshRouteState, selectedWorkspaceId, workspaces]);

  if (route.redirectPath && !props.embedded) {
    const target = props.standaloneExtensions
      ? selectedWorkspaceId
        ? workspaceExtensionsRoute(selectedWorkspaceId, extensionsPathForRoute(route))
        : globalExtensionsRoute(extensionsPathForRoute(route))
      : selectedWorkspaceId
        ? workspaceSettingsRoute(selectedWorkspaceId, route.redirectPath)
        : `/settings/${route.redirectPath}`;
    return <Navigate to={target} replace state={location.state} />;
  }

  if (!props.embedded && !routeWorkspaceId && selectedWorkspaceId) {
    const target = props.standaloneExtensions
      ? workspaceExtensionsRoute(selectedWorkspaceId, extensionsPathForRoute(route))
      : workspaceSettingsRoute(selectedWorkspaceId, settingsPathForRoute(route));
    return <Navigate to={target} replace state={location.state} />;
  }

  if (!props.embedded && route.tab === "project" && !loading && !project) {
    return <Navigate to={selectedWorkspaceId ? workspaceSettingsRoute(selectedWorkspaceId) : "/settings/general"} replace state={location.state} />;
  }

  if (!props.embedded && settingsTabBlocked) {
    const target = route.tab === "extensions"
      ? selectedWorkspaceId
        ? workspaceExtensionsRoute(selectedWorkspaceId, extensionsPathForRoute(route))
        : globalExtensionsRoute(extensionsPathForRoute(route))
      : selectedWorkspaceId
        ? workspaceSettingsRoute(selectedWorkspaceId, SETTINGS_TAB_WITHOUT_CONTROL)
        : `/settings/${SETTINGS_TAB_WITHOUT_CONTROL}`;
    return <Navigate to={target} replace state={location.state} />;
  }

  const openCloudAccountSettings = () => {
    navigateSettingsPath("cloud-account");
  };

  const openChatSettings = projects.homeId && (!props.embedded || selectedWorkspaceId === projects.homeId) ? () => {
    if (props.embedded || !projects.homeId) navigateSettingsPath("project");
    else navigate(workspaceSettingsRoute(projects.homeId, "project"), { state: { workspaceId: navigationWorkspaceId ?? selectedWorkspaceId, sessionId: navigationSessionId, groupId: null } });
  } : undefined;

  const settingsView = (() => {
    switch (route.tab) {
      case "general":
        return (
          <GeneralSettingsView
            connectionImport={allowManageExtensions && opencodeConnectionsImport ? (
              <OpencodeConnectionsImport key={opencodeConnectionsImport.workspaceId} source={opencodeConnectionsImport} stateOf={() => null} />
            ) : null}
            onNavigateTab={(tab) => navigateSettingsPath(tab)}
            projects={project !== null}
            onOpenChatSettings={openChatSettings}
            developerMode={developerMode}
            onSendFeedback={() => platform.openLink(buildFeedbackUrl({ entrypoint: "settings" }))}
            onReportIssue={() => platform.openLink("https://github.com/different-ai/openwork/issues/new?template=bug.yml")}
          />
        );
      case "project": {
        if (!project || project.status === "loading") return null;
        if (project.status === "missing") return <SettingsNotice>{t("project_settings.missing")}</SettingsNotice>;
        const option = modelPicker.actionOptions.find((item) =>
          item.providerID === defaultModel.model?.providerID && item.modelID === defaultModel.model.modelID);
        const providerModel = providers.find((item) => item.id === defaultModel.model?.providerID)?.models?.[defaultModel.model?.modelID ?? ""];
        const modelName = option ? modelTitle(option) : defaultModel.model
          ? modelTitle({ ...defaultModel.model, title: providerModel?.name ?? resolveModelDisplayName(defaultModel.model.modelID) })
          : t("session.default_model");
        const behavior = option?.behaviorOptions?.find((item) => item.value === defaultModel.variant)?.label;
        return (
          <ProjectSettingsView
            key={`${selectedWorkspaceId}:${project.groupId ?? ""}`}
            name={project.name}
            folder={project.sharing ? undefined : selectedWorkspaceRoot}
            groupId={project.groupId}
            cloudClient={cloudProjects?.client}
            sharing={project.sharing}
            client={selectedWorkspaceEndpoint?.client ?? null}
            workspaceId={runtimeWorkspaceId}
            modelLabel={defaultModel.variant && behavior ? `${modelName} · ${behavior}` : modelName}
            modelLocked={desktopConfig.config.chatModelDefaults?.locked}
            onRename={project.sharing === "chats" ? undefined : async (name) => {
              if (project.groupId) return project.renameGroup(name);
              if (!openworkClient) throw new Error(t("context_panel.server_disconnected"));
              await openworkClient.updateWorkspaceDisplayName(selectedWorkspaceId, name);
              await refreshRouteState();
            }}
            onReveal={platform.capabilities.revealInFileManager ? () => void handleRevealWorkspace(selectedWorkspaceId) : undefined}
            onChangeModel={openModelPicker}
            onOpenSkills={() => navigateSettingsPath("extensions/skills")}
            onOpenConnections={() => navigateSettingsPath("extensions/mcps")}
          />
        );
      }
      case "permissions":
        return (
          <SettingsStack>
            <PermissionsRouteStart />
            <AuthorizedFoldersPanel
              scope={appScope}
              workspaceState={permissionsWorkspaceState}
              onRetryDiscovery={retryPermissionsDiscovery}
              openworkServerClient={appWorkspaceEndpoint?.client ?? openworkClient}
              openworkServerCapabilities={routeOpenworkCapabilities}
              runtimeWorkspaceId={appWorkspaceId}
              selectedWorkspaceRoot={appWorkspace?.path?.trim() || ""}
              onConfigUpdated={() => {
                setConfigActionStatus(t("settings.config_updated"));
                setPermissionsRefreshToken((token) => token + 1);
                void providerAuthStore.refreshProviders();
                void connectionsStore.refreshMcpServers();
              }}
            />
            <SandboxPanel
              scope={appScope}
              workspaceState={permissionsWorkspaceState}
              client={appWorkspaceEndpoint?.client ?? openworkClient}
              computerClient={openworkClient}
              cloudChats={cloudChats}
              workspaceId={appWorkspaceId}
              onUpdated={() => {
                setPermissionsRefreshToken((token) => token + 1);
                void connectionsStore.refreshMcpServers();
              }}
            />
            <RememberedFileSharing />
            <RememberedFileSends client={openworkClient} />
            <PrivateValues />
          </SettingsStack>
        );
      case "ai":
        if (hostedRuntime !== "workspace") return <CloudModelSettings pending={hostedRuntime === "pending"} repairs={cloudGatewayProps} />;
        return (
          <>
          {deviceShare.dialog}
          <AiSettingsView
            key={JSON.stringify([chatEngine.baseUrl, runtimeWorkspaceId])}
            audience
            testProvider={personalTest}
            testCatalog={providerAuthSnapshot.providerAuthProviders}
            onLocalModels={() => navigateSettingsPath("ollama")}
            shareRows={deviceShare.rows}
            onShareProvider={deviceShare.open}
            claudeAgent={providerAuthSnapshot.claudeAgent}
            onOpenClaudeAgent={() => handleOpenProviderAuth("claude-agent")}
            runtimeWorkspaceId={runtimeWorkspaceId}
            onAddAccount={handleOpenProviderAuth}
            onChangeAccount={providerAuthStore.changeProviderAccount}
            onReplaceProviderKey={(provider, account) => {
              if (!account && chatEngine.client && isOpencodeV2Client(chatEngine.client)) {
                void getReactQueryClient().invalidateQueries({ queryKey: ["provider-accounts"] });
                toast.info("Couldn’t identify the saved account. Refreshing AI Providers. Choose the account again.");
                return;
              }
              handleOpenProviderAuth(provider);
              if (account?.method === "key") setReplacement({
                provider, id: account.id, label: account.label, workspace: runtimeWorkspaceId, baseUrl: chatEngine.baseUrl,
              });
            }}
            busy={busy}
            providerAuthBusy={providerAuthSnapshot.providerAuthBusy}
            providerStatusLabel={providerStatusLabel}
            providerStatusStyle={providerStatusStyle}
            providerSummary={providerSummary}
            providerLoadState={chatEngine.client ? providerAuthSnapshot.providerLoadState : { status: "idle", error: null }}
            onRetryProviders={async () => { await providerAuthStore.refreshProviders({ force: true }); }}
            connectedProviders={connectedProviders}
            disconnectingProviderId={null}
            providerConnectError={providerAuthSnapshot.providerAuthError}
            providerDisconnectStatus={null}
            providerDisconnectError={null}
            onOpenProviderAuth={() => {
              setStartOnTeam(false);
              handleOpenProviderAuth();
            }}
            onDisconnectProvider={async (providerId, credentialID) => {
              const message = await providerAuthStore.disconnectProvider(providerId, credentialID);
              if (typeof message === "string" && message.trim()) {
                toast.info(message);
              }
            }}
            canDisconnectProvider={(provider) =>
              localProviderStates.get(provider.id) !== "managed_by_organization" &&
              (provider.id.trim().toLowerCase() === "opencode" || !!provider.accounts?.length || provider.source !== "env")
            }
            disabledProviders={chatEngine.client ? hiddenProviders : []}
            enablingProviderId={enablingProviderId}
            onEnableProvider={async (providerId) => {
              setEnablingProviderId(providerId);
              try {
                const message = await providerAuthStore.enableProvider(providerId);
                if (message.trim()) {
                  toast.info(message);
                }
              } catch {
              } finally {
                setEnablingProviderId(null);
              }
            }}
            canAddProviders={!providerAuthStore.isProviderAddRestricted()}
            signedIn={cloudSession.isSignedIn}
            organizationName={cloudSession.activeOrgName}
            localProviderStates={localProviderStates}
            cloudProviderIds={new Set([
              ...Object.values(settingsImportedCloudProviders).map((p) => p.providerId),
              ...(openWorkModelsEntitled || openWorkModelsAvailable ? ["openwork"] : []),
            ])}
            gatewayProviderIds={gatewayProviderIds}
            {...cloudGatewayProps}
            showOpenWorkModelsSyncing={showOpenWorkModelsSyncing}
            autoPreferences={visibleAutoPreferences}
            autoSwitchedOff={autoSwitchedOff}
            autoBusy={autoBusy}
            autoError={autoError}
            autoNotice={autoNotice}
            onSetAutoEnabled={autoClient ? (enabled) => void setAutoEnabled(enabled) : undefined}
            showOpenWorkModelsDeviceRow={openWorkModelsRow.showDeviceRow}
            organizationProviderIds={organizationProviderIds}
            onOpenDen={openProviderCloudPage}
            cloudProvidersView={
              <CloudProvidersView
                runtimeWorkspaceId={runtimeWorkspaceId}
                key={`${cloudSession.baseUrl}:${cloudSession.activeOrganization?.id ?? "signed-out"}`}
                embedded
                audience
                onOpenDen={openProviderCloudPage}
                onManageGateway={openProviderCloudPage ? openGateway : undefined}
                onManageProvider={deviceShare.canShare ? id => manage(cloudSession.baseUrl, { providerId: id }, props.embedded ? props.onClose : undefined) : undefined}
                onOpenModelConnections={() => { void platform.openLink(denDashboardUrl(readDenSettings().baseUrl, "modelConnections")); }}
                {...cloudGatewayProps}
                checkDesktopAppRestriction={checkDesktopRestriction}
                cloudOrgProviders={providerAuthSnapshot.cloudOrgProviders}
                connectCloudProvider={providerAuthStore.connectCloudProvider}
                importedCloudProviders={settingsImportedCloudProviders}
                importsUnavailable={
                  openworkServerSnapshot.openworkServerCapabilities?.config?.read === false ||
                  openworkServerSnapshot.openworkServerCapabilities?.config?.write === false
                }
                lastSyncError={providerAuthSnapshot.lastSyncError}
                openworkServerAvailable={Boolean(openworkServerSnapshot.openworkServerClient)}
                onOpenAccount={!providerAuthStore.isProviderAddRestricted() ? () => {
                  setStartOnTeam(true);
                  handleOpenProviderAuth();
                } : openCloudAccountSettings}
                refreshCloudOrgProviders={providerAuthStore.refreshCloudOrgProviders}
                serverSync={providerAuthSnapshot.cloudProviderServerSync}
                shareEmptyState={deviceShare.emptyState}
                openWorkModelsToggle={openWorkModelsRow.orgRowManaged ? { managed: true } : openWorkModelsRow.orgRowToggle && chatEngine.client ? {
                  turnedOff: openWorkModelsRow.orgTurnedOff,
                  busy: openWorkModelsBusy || autoBusy,
                  onToggle: setOrgOpenWorkModelsEnabled,
                } : undefined}
              />
            }
          />
          </>
        );
      case "ollama":
        if (checkDesktopRestriction({ restriction: "allowLocalModels" })) {
          return <LocalModelsBlocked organizationName={cloudSession.activeOrgName} />;
        }
        return (
          <OllamaConfig
            onTestProvider={personalTest}
            busy={localProviderBusy}
            status={localProviderStatus}
            error={localProviderError}
            onInstall={installLocalProvider}
            onSync={syncLocalProvider}
          />
        );
      case "preferences":
        return (
          <PreferencesView
            scope={appScope}
            modelOptions={personalOptions}
            busy={busy}
            linkOpenDestination={local.prefs.linkOpenDestination}
            onLinkOpenDestinationChange={(linkOpenDestination) => {
              local.setPrefs((previous) => ({ ...previous, linkOpenDestination, askBeforeOpeningLinks: false }));
            }}
            showThinking={local.prefs.showThinking}
            onToggleShowThinking={() => {
              local.setPrefs((previous) => ({ ...previous, showThinking: !previous.showThinking }));
            }}
            autoCompactContext={autoCompactContext}
            autoCompactContextBusy={autoCompactContextBusy || !autoCompactContextEditable}
            onToggleAutoCompactContext={toggleAutoCompactContext}
            analyticsEnabled={local.prefs.analyticsEnabled}
            onToggleAnalytics={() => {
              local.setPrefs((previous) => ({ ...previous, analyticsEnabled: !previous.analyticsEnabled }));
            }}
            followUpDefault={local.prefs.followUpDefault}
            onFollowUpDefaultChange={(followUpDefault) => {
              local.setPrefs((previous) => ({ ...previous, followUpDefault }));
            }}
            keepAwake={local.prefs.keepAwake}
            onToggleKeepAwake={() => {
              local.setPrefs((previous) => ({ ...previous, keepAwake: !previous.keepAwake }));
            }}
            desktopNotifications={local.prefs.desktopNotifications}
            onDesktopNotificationsChange={(desktopNotifications) => {
              local.setPrefs((previous) => ({ ...previous, desktopNotifications }));
            }}
          />
        );
      case "extensions":
        return (
          <ExtensionsView
            busy={busy}
            hideDescription={props.standaloneExtensions !== true}
            selectedWorkspaceRoot={selectedWorkspaceRoot}
            canEditPlugins={allowManageExtensions}
            canUseGlobalScope
            accessHint={allowManageExtensions ? null : desktopRestrictionNotice("allowManageExtensions")}
            suggestedPlugins={SUGGESTED_PLUGINS}
            extensions={extensionsStore}
            initialSection={route.extensionsSection}
            detailId={route.extensionDetailId ?? null}
            onDetailIdChange={(id, filter) => {
              const section = filter ? sectionForFilter(filter) : "all";
              navigateSettingsPath(id ? `extensions/${encodeURIComponent(id)}` : section === "all" ? "extensions" : `extensions/${section}`);
            }}
            setSectionRoute={(section) => {
              const path = section === "all" ? "extensions" : `extensions/${section}`;
              navigateSettingsPath(path);
            }}
            onRefresh={() => {
              void connectionsStore.syncCloudControlMcp({ force: true }).then(() => {
                void connectionsStore.refreshMcpServers();
              });
              void extensionsStore.refreshPlugins();
              void extensionsStore.refreshCloudOrgMarketplaces({ force: true });
              void orgMcpConnections.refresh();
              void refreshConnectCapabilities({ force: true });
            }}
            mcpView={({ initialFilter, onFilterChange, initialState, pluginsContent, detailId, onDetailIdChange, onRefresh }) => (
              <McpView
                headerActionsTarget={props.libraryHeaderActionsTarget}
                pluginsContent={pluginsContent}
                onOpenCloudAccount={() => navigate(selectedWorkspaceId ? workspaceSettingsRoute(selectedWorkspaceId, "cloud-account") : "/settings/cloud-account")}
                onSignInForConnector={(path) => signInToCloud({ path, fallback: openCloudAccountSettings })}
                busy={busy}
                selectedWorkspaceRoot={selectedWorkspaceRoot}
                    mcpServers={connectionsSnapshot.mcpServers}
                mcpStatus={connectionsSnapshot.mcpStatus}
                mcpLastUpdatedAt={connectionsSnapshot.mcpLastUpdatedAt}
                mcpStatuses={connectionsSnapshot.mcpStatuses}
                managedOAuthAvailable={connectionsSnapshot.managedOAuthAvailable}
                mcpConnectingName={connectionsSnapshot.mcpConnectingName}
                allowManageExtensions={allowManageExtensions}
                quickConnect={extensionItems.quickConnectEntries}
                enablementContext={enablementContext}
                builtInExtensionsDisabled={builtInExtensionsDisabled}
                connectMcp={(entry) => {
                  return connectionsStore.connectMcp(entry);
                }}
                configSlotForEntry={extensionController.configSlotForEntry}
                isExtensionConnected={extensionController.isConnected}
                authorizeMcp={(entry) => {
                  void connectionsStore.authorizeMcp(entry);
                }}
                logoutMcpAuth={(name) => connectionsStore.logoutMcpAuth(name)}
                removeMcp={(name) => {
                  void connectionsStore.removeMcp(name);
                }}
                setMcpEnabled={
                  routeOpenworkStatus === "connected" && routeOpenworkCapabilities?.mcp?.write
                    ? (name, enabled) => connectionsStore.setMcpEnabled(name, enabled)
                    : undefined
                }
                readConfigFile={readMcpConfigFile}
                installedSkills={librarySkills}
                installedCommands={libraryCommands}
                installedAgents={libraryAgents}
                availableConnectMcpServers={libraryConnectMcpServers}
                availableConnectMcpStatuses={connectCapabilities.mcpStatuses}
                inventoryLoading={connectCapabilitiesLoading || (orgMcpConnections.loading && !orgMcpConnections.loaded)}
                inventoryError={connectCapabilitiesError}
                installedPlugins={libraryConnectPlugins}
                orgMcpItems={orgMcpConnectionItems}
                organizationName={cloudSession.activeOrgName}
                orgMcpError={orgMcpConnections.error}
                uninstallSkill={(name) => { void extensionsStore.uninstallSkill(name); }}
                removeCloudPlugin={(pluginId) => { void extensionsStore.removeCloudOrgPlugin(pluginId); }}
                hasLocalPluginCopy={(pluginId) => Boolean(extensionsSnapshot.importedCloudPlugins[pluginId])}
                orgMcpConnectingId={orgMcpConnections.connectingId}
                beginConnectedAppReturn={props.beginConnectedAppReturn}
                connectOrgMcp={(connectionId, options) => { void orgMcpConnections.connect(connectionId, options); }}
                reconnectOrgMcp={(connectionId, options) => { void orgMcpConnections.connect(connectionId, { ...options, forceFreshAuthorization: true }); }}
                orgMcpDisconnectingId={orgMcpConnections.disconnectingId}
                disconnectOrgMcp={(connectionId) => { void orgMcpConnections.disconnect(connectionId); }}
                readSkill={readLibrarySkill}
                createLibraryItem={(kind, input) => extensionsStore.createLibraryItem(kind, input)}
                onLibraryListsRefresh={loadLibraryLists}
                key={libraryAdd ?? "inventory"}
                initialAdd={libraryAdd}
                initialConnector={libraryAdd === "connection" ? new URLSearchParams(location.search).get("connector") ?? undefined : undefined}
                extensionsPath={selectedWorkspaceId ? workspaceExtensionsRoute(selectedWorkspaceId) : globalExtensionsRoute()}
                guidedConnectors
                connectorAccess={localConnectorSharing}
                initialFilter={initialFilter}
                onFilterChange={onFilterChange}
                initialState={initialState}
                detailId={detailId}
                onDetailIdChange={onDetailIdChange}
                onRefresh={onRefresh}
                opencodeImport={opencodeConnectionsImport}
                libraryModels={libraryModelProviders ? {
                  providers: libraryModelProviders,
                  signingInKey: connectingGatewayProviderId,
                  onSignIn: (signInKey) => {
                    const provider = gatewayConnectProviders.find((candidate) => gatewayConnectProviderKey(candidate) === signInKey);
                    if (!provider) return;
                    void handleConnectGatewayProvider(provider);
                  },
                  onCancelSignIn: () => {
                    gatewayConnectAbort.current?.abort();
                    setConnectingGatewayProviderId(null);
                  },
                  onOpenAiProviders: () => navigateSettingsPath("ai"),
                } : undefined}
              />
            )}

          />
        );
      case "cloud-account":
        return (
          <CloudAccountView
            developerMode={developerMode}
            session={denSession}
          />
        );
      case "usage":
        return <GatewayUsageSettingsView onOpenAccount={openCloudAccountSettings} />;
      case "cloud-providers":
        return (
          <CloudProvidersView
            runtimeWorkspaceId={runtimeWorkspaceId}
            checkDesktopAppRestriction={checkDesktopRestriction}
            cloudOrgProviders={providerAuthSnapshot.cloudOrgProviders}
            connectCloudProvider={providerAuthStore.connectCloudProvider}
            importedCloudProviders={settingsImportedCloudProviders}
            importsUnavailable={
              openworkServerSnapshot.openworkServerCapabilities?.config?.read === false ||
              openworkServerSnapshot.openworkServerCapabilities?.config?.write === false
            }
            lastSyncError={providerAuthSnapshot.lastSyncError}
            openworkServerAvailable={Boolean(openworkServerSnapshot.openworkServerClient)}
            onOpenAccount={openCloudAccountSettings}
            refreshCloudOrgProviders={providerAuthStore.refreshCloudOrgProviders}
            {...cloudGatewayProps}
            serverSync={providerAuthSnapshot.cloudProviderServerSync}
          />
        );
      case "import":
        return (
          <SettingsStack>
            <ClaudeImportView
              key={runtimeWorkspaceId ?? selectedWorkspaceId}
              client={openworkClient}
              workspaceId={runtimeWorkspaceId ?? selectedWorkspaceId}
              onOpenSession={(sessionId) => navigate(workspaceSessionRoute(selectedWorkspaceId, sessionId))}
            />
          </SettingsStack>
        );
      case "advanced":
        return (
          <SettingsStack>
            <AdvancedView
              sectionId={route.advancedSection}
              key={runtimeWorkspaceId ?? selectedWorkspaceId}
              busy={busy}
              clientConnected={Boolean(opencodeClient)}
              opencodeConnectStatus={null}
              openworkServerStatus={openworkServerSnapshot.openworkServerStatus}
              developerMode={developerMode}
              toggleDeveloperMode={toggleDeveloperMode}
              opencodeDevModeEnabled={false}
              openDebugDeepLink={async () => ({ ok: false, message: "Debug deep links are not wired into the React settings route yet." })}
              cloudMcpUrl={openworkCloudMcpUrl}
              canInspectRuntimeConfig={Boolean(openworkClient && selectedWorkspaceId)}
              getRuntimeConfigStatus={async () => {
                if (!openworkClient || !selectedWorkspaceId) {
                  throw new Error("Select a workspace to inspect runtime config.");
                }
                return openworkClient.getRuntimeConfigStatus(selectedWorkspaceId);
              }}
              cloudMcpHealth={cloudMcpHealth}
              refreshCloudMcpHealth={refreshCloudMcpHealth}
              canCheckCloudMcpHealth={Boolean((selectedWorkspaceEndpoint?.client ?? openworkClient) && runtimeWorkspaceId?.trim())}
              appVersion={electronUpdaterState.appVersion}
              copyDiagnosticsReport={copyDiagnosticsReport}
              organizationServer={denSession}
              engineClient={openworkClient}
            />
            {platform.capabilities.localRuntimeControl ? (
              <RecoveryView
                anyActiveRuns={false}
                workspaceConfigPath={selectedWorkspaceRoot ? `${selectedWorkspaceRoot}/.opencode/openwork.json` : ""}
                resetConfigBusy={resetConfigBusy}
                onResetAppConfigDefaults={() => {}}
                configActionStatus={configActionStatus}
                cacheRepairBusy={false}
                cacheRepairResult={null}
                onRepairOpencodeCache={() => {}}
                dockerCleanupBusy={false}
                dockerCleanupResult={null}
                onCleanupOpenworkDockerContainers={() => {}}
              />
            ) : null}
            <EffectivePermissionsPanel
              openworkServerClient={openworkClient}
              openworkServerStatus={routeOpenworkStatus}
              openworkServerCapabilities={routeOpenworkCapabilities}
              runtimeWorkspaceId={runtimeWorkspaceId}
              projectName={project?.name}
              refreshToken={permissionsRefreshToken}
            />
          </SettingsStack>
        );
      case "appearance":
        return (
          <AppearanceView
            projects={projects}
            busy={busy}
            themeMode={themeMode}
            setThemeMode={setThemeModeState}
            language={currentLocale() as Language}
            setLanguage={setLocale}
            hideTitlebar={hideTitlebar}
            toggleHideTitlebar={() => setHideTitlebar((current) => !current)}
          />
        );
      case "shortcuts":
        return (
          <KeyboardShortcutsView
            client={chatEngine.client}
            baseUrl={chatEngine.baseUrl}
            pickerOptions={modelPicker.actionOptions}
            directory={selectedWorkspaceRoot}
            pushToTalkEnabled={pushToTalkEnabled}
            onOpenProviders={() => navigateSettingsPath("ai")}
          />
        );
      case "computer":
        return <ComputerUseView />;
      case "devices":
        return <DevicesSettingsPanel />;
      case "updates":
        return (
          <UpdatesView
            busy={busy}
            webDeployment={platform.platform === "web"}
            appVersion={electronUpdaterState.appVersion}
            updateEnv={electronUpdaterState.updateEnv}
            updateAutoCheck={updateAutoCheck}
            toggleUpdateAutoCheck={() => setUpdateAutoCheck((current) => !current)}
            updateAutoDownload={updateAutoDownload}
            toggleUpdateAutoDownload={() => setUpdateAutoDownload((current) => !current)}
            updateStatus={electronUpdaterState.updateStatus}
            anyActiveRuns={activeReloadBlockingSessions.length > 0}
            checkForUpdates={electronUpdaterState.checkForUpdates}
            downloadUpdate={electronUpdaterState.downloadUpdate}
            installUpdateAndRestart={electronUpdaterState.installUpdateAndRestart}
            releaseChannel={local.prefs.releaseChannel ?? "stable"}
            onReleaseChannelChange={electronUpdaterState.setReleaseChannel}
            alphaChannelSupported={
              isElectronRuntime() &&
              isMacPlatform() &&
              readDesktopDistributionInfo().flavor === "public" &&
              desktopConfig.config.allowAlphaUpdates !== false
            }
          />
        );
      case "environment":
        return (
          <EnvironmentView
            client={openworkServerSnapshot.openworkServerClient}
            onApplyChanges={isDesktopRuntime() ? handleApplyEnvironmentChanges : undefined}
            applyBlocked={activeReloadBlockingSessions.length > 0}
            applyBlockedReason={
              activeReloadBlockingSessions.length > 0
                ? t("settings.environment.apply_blocked_active_tasks")
                : null
            }
            runtimeKey={environmentRuntimeKey}
          />
        );
      case "debug":
        return (
          <DebugView
            key={runtimeWorkspaceId ?? selectedWorkspaceId}
            {...debugViewProps}
            agentAccess={{
              client: selectedWorkspaceEndpoint?.client ?? openworkClient,
              workspaceId: runtimeWorkspaceId,
              currentModel: currentCloudMcpModel ?? null,
              onHealthChange: handleCloudMcpHealthChange,
            }}
            agentContextDiagnostics={{
              scopeKey: diagnosticsScopeKey,
              available: diagnosticsAvailable,
              onRun: runAgentContextDiagnostics,
            }}
          />
        );
      default:
        return null;
    }
  })();

  return (
    <ChatModelContext.Provider value={chatModelSettings}>
    <GatewayModelAccessProvider
      providers={gatewayConnectProviders}
      disabledProviders={disabledProviders}
      scopeKey={JSON.stringify([selectedWorkspaceRoot, opencodeBaseUrl, cloudSession.activeOrganization?.id, cloudSession.isSignedIn])}
      login={(provider, signal, model) => handleConnectGatewayProvider(provider, { signal, model })}
    >
      {props.standaloneExtensions ? (
        <div data-extensions-main-surface className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-background">
          <div className="min-h-0 min-w-0 flex-1 overflow-y-auto px-4 py-5 sm:px-8">{settingsView}</div>
        </div>
      ) : (
        <SettingsShell
          activeTab={route.tab}
          projectName={project?.name}
          onSelectTab={(tab) => navigateSettingsPath(tab === "project" ? projectSettingsPath(project?.groupId) : tab)}
          developerMode={developerMode}
          selectedWorkspaceId={selectedWorkspaceId}
          selectedWorkspaceName={selectedWorkspaceName}
          selectedWorkspaceColor={selectedWorkspaceColor}
          workspaces={workspaceOptions}
          onSelectWorkspace={handleSelectSettingsWorkspace}
          headerStatus={route.tab === "permissions" && permissionsWorkspaceState !== "connected" && permissionsWorkspaceState !== "disconnected" ? undefined : routeOpenworkStatus}
          busyHint={loading && route.tab !== "permissions" ? t("session.loading_detail") : busyLabel}
          onClose={props.onClose ?? (() => navigate(project
            ? projectSettingsReturnRoute(selectedWorkspaceId, navigationWorkspaceId, navigationSessionId, readNavigationGroup(location.state, "draftGroup"))
            : settingsReturnRoute(selectedWorkspaceId, navigationWorkspaceId, navigationSessionId)))}
          compact={props.embedded}
          paneHistory={props.embedded ? {
            canGoBack: pane.index > 0,
            canGoForward: pane.index < pane.paths.length - 1,
            onNavigate: direction => setPane(current => ({
              ...current,
              index: Math.max(0, Math.min(current.paths.length - 1, current.index + (direction === "back" ? -1 : 1))),
            })),
          } : undefined}
        >
          {route.tab === "project" ? (
            <PublicPart path="settings.project.body" active={!settingsTabBlocked} value={{ embedded: Boolean(props.embedded) }}>
              {settingsView}
            </PublicPart>
          ) : (
            <PublicPart path="settings.page.body" active={!settingsTabBlocked && route.tab !== "recovery"}
              value={{ tab: route.tab, embedded: Boolean(props.embedded) }}>
              {settingsView}
            </PublicPart>
          )}
        </SettingsShell>
      )}

      <CommandPalette
        engineClient={openworkClient}
        open={commandPaletteOpen}
        onClose={() => setCommandPaletteOpen(false)}
        developerMode={developerMode}
        onToggleSidebar={toggleSidebar}
        onOpenAutomations={() => navigate(automationsRoute())}
        projects={projects.active}
        onCreateNewSession={handleCreatePaletteSession}
        onOpenSession={(workspaceId, sessionId) => {
          navigate(workspaceSessionRoute(workspaceId, sessionId));
        }}
        onOpenSettings={(path = "/settings/general") => {
          const settingsPath = path.replace(/^\/settings\//, "");
          if (props.standaloneExtensions) {
            navigate(
              selectedWorkspaceId
                ? workspaceSettingsRoute(selectedWorkspaceId, settingsPath)
                : `/settings/${settingsPath}`,
            );
            return;
          }
          navigateSettingsPath(settingsPath);
        }}
        onOpenExtensions={(section) => {
          const target = selectedWorkspaceId
            ? workspaceExtensionsRoute(selectedWorkspaceId, section)
            : globalExtensionsRoute(section);
          navigate(target);
        }}
        onOpenModelPicker={() => window.requestAnimationFrame(openModelPicker)}
        modelOptions={modelPicker.actionOptions}
        selectedModel={defaultModel.model ?? undefined}
        selectedModelBehavior={defaultModel.variant}
        onSelectModel={changeDefaultModel}
        sessions={paletteSessionOptions}
        extraItems={[
          ...(checkDesktopRestriction({ restriction: "allowControlSettings" }) ? [] : [developerModePaletteItem]),
          settingsFindPaletteItem,
        ]}
      />

      <ProviderAuthModal
        key={JSON.stringify([cloudSession.baseUrl, cloudSession.user?.id, cloudSession.activeOrganization?.id, runtimeWorkspaceId])}
        renderPicker={picker => <ProviderAudiencePicker {...picker}
          key={startOnTeam ? "team" : "personal"}
          startOnTeam={startOnTeam}
          signIn={<DenSignedOutPanel {...denSession} teamReturnPath={teamReturnPath} />}
          onAccount={openCloudAccountSettings}
          teamReturnPath={teamReturnPath}
          allowed={providerId => !isDesktopProviderBlocked({ providerId, checkRestriction: checkDesktopRestriction })}
          onLocalModels={checkDesktopRestriction({ restriction: "allowLocalModels" }) ? undefined : () => {
            providerAuthStore.closeProviderAuthModal();
            navigateSettingsPath("ollama");
          }}
          onAdded={providerAuthStore.syncSharedDeviceProvider}
        />}
        onConnected={returnToModels ? () => modelPicker.setOpen(true) : undefined}
        open={providerAuthSnapshot.providerAuthModalOpen}
        loading={false}
        submitting={providerAuthSnapshot.providerAuthBusy}
        error={providerAuthSnapshot.providerAuthError}
        preferredProviderId={providerAuthSnapshot.providerAuthPreferredProviderId}
        providers={providerAuthSnapshot.providerAuthProviders.filter(
          (provider) =>
            !isDesktopProviderBlocked({
              providerId: provider.id,
              checkRestriction: checkDesktopRestriction,
            }),
        )}
        accounts={providerAccounts}
        connectedProviderIds={providerConnectedIds}
        keylessProviderIds={keylessProviderIds(providers)}
        gatewayProviderIds={gatewayProviderIds}
        authMethods={Object.fromEntries(
          Object.entries(providerAuthSnapshot.providerAuthMethods).filter(
            ([providerId]) =>
              !isDesktopProviderBlocked({
                providerId,
                checkRestriction: checkDesktopRestriction,
              }),
          ),
        )}
        claudeAgent={providerAuthSnapshot.claudeAgent}
        onConnectClaudeAgent={providerAuthStore.connectClaudeAgent}
        onSignInClaudeAgent={providerAuthStore.signInClaudeAgent}
        onCancelClaudeAgentSignIn={providerAuthStore.cancelClaudeAgentSignIn}
        onCheckClaudeAgentInstalled={providerAuthStore.checkClaudeAgentInstalled}
        onSelect={providerAuthStore.startProviderAuth}
        replacing={replacement?.label}
        onTestProvider={personalTest}
        onSubmitApiKey={(id, key, answers, testedModel, saveRefusedKey) => {
          if (replacement && (replacement.provider !== id || replacement.workspace !== runtimeWorkspaceId || replacement.baseUrl !== chatEngine.baseUrl)) {
            throw new Error("The workspace or provider changed. Choose the key again.");
          }
          return providerAuthStore.submitProviderApiKey(id, key, answers, replacement?.id, testedModel, saveRefusedKey);
        }}
        onSubmitOAuth={providerAuthStore.completeProviderAuthOAuth}
        onRefreshProviders={providerAuthStore.refreshProviders}
        hideOpenWorkModelsDeviceRow={!openWorkModelsRow.showDeviceRow}
        openWorkModelsState={visibleAutoPreferences ? !visibleAutoPreferences.enabled ? "off" : visibleAutoPreferences.available ? "included" : "unavailable" : undefined}
        organizationName={cloudSession.activeOrgName}
        organizationProviderIds={organizationProviderIds}
        organizationProviderCount={cloudSession.isSignedIn ? new Set([...providerAuthSnapshot.cloudOrgProviders.map((provider) => provider.id), ...Object.keys(settingsImportedCloudProviders), ...gatewayConnectProviders.map((provider) => provider.cloudProviderId)]).size : undefined}
        onOpenDen={cloudSession.isSignedIn ? openGateway : undefined}
        onClose={() => {
          setStartOnTeam(false);
          setReturnToModels(false);
          setReplacement(null);
          providerAuthStore.closeProviderAuthModal();
        }}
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
      <ConnectionsModals
        client={chatEngine.client}
        projectDir={selectedWorkspaceRoot}
        reloadBlocked={activeReloadBlockingSessions.length > 0}
        activeSessions={activeReloadBlockingSessions}
        onForceStopSession={async (sessionId) => {
          if (!activeClient) return;
          await abortSessionSafe(activeClient, sessionId, undefined, {
            source: "settings.connections.force_stop_session",
            initiator: "user",
            reason: "force stop active session from connections modal",
          });
        }}
        onReloadEngine={reloadCoordinator.reloadWorkspaceEngine}
        modalState={{
          mcpAuthModalOpen: connectionsSnapshot.mcpAuthModalOpen,
          mcpAuthEntry: connectionsSnapshot.mcpAuthEntry,
          mcpAuthNeedsReload: connectionsSnapshot.mcpAuthNeedsReload,
        }}
        onCloseMcpAuthModal={() => connectionsStore.closeMcpAuthModal()}
        onMcpAuthenticated={(name) => connectionsStore.recordMcpAuthenticated(name)}
        onCompleteMcpAuthModal={() => connectionsStore.completeMcpAuthModal()}
      />
      <PublicPart path="settings.page.modelPicker" active={modelPicker.open} value={{ project: route.tab === "project" }}>
        <ModelPickerModal
          open={modelPicker.open}
          options={modelPicker.options}
          knownOptions={modelPicker.knownOptions}
          disabledProviders={disabledProviders}
          gatewayProviderIds={gatewayProviderIds}
          gatewayConnectProviders={gatewayConnectProviders}
          onConnectGatewayProvider={(provider) => { void handleConnectGatewayProvider(provider); }}
          query={modelPicker.query}
          setQuery={modelPicker.setQuery}
          target="default"
          currentBehaviorValue={defaultModel.variant}
          current={defaultModel.model ?? { providerID: "", modelID: "" }}
          onSelect={(next: ModelRef) => {
            changeDefaultModel(next);
            modelPicker.setOpen(false);
          }}
          onBehaviorChange={project && route.tab === "project" ? changeDefaultModel
            : (_model, value) => local.setPrefs((previous) => ({ ...previous, modelVariant: value }))}
          catalogState={modelPicker.catalogState}
          onRefreshOrganizationModels={async () => { await providerAuthStore.refreshCloudOrgProviders({ force: true }); }}
          onOpenSettings={() => {
            modelPicker.setOpen(false);
            setReturnToModels(true);
            handleOpenProviderAuth();
          }}
          onOpenProviderSettings={() => navigateSettingsPath("ai")}
          onClose={() => modelPicker.setOpen(false)}
        />
      </PublicPart>
    </GatewayModelAccessProvider>
    </ChatModelContext.Provider>
  );
}

export function SettingsRoute() {
  return <SettingsSurface />;
}

export function SettingsSurface(props: SettingsSurfaceProps) {
  return (
    <CloudSessionProvider>
      <SettingsRouteContent {...props} />
    </CloudSessionProvider>
  );
}
