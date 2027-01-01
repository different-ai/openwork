/** @jsxImportSource react */
import { ConnectionDeviceSettings } from "@/react-app/design-system/mcp-app-devices";
import { connectorSetupDestination, useOrganizationNavigation } from "@/react-app/infra/organization-navigation";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useEffect, useId, useMemo, useReducer, useRef, useState, type ReactNode, type SetStateAction } from "react";
import { createPortal } from "react-dom";
import { useQuery } from "@tanstack/react-query";
import { toast } from "@/components/ui/sonner";
import {
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  Code2,
  ExternalLink,
  FileText,
  FolderOpen,
  Info,
  LayoutGrid,
  Loader2,
  Plug,
  Plus,
  Power,
  Settings2,
} from "lucide-react";

import { desktopRestrictionNotice } from "../../../../app/cloud/desktop-app-restrictions";
import { OpencodeConnectionsImport, type OpencodeConnectionsImportSource } from "../../connections/opencode-connections-import";
import { isBuiltInOpenWorkExtension, getMcpServerName, type McpDirectoryInfo } from "../../../../app/constants";
import { evaluateEnablement } from "../../../../app/enablement";
import type { EnablementResult } from "../../../../app/extensions";
import type { CloudImportedPlugin, CloudImportedPluginFile } from "../../../../app/cloud/import-state";
import { connectorTitle, ExtensionCard, LibraryRowSource } from "../../../design-system/extension-card";
import { ExtensionDetailModal } from "../../../design-system/extension-detail-modal";
import { LibraryBreadcrumbs, type LibraryBreadcrumb } from "../../../design-system/library-breadcrumbs";
import { resolveExtensionIconUrl } from "../../../design-system/extension-icon-src";
import { onboardingConnectorLogo } from "../../../design-system/connector-logos";
import { discoveryPresets, matchesConnector, needsAccessRequest, suitePresets } from "../connector-catalog";
import { ConnectorAccessRequest } from "./connector-access-request";
import { useConnectorRequests } from "../use-connector-requests";
import {
  isOrgMcpConnectionReady,
  isOrgMcpConnectionItem,
  orgMcpConnectionActionLabel,
  resolveExtensionInventoryGroup,
  type ExtensionInventoryGroup,
  type ExtensionItem,
} from "../extension-items";
import {
  extensionFilterLabel,
  extensionTaxonomyLabel,
  isLibraryMcpDirectoryEntry,
  matchesExtensionFilter,
  primaryLibraryFilter,
  taxonomyForDirectoryEntry,
  type ExtensionInventoryFilter,
  type ExtensionInventoryState,
  type ExtensionTaxonomy,
} from "../extension-taxonomy";
import { RefreshButton } from "../settings-section";
import { recordedConnectorState, recordedConnectorNote } from "../connector-readiness";
import { SettingsListSearchInput } from "../settings-list";
import {
  openDesktopUrl,
  openDesktopPath,
  readOpencodeConfig,
  revealDesktopItemInDir,
  type OpencodeConfigFile,
} from "../../../../app/lib/desktop";
import { isDenSessionSnapshotCurrent, markFeatureUsed, readDenSettings, type DenExternalMcpConnection, type DenExternalMcpPreset } from "../../../../app/lib/den";
import { getVerifiedDenIdentity } from "@/react-app/kernel/den-auth-context";
import { providerSetupProblem } from "../../connections/connection-sign-in-problem";
import type { OrgMcpConnectOptions, OrgMcpConnectionReady } from "../../connections/use-org-mcp-connections";
import type { DenLibraryConnectionItem, DenLibraryPluginItem } from "../../../../app/lib/den-library";
import {
  getMcpIdentityKey,
  normalizeMcpSlug,
} from "../../../../app/mcp";
import type { McpServerEntry, McpStatusMap } from "../../../../app/types";
import { isDesktopRuntime, isWindowsPlatform } from "../../../../app/utils";
import { t } from "../../../../i18n";
import { Button } from "@/components/ui/button";
import { CloudSignInBanner } from "@/react-app/domains/cloud/cloud-sign-in-banner";
import { ModuleLibrary } from "@/react-app/kernel/modules/library";
import { useModules } from "@/react-app/kernel/modules/runtime";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Skeleton } from "@/components/ui/skeleton";
import { ConfirmModal } from "../../../design-system/modals/confirm-modal";
import { isConnectDirectMcpServerName } from "../../connections/cloud-mcp-user-state";
import { AddMcpModal } from "../../connections/modals/add-mcp-modal";
import type { McpConnectResult } from "../../connections/store";
import {
  canDisconnectMemberConnection,
  canMemberAuthorizeConnection,
} from "../../connections/native-provider-connections";
import {
  isOpenWorkExtensionEnabled,
  isOpenWorkExtensionHidden,
  OPENWORK_EXTENSION_STATE_CHANGED,
  setOpenWorkExtensionEnabled,
  setOpenWorkExtensionHidden,
} from "../extension-state";
import {
  initialMcpViewLocalState,
  mcpViewLocalReducer,
  type ConfigScope,
  type McpViewLocalState,
} from "./mcp-view-state";
import { useCloudSession } from "../cloud/cloud-session-provider";
import { isConnectAdminRole } from "../connect-cloud-readiness";
import { useDenAuth } from "../../cloud/den-auth-provider";
import {
  libraryAddAction,
  libraryAddKindsForFilter,
  libraryAgentDetailId,
  libraryCommandDetailId,
  libraryCommandTriggers,
  libraryPluginFileDisplayName,
  libraryPluginFileFallbackDetailId,
  libraryPluginFileKind,
  libraryPluginFilePreferredDetailId,
  parseSkillMarkdown,
  parseLibraryAgentDetailId,
  parseLibraryCommandDetailId,
  parseLibraryPluginFileDetailId,
  type CreateLibraryItemInput,
  type LibraryAddKind,
  type LibraryAgentItem,
  type LibraryAuthorableKind,
  type LibraryCommandItem,
} from "../library";
import {
  audienceAccess,
  canShareConnection,
  connectionAudience,
  emptyLibraryAudience,
  isLibraryAudienceShared,
  libraryAudienceName,
  libraryAudiencePeopleCount,
  libraryCloudItemTaxonomy,
  libraryConnectionAudience,
  type LibraryAudience,
  type LibrarySection,
} from "../library-sharing";
import { ProviderIcon } from "../../../design-system/provider-icon";
import { librarySignInBrand, type LibraryModelProvider } from "../library-models";
import { libraryChatDraft, pluginChat, type LibraryChat } from "../library-chat";
import { useStartSeededChat } from "../../../shell/use-start-seeded-chat";
import { libraryConnectorCues } from "../library-connector-cues";
import { useLibraryCloud, type LibraryEditableSkill, type LibraryShareTarget } from "../use-library-cloud";
import { AddLibraryItemPage } from "./add-library-item-page";
import { LibraryAddControl } from "./library-add-control";
import { AddConnector } from "./add-connector-dialog";
import { connectorUrlKey, isManagedDesktop, reviewLocalConnectors, connectorReturnPath, CUSTOM_CONNECTOR, localConnectorDirectory, presetForConnector, readConnectorSetupMode } from "@/react-app/kernel/connector-setup";
import { LibraryCategories, LibraryToolbar } from "./library-toolbar";
import {
  catalogConnectionNeedsSignIn,
  connectorSummary,
  LibraryConnectorCatalogPage,
  type LibraryConnectorCatalogSignIn,
  type LibraryConnectorCatalogState,
  LibraryConnectorSetupPage,
  type LibraryConnectorSetupInput,
} from "./library-connector-pages";
import { ConnectorPicker } from "./connector-picker";
import { LibraryDeleteDialog } from "./library-delete-dialog";
import { LibraryEditSkillPage, type LibrarySkillDraft } from "./library-edit-skill-page";
import { ConnectorAccessBar, ConnectorAccessLabel, ConnectorAccessMenu, ConnectorLocalDialog, ConnectorSelectRow, type ConnectorPlace } from "./connector-access";
import { LibraryRowMenu, type LibraryRowMenuAction } from "./library-row-menu";
import { kindLabel, LibrarySharePage, targetsFor } from "./library-share-page";
import {
  denLibraryDestination,
  type DenLibraryTarget,
} from "../open-in-den";

export type ReactMcpStatus =
  | "connected"
  | "needs_auth"
  | "reconnect_required"
  | "needs_client_registration"
  | "failed"
  | "disabled"
  | "disconnected";

export type SkillItem = {
  name: string;
  description?: string;
  trigger?: string;
  path: string;
  content?: string;
  origin?: "local" | "openwork-connect";
  marketplaceName?: string;
  pluginName?: string;
  connectCapabilityName?: string;
};

const getSkillHiddenId = (skill: SkillItem) => `skill:${skill.name}`;

export type McpViewProps = {
  busy: boolean;
  selectedWorkspaceRoot: string;
  installedSkills?: SkillItem[];
  installedCommands?: LibraryCommandItem[];
  installedAgents?: LibraryAgentItem[];
  availableConnectMcpServers?: McpServerEntry[];
  availableConnectMcpStatuses?: McpStatusMap;
  inventoryLoading?: boolean;
  inventoryError?: string | null;
  installedPlugins?: CloudImportedPlugin[];
  uninstallSkill?: (name: string) => void;
  removeCloudPlugin?: (pluginId: string) => void | Promise<unknown>;
  hasLocalPluginCopy?: (pluginId: string) => boolean;
  readSkill?: (name: string) => Promise<{ content: string; path?: string } | null>;
  readConfigFile?: (scope: "project" | "global") => Promise<OpencodeConfigFile | null>;
  mcpServers: McpServerEntry[];
  mcpStatus: string | null;
  mcpLastUpdatedAt: number | null;
  mcpStatuses: McpStatusMap;
  mcpConnectingName: string | null;
  managedOAuthAvailable?: boolean;
  allowManageExtensions: boolean;
  quickConnect: McpDirectoryInfo[];
  connectMcp: (entry: McpDirectoryInfo) => Promise<McpConnectResult>;
  authorizeMcp: (entry: McpServerEntry) => void;
  logoutMcpAuth: (name: string) => Promise<void> | void;
  removeMcp: (name: string) => void;
  setMcpEnabled?: (name: string, enabled: boolean) => Promise<void> | void;
  configSlotForEntry?: (entry: McpDirectoryInfo) => React.ReactNode | null;
  isExtensionConnected?: (entry: McpDirectoryInfo) => boolean;
  enablementContext?: import("../../../../app/enablement").EnablementContext;
  builtInExtensionsDisabled?: boolean;
  orgMcpItems?: ExtensionItem[];
  organizationName?: string | null;
  orgMcpError?: string | null;
  orgMcpConnectingId?: string | null;
  beginConnectedAppReturn?: () => OrgMcpConnectionReady | undefined;
  connectOrgMcp?: (connectionId: string, options?: OrgMcpConnectOptions) => void;
  reconnectOrgMcp?: (connectionId: string, options?: OrgMcpConnectOptions) => void;
  orgMcpDisconnectingId?: string | null;
  disconnectOrgMcp?: (connectionId: string) => void;
  initialFilter?: ExtensionInventoryFilter;
  initialAdd?: "connection" | "skill";
  initialConnector?: string;

  guidedConnectors?: boolean;
  connectorAccess?: boolean;
  extensionsPath?: string;
  onFilterChange?: (filter: ExtensionInventoryFilter) => void;
  initialState?: ExtensionInventoryState;
  onStateChange?: (state: ExtensionInventoryState, filter: ExtensionInventoryFilter) => void;
  detailId?: string | null;
  onDetailIdChange?: (id: string | null, filter?: ExtensionInventoryFilter) => void;
  createLibraryItem?: (
    kind: LibraryAuthorableKind,
    input: CreateLibraryItemInput,
  ) => Promise<string>;
  onLibraryListsRefresh?: () => Promise<void> | void;
  onRefresh?: () => void;
  headerActionsTarget?: HTMLDivElement | null;
  pluginsContent?: ReactNode;
  onOpenCloudAccount?: () => void;
  onSignInForConnector?: (returnPath: string) => void;
  opencodeImport?: OpencodeConnectionsImportSource;
  libraryModels?: LibraryModelsSource;
};

export type LibraryModelsSource = {
  providers: LibraryModelProvider[];
  signingInKey: string | null;
  onSignIn: (signInKey: string) => void;
  onCancelSignIn: () => void;
  onOpenAiProviders: () => void;
};

function libraryModelsSummary(provider: LibraryModelProvider, shown = 3): string {
  if (provider.modelNames.length === 0) {
    if (provider.modelCount === 0) return t("extensions.models_none");
    return provider.modelCount === 1 ? t("extensions.models_one") : t("extensions.models_count", { count: String(provider.modelCount) });
  }
  const names = provider.modelNames.slice(0, shown).join(", ");
  const rest = provider.modelNames.length - shown;
  return rest > 0 ? t("extensions.models_names_more", { names, count: String(rest) }) : names;
}

function libraryModelsSignInCopy(provider: LibraryModelProvider): string {
  switch (librarySignInBrand(provider)) {
    case "google":
      return t("extensions.models_sign_in_google");
    case "aws":
      return t("extensions.models_sign_in_aws");
    case "microsoft":
      return t("extensions.models_sign_in_microsoft");
    case "account":
      return t("extensions.models_sign_in_account");
  }
}

const builtInExtensionDisabledReason = () => t("extensions.disabled_by_organization");
const manageExtensionsDisabledReason = () => desktopRestrictionNotice("allowManageExtensions");

const friendlyStatus = (status: ReactMcpStatus) => {
  switch (status) {
    case "connected":
      return t("mcp.friendly_status_ready");
    case "needs_auth":
    case "needs_client_registration":
      return t("mcp.friendly_status_needs_signin");
    case "reconnect_required":
      return t("mcp.friendly_status_reconnect_required");
    case "disabled":
      return t("mcp.friendly_status_paused");
    case "disconnected":
      return t("mcp.friendly_status_offline");
    default:
      return t("mcp.friendly_status_issue");
  }
};

function extensionResourceLabels(entry: McpDirectoryInfo) {
  return entry.extensionManifest?.resources.map((resource) => resource.label ?? resource.id) ?? [];
}

function extensionContributionLabels(entry: McpDirectoryInfo) {
  return entry.extensionManifest?.contributions?.map((contribution) => contribution.label ?? contribution.ref ?? contribution.type) ?? [];
}

function isToggleOnlyExtension(entry: McpDirectoryInfo) {
  if (entry.kind !== "extension") return false;
  return entry.extensionManifest?.contributions?.some((contribution) =>
    contribution.type === "session-side-panel" || contribution.type === "session-rail-item"
  ) === true;
}

type ExtensionDetailTarget =
  | { kind: "entry"; entry: McpDirectoryInfo }
  | { kind: "skill"; skill: SkillItem }
  | { kind: "command"; command: LibraryCommandItem }
  | { kind: "agent"; agent: LibraryAgentItem }
  | { kind: "connect-mcp"; entry: McpServerEntry }
  | { kind: "server"; entry: McpServerEntry }
  | { kind: "plugin"; plugin: CloudImportedPlugin }
  | { kind: "plugin-file"; plugin: CloudImportedPlugin; file: CloudImportedPluginFile }
  | { kind: "org-mcp"; item: ExtensionItem };

function extensionDetailIdForTarget(target: ExtensionDetailTarget): string {
  switch (target.kind) {
    case "entry":
      return getMcpIdentityKey(target.entry);
    case "skill":
      return `skill:${target.skill.name}`;
    case "command":
      return libraryCommandDetailId(target.command);
    case "agent":
      return libraryAgentDetailId(target.agent);
    case "connect-mcp":
      return `connect-mcp:${target.entry.name}`;
    case "server":
      return `server:${target.entry.name}`;
    case "plugin":
      return `plugin:${target.plugin.pluginId}`;
    case "plugin-file":
      return libraryPluginFileFallbackDetailId(target.plugin.pluginId, target.file);
    case "org-mcp":
      return target.item.id.startsWith("org-mcp:")
        ? target.item.id
        : `org-mcp:${target.item.orgMcpConnection?.id ?? target.item.id}`;
  }
}

function resolveExtensionDetailTarget(
  detailId: string,
  lists: {
    quickConnect: McpDirectoryInfo[];
    skills: SkillItem[];
    commands: LibraryCommandItem[];
    agents: LibraryAgentItem[];
    connectMcps: McpServerEntry[];
    servers: McpServerEntry[];
    plugins: CloudImportedPlugin[];
    pendingPlugin?: CloudImportedPlugin | null;
    orgMcpItems: ExtensionItem[];
  },
): ExtensionDetailTarget | null {
  if (detailId.startsWith("skill:")) {
    const name = detailId.slice("skill:".length);
    const skill = lists.skills.find((entry) => entry.name === name);
    return skill ? { kind: "skill", skill } : null;
  }
  const commandId = parseLibraryCommandDetailId(detailId);
  if (commandId) {
    const command = lists.commands.find((entry) => entry.id === commandId || entry.name === commandId);
    return command ? { kind: "command", command } : null;
  }
  const agentName = parseLibraryAgentDetailId(detailId);
  if (agentName) {
    const agent = lists.agents.find((entry) => entry.name === agentName);
    return agent ? { kind: "agent", agent } : null;
  }
  if (detailId.startsWith("connect-mcp:")) {
    const name = detailId.slice("connect-mcp:".length);
    const entry = lists.connectMcps.find((item) => item.name === name || item.id === name);
    return entry ? { kind: "connect-mcp", entry } : null;
  }
  if (detailId.startsWith("server:")) {
    const name = detailId.slice("server:".length);
    const entry = lists.servers.find((item) => item.name === name);
    return entry ? { kind: "server", entry } : null;
  }
  const pluginFileRef = parseLibraryPluginFileDetailId(detailId);
  if (pluginFileRef) {
    const plugin = lists.plugins.find((entry) => entry.pluginId === pluginFileRef.pluginId);
    const file = plugin?.files.find((entry) => entry.configObjectId === pluginFileRef.fileId);
    return plugin && file ? { kind: "plugin-file", plugin, file } : null;
  }
  if (detailId.startsWith("plugin:")) {
    const pluginId = detailId.slice("plugin:".length);
    const plugin = lists.plugins.find((entry) => entry.pluginId === pluginId)
      ?? (lists.pendingPlugin?.pluginId === pluginId ? lists.pendingPlugin : undefined);
    return plugin ? { kind: "plugin", plugin } : null;
  }
  if (detailId.startsWith("org-mcp:")) {
    const connectionId = detailId.slice("org-mcp:".length);
    const item = lists.orgMcpItems.find((entry) =>
      entry.id === detailId
      || entry.orgMcpConnection?.id === connectionId,
    );
    return item ? { kind: "org-mcp", item } : null;
  }
  const entry = lists.quickConnect.find((item) =>
    getMcpIdentityKey(item) === detailId
    || item.id === detailId
    || item.name === detailId,
  );
  return entry ? { kind: "entry", entry } : null;
}

type LibraryScreen =
  | { kind: "list" }
  | { kind: "create"; addKind: LibraryAuthorableKind; fromCatalog?: boolean }
  | { kind: "catalog" }
  | { kind: "connector-setup"; preset: DenExternalMcpPreset; from: "list" | "catalog" }
  | { kind: "share"; pluginId: string }
  | { kind: "share-local"; draft: CreateLibraryItemInput; scope: string; copyId?: string }
  | { kind: "connector-access"; rows: ConnectorAccessRow[] }
  | { kind: "edit"; skill: LibraryEditableSkill };

type ConnectorAccessRow = {
  key: string;
  name: string;
  local: boolean;
  audience: LibraryAudience | null;
  preset?: DenExternalMcpPreset;
  connection?: DenExternalMcpConnection;
};

function AccountScopedMcpView(props: McpViewProps) {
  const { baseUrl, activeOrganization, user } = useCloudSession();
  const { verifiedIdentity } = useDenAuth();
  const scope = JSON.stringify([baseUrl, activeOrganization?.id, user?.id, verifiedIdentity?.principalId,
    verifiedIdentity?.organizationId, props.allowManageExtensions, props.connectorAccess]);
  return (
    <PublicPart path="library.accountView" value={{}}>
      <McpView key={scope} {...props} />
    </PublicPart>
  );
}

function McpView(props: McpViewProps) {
  const cloudSession = useCloudSession();
  const denAuth = useDenAuth();
  const session = readDenSettings();
  const denBaseUrl = session.baseUrl;
  const organization = useOrganizationNavigation();
  const useRoutedDetail = typeof props.onDetailIdChange === "function";
  const [detailParent, setDetailParent] = useState<{ childId: string; plugin: CloudImportedPlugin } | null>(null);
  const [detailTarget, setDetailTarget] = useState<ExtensionDetailTarget | null>(null);
  const [mcpConnectFailure, setMcpConnectFailure] = useState<{ id: string; message: string } | null>(null);
  const [pendingPlugin, setPendingPlugin] = useState<CloudImportedPlugin | null>(null);
  const [detailSkillContent, setDetailSkillContent] = useState<string | null>(null);
  const [openworkUiMcpCommand, setOpenworkUiMcpCommand] = useState<string[] | null>(null);
  const [openworkUiMcpEnvironment, setOpenworkUiMcpEnvironment] = useState<Record<string, string> | null>(null);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<ExtensionInventoryFilter>(primaryLibraryFilter(props.initialFilter));
  const [onlyNeedsSignIn, setOnlyNeedsSignIn] = useState(props.initialState === "needs_signin");
  const [connectorQuery, setConnectorQuery] = useState("");
  const [screen, setScreen] = useState<LibraryScreen>(() => {
    if (props.initialAdd === "connection" && props.initialConnector === CUSTOM_CONNECTOR) return { kind: "create", addKind: "mcp", fromCatalog: true };
    if (props.initialAdd === "connection") return { kind: "catalog" };
    if (props.initialAdd === "skill") return { kind: "create", addKind: "skill" };
    return { kind: "list" };
  });
  const connectionScreenRef = useRef(screen);
  connectionScreenRef.current = screen;
  const [deleteTargetId, setDeleteTargetId] = useState<string | null>(null);
  const [, setExtensionStateVersion] = useState(0);

  const [localState, dispatchLocal] = useReducer(
    mcpViewLocalReducer,
    initialMcpViewLocalState,
  );
  const {
    logoutOpen,
    logoutTarget,
    logoutBusy,
    removeOpen,
    removeTarget,
    configScope,
    projectConfig,
    globalConfig,
    configError,
    revealBusy,
    showAdvanced,
    addMcpModalOpen,
    togglingMcp,
  } = localState;
  const setLocal = <K extends keyof McpViewLocalState>(
    key: K,
    value: SetStateAction<McpViewLocalState[K]>,
  ) => dispatchLocal({ type: "set", key, value });
  const setLogoutOpen = (value: SetStateAction<boolean>) => setLocal("logoutOpen", value);
  const setLogoutTarget = (value: SetStateAction<string | null>) => setLocal("logoutTarget", value);
  const setLogoutBusy = (value: SetStateAction<boolean>) => setLocal("logoutBusy", value);
  const setRemoveOpen = (value: SetStateAction<boolean>) => setLocal("removeOpen", value);
  const setRemoveTarget = (value: SetStateAction<string | null>) => setLocal("removeTarget", value);
  const setConfigScope = (value: SetStateAction<ConfigScope>) => setLocal("configScope", value);
  const setConfigError = (value: SetStateAction<string | null>) => setLocal("configError", value);
  const setRevealBusy = (value: SetStateAction<boolean>) => setLocal("revealBusy", value);
  const setShowAdvanced = (value: SetStateAction<boolean>) => setLocal("showAdvanced", value);
  const setAddMcpModalOpen = (value: SetStateAction<boolean>) => setLocal("addMcpModalOpen", value);
  const setTogglingMcp = (value: SetStateAction<string | null>) => setLocal("togglingMcp", value);
  const configRequestId = useRef(0);

  const quickConnectList = props.quickConnect;
  const installedSkills = props.installedSkills ?? [];
  const installedCommands = props.installedCommands ?? [];
  const installedAgents = props.installedAgents ?? [];
  const availableConnectMcpServers = props.availableConnectMcpServers ?? [];
  const installedPlugins = props.installedPlugins ?? [];
  const orgMcpItems = props.orgMcpItems ?? [];
  const libraryDetailLists = {
    quickConnect: quickConnectList,
    skills: installedSkills,
    commands: installedCommands,
    agents: installedAgents,
    connectMcps: availableConnectMcpServers,
    servers: props.mcpServers,
    plugins: installedPlugins,
    pendingPlugin,
    orgMcpItems,
  };
  const routedTarget = useRoutedDetail && props.detailId
    ? resolveExtensionDetailTarget(props.detailId, libraryDetailLists)
    : null;
  const activeTarget = useRoutedDetail ? routedTarget : detailTarget;
  const detailEntry = activeTarget?.kind === "entry" ? activeTarget.entry : null;
  const detailSkill = activeTarget?.kind === "skill" ? activeTarget.skill : null;
  const detailCommand = activeTarget?.kind === "command" ? activeTarget.command : null;
  const detailAgent = activeTarget?.kind === "agent" ? activeTarget.agent : null;
  const detailConnectMcp = activeTarget?.kind === "connect-mcp" ? activeTarget.entry : null;
  const detailServer = activeTarget?.kind === "server" ? activeTarget.entry : null;
  const detailPlugin = activeTarget?.kind === "plugin" ? activeTarget.plugin : null;
  const detailPluginFile = activeTarget?.kind === "plugin-file" ? activeTarget : null;
  const detailOrgMcpItem = activeTarget?.kind === "org-mcp" ? activeTarget.item : null;
  const detailPresentation = useRoutedDetail ? "page" : "dialog";
  const openInDenAction = (target: DenLibraryTarget): ReactNode => {
    if (!cloudSession.isSignedIn || !denBaseUrl.trim()) return null;
    const destination = denLibraryDestination(target);
    if (!destination) return null;
    const admin = organization?.allowed(destination.admin) ? organization : null;
    const navigate = () => admin
      ? admin.open(destination.admin)
      : void openDesktopUrl(new URL(destination.library, denBaseUrl).toString());
    return (
      <PublicPart path="library.detail.openInDen" value={{ label: admin ? t("extensions.open_in_admin") : t("extensions.open_in_den"), Icon: admin ? Settings2 : ArrowUpRight }}>
        {({ label, Icon }) => detailPresentation === "page" ? (
          <DropdownMenuItem onClick={navigate}><Icon />{label}</DropdownMenuItem>
        ) : (
          <Button
            variant="outline"
            size="sm"
            className="w-fit"
            onClick={navigate}
          >
            {label}
            <Icon size={13} />
          </Button>
        )}
      </PublicPart>
    );
  };
  const setInventoryFilter = (nextFilter: ExtensionInventoryFilter) => {
    if (screen.kind === "catalog") setScreen({ kind: "list" });
    setOnlyNeedsSignIn(false);
    setFilter(nextFilter);
    props.onFilterChange?.(nextFilter);
  };
  const toggleNeedsSignIn = () => {
    const next = !onlyNeedsSignIn;
    setOnlyNeedsSignIn(next);
    props.onStateChange?.(next ? "needs_signin" : "all", filter);
  };
  const libraryCloudSignedIn = cloudSession.isSignedIn
    || (Boolean(cloudSession.authToken.trim()) && denAuth.isSignedIn);
  const activeOrganizationId = cloudSession.activeOrganization?.id.trim() ?? "";
  const canLoadConnectorPresets = libraryCloudSignedIn && Boolean(activeOrganizationId);
  const connectorPresetsQuery = useQuery({
    queryKey: ["library-connector-presets", cloudSession.baseUrl, activeOrganizationId],
    enabled: canLoadConnectorPresets,
    staleTime: 10 * 60_000,
    queryFn: () => cloudSession.client.listMcpConnectionPresets(activeOrganizationId),
  });
  const accountConnectionsKey = ["library-account-connections", cloudSession.baseUrl, activeOrganizationId, denAuth.verifiedIdentity?.principalId];
  const accountConnectionsQuery = useQuery({
    queryKey: accountConnectionsKey,
    enabled: props.connectorAccess === true && canLoadConnectorPresets,
    queryFn: () => cloudSession.client.listMcpConnections(activeOrganizationId),
  });
  const connectorPresets = useMemo(
    () => (libraryCloudSignedIn && activeOrganizationId ? connectorPresetsQuery.data ?? [] : []),
    [activeOrganizationId, connectorPresetsQuery.data, libraryCloudSignedIn],
  );
  const identity = denAuth.verifiedIdentity;
  const organizationRole = useQuery({
    queryKey: ["library-organization-role", cloudSession.baseUrl, identity?.principalId, identity?.organizationId],
    enabled: denAuth.isSignedIn && Boolean(identity) && identity?.organizationId === activeOrganizationId,
    queryFn: async () => {
      const result = await cloudSession.client.listOrgs();
      return result.orgs.find((org) => org.id === identity?.organizationId)?.role ?? null;
    },
  });
  const [checkingConnections, setCheckingConnections] = useState<ReadonlySet<string>>(new Set());
  async function checkAgain(connectionId: string) {
    setCheckingConnections((current) => new Set([...current, connectionId]));
    try {
      await cloudSession.client.checkMcpConnection(activeOrganizationId, connectionId);
    } catch {
      toast.error("Could not check this connection. Try again.");
    } finally {
      props.onRefresh?.();
      setCheckingConnections((current) => new Set([...current].filter((id) => id !== connectionId)));
    }
  }
  const openProviderSettings = (url: string) => {
    void openDesktopUrl(url);
  };
  const verifiedOrganization = denAuth.isSignedIn && identity?.organizationId === activeOrganizationId;
  const connectorCues = useMemo(() => libraryConnectorCues(connectorPresets), [connectorPresets]);
  const libraryAddOptions = {
    cloudSignedIn: libraryCloudSignedIn && Boolean(activeOrganizationId) && denAuth.status !== "unavailable",
    allowManageExtensions: props.allowManageExtensions,
  };
  const libraryAddKinds = libraryAddKindsForFilter(filter).filter((kind) => (
    libraryAddAction(kind, libraryAddOptions) !== null
  ));
  const inventoryError = props.inventoryError ?? props.orgMcpError ?? null;
  const cloudIssue = denAuth.status === "checking"
    ? t("den.checking_session")
    : denAuth.status === "unavailable"
      ? t("extensions.cloud_unavailable")
      : !libraryCloudSignedIn
        ? t("extensions.add_sign_in_required")
        : !activeOrganizationId
          ? t("extensions.cloud_choose_org")
          : undefined;
  const addDisabledReason = cloudIssue ?? (!props.createLibraryItem ? t("extensions.cloud_unavailable") : undefined);
  const signedOut = !libraryCloudSignedIn && denAuth.status !== "checking";
  const [selectedAccess, setSelectedAccess] = useState<ReadonlySet<string>>(new Set());
  const [savingAccess, setSavingAccess] = useState<readonly string[]>([]);
  const [localOnly, setLocalOnly] = useState<ConnectorAccessRow | null>(null);
  const [shareAll, setShareAll] = useState<ConnectorAccessRow[]>([]);
  const [addingConnector, setAddingConnector] = useState(false);
  const signInForConnector = (connector?: string) =>
    props.onSignInForConnector?.(connectorReturnPath(props.extensionsPath ?? "/extensions", connector));
  const offersConnectors = signedOut && props.onSignInForConnector && props.allowManageExtensions;
  const startAddingConnector = () => {
    if (readConnectorSetupMode(signedOut) === "choose") setAddingConnector(true);
    else signInForConnector();
  };
  const addControl = signedOut || props.guidedConnectors ? null : (
    <PublicPart path="library.add" value={{
      label: t("extensions.add_to_library"), disabled: Boolean(addDisabledReason), pending: denAuth.status === "checking",
    }}>
      {({ label, pending }) => (
        <LibraryAddControl
          kinds={libraryAddKindsForFilter("all")}
          connectorCues={connectorCues}
          variant="default"
          pending={pending}
          disabledReason={addDisabledReason}
          label={label}
          onSelect={(kind) => handleAddKind(kind)}
        />
      )}
    </PublicPart>
  );
  const libraryCloud = useLibraryCloud({
    client: cloudSession.client,
    baseUrl: props.guidedConnectors ? JSON.stringify([cloudSession.baseUrl, identity?.principalId]) : cloudSession.baseUrl,
    organizationId: activeOrganizationId,
    enabled: libraryAddOptions.cloudSignedIn,
  });
  const libraryDirectory = libraryCloud.directory;
  const canManageCloudConnections = verifiedOrganization && isConnectAdminRole(organizationRole.data);
  if (shareAll.length && !canManageCloudConnections) setShareAll([]);
  const guided = props.guidedConnectors && libraryAddOptions.cloudSignedIn;
  const nativeSections = useModules().modules.some(item => item.permissions.includes("library.add"));
  const canSetUp = verifiedOrganization && (libraryDirectory?.canSetUpConnectors ?? isConnectAdminRole(organizationRole.data));
  const canRequest = Boolean(guided && verifiedOrganization && identity?.principalId && !canSetUp);
  const memberRequests = useConnectorRequests(cloudSession.client, cloudSession.baseUrl, activeOrganizationId, identity?.principalId, canRequest);
  const discoveryAccess = guided ? {
    canSetUp,
    canAddPersonal: verifiedOrganization && props.allowManageExtensions && Boolean(props.createLibraryItem),
    request: {
      baseUrl: denBaseUrl,
      scope: { baseUrl: cloudSession.baseUrl, organizationId: activeOrganizationId, principalId: identity?.principalId, canRequest },
      organization: cloudSession.activeOrganization?.name ?? props.organizationName ?? "your organization",
      ownerName: libraryDirectory?.ownerName,
      requests: memberRequests,
    },
  } : undefined;
  const startSeededChat = useStartSeededChat();
  const chatWith = (chat: LibraryChat) => {
    const draft = libraryChatDraft(chat);
    return draft || chat.agent ? () => startSeededChat(draft, chat.agent) : undefined;
  };
  const shareOwned = (pluginId: string | undefined) =>
    pluginId && libraryCloud.ownedPluginIds.has(pluginId) && libraryCloud.pluginById.has(pluginId)
      ? () => setScreen({ kind: "share", pluginId })
      : undefined;
  const audienceNameOrNull = (audience: LibraryAudience) =>
    isLibraryAudienceShared(audience) ? libraryAudienceName(audience) : null;
  const refreshLibrary = () => {
    void libraryCloud.refresh();
    void props.onLibraryListsRefresh?.();
    props.onRefresh?.();
  };

  const handleAddKind = (kind: LibraryAddKind) => {
    const action = libraryAddAction(kind, libraryAddOptions);
    if (!action) return;
    if (action.type === "workspace-mcp") {
      setAddMcpModalOpen(true);
      return;
    }
    if (action.type === "connector-catalog") {
      setScreen({ kind: "catalog" });
      return;
    }
    setScreen({ kind: "create", addKind: action.kind, fromCatalog: Boolean(guided && screen.kind === "catalog") });
  };

  const beginConnectorHandoff = () => {
    const handoff = guided ? props.beginConnectedAppReturn?.() : undefined;
    if (!handoff) return null;
    let owner = screen;
    const isCurrent = () => connectionScreenRef.current === owner && handoff.isCurrent();
    return {
      onReady: {
        isCurrent,
        complete: connection => { if (isCurrent()) handoff.complete(connection); },
      } satisfies OrgMcpConnectionReady,
      showCreated: () => {
        if (!isCurrent()) return;
        owner = { kind: "list" };
        connectionScreenRef.current = owner;
        setScreen(owner);
      },
    };
  };

  const finishCreate = (pluginId: string, created: { name: string; description: string; connector?: boolean }, handoff?: ReturnType<typeof beginConnectorHandoff>) => {
    if (handoff) handoff.showCreated();
    else setScreen({ kind: "list" });
    if (created.connector && props.connectorAccess && canLoadConnectorPresets) void accountConnectionsQuery.refetch();
    refreshLibrary();
    if (!handoff) {
      if (created.connector) {
        setSearch("");
        setOnlyNeedsSignIn(false);
        setFilter("connection");
      } else {
        setFilter(filter === "plugin" ? "plugin" : "skill");
        openOwnedPlugin({ id: pluginId, name: created.name, description: created.description || null });
      }
    }
    toast.undo(t("extensions.toast_added_title"), {
      detail: t("extensions.toast_added_detail"),
      undo: { label: t("extensions.toast_share_action"), onClick: () => setScreen({ kind: "share", pluginId }) },
      closeLabel: t("common.close"),
    });
  };

  const reportSignInFailure = (cause: unknown) => {
    toast.error(cause instanceof Error && cause.message.trim() ? cause.message : t("common.something_went_wrong"));
  };

  const connectExisting = (connectionId: string) => {
    props.connectOrgMcp?.(connectionId, { onReady: beginConnectorHandoff()?.onReady });
  };

  const startConnectionSignIn = (connectionId: string, options?: OrgMcpConnectOptions) => {
    if (guided && props.connectOrgMcp) {
      if (options) props.connectOrgMcp(connectionId, options);
      else connectExisting(connectionId);
      return;
    }
    void cloudSession.client.startMcpConnectionConnect(activeOrganizationId, connectionId)
      .then((start) => (start.authorizeUrl ? openDesktopUrl(start.authorizeUrl) : undefined))
      .catch(reportSignInFailure);
  };

  const signInToCreatedConnection = (name: string, url: string, options: OrgMcpConnectOptions) => {
    const knownIds = new Set(libraryCloud.items.filter(item => item.type === "connection").map(item => item.id));
    void cloudSession.client.listMeLibraryItems(activeOrganizationId)
      .then((items) => {
        const matches = items.filter(item => item.type === "connection" && (guided
          ? item.url === url && !knownIds.has(item.id)
          : item.url === url || item.name === name));
        if (matches[0] && (!guided || matches.length === 1)) {
          if (options.verifyOnly && !options.onReady) void checkAgain(matches[0].id);
          else startConnectionSignIn(matches[0].id, options);
        }
      })
      .catch(reportSignInFailure);
  };

  const createLibraryItem = async (kind: LibraryAuthorableKind, input: CreateLibraryItemInput) => {
    if (!props.createLibraryItem) {
      throw new Error(t("common.something_went_wrong"));
    }
    return props.createLibraryItem(kind, input);
  };

  const canConfigureConnectors = discoveryAccess?.canSetUp ?? canManageCloudConnections;
  const addsPersonalConnection = libraryAddOptions.cloudSignedIn && !canConfigureConnectors;

  const createPersonalConnection = async (input: CreateLibraryItemInput, handoff: ReturnType<typeof beginConnectorHandoff>) => {
    const authType = input.connection?.authType === "none" ? "none" : "oauth";
    const name = input.name.trim();
    const connectionId = await cloudSession.client.createPersonalMcpConnection(activeOrganizationId, {
      name,
      url: input.instructions.trim(),
      authType,
    });
    if (handoff) handoff.showCreated();
    else {
      setScreen({ kind: "list" });
      setFilter("connection");
    }
    refreshLibrary();
    toast.success(t("extensions.toast_added_title"), { description: t("extensions.toast_added_detail") });
    if (authType === "none" && !handoff) void checkAgain(connectionId);
    else {
      const options = { onReady: handoff?.onReady ?? null, verifyOnly: authType === "none" };
      if (props.connectOrgMcp) props.connectOrgMcp(connectionId, options);
      else if (authType === "oauth") startConnectionSignIn(connectionId);
    }
    return name;
  };

  const accessOrganization = cloudSession.activeOrganization?.name ?? props.organizationName ?? "";
  const accountUnchanged = () => {
    const current = getVerifiedDenIdentity();
    return verifiedOrganization && current?.principalId === identity?.principalId
      && current?.organizationId === activeOrganizationId && session.activeOrgId?.trim() === activeOrganizationId
      && isDenSessionSnapshotCurrent(session);
  };
  const refreshAccess = async () => {
    if (connectorAccessOn) await accountConnectionsQuery.refetch();
    refreshLibrary();
  };
  const saveAccess = async (targets: readonly ConnectorAccessRow[], audience: LibraryAudience) => {
    const ownerId = libraryDirectory?.currentMemberId;
    if (savingAccess.length || !ownerId || !accountUnchanged() || !discoveryAccess?.canAddPersonal
      || (audience.orgWide && !canManageCloudConnections)) return;
    setSavingAccess(targets.map((row) => row.key));
    const failed: ConnectorAccessRow[] = [];
    const signIns: string[] = [];
    try {
      const existing = targets.some((row) => !row.connection) ? await cloudSession.client.listMcpConnections(activeOrganizationId) : [];
      for (const row of targets) {
        try {
          if (!accountUnchanged()) break;
          const url = connectorUrlKey(row.preset?.url);
          const match = row.connection ?? (url ? existing.find((item) => connectorUrlKey(item.url) === url) : undefined);
          if (match && !canShareConnection(match)) throw new Error("Someone else manages this connector.");
          if (!match && !row.preset) throw new Error("This connector only works on this computer.");
          const id = match?.id ?? (row.preset ? await cloudSession.client.createPersonalMcpConnection(activeOrganizationId, {
            name: row.preset.displayName, url: row.preset.url, authType: row.preset.authType === "none" ? "none" : "oauth",
          }) : "");
          if (!accountUnchanged()) break;
          await cloudSession.client.setMcpConnectionAccess(activeOrganizationId, id, audienceAccess(audience, ownerId));
          if (!match && row.preset?.authType === "oauth") signIns.push(id);
        } catch {
          failed.push(row);
        }
      }
      if (connectorAccessOn) markFeatureUsed("localConnectorSharing");
    } catch {
      failed.push(...targets);
    }
    if (accountUnchanged()) await refreshAccess().catch(() => undefined);
    setSavingAccess([]);
    if (!accountUnchanged()) return;
    setSelectedAccess(new Set(targets.length > 1 ? failed.map((row) => row.key) : []));
    const saved = targets.length - failed.length;
    if (failed.length) toast.error(t("extensions.access_failed", { names: failed.map((row) => row.name).join(", ") }));
    if (saved) toast.success(targets.length === 1 && targets[0]
      ? isLibraryAudienceShared(audience)
        ? t("extensions.access_shared_with", { name: targets[0].name, audience: libraryAudienceName(audience) })
        : t("extensions.access_only_you", { name: targets[0].name })
      : t("extensions.access_changed", { count: String(saved) }));
    if (signIns.length === 1 && signIns[0]) {
      if (props.connectOrgMcp) props.connectOrgMcp(signIns[0], { onReady: null, verifyOnly: false });
      else startConnectionSignIn(signIns[0]);
    }
  };
  const keepOnComputer = async (row: ConnectorAccessRow) => {
    setLocalOnly(null);
    if (!row.connection || savingAccess.length || !accountUnchanged()) return;
    setSavingAccess([row.key]);
    try {
      await cloudSession.client.deleteMcpConnection(activeOrganizationId, row.connection.id);
      toast.success(t("extensions.access_saved_local", { name: row.name }));
    } catch (cause) {
      toast.error(cause instanceof Error && cause.message.trim() ? cause.message : t("extensions.access_failed", { names: row.name }));
    }
    await refreshAccess().catch(() => undefined);
    setSavingAccess([]);
  };
  const pickAccess = (targets: ConnectorAccessRow[], place: ConnectorPlace) => {
    if (place === "shared") setScreen({ kind: "connector-access", rows: targets });
    else if (place === "computer") setLocalOnly(targets[0] ?? null);
    else if (place === "everyone") setShareAll(targets);
    else void saveAccess(targets, emptyLibraryAudience);
  };

  const handleCreateLibraryItem = async (kind: LibraryAuthorableKind, input: CreateLibraryItemInput) => {
    const handoff = kind === "mcp" ? beginConnectorHandoff() : null;
    if (kind === "mcp" && addsPersonalConnection) {
      await createPersonalConnection(input, handoff);
      return;
    }
    const pluginId = await createLibraryItem(kind, input);
    finishCreate(pluginId, { name: input.name.trim(), description: input.description.trim(), connector: kind === "mcp" }, handoff);
    if (kind === "mcp" && (input.connection?.authType === "oauth" || input.connection?.authType === "none" || handoff)) {
      signInToCreatedConnection(input.name.trim(), input.instructions.trim(), { onReady: handoff?.onReady ?? null, verifyOnly: input.connection?.authType !== "oauth" });
    }
  };

  const handleConnectorSetup = async (preset: DenExternalMcpPreset, input: LibraryConnectorSetupInput) => {
    if (guided && (needsAccessRequest(preset, discoveryAccess) || suitePresets.some(suite => suite.presetId === preset.presetId))) {
      throw new Error(t("extensions.connector_org_app_locked_reason", { name: preset.displayName }));
    }
    const handoff = beginConnectorHandoff();
    if (guided && addsPersonalConnection) {
      await createPersonalConnection({
        name: preset.displayName, description: connectorSummary(preset), instructions: preset.url,
        connection: { authType: preset.authType, credentialMode: "per_member", apiKey: "", useOAuthClient: false, oauthClientId: "", oauthClientSecret: "" },
      }, handoff);
      return;
    }
    const pluginId = await createLibraryItem("mcp", {
      name: preset.displayName,
      description: connectorSummary(preset),
      instructions: preset.url,
      connection: canConfigureConnectors
        ? {
          authType: preset.authType,
          credentialMode: "per_member",
          apiKey: input.apiKey ?? "",
          useOAuthClient: false,
          oauthClientId: "",
          oauthClientSecret: "",
        }
        : undefined,
    });
    finishCreate(pluginId, { name: preset.displayName, description: connectorSummary(preset), connector: true }, handoff);
    if (preset.authType === "oauth" || preset.authType === "none" || handoff) {
      signInToCreatedConnection(preset.displayName, preset.url, { onReady: handoff?.onReady ?? null, verifyOnly: preset.authType !== "oauth" });
    }
  };

  const connectionItemForPlugin = (pluginName: string) => orgMcpItems
    .filter(isOrgMcpConnectionItem)
    .find((item) => connectionPluginName(item.name) === pluginName.toLowerCase());

  const openOwnedPlugin = (plugin: Pick<DenLibraryPluginItem, "id" | "name" | "description">) => {
    const connectionItem = connectionItemForPlugin(plugin.name);
    if (connectionItem) {
      openDetail({ kind: "org-mcp", item: connectionItem });
      return;
    }
    const installed = installedPlugins.find((entry) => entry.pluginId === plugin.id);
    if (installed) {
      openDetail({ kind: "plugin", plugin: installed });
      return;
    }
    setPendingPlugin({
      pluginId: plugin.id,
      marketplaceId: null,
      name: plugin.name,
      description: plugin.description,
      updatedAt: null,
      files: [],
      importedAt: Date.now(),
    });
    props.onDetailIdChange?.(`plugin:${plugin.id}`);
  };

  const shareWith = async (plugin: Pick<DenLibraryPluginItem, "id" | "name">, targets: LibraryShareTarget[], audience: LibraryAudience) => {
    const previous = libraryCloud.audienceFor(plugin.id);
    await libraryCloud.setAudience(plugin.id, targets);
    setScreen({ kind: "list" });
    const undo = {
      label: t("common.undo"),
      onClick: () => void libraryCloud.setAudience(plugin.id, targetsFor(previous)),
    };
    if (!isLibraryAudienceShared(audience)) {
      toast.undo(t("extensions.toast_stopped_title", { name: plugin.name }), {
        detail: t("extensions.toast_stopped_detail"),
        undo,
        closeLabel: t("common.close"),
      });
      return;
    }
    toast.undo(t("extensions.toast_shared_title", { name: plugin.name, audience: libraryAudienceName(audience) }), {
      detail: t("extensions.toast_shared_detail", { count: String(libraryAudiencePeopleCount(audience, libraryDirectory)) }),
      undo,
      closeLabel: t("common.close"),
    });
  };

  const openEdit = async (plugin: DenLibraryPluginItem) => {
    const skill = await libraryCloud.readSkill(plugin.id);
    if (!skill) {
      openOwnedPlugin(plugin);
      return;
    }
    setScreen({ kind: "edit", skill });
  };

  const saveEdit = async (skill: LibraryEditableSkill, draft: LibrarySkillDraft) => {
    const audience = libraryCloud.audienceFor(skill.pluginId);
    await libraryCloud.saveSkill(skill, draft);
    setScreen({ kind: "list" });
    const audienceName = audienceNameOrNull(audience);
    toast.undo(t("extensions.toast_saved_title", { name: skill.name }), {
      detail: audienceName
        ? t("extensions.toast_saved_detail_shared", { audience: audienceName })
        : t("extensions.toast_saved_detail"),
      undo: {
        label: t("common.undo"),
        onClick: () => {
          void libraryCloud
            .saveSkill(skill, { name: skill.name, description: skill.description, instructions: skill.instructions });
        },
      },
      closeLabel: t("common.close"),
    });
  };

  const duplicateSkill = async (plugin: DenLibraryPluginItem) => {
    const skill = await libraryCloud.readSkill(plugin.id);
    if (!skill) return;
    const name = t("extensions.duplicate_name", { name: skill.name });
    const pluginId = await createLibraryItem("skill", {
      name,
      description: skill.description,
      instructions: skill.instructions,
    });
    finishCreate(pluginId, { name, description: skill.description });
  };

  const deleteOwned = async (plugin: DenLibraryPluginItem) => {
    const audienceName = audienceNameOrNull(libraryCloud.audienceFor(plugin.id));
    setDeleteTargetId(null);
    await libraryCloud.archive(plugin.id);
    toast.undo(t("extensions.toast_deleted_title", { name: plugin.name }), {
      detail: audienceName
        ? t("extensions.toast_deleted_detail_shared", { audience: audienceName })
        : t("extensions.toast_deleted_detail"),
      undo: { label: t("common.undo"), onClick: () => void libraryCloud.restore(plugin.id) },
      closeLabel: t("common.close"),
    });
  };

  const handleRowAction = (plugin: DenLibraryPluginItem, action: LibraryRowMenuAction) => {
    const report = (cause: unknown) => {
      toast.error(cause instanceof Error && cause.message.trim() ? cause.message : t("common.something_went_wrong"));
    };
    switch (action) {
      case "open":
        openOwnedPlugin(plugin);
        return;
      case "edit":
        void openEdit(plugin).catch(report);
        return;
      case "share":
        setScreen({ kind: "share", pluginId: plugin.id });
        return;
      case "duplicate":
        void duplicateSkill(plugin).catch(report);
        return;
      case "stop_sharing":
        void shareWith(plugin, [], emptyLibraryAudience).catch(report);
        return;
      case "delete":
        setDeleteTargetId(plugin.id);
        return;
    }
  };

  const closeDetailToFilter = (nextFilter: ExtensionInventoryFilter) => {
    setDetailTarget(null);
    setDetailParent(null);
    setPendingPlugin(null);
    setDetailSkillContent(null);
    setMcpConnectFailure(null);
    setFilter(nextFilter);
    props.onDetailIdChange?.(null, nextFilter);
  };
  const closeDetail = () => closeDetailToFilter(filter);

  const openDetail = (target: ExtensionDetailTarget, parent?: CloudImportedPlugin) => {
    setDetailParent(parent ? { childId: extensionDetailIdForTarget(target), plugin: parent } : null);
    setDetailTarget(target);
    setMcpConnectFailure(null);
    if (target.kind === "skill") {
      setDetailSkillContent(target.skill.content ?? null);
      if (!target.skill.content && target.skill.origin !== "openwork-connect" && props.readSkill) {
        void props.readSkill(target.skill.name).then((result) => {
          if (result?.content) {
            setDetailSkillContent(result.content);
          }
        });
      }
    } else {
      setDetailSkillContent(null);
    }
    props.onDetailIdChange?.(extensionDetailIdForTarget(target));
  };

  const openPluginFile = (plugin: CloudImportedPlugin, file: CloudImportedPluginFile) => {
    const preferred = file.agentId ? null : libraryPluginFilePreferredDetailId(file);
    if (preferred) {
      const resolved = resolveExtensionDetailTarget(preferred, libraryDetailLists);
      if (resolved && (resolved.kind !== "skill" || resolved.skill.connectCapabilityName === file.connectCapabilityName)) {
        openDetail(resolved, plugin);
        return;
      }
    }
    openDetail({ kind: "plugin-file", plugin, file }, plugin);
  };

  useEffect(() => {
    if (props.detailId) return;
    setFilter(primaryLibraryFilter(props.initialFilter));
  }, [props.initialFilter, props.detailId]);

  useEffect(() => {
    if (!useRoutedDetail) return;
    const detailId = props.detailId ?? null;
    if (!detailId) {
      setDetailTarget(null);
      setDetailSkillContent(null);
      return;
    }
    const resolved = resolveExtensionDetailTarget(detailId, libraryDetailLists);
    setDetailTarget(resolved);
    if (resolved?.kind === "skill") {
      setDetailSkillContent(resolved.skill.content ?? null);
      if (!resolved.skill.content && resolved.skill.origin !== "openwork-connect" && props.readSkill) {
        void props.readSkill(resolved.skill.name).then((result) => {
          if (result?.content) {
            setDetailSkillContent(result.content);
          }
        });
      }
    } else {
      setDetailSkillContent(null);
    }
  }, [
    useRoutedDetail,
    props.detailId,
    props.readSkill,
    quickConnectList,
    installedSkills,
    installedCommands,
    installedAgents,
    availableConnectMcpServers,
    installedPlugins,
    pendingPlugin,
    orgMcpItems,
  ]);

  useEffect(() => {
    if (!pendingPlugin) return;
    if (installedPlugins.some((plugin) => plugin.pluginId === pendingPlugin.pluginId)) {
      setPendingPlugin(null);
    }
  }, [pendingPlugin, installedPlugins]);

  useEffect(() => {
    if (useRoutedDetail) return;
    if (detailEntry && !quickConnectList.includes(detailEntry)) {
      setDetailTarget(null);
    }
  }, [useRoutedDetail, detailEntry, quickConnectList]);

  useEffect(() => {
    setMcpConnectFailure((current) =>
      current && (!detailEntry || current.id !== getMcpIdentityKey(detailEntry)) ? null : current
    );
  }, [detailEntry]);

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
    if (!isDesktopRuntime()) return;
    void (async () => {
      try {
        const command = await window.__OPENWORK_ELECTRON__?.invokeDesktop?.("getOpenworkUiMcpCommand");
        if (Array.isArray(command) && command.every((part) => typeof part === "string")) {
          setOpenworkUiMcpCommand(command);
        }
        const environment = await window.__OPENWORK_ELECTRON__?.invokeDesktop?.("getOpenworkUiMcpEnvironment");
        if (environment && typeof environment === "object" && !Array.isArray(environment)) {
          setOpenworkUiMcpEnvironment(Object.fromEntries(
            Object.entries(environment).filter((entry): entry is [string, string] =>
              typeof entry[0] === "string" && typeof entry[1] === "string"
            ),
          ));
        }
      } catch {
        setOpenworkUiMcpCommand(null);
        setOpenworkUiMcpEnvironment(null);
      }
    })();
  }, []);

  useEffect(() => {
    const root = props.selectedWorkspaceRoot.trim();
    const nextId = configRequestId.current + 1;
    configRequestId.current = nextId;
    const readConfig = props.readConfigFile;
    const canReadDesktopConfig = isDesktopRuntime();

    if (!readConfig && !canReadDesktopConfig) {
      dispatchLocal({ type: "configUnavailable" });
      return;
    }

    void (async () => {
      try {
        setConfigError(null);
        const [project, global] = await Promise.all([
          root
            ? readConfig
              ? readConfig("project")
              : canReadDesktopConfig
              ? readOpencodeConfig("project", root)
              : Promise.resolve(null)
            : Promise.resolve(null),
          readConfig
            ? readConfig("global")
            : canReadDesktopConfig
            ? readOpencodeConfig("global", root)
            : Promise.resolve(null),
        ]);
        if (nextId !== configRequestId.current) return;
        dispatchLocal({
          type: "configLoaded",
          project: project as OpencodeConfigFile | null,
          global: global as OpencodeConfigFile | null,
        });
      } catch (error) {
        if (nextId !== configRequestId.current) return;
        dispatchLocal({
          type: "configLoadError",
          error: error instanceof Error ? error.message : t("mcp.config_load_failed"),
        });
      }
    })();
  }, [props.readConfigFile, props.selectedWorkspaceRoot]);

  const activeConfig = configScope === "project" ? projectConfig : globalConfig;

  const revealLabel = isWindowsPlatform()
    ? t("mcp.open_file")
    : t("mcp.reveal_in_finder");

  const canRevealConfig =
    isDesktopRuntime() &&
    !revealBusy &&
    !(configScope === "project" && !props.selectedWorkspaceRoot.trim()) &&
    Boolean(activeConfig?.exists);

  const resolveQuickConnectMatch = (name: string) =>
    quickConnectList.find((candidate) => {
      const candidateKey = getMcpIdentityKey(candidate);
      return (
        candidateKey === name ||
        candidate.name === name ||
        normalizeMcpSlug(candidate.name) === name
      );
    });

  const displayName = (name: string) => resolveQuickConnectMatch(name)?.name ?? name;

  const quickConnectStatus = (entry: McpDirectoryInfo) =>
    props.mcpStatuses[getMcpIdentityKey(entry)];

  const isQuickConnectConfigured = (entry: McpDirectoryInfo) =>
    props.mcpServers.some((server) => server.name === getMcpIdentityKey(entry));

  const localServers = props.mcpServers.filter((entry) => {
    if (isConnectDirectMcpServerName(entry.name)) return false;
    const match = resolveQuickConnectMatch(entry.name);
    return !match || isLibraryMcpDirectoryEntry(match);
  });

  const libraryDirectoryEntries = quickConnectList.filter((entry) =>
    isLibraryMcpDirectoryEntry(entry) && !isQuickConnectConfigured(entry));

  const isMcpBackedExtension = (entry: McpDirectoryInfo) =>
    entry.kind === "extension" && Boolean(entry.type || entry.command?.length || entry.url);

  const enablementForEntry = (entry: McpDirectoryInfo): { active: boolean; results: EnablementResult[] } | null => {
    const manifest = entry.extensionManifest;
    if (manifest?.enablement && props.enablementContext) {
      return evaluateEnablement(manifest.enablement, props.enablementContext);
    }
    return null;
  };

  const isEntryConfigured = (entry: McpDirectoryInfo) => {
    if (props.builtInExtensionsDisabled && isBuiltInOpenWorkExtension(entry)) return false;
    const result = enablementForEntry(entry);
    if (result) return result.active;
    if (isToggleOnlyExtension(entry)) return isOpenWorkExtensionEnabled(entry);
    if (entry.kind === "extension" && !isMcpBackedExtension(entry)) return props.isExtensionConnected?.(entry) ?? false;
    return isQuickConnectConfigured(entry);
  };

  const builtInDisabledReasonForEntry = (entry: McpDirectoryInfo) =>
    props.builtInExtensionsDisabled && isBuiltInOpenWorkExtension(entry)
      ? builtInExtensionDisabledReason()
      : null;
  const manageDisabledReasonForEntry = (entry: McpDirectoryInfo) =>
    !props.allowManageExtensions && !isBuiltInOpenWorkExtension(entry)
      ? manageExtensionsDisabledReason()
      : null;

  const launchCommandForEntry = (entry: McpDirectoryInfo) => {
    if (entry.serverName === "openwork-ui") return openworkUiMcpCommand ?? undefined;
    return entry.command;
  };

  const supportsOauth = (entry: McpServerEntry) =>
    Boolean(entry.managedOAuth) || (entry.config.type === "remote" && entry.config.oauth !== false);

  const resolveStatus = (entry: McpServerEntry): ReactMcpStatus => {
    if (entry.config.enabled === false) return "disabled";
    const resolved = props.mcpStatuses[entry.name];
    return resolved?.status ?? "disconnected";
  };

  const requestLogout = (name: string) => {
    if (!name.trim()) return;
    setLogoutTarget(name);
    setLogoutOpen(true);
  };

  const confirmLogout = async () => {
    const name = logoutTarget;
    if (!name || logoutBusy) return;
    setLogoutBusy(true);
    try {
      await props.logoutMcpAuth(name);
    } finally {
      setLogoutBusy(false);
      setLogoutOpen(false);
      setLogoutTarget(null);
    }
  };

  const revealConfig = async () => {
    if (!isDesktopRuntime() || revealBusy) return;
    const root = props.selectedWorkspaceRoot.trim();

    if (configScope === "project" && !root) {
      setConfigError(t("mcp.pick_workspace_error"));
      return;
    }

    setRevealBusy(true);
    setConfigError(null);
    try {
      const resolved = props.readConfigFile
        ? await props.readConfigFile(configScope)
        : await readOpencodeConfig(configScope, root);
      const configFile = resolved as OpencodeConfigFile | null;
      if (!configFile) {
        throw new Error(t("mcp.config_load_failed"));
      }
      if (isWindowsPlatform()) {
        await openDesktopPath(configFile.path);
      } else {
        await revealDesktopItemInDir(configFile.path);
      }
    } catch (error) {
      setConfigError(
        error instanceof Error ? error.message : t("mcp.reveal_config_failed"),
      );
    } finally {
      setRevealBusy(false);
    }
  };

  const shareScope = JSON.stringify([denBaseUrl, activeOrganizationId, identity?.principalId]);
  const shareSkill = (skill: SkillItem) => {
    if (skill.origin === "openwork-connect") {
      return shareOwned(installedPlugins.find(plugin => plugin.files.some(file => file.path === skill.path))?.pluginId);
    }
    if (!props.allowManageExtensions || addDisabledReason || !verifiedOrganization || !libraryDirectory || (!skill.content && !props.readSkill)) return undefined;
    return async () => {
      try {
        const result = skill.content ? skill : await props.readSkill?.(skill.name);
        if (!result?.content || (result.path && result.path !== skill.path)) throw new Error(t("skills.failed_to_load"));
        const parsed = parseSkillMarkdown(result.content);
        if (!parsed.body) throw new Error(t("extensions.add_instructions_required"));
        setScreen({ kind: "share-local", scope: shareScope, draft: {
          name: skill.name, description: skill.description || parsed.description || skill.name, instructions: parsed.body, orgWide: false,
        } });
      } catch (error) {
        toast.error(error instanceof Error ? error.message : t("skills.failed_to_load"));
      }
    };
  };
  const shareConnection = (item: ExtensionItem) => {
    const connection = item.orgMcpConnection;
    if (!connection) return undefined;
    const own = [...libraryCloud.pluginById.values()].filter(plugin => libraryCloud.ownedPluginIds.has(plugin.id)
      && libraryCloudItemTaxonomy(plugin.componentKinds, plugin.componentCount) === "connection"
      && plugin.name.toLowerCase() === connectionPluginName(item.name));
    if (own.length === 1 && libraryCloud.items.some(row => row.type === "connection" && row.id === connection.id && row.edges.some(edge => edge.kind === "mine"))) {
      return shareOwned(own[0]?.id);
    }
    if (!discoveryAccess?.canAddPersonal || !libraryDirectory?.currentMemberId || !connection.access || !canShareConnection(connection)) return undefined;
    const audience = connectionAudience(connection.access, libraryDirectory);
    return () => pickAccess([{ key: item.id, name: item.name, local: false, connection, audience }], "shared");
  };
  const copyLibraryLink = (target: DenLibraryTarget) => {
    const destination = cloudSession.isSignedIn && denBaseUrl.trim() && denLibraryDestination(target);
    const url = destination && new URL(destination.library, denBaseUrl).toString();
    return url ? async () => {
      try {
        await navigator.clipboard.writeText(url);
        toast.success(t("agents.artifact_link_copied"));
      } catch {
        toast.error(t("common.something_went_wrong"));
      }
    } : undefined;
  };
  const itemMenu = (name: string, target: ExtensionDetailTarget, onShare?: () => void, link?: DenLibraryTarget) => (
    <PublicPart path="library.inventory.entry.options" value={{ canShare: Boolean(onShare) }}>
      <LibraryRowMenu name={name} readOnly canEdit={false} canDuplicate={false} shared={false}
        onAction={() => openDetail(target)} onShare={onShare} onCopyLink={link && !onShare ? copyLibraryLink(link) : undefined} />
    </PublicPart>
  );
  const accessRows = new Map<string, ConnectorAccessRow>();
  const shareAccess = (key: string) => () => {
    const row = accessRows.get(key);
    if (row) pickAccess([row], "shared");
  };
  const matchingParentPlugins = activeTarget && activeTarget.kind !== "plugin"
    ? installedPlugins.filter((plugin) => plugin.files.some((file) =>
      libraryPluginFilePreferredDetailId(file) === extensionDetailIdForTarget(activeTarget)))
    : [];
  const parentPlugin = activeTarget?.kind === "plugin-file"
    ? activeTarget.plugin
    : activeTarget && detailParent?.childId === extensionDetailIdForTarget(activeTarget)
      ? detailParent.plugin
      : matchingParentPlugins.length === 1 ? matchingParentPlugins[0] : null;
  const detailCategory = filter !== "all" ? filter
    : detailSkill || detailCommand || detailAgent ? "skill"
    : detailPlugin ? "plugin"
    : detailConnectMcp || detailOrgMcpItem || detailServer ? "connection"
    : "all";
  const detailBreadcrumbs: LibraryBreadcrumb[] = [
    { label: t("extensions.title"), onClick: () => closeDetailToFilter("connection") },
    ...(parentPlugin
      ? [{ label: parentPlugin.name, onClick: () => openDetail({ kind: "plugin", plugin: parentPlugin }) }]
      : detailCategory !== "all"
        ? [{ label: extensionFilterLabel(detailCategory), onClick: () => closeDetailToFilter(detailCategory) }]
        : []),
  ];

  const detailPanels = () => (
    <>
      {detailEntry ? (() => {
        const extensionConfigSlot = props.configSlotForEntry?.(detailEntry) ?? null;
        const hasConfigSlot = extensionConfigSlot !== null;
        const hidden = isOpenWorkExtensionHidden(detailEntry);
        const builtInDisabledReason = builtInDisabledReasonForEntry(detailEntry);
        const disabledReason = builtInDisabledReason ?? manageDisabledReasonForEntry(detailEntry);
        const isConnected = builtInDisabledReason
          ? false
          : isToggleOnlyExtension(detailEntry)
          ? isOpenWorkExtensionEnabled(detailEntry)
          : detailEntry.kind === "extension" && !isMcpBackedExtension(detailEntry)
          ? props.isExtensionConnected?.(detailEntry) ?? false
          : isQuickConnectConfigured(detailEntry);
        return (
          <ExtensionDetailModal
            open={!!detailEntry}
            onClose={closeDetail}
            presentation={detailPresentation}
            breadcrumbs={detailBreadcrumbs}
            backLabel={t("extensions.title")}
            name={detailEntry.name}
            description={detailEntry.description}
            iconSlug={detailEntry.iconSlug}
            iconSrc={detailEntry.iconSrc}
            taxonomy={taxonomyForDirectoryEntry(detailEntry)}
            uiControl={detailEntry.kind === "ui-control"}
            connected={isConnected}
            connecting={props.mcpConnectingName === detailEntry.name}
            errorInfo={mcpConnectFailure?.id === getMcpIdentityKey(detailEntry) ? mcpConnectFailure.message : null}
            hidden={hidden}
            preview={detailEntry.preview}
            disabledReason={disabledReason}
            setupInstructions={detailEntry.extensionManifest?.setup?.instructions}
            resourceLabels={extensionResourceLabels(detailEntry)}
            contributionLabels={extensionContributionLabels(detailEntry)}
            launchCommand={launchCommandForEntry(detailEntry)}
            environment={detailEntry.serverName === "openwork-ui" ? openworkUiMcpEnvironment ?? undefined : undefined}
            url={typeof detailEntry.url === "string" ? detailEntry.url : undefined}
            oauth={detailEntry.oauth}
            configSlot={disabledReason ? null : extensionConfigSlot}
            showEnablementCard
            onConnect={disabledReason ? undefined : isToggleOnlyExtension(detailEntry) ? () => {
              setOpenWorkExtensionEnabled(detailEntry, true);
              closeDetail();
            } : hasConfigSlot ? undefined : async () => {
              setMcpConnectFailure(null);
              const result = await props.connectMcp(detailEntry);
              if (result.ok) {
                closeDetail();
                return;
              }
              setMcpConnectFailure({
                id: getMcpIdentityKey(detailEntry),
                message: result.error.trim() ? result.error : t("mcp.connect_failed"),
              });
            }}
            onUninstall={disabledReason ? undefined : isToggleOnlyExtension(detailEntry) && isConnected ? () => {
              setOpenWorkExtensionEnabled(detailEntry, false);
            } : isQuickConnectConfigured(detailEntry) ? () => {
              const slug = getMcpIdentityKey(detailEntry);
              props.removeMcp(slug);
              closeDetail();
            } : undefined}
            onChat={chatWith({ connectors: [detailEntry.name] })}
            onHide={() => setOpenWorkExtensionHidden(detailEntry, true)}
            onShow={() => setOpenWorkExtensionHidden(detailEntry, false)}
          />
        );
      })() : null}

      {detailSkill ? (() => {
        const hidden = isOpenWorkExtensionHidden(getSkillHiddenId(detailSkill));
        return (
          <ExtensionDetailModal
            open={!!detailSkill}
            onClose={closeDetail}
            presentation={detailPresentation}
            breadcrumbs={detailBreadcrumbs}
            backLabel={t("extensions.title")}
            name={detailSkill.name}
            description={detailSkill.description ?? "Installed skill"}
            taxonomy="skill"
            connected={true}
            connectedLabel={detailSkill.origin === "openwork-connect" ? "Available through OpenWork Connect" : undefined}
            hidden={hidden}
            path={detailSkill.origin === "openwork-connect" ? undefined : detailSkill.path}
            sourceLabel={
              detailSkill.origin === "openwork-connect"
                ? [detailSkill.pluginName, detailSkill.marketplaceName].filter(Boolean).join(" · ") || t("extensions.surface_cloud")
                : detailSkill.path
            }
            triggers={detailSkill.trigger ? [detailSkill.trigger] : []}
            triggerHint={t("extensions.detail_triggers_skill_hint")}
            openFileLabel={t("extensions.detail_open_skill")}
            contentPreview={detailSkillContent ?? undefined}
            managementAction={openInDenAction({ id: detailSkill.path })}
            onReveal={detailSkill.path && detailSkill.origin !== "openwork-connect" ? () => {
              void revealDesktopItemInDir(detailSkill.path);
            } : undefined}
            onUninstall={props.uninstallSkill && detailSkill.origin !== "openwork-connect" ? () => {
              props.uninstallSkill?.(detailSkill.name);
              closeDetail();
            } : undefined}
            onShare={shareSkill(detailSkill)}
            onChat={chatWith({ skills: [detailSkill] })}
            onHide={() => setOpenWorkExtensionHidden(getSkillHiddenId(detailSkill), true)}
            onShow={() => setOpenWorkExtensionHidden(getSkillHiddenId(detailSkill), false)}
          />
        );
      })() : null}

      {detailCommand ? (
        <ExtensionDetailModal
          open={true}
          onClose={closeDetail}
          presentation={detailPresentation}
          breadcrumbs={detailBreadcrumbs}
          backLabel={t("extensions.title")}
          name={`/${detailCommand.name}`}
          description={detailCommand.description ?? t("extensions.detail_source_composer")}
          taxonomy="command"
          connected={true}
          sourceLabel={t("extensions.detail_source_composer")}
          triggers={libraryCommandTriggers(detailCommand)}
          triggerHint={t("extensions.detail_triggers_command_hint")}
          contentPreview={detailCommand.template}
          facts={[
            { label: t("extensions.detail_fact_slash"), value: `/${detailCommand.name}` },
            ...(detailCommand.agent ? [{ label: t("extensions.detail_fact_agent"), value: detailCommand.agent }] : []),
            ...(detailCommand.model ? [{ label: t("extensions.detail_fact_model"), value: detailCommand.model }] : []),
          ]}
          onChat={() => startSeededChat(`/${detailCommand.name} `)}
        />
      ) : null}

      {detailAgent ? (
        <ExtensionDetailModal
          open={true}
          onClose={closeDetail}
          presentation={detailPresentation}
          breadcrumbs={detailBreadcrumbs}
          backLabel={t("extensions.title")}
          name={detailAgent.name}
          description={detailAgent.description ?? t("extensions.detail_source_composer")}
          taxonomy="agent"
          connected={true}
          sourceLabel={detailAgent.native ? t("extensions.detail_native_agent") : t("extensions.detail_workspace_agent")}
          triggers={[t("extensions.detail_agent_trigger")]}
          triggerHint={t("extensions.detail_triggers_agent_hint")}
          contentPreview={detailAgent.prompt}
          facts={[
            ...(detailAgent.mode ? [{ label: t("extensions.detail_fact_mode"), value: detailAgent.mode }] : []),
            { label: t("extensions.detail_fact_origin"), value: detailAgent.native ? t("extensions.detail_native_agent") : t("extensions.detail_workspace_agent") },
            ...(detailAgent.model
              ? [{ label: t("extensions.detail_fact_model"), value: `${detailAgent.model.providerID}/${detailAgent.model.modelID}` }]
              : []),
          ]}
        />
      ) : null}

      {detailConnectMcp ? (
        <ExtensionDetailModal
          open={true}
          onClose={closeDetail}
          presentation={detailPresentation}
          breadcrumbs={detailBreadcrumbs}
          backLabel={t("extensions.title")}
          name={detailConnectMcp.name}
          description={
            detailConnectMcp.pluginName
              ? `Provided by ${detailConnectMcp.pluginName}${detailConnectMcp.marketplaceName ? ` · ${detailConnectMcp.marketplaceName}` : ""}.`
              : detailConnectMcp.marketplaceName
                ? `Provided by ${detailConnectMcp.marketplaceName}.`
                : "Available through OpenWork Connect."
          }
          taxonomy="connection"
          connected={(props.availableConnectMcpStatuses?.[detailConnectMcp.id ?? detailConnectMcp.name]?.status) === "connected"}
          connectedLabel="Available through OpenWork Connect"
          disconnectedLabel="Setup required"
          url={detailConnectMcp.config.type === "remote" ? detailConnectMcp.config.url : undefined}
          oauth={detailConnectMcp.config.type === "remote"}
          facts={[
            ...(detailConnectMcp.pluginName
              ? [{ label: t("extensions.detail_fact_plugin"), value: detailConnectMcp.pluginName }]
              : []),
            ...(detailConnectMcp.marketplaceName
              ? [{ label: t("extensions.detail_fact_collection"), value: detailConnectMcp.marketplaceName }]
              : []),
          ]}
          showEnablementCard
          onChat={chatWith({ connectors: [detailConnectMcp.name] })}
          managementAction={openInDenAction({ id: detailConnectMcp.id ?? detailConnectMcp.name })}
        />
      ) : null}

      {detailServer ? (() => {
        const status = resolveStatus(detailServer);
        const match = resolveQuickConnectMatch(detailServer.name);
        return (
          <ExtensionDetailModal
            open={true}
            onClose={closeDetail}
            presentation={detailPresentation}
            breadcrumbs={detailBreadcrumbs}
            backLabel={t("extensions.title")}
            name={displayName(detailServer.name)}
            description={match?.description ?? localServerTypeLabel(detailServer)}
            iconSlug={match?.iconSlug}
            iconSrc={match?.iconSrc}
            taxonomy="mcp"
            connected={status === "connected"}
            connectedLabel={friendlyStatus(status)}
            disconnectedLabel={friendlyStatus(status)}
            sourceLabel={localServerSourceLabel(detailServer)}
            errorInfo={readMcpErrorInfo(props.mcpStatuses[detailServer.name])}
            oauth={Boolean(detailServer.managedOAuth || detailServer.config.oauth || status === "needs_auth")}
            showEnablementCard={false}
            onShare={accessRows.has(`server:${detailServer.name}`) ? shareAccess(`server:${detailServer.name}`) : undefined}
            onChat={chatWith({ connectors: [displayName(detailServer.name)] })}
            configSlot={(
              <McpConfiguredServerDetails
                entry={detailServer}
                status={status}
                errorInfo={null}
                busy={props.busy}
                logoutBusy={logoutBusy}
                logoutTarget={logoutTarget}
                togglingMcp={togglingMcp}
                supportsOauth={supportsOauth}
                onAuthorize={props.authorizeMcp}
                onRequestLogout={requestLogout}
                onRemove={(name) => {
                  setRemoveTarget(name);
                  setRemoveOpen(true);
                }}
                onToggleEnabled={props.setMcpEnabled}
                onToggleBusy={setTogglingMcp}
              />
            )}
          />
        );
      })() : null}

      {detailPlugin ? (() => {
        const hidden = isOpenWorkExtensionHidden(`plugin:${detailPlugin.pluginId}`);
        const marketplaceName = detailPlugin.files.find((file) => file.marketplaceName)?.marketplaceName;
        const cloudItem = libraryCloud.pluginById.get(detailPlugin.pluginId);
        const pluginTaxonomy = cloudItem ? libraryCloudItemTaxonomy(cloudItem.componentKinds, cloudItem.componentCount) : "plugin";
        const chat = pluginChat(detailPlugin.files, installedAgents);
        return (
          <ExtensionDetailModal
            open={!!detailPlugin}
            onClose={closeDetail}
            presentation={detailPresentation}
            breadcrumbs={detailBreadcrumbs}
            backLabel={t("extensions.title")}
            name={detailPlugin.name}
            description={detailPlugin.description ?? kindLabel(pluginTaxonomy)}
            taxonomy={pluginTaxonomy}
            connected={true}
            connectedLabel={t("extensions.detail_available_from_org")}
            hidden={hidden}
            facts={[
              {
                label: t("extensions.detail_fact_capabilities"),
                value: String(detailPlugin.files.length),
              },
              ...(marketplaceName
                ? [{ label: t("extensions.detail_fact_collection"), value: marketplaceName }]
                : []),
            ]}
            contents={detailPlugin.files.map((file) => {
              const kind = libraryPluginFileKind(file.objectType);
              return {
                key: file.configObjectId,
                kindLabel: kind ? extensionTaxonomyLabel(kind) : file.objectType,
                name: libraryPluginFileDisplayName(file),
                onOpen: () => openPluginFile(detailPlugin, file),
              };
            })}
            managementAction={openInDenAction({ id: `marketplace:installed:${detailPlugin.pluginId}`, pluginId: detailPlugin.pluginId })}
            showEnablementCard={detailPresentation !== "page"}
            onChat={chatWith(chat)}
            onShare={shareOwned(detailPlugin.pluginId)}
            onUninstall={props.removeCloudPlugin && props.hasLocalPluginCopy?.(detailPlugin.pluginId) ? () => {
              void props.removeCloudPlugin?.(detailPlugin.pluginId);
              closeDetail();
            } : undefined}
            uninstallLabel={t("extensions.detail_remove_local_copy")}
            onHide={() => setOpenWorkExtensionHidden(`plugin:${detailPlugin.pluginId}`, true)}
            onShow={() => setOpenWorkExtensionHidden(`plugin:${detailPlugin.pluginId}`, false)}
          />
        );
      })() : null}

      {detailPluginFile ? (() => {
        const { plugin, file } = detailPluginFile;
        const kind = libraryPluginFileKind(file.objectType);
        const skill = kind === "skill" && file.skillOrigin === "openwork-connect"
          ? installedSkills.find((item) => item.origin === "openwork-connect" && item.path === file.path)
          : undefined;
        const chat = pluginChat([file], installedAgents);
        const agent = file.agentId ? installedAgents.find(item => item.name === file.agentId) : undefined;
        const taxonomy = kind === "skill" || kind === "command" || kind === "agent" || kind === "mcp" || kind === "app"
          ? kind
          : "plugin";
        return (
          <ExtensionDetailModal
            open={true}
            onClose={() => openDetail({ kind: "plugin", plugin })}
            presentation={detailPresentation}
            breadcrumbs={detailBreadcrumbs}
            backLabel={plugin.name}
            name={libraryPluginFileDisplayName(file)}
            description={file.description ?? skill?.description ?? (file.connectCapabilityName ? `Provided by ${plugin.name}.` : `From ${plugin.name}.`)}
            contentPreview={skill?.content ?? file.agentInstructions}
            taxonomy={taxonomy}
            connected={kind !== "agent" || Boolean(chat.agent)}
            disconnectedLabel={agent?.mode === "subagent" ? t("extensions.detail_subagent") : t("extensions.detail_agent_unavailable")}
            facts={[
              { label: t("extensions.detail_fact_plugin"), value: plugin.name },
              ...(file.marketplaceName
                ? [{ label: t("extensions.detail_fact_collection"), value: file.marketplaceName }]
                : []),
            ]}
            managementAction={openInDenAction({ id: `marketplace:installed:${plugin.pluginId}`, pluginId: plugin.pluginId })}
            onChat={chatWith(chat)}
          />
        );
      })() : null}

      {detailOrgMcpItem && isOrgMcpConnectionItem(detailOrgMcpItem) ? (() => {
        const connection = detailOrgMcpItem.orgMcpConnection;
        const ready = isOrgMcpConnectionReady(connection);
        const recordedView = { checking: checkingConnections.has(connection.id) };
        const recordedState = recordedConnectorState(connection, recordedView);
        const providerSettings = recordedState === "Change setting" ? providerSetupProblem(connection)?.settings ?? null : null;
        const canAuthorize = canMemberAuthorizeConnection(connection);
        const canDisconnect = canDisconnectMemberConnection(connection);
        const connectingBusy = props.orgMcpConnectingId === connection.id;
        const disconnectingBusy = props.orgMcpDisconnectingId === connection.id;
        const cloudConnection = libraryCloud.items.find((item) => item.type === "connection" && item.id === connection.id);
        const addedByMe = connection.createdByYou ?? Boolean(cloudConnection?.edges.some((edge) => edge.kind === "mine"));
        const ownPlugin = [...libraryCloud.pluginById.values()].find((plugin) =>
          libraryCloud.ownedPluginIds.has(plugin.id) && plugin.name.toLowerCase() === connectionPluginName(detailOrgMcpItem.name));
        const canCheck = Boolean(guided && canConfigureConnectors && recordedState === "Ready");
        const copyLink = copyLibraryLink({ id: detailOrgMcpItem.id });
        const displayName = ownPlugin?.name ?? detailOrgMcpItem.name;
        const audience = accessRows.get(detailOrgMcpItem.id)?.audience
          ?? (libraryDirectory?.currentMemberId && connection.access && canShareConnection(connection)
            ? connectionAudience(connection.access, libraryDirectory) : null);
        return (
          <ExtensionDetailModal
            open={true}
            onClose={closeDetail}
            presentation={detailPresentation}
            breadcrumbs={detailBreadcrumbs}
            backLabel={t("extensions.title")}
            name={displayName}
            iconSrc={guided ? onboardingConnectorLogo(displayName) : undefined}
            description={recordedState === "Ready" ? "" : recordedState ? recordedConnectorNote(connection, recordedView) : (!ready && addedByMe ? ownPlugin?.description : null) ?? detailOrgMcpItem.description ?? orgMcpConnectionActionLabel(connection)}
            taxonomy="connection"
            connected={recordedState ? recordedState === "Ready" : ready}
            connectedLabel={recordedState ?? orgMcpConnectionActionLabel(connection)}
            savedKeyOnly={connection.authType === "apikey" && connection.credentialMode === "per_member"}
            disconnectedLabel={recordedState ?? (connection.authType === "apikey" && connection.credentialMode === "per_member" ? t("extensions.detail_no_key") : undefined)}
            connecting={connectingBusy || disconnectingBusy}
            connectingLabel={disconnectingBusy ? t("mcp.org_connection_disconnecting_action") : t("mcp.org_connection_waiting_browser")}
            beta
            errorInfo={props.orgMcpError}
            url={connection.url}
            oauth={connection.authType === "oauth"}
            facts={[
              {
                label: t("extensions.detail_fact_who"),
                value: audience ? libraryAudienceName(audience)
                  : libraryConnectionAudience(cloudConnection?.edges ?? [], props.organizationName?.trim() || t("extensions.surface_cloud")),
              },
              {
                label: t("extensions.detail_fact_whose_account"),
                value: connection.credentialMode === "shared" ? t("extensions.detail_account_org") : connection.authType === "apikey" ? t("extensions.detail_account_your_key") : t("extensions.detail_account_yours"),
              },
              ...(recordedState === "Ready" && connection.readiness ? [{ label: "Last checked", value: new Date(connection.readiness.checkedAt).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" }) }] : []),
              ...(connection.createdByName
                ? [{ label: t("extensions.detail_fact_added_by"), value: connection.createdByName }]
                : []),
            ]}
            connectLabel={orgMcpConnectionActionLabel(connection)}
            reconnectLabel={connection.authType === "apikey" && connection.credentialMode === "per_member" ? "Replace key" : t("mcp.org_connection_reconnect_action")}
            onConnect={!ready && canAuthorize && props.connectOrgMcp ? () => connectExisting(connection.id) : undefined}
            onReconnect={ready && canAuthorize && props.reconnectOrgMcp ? () => props.reconnectOrgMcp?.(connection.id) : undefined}
            onUninstall={canDisconnect && props.disconnectOrgMcp ? () => props.disconnectOrgMcp?.(connection.id) : undefined}
            uninstallLabel={t("mcp.org_connection_disconnect_action")}
            onChat={chatWith({ connectors: [displayName] })}
            onShare={accessRows.has(detailOrgMcpItem.id) ? shareAccess(detailOrgMcpItem.id) : shareConnection(detailOrgMcpItem)}
            managementAction={openInDenAction({ id: detailOrgMcpItem.id })}
            moreActions={copyLink || canCheck ? (
              <PublicPart path="library.detail.options" value={{ canCheck }}>
                {detailPresentation === "page" ? <>
                  {copyLink && <PublicPart path="library.inventory.entry.menu.copyLink" value={{ label: t("file_actions.copy_link") }}>
                    {({ label }) => <DropdownMenuItem onClick={copyLink}>{label}</DropdownMenuItem>}
                  </PublicPart>}
                  {canCheck && <PublicPart path="library.setup.verify" value={{ location: "detail", busy: false, disabled: false }}>
                    <DropdownMenuItem onClick={() => void checkAgain(connection.id)}>Check again</DropdownMenuItem>
                  </PublicPart>}
                </> : <LibraryRowMenu name={displayName} detail readOnly canEdit={false} canDuplicate={false} shared={false}
                  onCopyLink={copyLink} onCheck={canCheck ? () => void checkAgain(connection.id) : undefined} />}
              </PublicPart>
            ) : null}
            closeOnUninstall={false}
            showEnablementCard={false}
            configSlot={(
              <div className="flex flex-col gap-3">
                {providerSettings ? (
                  <PublicPart path="library.setup.providerSettings" value={{}}>
                    <Button variant="outline" size="sm" className="w-fit" onClick={() => openProviderSettings(providerSettings.url)}>
                      {providerSettings.label}
                      <ArrowUpRight size={13} />
                    </Button>
                  </PublicPart>
                ) : null}
                {ready && <ConnectionDeviceSettings connectionId={connection.id} />}
              </div>
            )}
          />
        );
      })() : null}
    </>
  );

  const cloudPlugins = [...libraryCloud.pluginById.values()];
  const ownedPlugins = cloudPlugins.filter((plugin) => libraryCloud.ownedPluginIds.has(plugin.id));
  const cloudConnections = libraryCloud.items.filter((item): item is DenLibraryConnectionItem => item.type === "connection");
  const currentMemberId = libraryDirectory?.currentMemberId ?? null;
  const ownedPluginNames = new Set(ownedPlugins.map((plugin) => plugin.name.toLowerCase()));
  const pluginRowNames = new Set([...ownedPluginNames, ...installedPlugins.map((plugin) => plugin.name.toLowerCase())]);
  const myConnectionIds = new Set(cloudConnections
    .filter((item) => ownedPluginNames.has(connectionPluginName(item.name))
      || item.edges.some((edge) => edge.kind === "mine" || (edge.kind === "person" && edge.sharedById === currentMemberId)))
    .map((item) => item.id));
  const connectionForPlugin = (name: string) => cloudConnections.find((item) => connectionPluginName(item.name) === name.toLowerCase());
  const connectMcpForPlugin = (name: string) => availableConnectMcpServers.find((entry) => entry.pluginName?.toLowerCase() === name.toLowerCase());
  const connectorGroup = (name: string): ExtensionInventoryGroup => {
    const entry = connectMcpForPlugin(name);
    const connection = connectionForPlugin(name);
    if (entry) {
      const group = connectMcpInventoryGroup(entry, props.availableConnectMcpStatuses ?? {});
      if (group !== "available" || !connection) return group;
    }
    if (!connection) return "ready";
    return connection.state === "connected" ? "ready" : connection.state;
  };
  const addedConnectorUrls = new Set([
    ...cloudConnections.map((item) => item.url),
    ...orgMcpItems.flatMap((item) => (item.orgMcpConnection ? [item.orgMcpConnection.url] : [])),
  ].filter(Boolean));
  const nativeUrls = new Map<string, string>();
  for (const connection of cloudConnections) {
    if (connection.transport === "native") nativeUrls.set(connection.provider ?? connection.id, connection.url);
  }
  const connectorSignInsByUrl = new Map<string, LibraryConnectorCatalogSignIn>();
  for (const item of orgMcpItems.filter(isOrgMcpConnectionItem)) {
    const connection = item.orgMcpConnection;
    const connectOrgMcp = props.connectOrgMcp;
    const problem = providerSetupProblem(connection);
    if (connection.nativeProviderKey || suitePresets.some(suite => suite.presetId === connection.id)) {
      nativeUrls.set(connection.nativeProviderKey ?? connection.id, connection.url);
    }
    if (connectorSignInsByUrl.has(connection.url)) continue;
    if (guided && (connection.setupRequired || connection.issuerReviewRequired || resolveExtensionInventoryGroup(item) === "needs_admin_setup")) {
      connectorSignInsByUrl.set(connection.url, {
        needsAdmin: true,
        busy: false,
        onSignIn: () => openDetail({ kind: "org-mcp", item }),
      });
      continue;
    }
    if (!connectOrgMcp || (!problem && !catalogConnectionNeedsSignIn(connection))) continue;
    connectorSignInsByUrl.set(connection.url, {
      onSignIn: () => connectExisting(connection.id),
      busy: props.orgMcpConnectingId === connection.id,
      ...(problem ? { problem: { reason: problem.reason, settings: problem.settings } } : {}),
      onOpenSettings: openProviderSettings,
    });
  }

  const rows: LibraryRow[] = [];

  for (const entry of libraryDirectoryEntries) {
    const configured = isEntryConfigured(entry);
    const enablement = props.enablementContext ? enablementForEntry(entry) : null;
    const hidden = isOpenWorkExtensionHidden(entry);
    const disabledReason = builtInDisabledReasonForEntry(entry) ?? (configured ? null : manageDisabledReasonForEntry(entry));
    const runtimeStatus = quickConnectStatus(entry)?.status;
    const ready = runtimeStatus ? runtimeStatus === "connected" : configured || enablement?.active;
    rows.push({
      key: getMcpIdentityKey(entry),
      section: "mac",
      taxonomy: taxonomyForDirectoryEntry(entry),
      sortName: entry.name,
      searchText: `${entry.name} ${entry.description}`,
      node: (
        <ExtensionCard
          name={entry.name}
          description={entry.description}
          iconSlug={entry.iconSlug}
          iconSrc={entry.iconSrc}
          url={typeof entry.url === "string" ? entry.url : undefined}
          taxonomy={taxonomyForDirectoryEntry(entry)}
          connected={Boolean(ready) && !hidden && !disabledReason}
          enablement={enablement?.results}
          connecting={props.mcpConnectingName === entry.name}
          hidden={hidden}
          disabledReason={disabledReason}
          disabled={props.busy}
          nextActionLabel={configured || disabledReason ? undefined : t("connect.row_action_connect")}
          menu={itemMenu(entry.name, { kind: "entry", entry })}
          onClick={() => openDetail({ kind: "entry", entry })}
        />
      ),
    });
  }

  const connectorAccessOn = props.connectorAccess === true && isDesktopRuntime() && !isManagedDesktop();
  const accountConnections = connectorAccessOn && accountConnectionsQuery.isSuccess ? accountConnectionsQuery.data : null;
  const canChangeAccess = Boolean(accountConnections && currentMemberId && discoveryAccess?.canAddPersonal);
  const localConnectionIds = new Set<string>();
  const localPresets = new Map(reviewLocalConnectors({ servers: localServers, presets: connectorPresets, connections: [] }).map((item) => [item.name, item.preset]));
  const accessFor = (key: string) => {
    const row = accessRows.get(key);
    if (!row) return undefined;
    const places: ConnectorPlace[] = [
      ...(row.local && (!row.connection || !row.connection.requiredByCount) ? ["computer" as const] : []),
      "me", "shared", ...(canManageCloudConnections ? ["everyone" as const] : []),
    ];
    return <ConnectorAccessMenu name={row.name} audience={row.audience} places={places} organization={accessOrganization}
      busy={savingAccess.includes(key)} onPick={(place) => pickAccess([row], place)} />;
  };
  const selectable = (key: string, node: ReactNode) => {
    const row = accessRows.get(key);
    if (!row) return node;
    return (
      <ConnectorSelectRow name={row.name} selected={selectedAccess.has(key)} active={selectedAccess.size > 0} disabled={savingAccess.length > 0}
        onToggle={(checked) => setSelectedAccess((current) => {
          const next = new Set(current);
          if (checked) next.add(key); else next.delete(key);
          return next;
        })}>{node}</ConnectorSelectRow>
    );
  };
  for (const server of localServers) {
    const key = `server:${server.name}`;
    const localUrl = server.config.type === "remote" ? connectorUrlKey(server.config.url) : null;
    const accountCopy = localUrl ? accountConnections?.find((item) => connectorUrlKey(item.url) === localUrl) : undefined;
    const preset = localPresets.get(server.name);
    const shareable = canChangeAccess && (accountCopy ? canShareConnection(accountCopy) : preset);
    if (accountCopy && shareable) localConnectionIds.add(accountCopy.id);
    if (shareable) accessRows.set(key, {
      key, name: displayName(server.name), local: true, preset, connection: accountCopy,
      audience: accountCopy?.access ? connectionAudience(accountCopy.access, libraryDirectory) : null,
    });

    const status = resolveStatus(server);
    const group = localServerInventoryGroup(status);
    const match = resolveQuickConnectMatch(server.name);
    const name = displayName(server.name);
    const error = readMcpErrorInfo(props.mcpStatuses[server.name]);
    const attention = libraryRowAttention(group);
    rows.push({
      needsSignIn: group === "needs_signin",
      key,
      section: connectorAccessOn ? "mine" : "mac",
      taxonomy: "mcp",
      sortName: name,
      searchText: `${server.name} ${name} ${match?.description ?? ""} ${server.config.type === "remote" ? server.config.url : server.config.command?.join(" ") ?? ""}`,
      node: selectable(key, (
        <ExtensionCard
          name={name}
          description={error ?? match?.description ?? localServerTypeLabel(server)}
          iconSlug={match?.iconSlug}
          iconSrc={match?.iconSrc}
          url={server.config.type === "remote" ? server.config.url : undefined}
          taxonomy="mcp"
          connected={group === "ready"}
          disabled={props.busy}
          statusChip={attention.statusChip}
          local={!accountConnections && !signedOut}
          menu={itemMenu(name, { kind: "server", entry: server }, shareable ? shareAccess(key) : undefined)}
          trailing={accessFor(key) ?? (accountConnections && !accountCopy ? <ConnectorAccessLabel audience={null} /> : undefined)}
          nextActionLabel={group === "ready" || group === "disabled" ? undefined : friendlyStatus(status)}
          onClick={() => openDetail({ kind: "server", entry: server })}
        />
      )),
    });
  }

  for (const skill of installedSkills) {
    const fromOrg = skill.origin === "openwork-connect";
    if (fromOrg && skill.pluginName && pluginRowNames.has(skill.pluginName.toLowerCase())) continue;
    if (fromOrg && ownedPluginNames.has(skill.name.toLowerCase())) continue;
    const hidden = isOpenWorkExtensionHidden(getSkillHiddenId(skill));
    rows.push({
      key: `skill:${skill.path}`,
      section: fromOrg ? "openwork" : "mac",
      taxonomy: "skill",
      sortName: skill.name,
      searchText: `${skill.name} ${skill.description ?? ""}`,
      node: (
        <ExtensionCard
          name={skill.name}
          description={skill.description ?? ""}
          taxonomy="skill"
          connected={!hidden}
          hidden={hidden}
          local={!fromOrg}
          menu={itemMenu(skill.name, { kind: "skill", skill }, shareSkill(skill), fromOrg ? { id: skill.path } : undefined)}
          onClick={() => openDetail({ kind: "skill", skill })}
        />
      ),
    });
  }

  const recordedConnectionFor = (name: string) => orgMcpItems.filter(isOrgMcpConnectionItem).find((item) => connectionPluginName(item.name) === name.toLowerCase() && item.orgMcpConnection.readiness !== undefined);

  const skillDescriptions = new Map(installedSkills.filter(skill => skill.origin === "openwork-connect")
    .map(skill => [skill.path, skill.description?.trim()]));
  const installedDescriptions = new Map(installedPlugins.map(plugin => {
    const file = plugin.files.find(file => libraryPluginFileKind(file.objectType) === "skill");
    return [plugin.pluginId, file?.description?.trim() || (file && skillDescriptions.get(file.path)) || plugin.description?.trim()];
  }));
  for (const plugin of ownedPlugins) {
    const taxonomy = libraryCloudItemTaxonomy(plugin.componentKinds, plugin.componentCount);
    if (taxonomy === "connection" && recordedConnectionFor(plugin.name)) continue;
    if (taxonomy === "connection" && localConnectionIds.has(connectionForPlugin(plugin.name)?.id ?? "")) continue;
    const audience = libraryCloud.audienceFor(plugin.id);
    const shared = isLibraryAudienceShared(audience);
    const group = taxonomy === "connection" ? connectorGroup(plugin.name) : "ready";
    const attention = libraryRowAttention(group);
    const connection = taxonomy === "connection" ? connectionForPlugin(plugin.name) : undefined;
    const description = taxonomy === "skill" ? installedDescriptions.get(plugin.id) || plugin.description : plugin.description;
    rows.push({
      needsSignIn: group === "needs_signin",
      key: `mine:${plugin.id}`,
      section: "mine",
      taxonomy,
      sortName: plugin.name,
      searchText: [plugin.name, description, description !== plugin.description ? plugin.description : null].join(" "),
      node: (
        <ExtensionCard
          name={plugin.name}
          description={description ?? (taxonomy === "skill" ? "" : kindLabel(taxonomy))}
          url={connection?.url}
          taxonomy={taxonomy}
          connected={group === "ready"}
          statusChip={attention.statusChip}
          nextActionLabel={attention.actionLabel}
          onNextAction={group === "needs_signin" && connection
            ? () => startConnectionSignIn(connection.id)
            : undefined}
          onClick={() => openOwnedPlugin(plugin)}
          menu={(
            <LibraryRowMenu
              name={plugin.name}
              canEdit={taxonomy === "skill"}
              canDuplicate={taxonomy === "skill"}
              shared={shared}
              onAction={(action) => handleRowAction(plugin, action)}
            />
          )}
        />
      ),
    });
  }

  for (const entry of availableConnectMcpServers) {
    if (recordedConnectionFor(entry.pluginName ?? entry.name)) continue;
    if (entry.pluginName && pluginRowNames.has(entry.pluginName.toLowerCase())) continue;
    const group = connectMcpInventoryGroup(entry, props.availableConnectMcpStatuses ?? {});
    const attention = libraryRowAttention(group);
    rows.push({
      needsSignIn: group === "needs_signin",
      key: `connect-mcp:${entry.id ?? entry.name}`,
      section: "openwork",
      taxonomy: "connection",
      sortName: entry.name,
      searchText: `${entry.name} ${entry.pluginName ?? ""} ${entry.marketplaceName ?? ""}`,
      node: (
        <ExtensionCard
          name={entry.name}
          description={entry.pluginName
            ? t("extensions.row_provided_by", { source: entry.pluginName })
            : entry.marketplaceName
              ? t("extensions.row_provided_by", { source: entry.marketplaceName })
              : t("extensions.surface_cloud")}
          taxonomy="connection"
          connected={group === "ready"}
          statusChip={attention.statusChip}
          nextActionLabel={attention.actionLabel}
          menu={itemMenu(entry.name, { kind: "connect-mcp", entry }, undefined, { id: entry.id ?? entry.name })}
          onClick={() => openDetail({ kind: "connect-mcp", entry })}
        />
      ),
    });
  }

  for (const plugin of installedPlugins) {
    if (libraryCloud.ownedPluginIds.has(plugin.pluginId)) continue;
    const cloudItem = libraryCloud.pluginById.get(plugin.pluginId);
    if (libraryCloud.ready && !cloudItem) continue;
    const taxonomy = (cloudItem
      ? libraryCloudItemTaxonomy(cloudItem.componentKinds, cloudItem.componentCount)
      : libraryCloudItemTaxonomy(plugin.files.map((file) => file.objectType), plugin.files.length));
    if (taxonomy === "connection" && recordedConnectionFor(plugin.name)) continue;
    const group = taxonomy === "connection" ? connectorGroup(plugin.name) : "ready";
    const attention = libraryRowAttention(group);
    const hidden = isOpenWorkExtensionHidden(`plugin:${plugin.pluginId}`);
    const fileCount = plugin.files.length;
    const description = taxonomy === "skill" ? installedDescriptions.get(plugin.pluginId) : plugin.description;
    rows.push({
      needsSignIn: group === "needs_signin",
      key: `plugin:${plugin.pluginId}`,
      section: "openwork",
      taxonomy,
      sortName: plugin.name,
      searchText: [plugin.name, description, plugin.description, ...plugin.files.map((file) => `${file.title} ${file.objectType} ${file.path}`)].join(" "),
      node: (
        <ExtensionCard
          name={plugin.name}
          description={taxonomy === "skill" ? description ?? "" : description ?? t(fileCount === 1 ? "extensions.row_one_capability" : "extensions.row_capabilities", { count: String(fileCount) })}
          taxonomy={taxonomy}
          connected={group === "ready" && !hidden}
          hidden={hidden}
          statusChip={attention.statusChip}
          nextActionLabel={attention.actionLabel}
          menu={itemMenu(plugin.name, { kind: "plugin", plugin }, shareOwned(plugin.pluginId), { id: `plugin:${plugin.pluginId}`, pluginId: plugin.pluginId })}
          onClick={() => openDetail({ kind: "plugin", plugin })}
        />
      ),
    });
  }

  for (const item of orgMcpItems.filter(isOrgMcpConnectionItem)) {
    const connection = item.orgMcpConnection;
    if (localConnectionIds.has(connection.id)) continue;
    const accountCopy = accountConnections?.find((entry) => entry.id === connection.id);
    if (canChangeAccess && accountCopy?.access && canShareConnection(accountCopy)) accessRows.set(item.id, {
      key: item.id, name: connectorTitle(item.name), local: false, connection: accountCopy, audience: connectionAudience(accountCopy.access, libraryDirectory),
    });
    const recordedView = { checking: checkingConnections.has(connection.id) };
    const recordedState = recordedConnectorState(connection, recordedView);
    const personalSignIn = recordedState === "Sign in" && connection.credentialMode === "per_member";
    const providerSettings = recordedState === "Change setting" ? providerSetupProblem(connection)?.settings ?? null : null;
    const retryAfterSetting = recordedState === "Change setting" && !providerSettings && connection.credentialMode === "per_member";
    if (!recordedState && (myConnectionIds.has(connection.id) || ownedPluginNames.has(connectionPluginName(item.name)))) continue;
    const group = resolveExtensionInventoryGroup(item);
    const attention = libraryRowAttention(group);
    const adminRepair = discoveryAccess && !canConfigureConnectors && (recordedState === "Set up" || group === "needs_admin_setup" || connection.reconnectActionOwner === "organization_admin");
    const showCheck = guided ? canConfigureConnectors && (recordedState === "Couldn't verify" || recordedState === "Not checked")
      : recordedState === "Couldn't verify" || recordedState === "Ready" || recordedState === "Not checked" || recordedState === "Checking…";
    rows.push({
      needsSignIn: group === "needs_signin",
      key: item.id,
      section: myConnectionIds.has(connection.id) || accessRows.has(item.id) ? "mine" : "openwork",
      taxonomy: "connection",
      sortName: item.name,
      searchText: `${item.name} ${item.description ?? ""} ${connection.url}`,
      node: selectable(item.id, (
        <ExtensionCard
          name={item.name}
          iconSrc={guided ? onboardingConnectorLogo(item.name) : undefined}
          description={recordedState ? `${recordedConnectorNote(connection, recordedView)}${!canManageCloudConnections && (recordedState === "Couldn't verify" || recordedState === "Not checked") ? " An admin can check it." : ""}` : item.description?.trim() || t("extensions.row_shared_connection")}
          taxonomy="connection"
          url={connection.url}
          connected={recordedState ? recordedState === "Ready" : group === "ready"}
          statusChip={attention.statusChip}
          nextActionLabel={adminRepair ? undefined : providerSettings ? providerSettings.label : retryAfterSetting ? "Try again" : personalSignIn ? "Sign in" : recordedState === "Set up" ? "Set up" : recordedState ? undefined : attention.actionLabel}
          onNextAction={providerSettings
            ? () => openProviderSettings(providerSettings.url)
            : personalSignIn || retryAfterSetting ? () => connectExisting(connection.id) : undefined}
          menu={itemMenu(item.name, { kind: "org-mcp", item }, accessRows.has(item.id) ? shareAccess(item.id) : shareConnection(item), { id: item.id })}
          actionReplacesStatus={showCheck && recordedState !== "Ready"}
          trailing={<>{adminRepair && discoveryAccess ? (
            <ConnectorAccessRequest context={discoveryAccess.request} name={item.name} presetId={connection.nativeProviderKey ?? connectorPresets.find(preset => preset.url === connection.url)?.presetId} />
          ) : showCheck ? (
            <PublicPart path="library.setup.verify" value={{
              location: "row", busy: recordedState === "Checking…", disabled: !canConfigureConnectors || recordedState === "Checking…",
            }}>
              <Button size="xs" variant="ghost" className="h-6 px-1.5 text-xs font-normal text-muted-foreground" disabled={!canConfigureConnectors || recordedState === "Checking…"}
                title={!canConfigureConnectors ? "An admin can check this connection." : undefined} onClick={() => void checkAgain(connection.id)}>
                {recordedState === "Checking…" ? "Checking…" : recordedState === "Not checked" ? "Check now" : "Check again"}
              </Button>
            </PublicPart>
          ) : null}{accessFor(item.id)}</>}
          onClick={() => openDetail({ kind: "org-mcp", item })}
        />
      )),
    });
  }

  const libraryModels = props.libraryModels;
  for (const provider of libraryModels?.providers ?? []) {
    if (!libraryModels) break;
    const signIn = provider.state === "needs_signin" ? provider.signInKey : null;
    const waiting = signIn !== null && libraryModels.signingInKey === signIn;
    const startSignIn = signIn && !waiting ? () => libraryModels.onSignIn(signIn) : undefined;
    rows.push({
      needsSignIn: provider.state === "needs_signin",
      key: `model:${provider.id}`,
      section: "openwork",
      taxonomy: "model",
      sortName: provider.name,
      searchText: `${provider.name} ${provider.modelNames.join(" ")}`,
      node: (
        <ExtensionCard
          name={provider.name}
          description={provider.state === "blocked"
            ? t("extensions.models_blocked")
            : waiting
              ? t("extensions.models_waiting")
              : provider.state === "needs_signin"
                ? libraryModelsSignInCopy(provider)
                : libraryModelsSummary(provider)}
          icon={<ProviderIcon providerId={provider.providerKey ?? provider.id} providerName={provider.name} size={18} />}
          taxonomy="model"
          connected={provider.state === "ready"}
          connecting={waiting}
          disabled={props.busy}
          statusChip={provider.state === "needs_signin"
            ? { label: t("extensions.row_chip_sign_in"), tone: "attention" }
            : provider.state === "blocked"
              ? { label: t("extensions.row_action_set_up"), tone: "setup" }
              : undefined}
          nextActionLabel={startSignIn ? t("extensions.row_action_sign_in") : undefined}
          onNextAction={startSignIn}
          onClick={startSignIn ?? libraryModels.onOpenAiProviders}
          trailing={waiting ? (
            <PublicPart path="library.inventory.entry.cancelSignIn" value={{ label: t("common.cancel") }}>
              {({ label }) => <Button size="sm" variant="ghost" onClick={libraryModels.onCancelSignIn}>{label}</Button>}
            </PublicPart>
          ) : undefined}
        />
      ),
    });
  }

  const needsSignInCount = rows.filter((row) => matchesExtensionFilter(filter, row.taxonomy) && row.needsSignIn === true).length;

  const discovering = Boolean(guided && screen.kind === "catalog");
  const canDiscover = guided && !onlyNeedsSignIn && filter === "connection";
  const catalog = guided ? discoveryPresets(connectorPresets, nativeUrls) : connectorPresets;
  const catalogState: LibraryConnectorCatalogState = !canLoadConnectorPresets || connectorPresetsQuery.data !== undefined
    ? { kind: "ready" }
    : connectorPresetsQuery.isError ? { kind: "error", onRetry: () => void connectorPresetsQuery.refetch() } : { kind: "loading" };
  const browse = () => {
    markFeatureUsed("onboardingImprovement");
    setConnectorQuery(canDiscover ? search : "");
    setScreen({ kind: "catalog" });
  };
  const resumed = props.initialConnector && props.initialConnector !== CUSTOM_CONNECTOR
    ? presetForConnector(props.initialConnector, connectorPresets) : undefined;
  const [resumedConnector, setResumedConnector] = useState(false);
  if (resumed && !resumedConnector && props.inventoryLoading !== true) {
    setResumedConnector(true);
    if (addedConnectorUrls.has(resumed.url)) setConnectorQuery(resumed.displayName);
    else setScreen({ kind: "connector-setup", preset: resumed, from: "catalog" });
  }
  const renderCatalog = (preview = false, picker = false) => (
    <PublicPart path="library.catalog" value={{ guided: Boolean(guided), preview, state: preview ? "ready" : catalogState.kind }}>
      <LibraryConnectorCatalogPage
        guided={guided}
        access={discoveryAccess}
        embedded={guided}
        preview={preview}
        picker={picker}
        onBrowse={browse}
        search={guided ? picker ? { query: connectorQuery, setQuery: setConnectorQuery } : { query: search, setQuery: setSearch } : undefined}
        presets={preview ? suggestions : catalog}
        loadState={preview ? { kind: "ready" } : catalogState}
        addedUrls={addedConnectorUrls}
        signInsByUrl={connectorSignInsByUrl}
        onBack={() => toList()}
        onPick={preset => setScreen({ kind: "connector-setup", preset, from: screen.kind === "catalog" ? "catalog" : "list" })}
        onSomethingElse={() => handleAddKind("mcp")}
      />
    </PublicPart>
  );
  const suggestions = canDiscover && !discovering ? catalog.filter(preset => !addedConnectorUrls.has(preset.url) && (
    search.trim() ? matchesConnector(preset, search) : suitePresets.some(suite => suite.presetId === preset.presetId)
  )) : [];
  const selectedRows = [...selectedAccess].flatMap((key) => accessRows.get(key) ?? []);
  const inventory = (
    <LibraryInventory
      suggestions={suggestions.length && !props.inventoryLoading && !inventoryError ? renderCatalog(true) : null}
      rows={rows}
      loading={props.inventoryLoading === true}
      filter={filter}
      search={search}
      onlyNeedsSignIn={onlyNeedsSignIn}
      signedOut={signedOut}
      onSignUp={props.onOpenCloudAccount}
      emptyState={canDiscover && !discovering && !inventoryError && (!search.trim() || catalog.some(preset => matchesConnector(preset, search))) ? renderCatalog() : (
        <LibraryEmptyState
          filter={filter}
          searching={Boolean(search.trim())}
          cloudIssue={cloudIssue}
          onAdd={!addDisabledReason && libraryAddKinds[0] ? () => handleAddKind(libraryAddKinds[0]) : undefined}
          onClearSearch={() => setSearch("")}
          onOpenCloudAccount={!libraryCloudSignedIn || !activeOrganizationId ? props.onOpenCloudAccount : undefined}
          onRefresh={denAuth.status === "unavailable" || inventoryError ? props.onRefresh : undefined}
          error={inventoryError}
        />
      )}
    />
  );

  const libraryIconFor = (taxonomy: ExtensionTaxonomy) =>
    taxonomy === "skill" ? <FileText size={18} /> : taxonomy === "plugin" ? <LayoutGrid size={18} /> : <Plug size={18} />;
  const sharePlugin = screen.kind === "share" ? libraryCloud.pluginById.get(screen.pluginId) ?? null : null;
  const deleteTarget = deleteTargetId ? libraryCloud.pluginById.get(deleteTargetId) ?? null : null;
  const deleteAudience = deleteTarget ? libraryCloud.audienceFor(deleteTarget.id) : emptyLibraryAudience;
  const toList = () => {
    setConnectorQuery("");
    setScreen({ kind: "list" });
  };

  let setupDialog: ReactNode = null;
  if (screen.kind === "create") {
    const addKind = screen.addKind;
    const asDialog = guided && addKind === "mcp";
    const form = (
      <AddLibraryItemPage
        dialog={asDialog}
        kind={addKind}
        busy={props.busy}
        cloud={cloudSession.isSignedIn}
        canConfigureMcpConnections={canConfigureConnectors}
        addsPersonalConnection={addsPersonalConnection}
        connectorPresets={connectorPresets}
        checkMcpServer={libraryAddOptions.cloudSignedIn
          ? (url) => cloudSession.client.discoverMcpConnectionRequirements(activeOrganizationId, url)
          : undefined}
        crumbs={addKind === "mcp" ? [{ label: t("extensions.connector_catalog_title"), onClick: () => setScreen({ kind: "catalog" }) }] : undefined}
        onBack={screen.fromCatalog ? () => setScreen({ kind: "catalog" }) : toList}
        onClose={toList}
        onCreate={(input) => handleCreateLibraryItem(addKind, input)}
      />
    );
    if (!asDialog) return form;
    setupDialog = form;
  }
  if (screen.kind === "catalog" && !guided && !props.guidedConnectors) return renderCatalog();
  if (screen.kind === "connector-setup") {
    const preset = screen.preset;
    const setup = connectorSetupDestination(organization, denBaseUrl, cloudSession.baseUrl, preset.presetId, openDesktopUrl);
    const form = (
      <PublicPart path="library.setup" value={{ guided: Boolean(props.guidedConnectors) }}>
        <LibraryConnectorSetupPage
          dialog={guided}
          onDismiss={guided ? toList : undefined}
          guided={props.guidedConnectors}
          preset={preset}
          canSetUpOrganizationApp={discoveryAccess?.canSetUp ?? canManageCloudConnections}
          onSetUpInCloud={setup?.open}
          internalSetup={setup?.internal}
          onBack={guided ? () => setScreen({ kind: screen.from }) : toList}
          onCatalog={() => setScreen({ kind: screen.from })}
          onSubmit={(input) => handleConnectorSetup(preset, input)}
        />
      </PublicPart>
    );
    if (!guided) return form;
    setupDialog = form;
  }
  if (screen.kind === "share-local" && screen.scope === shareScope && libraryDirectory && !addDisabledReason && props.allowManageExtensions) {
    const { draft } = screen;
    return <LibrarySharePage name={draft.name} description={t("extensions.share_local_copy", { org: accessOrganization })}
      instructions={draft.instructions} taxonomy="skill" icon={libraryIconFor("skill")} directory={libraryDirectory}
      initialAudience={emptyLibraryAudience} canShareOrgWide={canManageCloudConnections} onCancel={toList}
      onSave={async (targets, audience) => {
        if (!accountUnchanged() || !targets.length) throw new Error(t("extensions.cloud_unavailable"));
        const id = screen.copyId ?? await createLibraryItem("skill", draft);
        setScreen({ ...screen, copyId: id });
        await shareWith({ id, name: draft.name }, targets, audience);
        refreshLibrary();
      }} />;
  }
  if (screen.kind === "share" && sharePlugin) {
    const taxonomy = libraryCloudItemTaxonomy(sharePlugin.componentKinds, sharePlugin.componentCount);
    return (
      <LibrarySharePage
        name={sharePlugin.name}
        description={sharePlugin.description}
        taxonomy={taxonomy}
        icon={libraryIconFor(taxonomy)}
        directory={libraryDirectory}
        initialAudience={libraryCloud.audienceFor(sharePlugin.id)}
        canShareOrgWide={canManageCloudConnections}
        onCancel={toList}
        onSave={(targets, audience) => shareWith(sharePlugin, targets, audience)}
      />
    );
  }
  if (screen.kind === "connector-access") {
    const [first] = screen.rows;
    const many = screen.rows.length > 1;
    setupDialog = (
      <LibrarySharePage
        dialog
        name={many ? t("extensions.access_connectors", { count: String(screen.rows.length) }) : first?.name ?? ""}
        description={many ? t("extensions.access_replaces") : null}
        taxonomy="connection"
        icon={libraryIconFor("connection")}
        directory={libraryDirectory}
        initialAudience={many ? emptyLibraryAudience : first?.audience ?? emptyLibraryAudience}
        canShareOrgWide={canManageCloudConnections}
        onCancel={toList}
        onSave={async (_targets, audience) => {
          setScreen({ kind: "list" });
          await saveAccess(screen.rows, audience);
        }}
      />
    );
  }
  if (screen.kind === "edit") {
    const skill = screen.skill;
    const audience = libraryCloud.audienceFor(skill.pluginId);
    return (
      <LibraryEditSkillPage
        skill={skill}
        audienceName={audienceNameOrNull(audience)}
        audiencePeople={libraryAudiencePeopleCount(audience, libraryDirectory)}
        onCancel={toList}
        onSave={(draft) => saveEdit(skill, draft)}
        onSaveCopy={async (draft) => {
          const name = t("extensions.duplicate_name", { name: draft.name });
          const pluginId = await createLibraryItem("skill", {
            name,
            description: draft.description,
            instructions: draft.instructions,
          });
          finishCreate(pluginId, { name, description: draft.description });
        }}
      />
    );
  }

  if (useRoutedDetail && props.detailId) {
    if (activeTarget) {
      return <>{detailPanels()}{setupDialog}</>;
    }
    return (
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 animate-in fade-in duration-300">
        {detailBreadcrumbs ? <LibraryBreadcrumbs items={detailBreadcrumbs} /> : (
          <PublicPart path="library.detail.back" value={{ label: t("extensions.title"), Icon: ChevronLeft }}>
            {({ label, Icon }) => (
              <Button
                variant="ghost"
                size="sm"
                className="-ml-2 w-fit gap-1 px-2 text-muted-foreground"
                onClick={closeDetail}
              >
                <Icon size={16} />
                {label}
              </Button>
            )}
          </PublicPart>
        )}
        {props.inventoryLoading === true || pendingPlugin ? (
          <PublicPart path="library.detail.loading" value={{ label: t("extensions.detail_loading") }}>
            {({ label }) => (
              <p className="flex items-center gap-2 text-sm text-dls-secondary">
                <Loader2 size={14} className="animate-spin" />
                {label}
              </p>
            )}
          </PublicPart>
        ) : (
          <PublicPart path="library.detail.unavailable" value={{ label: t("extensions.detail_unavailable") }}>
            {({ label }) => <p className="text-sm text-dls-secondary">{label}</p>}
          </PublicPart>
        )}
      </div>
    );
  }

  const managedUnavailable = !discovering && localServers.length > 0 && props.managedOAuthAvailable === false;
  return (
    <section className="w-full animate-in fade-in duration-300">
      {props.headerActionsTarget ? createPortal(addControl, props.headerActionsTarget) : props.headerActionsTarget === undefined ? (
        <div className="mb-5 flex h-[52px] items-center justify-between border-b border-dls-border px-6">
          <PublicPart path="library.heading" value={{ label: t("extensions.title") }}>
            {({ label }) => <h1 className="text-base leading-6 font-medium">{label}</h1>}
          </PublicPart>
          {addControl}
        </div>
      ) : null}
      {props.builtInExtensionsDisabled && props.allowManageExtensions ? (
        <div className="mb-5 rounded-xl border border-border bg-muted/30 px-4 py-3 text-xs text-foreground">
          {t("extensions.builtins_disabled_notice")}
        </div>
      ) : null}

      {props.allowManageExtensions || discovering ? null : guided ? (
        <p className="mb-4 text-[13px] text-dls-secondary" data-testid="manage-extensions-policy-notice">
          {t("extensions.discover_member")} {props.builtInExtensionsDisabled ? t("extensions.builtins_disabled_notice") : null}
        </p>
      ) : (
        <div
          data-testid="manage-extensions-policy-notice"
          className="mb-5 rounded-xl border border-dls-border bg-dls-hover px-4 py-4 text-xs leading-5 text-dls-secondary"
        >
          <p className="text-sm font-medium text-foreground">Your team’s tool access</p>
          <p className="mt-1">{manageExtensionsDisabledReason()}</p>
          <p className="mt-2">Need a connector or skill? Ask your admin to share it with your team or allow local tools in Team → Access. You can still sign in to available connections below.</p>
          {props.builtInExtensionsDisabled ? <p className="mt-2">{t("extensions.builtins_disabled_notice")}</p> : null}
        </div>
      )}

      {filter === "connection" && props.opencodeImport && props.allowManageExtensions ? (
        <OpencodeConnectionsImport
          key={props.opencodeImport.workspaceId}
          suggestion
          source={props.opencodeImport}
          stateOf={(name) => {
            const server = props.mcpServers.find((entry) => entry.name === name);
            if (!server) return null;
            const status = resolveStatus(server);
            return { label: friendlyStatus(status), ready: status === "connected" };
          }}
        />
      ) : null}

      <PublicPart path="library.view" value={{}} active={!nativeSections && !managedUnavailable && !discovering && filter !== "plugin"}>
        {discoveryAccess ? (
          <LibraryToolbar
            filter={filter} models={Boolean(props.libraryModels)} onFilter={setInventoryFilter}
            onManageModels={libraryModels?.onOpenAiProviders}
            needsSignIn={needsSignInCount} onlyNeedsSignIn={onlyNeedsSignIn} toggleSignIn={toggleNeedsSignIn}
            browsing={false} restricted={!discoveryAccess.canSetUp && !discoveryAccess.canAddPersonal}
            query={search} onSearch={setSearch}
            onAdd={handleAddKind} onBrowse={browse} onBack={toList}
            onRefresh={props.onRefresh ? refreshLibrary : undefined} busy={props.busy} disabledReason={addDisabledReason}
            warning={<LibraryStatusWarning message={filter === "connection" ? props.mcpStatus : null} />}
          />
        ) : (
          <PublicPart path="library.toolbar" value={{ category: filter, browsing: false, guided: false }}>
            <div className="sticky top-0 z-10 before:absolute before:inset-x-0 before:bottom-full before:h-5 before:bg-background mb-5 flex flex-wrap items-center gap-2 bg-background py-2" aria-label={t("extensions.filters_label")}>
              <div className="flex max-w-full flex-wrap items-center rounded-lg bg-dls-hover p-0.5">
                <LibraryCategories guided filter={filter} models={Boolean(props.libraryModels)} onFilter={setInventoryFilter} />
              </div>
              {needsSignInCount > 0 || onlyNeedsSignIn ? (
                <>
                  <span className="mx-1 h-4 w-px bg-border" aria-hidden />
                  <PublicPart path="library.toolbar.needsSignIn" value={{ label: t("extensions.filter_needs_sign_in"), count: needsSignInCount, selected: onlyNeedsSignIn, invoke: toggleNeedsSignIn }}>
                    {({ label, count, selected, invoke }) => (
                      <button
                        type="button"
                        aria-pressed={selected}
                        onClick={invoke}
                        data-testid="library-needs-sign-in-filter"
                        className={`inline-flex h-7 items-center gap-1.5 rounded-full border px-3 text-xs transition-colors focus-visible:outline-2 focus-visible:outline-ring ${
                          selected
                            ? "border-foreground bg-foreground text-background"
                            : "border-border bg-background text-muted-foreground hover:border-foreground/40 hover:text-foreground"
                        }`}
                      >
                        <span className="size-1.5 rounded-full bg-amber-9" aria-hidden />
                        {label}
                        <span className={selected ? "text-background/70" : "text-dls-secondary"}>{count}</span>
                      </button>
                    )}
                  </PublicPart>
                </>
              ) : null}
              <div className="ml-auto flex items-center gap-1">
                <div className="mr-1 w-[min(260px,55vw)]">
                  <PublicPart path="library.toolbar.search" value={{ placeholder: t("extensions.search_library"), browsing: false, searching: Boolean(search.trim()) }}>
                    {({ placeholder }) => (
                      <SettingsListSearchInput
                        containerClassName="h-8 rounded-lg border-transparent bg-dls-hover shadow-none focus-within:border-border focus-within:bg-background"
                        placeholder={placeholder}
                        aria-label={placeholder}
                        value={search}
                        onChange={event => setSearch(event.currentTarget.value)}
                      />
                    )}
                  </PublicPart>
                </div>
                {props.onRefresh ? (
                  <RefreshButton className="h-[30px] w-8 rounded-lg hover:bg-dls-hover" busy={props.busy} onRefresh={refreshLibrary}>
                    {t("common.refresh")}
                  </RefreshButton>
                ) : null}
                <LibraryStatusWarning message={filter === "connection" ? props.mcpStatus : null} />
                {offersConnectors && (
                  <PublicPart path="library.connector.add" value={{ label: t(filter === "skill" ? "extensions.add_skill_short" : filter === "plugin" ? "extensions.add_plugin" : "extensions.add_connector_short"), Icon: Plus }}>
                    {({ label, Icon }) => (
                      <Button size="sm" className="shrink-0 rounded-lg" onClick={filter === "skill" || filter === "plugin" ? props.onOpenCloudAccount : startAddingConnector}>
                        <Icon aria-hidden="true" />{label}
                      </Button>
                    )}
                  </PublicPart>
                )}
              </div>
            </div>
          </PublicPart>
        )}

        {managedUnavailable ? (
          <PublicPart path="library.mcp.managedUnavailable" value={{}}>
            <div
              data-testid="mcp-managed-oauth-unavailable"
              className="mb-4 rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs text-foreground"
            >
              {t("mcp.managed_oauth_unavailable")}
            </div>
          </PublicPart>
        ) : null}

        {!discovering && filter === "connection" && !onlyNeedsSignIn && !search.trim() ? (
          <ModuleLibrary key={JSON.stringify([cloudSession.baseUrl, activeOrganizationId, identity?.principalId])} />
        ) : null}
        {inventory}
        {setupDialog}
        {shareAll.length > 0 && canManageCloudConnections && <ConfirmModal
          open
          title={t("extensions.access_everyone", { org: accessOrganization })}
          message={t("extensions.share_all_confirm", { org: accessOrganization, name: shareAll.map(row => row.name).join(", ") })}
          confirmLabel={t("extensions.share_with", { audience: accessOrganization })}
          cancelLabel={t("common.cancel")}
          onCancel={() => setShareAll([])}
          onConfirm={() => { setShareAll([]); void saveAccess(shareAll, { ...emptyLibraryAudience, orgWide: true }); }}
        />}
        {discovering && discoveryAccess ? (
          <ConnectorPicker query={connectorQuery} onSearch={setConnectorQuery} onClose={toList}
            onLocal={props.allowManageExtensions && isDesktopRuntime() && !isManagedDesktop() ? () => {
              setScreen({ kind: "list" });
              setAddingConnector(true);
            } : undefined}
            onCustom={discoveryAccess.canSetUp || discoveryAccess.canAddPersonal ? () => handleAddKind("mcp") : undefined}
            disabledReason={addDisabledReason}>
            {renderCatalog(false, true)}
          </ConnectorPicker>
        ) : null}
        {!discovering && selectedRows.length ? (
          <ConnectorAccessBar count={selectedRows.length} busy={savingAccess.length > 0} onClear={() => setSelectedAccess(new Set())}>
            <ConnectorAccessMenu bulk name={t("extensions.access_connectors", { count: String(selectedRows.length) })} organization={accessOrganization}
              places={["me", "shared", ...(canManageCloudConnections ? ["everyone" as const] : [])]} busy={savingAccess.length > 0}
              onPick={(place) => pickAccess(selectedRows, place)} />
          </ConnectorAccessBar>
        ) : null}
        {localOnly?.audience ? <ConnectorLocalDialog name={localOnly.name} audience={localOnly.audience} onCancel={() => setLocalOnly(null)} onConfirm={() => void keepOnComputer(localOnly)} /> : null}
      </PublicPart>

      {!discovering && filter === "plugin" && props.pluginsContent ? <div className="mt-6">{props.pluginsContent}</div> : null}

      {!discovering && (!guided || props.allowManageExtensions) && (
        <McpAdvancedConfigSection
          open={showAdvanced}
          configScope={configScope}
          activeConfig={activeConfig}
          canRevealConfig={canRevealConfig}
          revealBusy={revealBusy}
          revealLabel={revealLabel}
          configError={configError}
          onToggle={() => setShowAdvanced((current) => !current)}
          onScopeChange={setConfigScope}
          onReveal={revealConfig}
          onAddMcp={props.allowManageExtensions ? () => handleAddKind("workspace-mcp") : undefined}
        />
      )}

      <ConfirmModal
        open={logoutOpen}
        title={t("mcp.logout_modal_title")}
        message={t("mcp.logout_modal_message").replace("{server}", displayName(logoutTarget ?? ""))}
        confirmLabel={logoutBusy ? t("mcp.logout_working") : t("mcp.logout_action")}
        cancelLabel={t("common.cancel")}
        variant="danger"
        onCancel={() => {
          if (logoutBusy) return;
          setLogoutOpen(false);
          setLogoutTarget(null);
        }}
        onConfirm={() => {
          void confirmLogout();
        }}
      />

      <ConfirmModal
        open={removeOpen}
        title={t("mcp.remove_modal_title")}
        message={t("mcp.remove_modal_message").replace("{server}", displayName(removeTarget ?? ""))}
        confirmLabel={t("mcp.remove_app")}
        cancelLabel={t("common.cancel")}
        variant="danger"
        onCancel={() => {
          setRemoveOpen(false);
          setRemoveTarget(null);
        }}
        onConfirm={() => {
          if (removeTarget) props.removeMcp(removeTarget);
          setRemoveOpen(false);
          setRemoveTarget(null);
        }}
      />

      {addingConnector ? (
        <AddConnector
          connectors={localConnectorDirectory(props.mcpServers.map((server) => server.name))}
          onCloud={guided ? () => { setAddingConnector(false); setScreen({ kind: "catalog" }); } : undefined}
          onClose={() => setAddingConnector(false)}
          onEverywhere={(connector) => {
            setAddingConnector(false);
            signInForConnector(connector);
          }}
          onThisComputer={async (entry) => {
            const result = await props.connectMcp(entry);
            if (!result.ok) return result.error.trim() || t("mcp.connect_failed");
            toast.success(t("extensions.connector_added_here", { name: entry.name }));
            return null;
          }}
          onCustom={() => {
            setAddingConnector(false);
            setAddMcpModalOpen(true);
          }}
        />
      ) : null}

      <AddMcpModal
        open={addMcpModalOpen}
        onBack={guided || offersConnectors ? () => {
          setAddMcpModalOpen(false);
          setAddingConnector(true);
        } : undefined}
        onClose={() => setAddMcpModalOpen(false)}
        onAdd={props.connectMcp}
        busy={props.busy}
      />

      <LibraryDeleteDialog
        open={deleteTarget !== null}
        name={deleteTarget?.name ?? ""}
        audienceName={audienceNameOrNull(deleteAudience)}
        audiencePeople={libraryAudiencePeopleCount(deleteAudience, libraryDirectory)}
        onCancel={() => setDeleteTargetId(null)}
        onDelete={() => {
          if (!deleteTarget) return;
          void deleteOwned(deleteTarget).catch((cause: unknown) => {
            toast.error(cause instanceof Error && cause.message.trim() ? cause.message : t("common.something_went_wrong"));
          });
        }}
        onStopSharing={() => {
          if (!deleteTarget) return;
          setDeleteTargetId(null);
          void shareWith(deleteTarget, [], emptyLibraryAudience);
        }}
      />

      {detailPanels()}
    </section>
  );
}

export function connectMcpInventoryGroup(entry: McpServerEntry, statuses: McpStatusMap): ExtensionInventoryGroup {
  const status = statuses[entry.id ?? entry.name]?.status;
  if (entry.config.enabled === false || status === "disabled") return "disabled";
  if (status === "connected") return "ready";
  if (status === "needs_auth" || status === "reconnect_required") return "needs_signin";
  return "available";
}

export function localServerInventoryGroup(status: ReactMcpStatus): ExtensionInventoryGroup {
  switch (status) {
    case "connected":
      return "ready";
    case "needs_auth":
    case "reconnect_required":
    case "needs_client_registration":
      return "needs_signin";
    case "disabled":
      return "disabled";
    default:
      return "available";
  }
}

export function localServerTypeLabel(entry: McpServerEntry) {
  return entry.config.type === "remote" ? t("mcp.type_remote") : t("mcp.type_local");
}

export function localServerSourceLabel(entry: McpServerEntry) {
  return entry.source === "config.global" ? t("extensions.local_this_device") : t("extensions.local_this_workspace");
}

export function connectionPluginName(connectionName: string) {
  const separator = connectionName.lastIndexOf(" / ");
  return (separator > 0 ? connectionName.slice(0, separator) : connectionName).trim().toLowerCase();
}

export function libraryRowAttention(group: ExtensionInventoryGroup): {
  statusChip?: { label: string; tone: "attention" | "setup" };
  actionLabel?: string;
} {
  if (group === "needs_signin") {
    return { statusChip: { label: t("extensions.row_chip_sign_in"), tone: "attention" }, actionLabel: t("extensions.row_action_sign_in") };
  }
  if (group === "needs_admin_setup" || group === "available") {
    return { statusChip: { label: t("extensions.row_chip_set_up"), tone: "setup" }, actionLabel: t("extensions.row_action_set_up") };
  }
  return {};
}

export function libraryStatusTone(message: string | null): "info" | "warning" {
  return message === t("mcp.reloading_status") || message === t("mcp.connected") ? "info" : "warning";
}

export function LibraryStatusWarning({ message }: { message: string | null }) {
  const descriptionId = useId();
  if (!message?.trim()) return null;
  const tone = libraryStatusTone(message);
  return (
    <PublicPart path="library.toolbar.status" value={{ tone }}>
      <Tooltip>
        <TooltipTrigger render={
          <Button
            variant="ghost"
            size="sm"
            className="h-[30px] gap-1.5 px-2 text-xs font-normal text-muted-foreground"
            aria-label={t("extensions.mcp_status")}
            aria-describedby={descriptionId}
          >
            <Info size={14} aria-hidden />{t("extensions.mcp_status")}
          </Button>
        } />
        <TooltipContent
          id={descriptionId}
          role="tooltip"
          side="bottom"
          align="end"
          className="max-w-[min(300px,calc(100vw-32px))]"
        >
          <span className="whitespace-pre-wrap wrap-break-word text-[13px] leading-5">{message}</span>
        </TooltipContent>
      </Tooltip>
    </PublicPart>
  );
}

export function LibraryEmptyState(props: {
  filter: ExtensionInventoryFilter;
  searching: boolean;
  cloudIssue?: string;
  error?: string | null;
  onAdd?: () => void;
  onClearSearch: () => void;
  onOpenCloudAccount?: () => void;
  onRefresh?: () => void;
}) {
  const category = primaryLibraryFilter(props.filter);
  const title = props.searching
    ? t("extensions.empty_filtered_title")
    : props.error
      ? t("extensions.cloud_unavailable")
      : props.cloudIssue && category !== "all"
        ? t("extensions.cloud_library_title")
        : t(category === "skill" ? "extensions.empty_skill_title" : category === "plugin" ? "extensions.empty_plugin_title" : category === "model" ? "extensions.empty_model_title" : "extensions.empty_all_title");
  const description = props.searching
    ? t("extensions.empty_filtered_hint")
    : props.error || (category !== "all" ? props.cloudIssue : undefined)
      || t(category === "skill" ? "extensions.empty_skill_hint" : category === "plugin" ? "extensions.empty_plugin_hint" : category === "model" ? "extensions.empty_model_hint" : "extensions.empty_all_hint");
  const addKind = libraryAddKindsForFilter(category)[0];
  return (
    <PublicPart path="library.inventory.empty" value={{
      title, category, searching: props.searching, failed: Boolean(props.error), unavailable: Boolean(props.cloudIssue),
    }}>
      {({ title }) => (
        <div className="flex flex-col items-center gap-3 rounded-[10px] border border-dashed border-dls-border bg-dls-surface px-6 py-12 text-center">
          <h2 className="text-[15px] font-medium text-dls-text">{title}</h2>
          <p className="max-w-md text-[13px] text-dls-secondary">{description}</p>
          {props.searching ? (
            <PublicPart path="library.inventory.empty.clear" value={{ label: t("extensions.clear_filters"), invoke: props.onClearSearch }}>
              {({ label, invoke }) => <Button variant="outline" onClick={invoke}>{label}</Button>}
            </PublicPart>
          ) : props.onRefresh ? (
            <PublicPart path="library.inventory.empty.refresh" value={{ label: t("common.refresh") }}>
              {({ label }) => <Button variant="outline" onClick={props.onRefresh}>{label}</Button>}
            </PublicPart>
          ) : props.onOpenCloudAccount && category !== "all" ? (
            <PublicPart path="library.inventory.empty.account" value={{ label: t("extensions.open_cloud_account") }}>
              {({ label }) => <Button variant="outline" onClick={props.onOpenCloudAccount}>{label}</Button>}
            </PublicPart>
          ) : props.onAdd && addKind ? (
            <LibraryAddControl kinds={[addKind]} onSelect={() => props.onAdd?.()} />
          ) : null}
        </div>
      )}
    </PublicPart>
  );
}

export type LibraryRow = {
  key: string;
  section: LibrarySection;
  taxonomy: ExtensionTaxonomy;
  sortName?: string;
  searchText: string;
  needsSignIn?: boolean;
  node: ReactNode;
};

const librarySort = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

function librarySectionLabel(section: LibrarySection) {
  switch (section) {
    case "mac":
      return t("extensions.section_mac");
    case "mine":
      return t("extensions.section_mine");
    case "openwork":
      return t("extensions.section_openwork");
  }
}

function LibrarySectionHeader(props: { section: LibrarySection; label: string; locked?: boolean }) {
  return (
    <PublicPart path="library.inventory.section.heading" value={{ section: props.section, label: props.label, locked: Boolean(props.locked) }}>
      {({ label }) => (
        <h2 className={props.locked ? "border-b border-dls-border pb-1.5 text-[13px] font-semibold" : "sr-only"}>{label}</h2>
      )}
    </PublicPart>
  );
}

const lockedLibraryPreviews: Array<{ name: string; description: string; iconSrc: string }> = [
  { name: "Google Workspace", description: "Gmail, Calendar and Drive", iconSrc: "/ext-google-workspace.svg" },
  { name: "Slack", description: "Read and post in your channels", iconSrc: "/ext-slack.svg" },
  { name: "Linear", description: "Issues and projects", iconSrc: "/ext-linear.svg" },
];

function LibrarySignUpBanner(props: { onSignUp?: () => void }) {
  return (
    <PublicPart path="library.inventory.signUp" value={{}}>
      <CloudSignInBanner
        testId="library-sign-up-banner"
        message={t("extensions.sign_up_banner")}
        onSignIn={props.onSignUp}
        media={lockedLibraryPreviews.map((preview) => {
          const src = resolveExtensionIconUrl({ iconSrc: preview.iconSrc });
          return (
            <span key={preview.name} className="flex size-7 items-center justify-center rounded-lg border border-dls-border bg-dls-surface">
              {src ? <img src={src} alt="" width={16} height={16} loading="lazy" className="block" /> : null}
            </span>
          );
        })}
      />
    </PublicPart>
  );
}

export function LibraryInventory(props: {
  rows: LibraryRow[];
  loading: boolean;
  filter: ExtensionInventoryFilter;
  search?: string;
  onlyNeedsSignIn?: boolean;
  signedOut?: boolean;
  onSignUp?: () => void;
  emptyState?: ReactNode;
  suggestions?: ReactNode;
}) {
  const needle = props.search?.trim().toLowerCase() ?? "";
  const category = primaryLibraryFilter(props.filter);
  const visible = props.rows.filter((row) =>
    matchesExtensionFilter(category, row.taxonomy)
    && (!props.onlyNeedsSignIn || row.needsSignIn === true)
    && (!needle || row.searchText.toLowerCase().includes(needle)));
  const installedCount = visible.length;
  if (props.signedOut && category === "connection" && !props.onlyNeedsSignIn) {
    for (const preview of lockedLibraryPreviews) {
      const searchText = `${preview.name} ${preview.description}`;
      if (!searchText.toLowerCase().includes(needle) || visible.some(row => row.sortName === preview.name)) continue;
      visible.push({
        key: `preview:${preview.name}`, section: "openwork", taxonomy: "connection", sortName: preview.name, searchText,
        node: (
          <div data-library-locked={preview.name}>
            <PublicPart path="library.inventory.preview" value={{ disabled: !props.onSignUp }}>
              <ExtensionCard {...preview} taxonomy="connection" disabled={!props.onSignUp} onClick={props.onSignUp}
                nextActionLabel={props.onSignUp ? t("extensions.row_chip_sign_in") : undefined}
                statusChip={{ label: t("extensions.row_chip_sign_in"), tone: "attention" }} />
            </PublicPart>
          </div>
        ),
      });
    }
  }
  visible.sort((a, b) => librarySort.compare(a.sortName ?? a.searchText, b.sortName ?? b.searchText));
  const sourceRuns: { section: LibrarySection; rows: LibraryRow[] }[] = [];
  for (const row of visible) {
    const last = sourceRuns.at(-1);
    if (last?.section === row.section) last.rows.push(row);
    else sourceRuns.push({ section: row.section, rows: [row] });
  }
  const containerClassName = category === "skill" ? "flex flex-col gap-0.5" : "grid grid-cols-1 gap-x-8 [&>div]:min-w-0 [&>div]:border-b [&>div]:border-dls-border/60";

  return (
    <div className="space-y-6">
      <PublicPart path="library.inventory" value={{
        category, searching: Boolean(needle), onlyNeedsSignIn: Boolean(props.onlyNeedsSignIn),
        count: installedCount, loading: props.loading, signedOut: Boolean(props.signedOut),
      }}>
        {visible.length === 0 && props.loading ? (
          <div className="flex flex-col gap-2">
            {[0, 1, 2].map((index) => (
              <Skeleton key={index} className="h-[42px] rounded-lg" />
            ))}
          </div>
        ) : visible.length === 0 ? props.emptyState ?? null : (
          <div>
            <div className="space-y-5">
              {visible.length > 0 && (
                <div className={containerClassName}>
                  {sourceRuns.map(({ section, rows }) => (
                    <PublicPart key={rows[0]?.key} path="library.inventory.section" value={{
                      section, count: rows.length,
                      slots: {
                        heading: <LibrarySectionHeader section={section} label={librarySectionLabel(section)} />,
                        rows: rows.map(row => (
                          <div key={row.key} data-library-row-key={row.key} data-library-section={section}>
                            <LibraryRowSource.Provider value={librarySectionLabel(section)}>{row.node}</LibraryRowSource.Provider>
                          </div>
                        )),
                      },
                    }}>
                      {({ slots }) => <>{slots.heading}{slots.rows}</>}
                    </PublicPart>
                  ))}
                </div>
              )}
              {props.suggestions}
            </div>
          </div>
        )}
      </PublicPart>
      {props.signedOut ? <LibrarySignUpBanner onSignUp={props.onSignUp} /> : null}
    </div>
  );
}

function readMcpErrorInfo(status: McpStatusMap[string] | undefined) {
  if (!status || status.status !== "failed") return null;
  return "error" in status ? status.error : t("mcp.connection_failed");
}

type McpConfiguredServerDetailsProps = {
  entry: McpServerEntry;
  status: ReactMcpStatus;
  errorInfo: string | null;
  busy: boolean;
  logoutBusy: boolean;
  logoutTarget: string | null;
  togglingMcp: string | null;
  supportsOauth: (entry: McpServerEntry) => boolean;
  onAuthorize: (entry: McpServerEntry) => void;
  onRequestLogout: (name: string) => void;
  onRemove: (name: string) => void;
  onToggleEnabled?: (name: string, enabled: boolean) => Promise<void> | void;
  onToggleBusy: (value: SetStateAction<string | null>) => void;
};

function McpConfiguredServerDetails(props: McpConfiguredServerDetailsProps) {
  return (
    <div className="space-y-3 rounded-xl border border-dls-border bg-dls-surface px-4 py-3">
      <div className="flex items-center gap-2">
        <PublicPart path="library.mcp.capability" value={{ kind: "tools", label: t("mcp.cap_tools") }}>
          {({ label }) => <span className="rounded-md border border-dls-border bg-dls-surface px-2 py-0.5 text-[10px] font-medium text-dls-text">{label}</span>}
        </PublicPart>
        {props.entry.config.type === "remote" ? (
          <PublicPart path="library.mcp.capability" value={{ kind: "signIn", label: t("mcp.cap_signin") }}>
            {({ label }) => <span className="rounded-md border border-dls-border bg-dls-surface px-2 py-0.5 text-[10px] font-medium text-dls-text">{label}</span>}
          </PublicPart>
        ) : null}
      </div>
      {props.errorInfo ? <div className="rounded-lg border border-red-6 bg-red-2 px-3 py-2 text-xs text-red-11">{props.errorInfo}</div> : null}
      {props.entry.managedOAuth?.status === "reconnect_required" && props.entry.managedOAuth.lastError ? (
        <PublicPart path="library.mcp.reconnectReason" value={{}}>
          <div
            data-testid="mcp-managed-reconnect-reason"
            className="rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs text-foreground"
          >
            {props.entry.managedOAuth.lastError}
          </div>
        </PublicPart>
      ) : null}
      <PublicPart path="library.mcp.details" value={{ label: t("mcp.technical_details"), remote: props.entry.config.type === "remote" }}>
        {({ label }) => (
          <details className="group">
            <summary className="flex cursor-pointer list-none items-center gap-1.5 text-[11px] text-dls-secondary transition-colors hover:text-dls-text">
              <Code2 size={11} />
              {label}
              <ChevronDown size={10} className="transition-transform group-open:rotate-180" />
            </summary>
            <div className="mt-1.5 break-all rounded-lg bg-dls-hover px-3 py-2 font-mono text-[11px] text-dls-secondary">
              {props.entry.config.type === "remote" ? props.entry.config.url : props.entry.config.command?.join(" ")}
            </div>
          </details>
        )}
      </PublicPart>
      <McpConfiguredServerAuthActions {...props} />
      <div className="flex justify-end gap-2 pt-1">
        {props.onToggleEnabled && props.entry.source !== "config.global" ? (
          <PublicPart path="library.mcp.toggle" value={{ enabled: props.entry.config.enabled !== false, disabled: props.busy || props.togglingMcp === props.entry.name }}>
            <Button
              variant="outline"
              size="sm"
              disabled={props.busy || props.togglingMcp === props.entry.name}
              onClick={(event) => {
                event.stopPropagation();
                if (props.togglingMcp) return;
                const next = props.entry.config.enabled !== false ? false : true;
                props.onToggleBusy(props.entry.name);
                void Promise.resolve(props.onToggleEnabled?.(props.entry.name, next)).finally(() => props.onToggleBusy(null));
              }}
            >
              <Power size={13} />
              {props.entry.config.enabled === false ? t("mcp.enable_app") : t("mcp.disable_app")}
            </Button>
          </PublicPart>
        ) : null}
        <PublicPart path="library.mcp.remove" value={{}}>
          <Button
            variant="destructive"
            size="sm"
            onClick={(event) => {
              event.stopPropagation();
              props.onRemove(props.entry.name);
            }}
          >
            {t("mcp.remove_app")}
          </Button>
        </PublicPart>
      </div>
    </div>
  );
}

function McpConfiguredServerAuthActions(props: McpConfiguredServerDetailsProps) {
  if (!props.supportsOauth(props.entry)) return null;
  if (props.status !== "connected") {
    return (
      <>
        <div className="flex items-center justify-between gap-3 pt-1">
          <div className="text-xs text-dls-secondary">{t("mcp.logout_label")}</div>
          <PublicPart path="library.mcp.signIn" value={{ reconnect: props.status === "reconnect_required", disabled: props.busy }}>
            <Button
              data-testid="mcp-managed-auth-action"
              size="sm"
              disabled={props.busy}
              onClick={() => props.onAuthorize(props.entry)}
            >
              {props.status === "reconnect_required" ? t("mcp.action_reconnect") : t("mcp.login_action")}
            </Button>
          </PublicPart>
        </div>
        <div className="text-[11px] text-dls-secondary/70">{t("mcp.login_hint")}</div>
      </>
    );
  }
  return (
    <>
      <div className="flex items-center justify-between gap-3 pt-1">
        <div className="text-xs text-dls-secondary">{t("mcp.logout_label")}</div>
        <PublicPart path="library.mcp.signOut" value={{ busy: props.logoutBusy && props.logoutTarget === props.entry.name, disabled: props.busy || props.logoutBusy }}>
          <Button
            variant="destructive"
            size="sm"
            disabled={props.busy || props.logoutBusy}
            onClick={() => props.onRequestLogout(props.entry.name)}
          >
            {props.logoutBusy && props.logoutTarget === props.entry.name ? t("mcp.logout_working") : t("mcp.logout_action")}
          </Button>
        </PublicPart>
      </div>
      <div className="text-[11px] text-dls-secondary/70">{t("mcp.logout_hint")}</div>
    </>
  );
}

export function McpAdvancedConfigSection(props: {
  open: boolean;
  configScope: ConfigScope;
  activeConfig: OpencodeConfigFile | null;
  canRevealConfig: boolean;
  revealBusy: boolean;
  revealLabel: string;
  configError: string | null;
  onToggle: () => void;
  onScopeChange: (scope: ConfigScope) => void;
  onReveal: () => Promise<void>;
  onAddMcp?: () => void;
}) {
  const scopeButton = (scope: ConfigScope, label: string) => (
    <button
      type="button"
      className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
        props.configScope === scope
          ? "bg-dls-active text-dls-text"
          : "text-dls-secondary hover:bg-dls-hover hover:text-dls-text"
      }`}
      onClick={() => props.onScopeChange(scope)}
    >
      {label}
    </button>
  );
  return (
    <div className="mt-6 overflow-hidden rounded-xl border border-dls-border bg-dls-surface">
      <PublicPart path="library.mcp.advanced" value={{ label: t("mcp.advanced_settings"), Icon: Settings2, expanded: props.open }}>
        {({ label, Icon }) => (
          <button type="button" aria-expanded={props.open} className="flex w-full items-center justify-between px-5 py-4 transition-colors hover:bg-dls-hover" onClick={props.onToggle}>
            <div className="flex items-center gap-3">
              <Icon size={16} className="text-dls-secondary" />
              <div className="text-left">
                <div className="text-sm font-medium text-dls-text">{label}</div>
                <div className="text-xs text-dls-secondary">{t("mcp.advanced_settings_hint")}</div>
              </div>
            </div>
            <div className={`transition-transform ${props.open ? "rotate-180" : ""}`}>
              <ChevronDown size={16} className="text-dls-secondary" />
            </div>
          </button>
        )}
      </PublicPart>
      {props.open ? (
        <div className="animate-in fade-in slide-in-from-top-1 space-y-4 border-t border-dls-border px-5 py-4 duration-200">
          <div className="flex flex-col gap-2">
            <PublicPart path="library.mcp.advanced.guidance" value={{ label: t("mcp.custom_app_cta_hint") }}>
              {({ label }) => <div className="text-xs text-dls-secondary">{label}</div>}
            </PublicPart>
            <div className="flex flex-wrap items-center gap-2">
              {props.onAddMcp ? (
                <PublicPart path="library.mcp.advanced.add" value={{ label: t("extensions.add_workspace_mcp"), Icon: Plus }}>
                  {({ label, Icon }) => (
                    <Button variant="outline" onClick={props.onAddMcp}>
                      <Icon size={14} />
                      {label}
                    </Button>
                  )}
                </PublicPart>
              ) : null}
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <PublicPart path="library.mcp.advanced.scope.project" value={{ selected: props.configScope === "project", label: t("mcp.scope_project") }}>
              {({ label }) => scopeButton("project", label)}
            </PublicPart>
            <PublicPart path="library.mcp.advanced.scope.global" value={{ selected: props.configScope === "global", label: t("mcp.scope_global") }}>
              {({ label }) => scopeButton("global", label)}
            </PublicPart>
          </div>
          <PublicPart path="library.mcp.advanced.file" value={{ scope: props.configScope, label: t("mcp.config_file"), state: !props.activeConfig ? "unknown" : props.activeConfig.exists ? "available" : "missing" }}>
            {({ label }) => (
              <div className="flex flex-col gap-1 text-xs">
                <div className="text-dls-secondary">{label}</div>
                <div className="truncate font-mono text-[11px] text-dls-secondary/80">
                  {props.activeConfig?.path ?? t("mcp.config_not_loaded")}
                </div>
              </div>
            )}
          </PublicPart>
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <PublicPart path="library.mcp.advanced.reveal" value={{ scope: props.configScope, busy: props.revealBusy, disabled: !props.canRevealConfig }}>
                <Button variant="outline" onClick={() => void props.onReveal()} disabled={!props.canRevealConfig}>
                  {props.revealBusy ? (
                    <>
                      <Loader2 size={14} className="animate-spin" />
                      {t("mcp.opening_label")}
                    </>
                  ) : (
                    <>
                      <FolderOpen size={14} />
                      {props.revealLabel}
                    </>
                  )}
                </Button>
              </PublicPart>
              <PublicPart path="library.mcp.advanced.docs" value={{ label: t("mcp.docs_link"), Icon: ExternalLink }}>
                {({ label, Icon }) => (
                  <a href="https://opencode.ai/docs/mcp-servers/" target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs text-dls-secondary transition-colors hover:text-dls-text">
                    {label}
                    <Icon size={11} />
                  </a>
                )}
              </PublicPart>
            </div>
            {props.activeConfig && props.activeConfig.exists === false ? <div className="text-[11px] text-dls-secondary">{t("mcp.file_not_found")}</div> : null}
          </div>
          {props.configError ? (
            <PublicPart path="library.mcp.advanced.error" value={{ scope: props.configScope }}>
              <div className="text-xs text-red-11">{props.configError}</div>
            </PublicPart>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export { AccountScopedMcpView as McpView };
export default AccountScopedMcpView;
