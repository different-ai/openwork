import {
  AGENT_MCP_SKILLS_CAPABILITY_HEADER,
  AGENT_PRIVATE_VALUES_CAPABILITY_HEADER,
  AGENT_SANDBOX_MODES_CAPABILITY_HEADER,
  AGENT_SANDBOX_ONLY_CAPABILITY_HEADER,
} from "@openwork/types/den/agent-permissions";
import { PRIVATE_VALUE_LAYERS_CAPABILITY_HEADER } from "@openwork/types/den/private-value-layers";
import {
  boundRemoteSessionsResponseSchema,
  cloudChatBindingSchema,
  cloudChatSharedFileSchema,
  chatWorkspaceFileResponseSchema,
  type ChatWorkspaceFileRequest,
  cloudChatComposerSchema,
  cloudChatComputersSchema,
  cloudChatListSchema,
  cloudChatLiveCursorSchema,
  cloudChatLiveReplySchema,
  cloudChatRunsSchema,
  cloudChatSchema,
  cloudChatSessionIdSchema,
  slackReviewResponseSchema,
  type SlackReviewRequest,
  type CreateCloudChat,
  type CloudChatLiveReply,
  type CloudChatRuns,
  memberSessionListResponseSchema,
  remoteSessionStreamSnapshotEventSchema,
  remoteSessionStreamUpdateEventSchema,
  remoteSessionTailResponseSchema,
  type BoundRemoteSession,
  type MemberSessionListResponse,
  type RemoteSessionStreamSnapshotEvent,
  type RemoteSessionStreamUpdateEvent,
  type RemoteSessionTailResponse,
} from "@openwork/types/den/remote-sessions";
import { memberSandboxStatusSchema } from "@openwork/types/den/sandbox-organizations";
import { mcpRegistrationStatusSchema, type McpRegistrationStatus } from "@openwork/types/den/mcp-registration";
import { DenActivationError } from "./enterprise-activation";
import { builtMcpAppCatalogSchema, type BuiltMcpAppCatalogEntry } from "./built-mcp-app-catalog";
import { mcpAppCspSchema } from "@openwork/types/mcp-app";
import { z } from "zod";
import type { OpenworkMcpAppToolResult } from "./openwork-server";
import {
  normalizeDesktopConfig,
  type DesktopConfig as SharedDesktopConfig,
} from "@openwork/types/den/desktop-policies";
import {
  AUTOMATION_MODEL_ATTENTION_CAPABILITY,
  AUTOMATION_MODEL_ATTENTION_CAPABILITY_HEADER,
  AUTOMATION_SCHEDULE_KINDS,
  AUTOMATION_SCHEDULE_KINDS_HEADER,
} from "@openwork/types/automations";
import {
  personalAgentCallAppResponseSchema,
  personalAgentChatTurnResponseSchema,
  personalAgentDesktopViewerResponseSchema,
  personalAgentFilePreviewManifestSchema,
  personalAgentOpenAppResponseSchema,
  personalAgentStandingChatSchema,
} from "@openwork/types/den/personal-agents";
import type {
  CreatePersonalAgent,
  CreatePersonalAgentChangeRequest,
  CreatePersonalAgentRoutine,
  PersonalAgentCallApp,
  PersonalAgentCallAppResponse,
  PersonalAgentChatResponse,
  PersonalAgentDesktopActionRequest,
  PersonalAgentDesktopViewerRequest,
  PersonalAgentDesktopViewerResponse,
  PersonalAgentDetail,
  PersonalAgentFilePreviewManifest,
  PersonalAgentList,
  PersonalAgentMemory,
  PersonalAgentOpenAppResponse,
  PersonalAgentPendingChange,
  RememberForPersonalAgent,
  SetPersonalAgentMemory,
  PersonalAgentRequest,
  PersonalAgentRequestDecision,
  PersonalAgentRequestList,
  PersonalAgentRoutineList,
  PersonalAgentRunList,
  PersonalAgentRunResponse,
  PersonalAgentShareList,
  PersonalAgentShareRole,
  PersonalAgentToolCatalog,
  RunPersonalAgentNow,
  SendPersonalAgentChatMessage,
  SetPersonalAgentChat,
  UpdatePersonalAgent,
  UpdatePersonalAgentRoutine,
} from "@openwork/types/den/personal-agents";
import type { DecideToolApproval, ToolApproval, ToolApprovalList } from "@openwork/types/den/tool-permissions";
import {
  cloudCodingOverviewSchema, cloudCodingPushApprovalListSchema, cloudCodingPushApprovalSchema,
  cloudCodingPushDecisionInputSchema, cloudCodingRedirectSchema, type CloudCodingPushDecisionInput,
} from "@openwork/types/den/cloud-coding";
import type { GatewayAuthorizationRequest, GatewayProviderSummary } from "@openwork/types/den/gateway";
import { chatReceiptSchema, chatSetupSchema, checkoutStartResponseSchema, type ChatCheckout } from "@openwork/types/den/billing-plans";
import { canAnswerTestPrompt, gatewayModelConfigurationError, sortModelsNewestFirst } from "@openwork/types/den/inference";
import { claimNotificationResponseSchema, notificationListSchema, type Notification } from "@openwork/types/den/notifications";
import { parseGatewayUsableModel } from "./gateway-usable-model";
import { personalChatModelSchema, type DefaultModelChoice } from "@openwork/types/den/default-model";
import type { DesktopStartupReport } from "@openwork/types/den/diagnostics";
import {
  parseModelRemovalInventory,
  type ModelRemovalInventory,
} from "../../react-app/domains/session/surface/model-removal-inventory";
export type { ModelRemovalInventory } from "../../react-app/domains/session/surface/model-removal-inventory";
import { activationStateSchema, type ActivationEventRequest, type ActivationState } from "@openwork/types/den/activation";
import { listAllConnectorRequests, connectorAccessRequestResponseSchema } from "@openwork/types/den/connector-access-requests";
import { deviceShareOptionsSchema, type DeviceShareOptions } from "@openwork/types/den/device-provider-share";
import {
  remoteSessionStatusResultSchema,
  type RemoteSessionStatusRequest,
  type RemoteSessionStatusResult,
} from "@openwork/types/automations";
import { parseDenMcpDiscovery, type DenMcpDiscovery } from "./den-mcp-discovery";
import type {
  AutomationDetail,
  AutomationDesktopRunnerPresence,
  AutomationDesktopRunnerRegistration,
  AutomationExecutionTargetList,
  AutomationList,
  AutomationRun,
  AutomationRunReceipt,
  AutomationRunnerTokenResponse,
  AutomationSharing,
  UpdateAutomationSharing,
  SharedAutomationList,
  CopySharedAutomation,
  CreateAutomation,
  CreateCloudAutomation,
  RunAutomationNow,
  UpdateAutomation,
} from "@openwork/types/automations";
import { generatedArtifactViewSchema, savedAppDetailSchema, savedAppSummarySchema, type SaveApp, type WorkflowDetail } from "@openwork/types/workflows";
import { canScheduleWorkflow, type WorkflowAccessRole } from "./workflow-run-access";
import { gatewayUsageStatusSchema, gatewayUsageResetRequestSchema } from "@openwork/types/den/gateway-usage-limits";
import { GATEWAY_MEMBER_USAGE_DAYS, gatewayMemberUsageResponseSchema } from "@openwork/types/den/gateway-member-usage";
import {
  remoteDeviceDesktopReportResponseSchema,
  remoteDeviceDetailResponseSchema,
  remoteDeviceDisconnectResponseSchema,
  remoteDeviceListResponseSchema,
  remoteDeviceResponseSchema,
  type RemoteDevice,
  type RemoteDeviceDesktopReport,
  type RemoteDeviceDesktopReportResponse,
  type RemoteDeviceDetailResponse,
  type RemoteDeviceDisconnectResponse,
  type RemoteDeviceRegisterRequest,
} from "@openwork/types/den/remote-devices";
import { computerListResponseSchema, listedComputerSchema, type ComputerAccessSetting, type ListedComputer } from "@openwork/types/den/computers";

export type { SharedDesktopConfig };
export { normalizeDesktopConfig };

import { isDesktopDeployment, isWebDeployment } from "./openwork-deployment";
import {
  dispatchDenSessionUpdated,
  dispatchDenSettingsChanged,
} from "./den-session-events";
import {
  desktopFetch,
  desktopFetchViaMain,
  desktopStreamFetch,
  hasDesktopStreamFetch,
  getDesktopBootstrapConfig as getDesktopBootstrapConfigFromShell,
  readDesktopDistributionInfo,
  readInitialDesktopBootstrapConfig,
  resolveEnterpriseActivationTarget,
  setDesktopBootstrapConfig as setDesktopBootstrapConfigInShell,
  type DesktopBootstrapConfig as ShellDesktopBootstrapConfig,
} from "./desktop";
import { enterpriseActivationRequired } from "./enterprise-activation";
import { observeDenRequest } from "./den-request-diagnostics";
import { clearWebHandoffs, getOpenworkGatewayOrigin, isHostedPhone, isOpenworkGatewayRuntime, readOpenworkGatewayDenBaseUrl, webReadSignal } from "./gateway-runtime";
import { clearDesktopSignInIntent, clearOrgSelectionPending, readOrgSelectionPending } from "./den-sign-in-intent";
import { rememberDenOrganization } from "./den-org-memory";
import { clearDashboardTileCacheStorage } from "./dashboard-cache-storage";
import { isDesktopRuntime } from "./runtime-env";
import type { ReloadReason } from "../types";
import type {
  OpenWorkExtensionContribution,
  OpenWorkExtensionContributionType,
  OpenWorkExtensionLifecycle,
  OpenWorkExtensionManifest,
  OpenWorkExtensionResource,
  OpenWorkExtensionResourceType,
  OpenWorkExtensionSetup,
  OpenWorkExtensionSource,
  OpenWorkExtensionSourceFormat,
} from "../extensions";

declare global {
  interface Window {
    __openworkOrgDropWarnings?: string[];
  }
}

export const STORAGE_BASE_URL = "openwork.den.baseUrl";
const LEGACY_STORAGE_API_BASE_URL = "openwork.den.apiBaseUrl";
const STORAGE_AUTH_TOKEN = "openwork.den.authToken";
export const STORAGE_SESSION_ORIGIN = "openwork.den.sessionOrigin";
const STORAGE_ACTIVE_ORG_ID = "openwork.den.activeOrgId";
const STORAGE_ACTIVE_ORG_SLUG = "openwork.den.activeOrgSlug";
const STORAGE_ACTIVE_ORG_NAME = "openwork.den.activeOrgName";
const DESKTOP_CONFIG_CACHE_PREFIX = "openwork.den.desktopConfig:";
export const CLOUD_MCP_SYNC_MARKER_STORAGE_KEY = "openwork.den.mcp.sync";
const ORG_PROXY_HEADER = "x-openwork-legacy-org-id";
const ORG_SCOPE_HEADER = "x-openwork-org-id";
const DEFAULT_DEN_TIMEOUT_MS = 12_000;
const CLOUD_CHAT_LIVE_HOLD_MS = 5_000;
const CLOUD_CHAT_FILE_TRANSFER_TIMEOUT_MS = 120_000;

const BUILD_DEN_BASE_URL =
  readOpenworkGatewayDenBaseUrl() ||
  (typeof import.meta !== "undefined" && typeof import.meta.env?.VITE_DEN_BASE_URL === "string"
    ? import.meta.env.VITE_DEN_BASE_URL
    : "").trim() || "https://app.openworklabs.com";
const BUILD_DEN_REQUIRE_SIGNIN =
  (typeof import.meta !== "undefined" && typeof import.meta.env?.VITE_DEN_REQUIRE_SIGNIN === "string"
    ? /^(1|true|yes|on)$/i.test(import.meta.env.VITE_DEN_REQUIRE_SIGNIN.trim())
    : false);

function readBuildDenApiBaseUrl(): string {
  const apiBaseUrl = (typeof import.meta !== "undefined" && typeof import.meta.env?.VITE_DEN_API_BASE_URL === "string"
    ? import.meta.env.VITE_DEN_API_BASE_URL
    : "").trim();
  return apiBaseUrl === "/api/den" && typeof window !== "undefined"
    ? new URL(apiBaseUrl, window.location.origin).href
    : apiBaseUrl;
}

function readForceEnvDenSettings(): boolean {
  return (typeof import.meta !== "undefined" && typeof import.meta.env?.VITE_OPENWORK_FORCE_ENV_SETTINGS === "string"
    ? /^(1|true|yes|on)$/i.test(import.meta.env.VITE_OPENWORK_FORCE_ENV_SETTINGS.trim())
    : false);
}

export const HOSTED_DEFAULT_DEN_BASE_URL = "https://app.openworklabs.com";
export const DEFAULT_DEN_BASE_URL = BUILD_DEN_BASE_URL;
export const DEN_INFERENCE_PATH = "/dashboard/inference";

export type * from "./den-types";
import type {
  DenAssignedMarketplaceCapability,
  DenMeLibraryPlugin,
  DenOrgExtensionProjection,
  DenOrgMarketplace,
  DenOrgPlugin,
  DenOrgPluginResolved,
  DenPluginCloudReadiness,
  DenPluginCloudReadinessConnection,
  DenPluginCloudReadinessState,
  DenPluginConfigObject,
  DenPluginConfigObjectType,
  DenPluginConfigObjectVersion,
  DenPluginMembership,
  DenResourceSnapshot,
  DenResourceSnapshotConfigItem,
  DenResourceSnapshotMarketplace,
  DenResourceSnapshotPlugin,
  DenSettings,
  DenUser,
} from "./den-types";
import {
  parseDenLibraryAccessGrant,
  parseDenLibraryAccessGrants,
  parseDenLibraryConfigObjectVersion,
  parseDenLibraryItems,
  parseDenLibraryOrgDirectory,
  parseDenLibraryPluginFiles,
  parseDenPluginListAccess,
  type DenLibraryAccessGrant,
  type DenLibraryConfigObjectVersion,
  type DenLibraryItem,
  type DenLibraryOrgDirectory,
  type DenLibraryPluginFile,
} from "./den-library";

type DenBaseUrls = {
  baseUrl: string;
  apiBaseUrl: string;
};

export type DenBootstrapSource = "file" | "default";

export type DenBootstrapOrgSkill = {
  orgId: string;
  orgName: string;
  orgSlug: string;
  skillId: string;
  skillTitle: string;
};

export type DenBootstrapHandoff = DenBootstrapOrgSkill & {
  grant: string;
  denBaseUrl: string;
  createdAt: string;
};

export type DenBootstrapPrepared = DenBootstrapOrgSkill & {
  skillsDir: string;
  skillPath: string;
  preparedAt: string;
};

export type DenEnterpriseActivation = {
  activatedAt: string;
  denBaseUrl: string;
  denApiBaseUrl?: string | null;
};

export type DenBootstrapConfig = DenBaseUrls & {
  source: DenBootstrapSource;
  requireSignin: boolean;
  requireActivation?: boolean;
  brandAppName?: string | null;
  brandLogoUrl?: string | null;
  brandIconUrl?: string | null;
  claimLinks?: Array<{
    id: string;
    role: string;
    token?: string;
    url: string;
    expiresAt: string;
  }> | null;
  handoff?: DenBootstrapHandoff | null;
  prepared?: DenBootstrapPrepared | null;
  enterpriseActivation?: DenEnterpriseActivation | null;
};

export type DenDesktopConfig = SharedDesktopConfig;

export type DenCanonicalOrgRole = "owner" | "admin" | "member";
export type DenOrgRole = string;

export type DenOrgSummary = {
  id: string;
  name: string;
  slug: string;
  role: DenOrgRole;
};

function normalizeDenCanonicalOrgRole(role: string): DenCanonicalOrgRole | null {
  const normalized = role.trim().toLowerCase().replace(/[\s_]+/g, "-");
  if (normalized === "owner") return "owner";
  if (normalized === "admin" || normalized === "super-admin") return "admin";
  if (normalized === "member") return "member";
  return null;
}

function denCanonicalOrgRoles(roleValue: string) {
  const roles = new Set<DenCanonicalOrgRole>();
  for (const role of roleValue.split(",")) {
    const canonicalRole = normalizeDenCanonicalOrgRole(role);
    if (canonicalRole) roles.add(canonicalRole);
  }
  return roles;
}

export function getDenCanonicalOrgRole(roleValue: string): DenCanonicalOrgRole {
  const roles = denCanonicalOrgRoles(roleValue);
  if (roles.has("owner")) return "owner";
  if (roles.has("admin")) return "admin";
  return "member";
}

export function isDenOrgAdminRole(roleValue: string | null | undefined) {
  if (!roleValue) return false;
  return getDenCanonicalOrgRole(roleValue) !== "member";
}

export function formatDenOrgRoleLabel(roleValue: string) {
  const labels = roleValue
    .split(",")
    .map((role) => role.trim())
    .filter(Boolean)
    .map((role) => {
      if (role.toLowerCase().replace(/[\s_]+/g, "-") === "super-admin") return "Super admin";
      const canonicalRole = normalizeDenCanonicalOrgRole(role);
      if (canonicalRole === "owner") return "Owner";
      if (canonicalRole === "admin") return "Admin";
      if (canonicalRole === "member") return "Member";
      return role
        .split(/[-_\s]+/)
        .filter(Boolean)
        .map((part) => `${part.slice(0, 1).toUpperCase()}${part.slice(1)}`)
        .join(" ");
    });
  return [...new Set(labels)].join(", ");
}

export type DenCloudInstance = {
  status: "provisioning" | "waking" | "ready" | "failed";
  url: string | null;
  imageVersion: string | null;
  instanceName?: string | null;
  latestVersion: string | null;
  failure?: DenCloudStartupFailure;
};

export type DenCloudStartupFailure = {
  code: string;
  stage: "provisioning" | "recovery" | "runtime";
  reference: string;
  occurredAt: string;
};

export type DenCloudInstanceUpdateDeferral = "busy" | "activity_unknown";

export type DenCloudInstanceUpdateResult =
  | { ok: true; status: "update_requested" }
  | { ok: false; error: "already_current" | "flush_failed" | DenCloudInstanceUpdateDeferral };

export type DenMcpToken = {
  token: string;
  appHostToken?: string;
  expiresAt: string;
  appHostExpiresAt?: string;
  organizationId: string;
  scopes: string[];
  resource: string;
};

export type DenOrgGatewayProvider = Pick<GatewayProviderSummary, "id" | "providerId" | "name" | "source">;

export type DenOrgUsableGatewayProvider = Pick<
  GatewayProviderSummary,
  "id" | "providerId" | "name" | "source" | "credentialStatus" | "updatedAt" | "models" | "authorizationRequests"
> & { gatewayBaseUrl?: string; providerNpm?: string };

export type DenOrgLlmProviderModel = {
  id: string;
  name: string;
  config: Record<string, unknown>;
  createdAt: string | null;
};

export type DenOrgLlmProviderAccess = {
  allMembers: boolean;
  teamNames: string[];
  memberCount: number;
};

export type DenOrgLlmProvider = {
  id: string;
  source: "models_dev" | "custom" | "openwork";
  providerId: string;
  name: string;
  providerConfig: Record<string, unknown>;
  hasApiKey: boolean;
  runtimeEnvKeys?: string[];
  hasMyCredential?: boolean;
  credentialMode?: "shared" | "per_member";
  access?: DenOrgLlmProviderAccess;
  models: DenOrgLlmProviderModel[];
  pinnedModelIds?: string[];
  createdAt: string | null;
  updatedAt: string | null;
};

export type DenExternalMcpConnection = {
  readiness?: {
    status: "ready" | "could_not_verify";
    checkedAt: string;
    lastSuccessfulAt: string | null;
    reason: string | null;
    failure?: DenConnectionReadinessFailure | null;
    referenceId?: string;
    providerSettingsUrl?: string;
  } | null;
  setupRequired?: boolean;
  credentialHealth?: "unknown" | "ready" | "reconnect_required";
  id: string;
  name: string;
  url: string;
  authType: "oauth" | "apikey" | "none";
  credentialMode: "shared" | "per_member";
  exposeDirectly: boolean;
  connected: boolean;
  connectedAt: string | null;
  connectedForMe: boolean;
  reauthorizeSupported?: boolean;
  needsReconnect?: boolean;
  issuerReviewRequired?: boolean;
  reconnectActionOwner?: "member" | "organization_admin" | null;
  missingFeatures?: string[];
  externalAccountId?: string | null;
  grantedScopes?: string[];
  tenantId?: string | null;
  nativeProviderKey?: string | null;
  createdByName?: string;
  createdByYou?: boolean;
  access?: DenConnectionAccess;
  requiredByCount?: number;
};

export type DenConnectionAccess = { orgWide: boolean; memberIds: string[]; teamIds: string[] };

export type DenExternalMcpPreset = {
  registrationStatus?: McpRegistrationStatus;
  presetId: string;
  displayName: string;
  description: string;
  url: string;
  authType: "oauth" | "apikey" | "none";
  requiresOAuthClient?: boolean;
  defaultOAuthClientId?: string;
};

export type DenMcpConnectionConnectStart = {
  status: "connected" | "needs_auth";
  authorizeUrl: string | null;
};

export type DenOrgLlmProviderConnection = DenOrgLlmProvider & {
  apiKey: string | null;
  apiKeys: Record<string, string> | null;
};

export type DenOrgMarketplaceResolved = {
  marketplace: DenOrgMarketplace;
  plugins: DenOrgPlugin[];
};

export type DenOpenWorkWebAccessSource = "subscription" | "complimentary" | null;

export type DenOpenWorkWebAccess = {
  hasAccess: boolean;
  accessSource: DenOpenWorkWebAccessSource;
  memberHasAccess: boolean;
  memberCanChat?: boolean;
  chatReady?: boolean;
};

type DenAuthResult = {
  user: DenUser | null;
  token: string | null;
};

export type DenDesktopHandoffExchangeOrganization = {
  id: string;
  slug: string | null;
  name: string | null;
};

export type DenDesktopHandoffExchange = {
  user: DenUser | null;
  token: string | null;
  organization: DenDesktopHandoffExchangeOrganization | null;
  connectEnabled: boolean | null;
};

const defaultBootstrapBaseUrls = resolveDenBaseUrls({
  baseUrl: BUILD_DEN_BASE_URL,
});
export const DEFAULT_DEN_API_BASE_URL = defaultBootstrapBaseUrls.apiBaseUrl;

let desktopBootstrapConfig: DenBootstrapConfig = {
  ...defaultBootstrapBaseUrls,
  source: "default",
  requireSignin: BUILD_DEN_REQUIRE_SIGNIN,
};
let gatewayBootstrapConfig: DenBootstrapConfig | null = null;
let gatewayBootstrapConfigOrigin: string | null = null;
let gatewayBootstrapConfigSource: DenBootstrapConfig | null = null;

export type DenBootstrapResolution = "unresolved" | "resolved";
let desktopBootstrapResolution: DenBootstrapResolution = "unresolved";
let desktopBootstrapGeneration = 0;
let lastCredentialGateLog: string | null = null;

export function getDenBootstrapResolution(): DenBootstrapResolution {
  return desktopBootstrapResolution;
}

export type DenAppVersionMetadata = {
  minAppVersion: string;
  latestAppVersion: string;
  publishedDesktopVersions: string[];
  webUrl: string | null;
};

type RawJsonResponse<T> = {
  ok: boolean;
  status: number;
  json: T | null;
  retryAfterSeconds?: number;
};

const RESOLVED_PLUGINS_BATCH_SIZE = 100;

export class DenApiError extends Error {
  status: number;
  code: string;
  details?: unknown;
  retryAfterSeconds?: number;
  declare retryable?: boolean;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = "DenApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const DEN_SESSION_TERMINATION_CODES = new Set([
  "unauthorized",
  "invalid_session",
  "session_expired",
  "session_revoked",
  "session_not_found",
  "invalid_token",
  "token_expired",
  "token_revoked",
]);

export function isDenSessionRevokedError(error: unknown): boolean {
  return (
    error instanceof DenApiError &&
    error.status === 401 &&
    DEN_SESSION_TERMINATION_CODES.has(error.code)
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export type DenBuiltMcpAppPublicSharing = {
  revisionId: string;
  publicUrl: string | null;
  canPublish: boolean;
  blockedBy: "tools" | "storage" | null;
};

function parseBuiltMcpAppPublicSharing(payload: unknown): DenBuiltMcpAppPublicSharing {
  if (
    !isRecord(payload) ||
    typeof payload.revisionId !== "string" || !payload.revisionId ||
    (payload.publicUrl !== null && (typeof payload.publicUrl !== "string" || !payload.publicUrl)) ||
    typeof payload.canPublish !== "boolean"
  ) throw new Error("Invalid public sharing response.");
  const blockedBy = payload.blockedBy === "tools" || payload.blockedBy === "storage" ? payload.blockedBy : null;
  return { revisionId: payload.revisionId, publicUrl: payload.publicUrl, canPublish: payload.canPublish, blockedBy };
}

function readStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
    : [];
}

function getDenAppVersionMetadata(payload: unknown): DenAppVersionMetadata | null {
  if (!isRecord(payload)) return null;

  const latestAppVersion =
    typeof payload.latestAppVersion === "string" ? payload.latestAppVersion.trim() : "";
  if (!latestAppVersion) return null;
  const publishedDesktopVersions = readStringArray(payload.publishedDesktopVersions);

  return {
    minAppVersion:
      typeof payload.minAppVersion === "string" ? payload.minAppVersion.trim() : "",
    latestAppVersion,
    publishedDesktopVersions:
      publishedDesktopVersions.length > 0 ? publishedDesktopVersions : [latestAppVersion],
    webUrl: normalizeDenBaseUrl(typeof payload.webUrl === "string" ? payload.webUrl : ""),
  };
}

export function normalizeDenDesktopConfig(payload: unknown): DenDesktopConfig {
  return normalizeDesktopConfig(payload);
}

function readTimestampRecord(value: unknown): Record<string, string> {
  if (!isRecord(value) || Array.isArray(value)) return {};

  const record: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    const id = key.trim();
    const timestampValue = typeof entry === "string" ? entry.trim() : "";
    if (id && timestampValue) {
      record[id] = timestampValue;
    }
  }
  return record;
}

function readDenResourceSnapshotConfigItems(value: unknown): DenResourceSnapshotConfigItem[] {
  if (!Array.isArray(value)) return [];

  return value.flatMap((entry) => {
    if (!isRecord(entry)) return [];
    const configItemId = typeof entry.configItemId === "string" ? entry.configItemId.trim() : "";
    const lastUpdatedAt = typeof entry.lastUpdatedAt === "string" ? entry.lastUpdatedAt.trim() : "";
    return configItemId && lastUpdatedAt ? [{ configItemId, lastUpdatedAt }] : [];
  });
}

function readDenResourceSnapshotPlugins(value: unknown): DenResourceSnapshotPlugin[] {
  if (!Array.isArray(value)) return [];

  return value.flatMap((entry) => {
    if (!isRecord(entry)) return [];
    const pluginId = typeof entry.pluginId === "string" ? entry.pluginId.trim() : "";
    const lastUpdatedAt = typeof entry.lastUpdatedAt === "string" ? entry.lastUpdatedAt.trim() : "";
    if (!pluginId || !lastUpdatedAt) return [];

    return [{
      pluginId,
      lastUpdatedAt,
      configItems: readDenResourceSnapshotConfigItems(entry.configItems),
    }];
  });
}

function readDenResourceSnapshotMarketplaces(value: unknown): Record<string, DenResourceSnapshotMarketplace> {
  if (!isRecord(value) || Array.isArray(value)) return {};

  const marketplaces: Record<string, DenResourceSnapshotMarketplace> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (!isRecord(entry)) continue;
    const marketplaceId = key.trim();
    const lastUpdatedAt = typeof entry.lastUpdatedAt === "string" ? entry.lastUpdatedAt.trim() : "";
    if (!marketplaceId || !lastUpdatedAt) continue;
    marketplaces[marketplaceId] = {
      lastUpdatedAt,
      plugins: readDenResourceSnapshotPlugins(entry.plugins),
    };
  }
  return marketplaces;
}

export function normalizeDenResourceSnapshot(payload: unknown): DenResourceSnapshot | null {
  if (!isRecord(payload)) return null;

  const organizationId = typeof payload.organizationId === "string" ? payload.organizationId.trim() : "";
  const orgMemberId = typeof payload.orgMemberId === "string" ? payload.orgMemberId.trim() : "";
  const resources = isRecord(payload.resources) ? payload.resources : null;
  if (!organizationId || !orgMemberId || !resources) return null;

  return {
    organizationId,
    orgMemberId,
    teamIds: readStringArray(payload.teamIds),
    resources: {
      llmProviders: readTimestampRecord(resources.llmProviders),
      marketplaces: readDenResourceSnapshotMarketplaces(resources.marketplaces),
    },
  };
}

export function normalizeDenBaseUrl(input: string | null | undefined): string | null {
  const value = (input ?? "").trim();
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return null;
    }
    return url.toString().replace(/\/+$/, "");
  } catch {
    return null;
  }
}

export function denOriginComparisonKey(input: string | null | undefined): string | null {
  const normalized = normalizeDenBaseUrl(input);
  if (!normalized) return null;
  try {
    const url = new URL(normalized);
    const host = url.hostname.toLowerCase();
    if (host === "127.0.0.1" || host === "::1" || host === "[::1]" || host === "0.0.0.0") {
      url.hostname = "localhost";
    }
    return url.origin;
  } catch {
    return normalized;
  }
}

export function isSelfHostedControlPlane(): boolean {
  return (
    denOriginComparisonKey(readDenSettings().baseUrl) !==
    denOriginComparisonKey(HOSTED_DEFAULT_DEN_BASE_URL)
  );
}

export function getDenInferenceUrl(baseUrl?: string | null): string {
  const normalized = normalizeDenBaseUrl(baseUrl ?? readDenSettings().baseUrl) ?? DEFAULT_DEN_BASE_URL;
  return `${normalized}${DEN_INFERENCE_PATH}`;
}

function isHostedWebAppHost(hostname: string): boolean {
  return hostname.trim().toLowerCase().startsWith("app.");
}

function directHostedApiMcpResourceUrl(input: URL): string | null {
  if (input.protocol !== "https:" || input.hostname.toLowerCase() !== "app.openworklabs.com") {
    return null;
  }
  const pathname = input.pathname.replace(/\/+$/, "");
  if (pathname !== "/mcp" && pathname !== "/api/den/mcp") {
    return null;
  }
  const output = new URL(input.toString());
  output.hostname = "api.app.openworklabs.com";
  output.pathname = "/mcp";
  output.search = "";
  output.hash = "";
  return output.toString().replace(/\/+$/, "");
}

function stripDenApiBasePath(input: string | null | undefined): string | null {
  const normalized = normalizeDenBaseUrl(input);
  if (!normalized) return null;

  try {
    const url = new URL(normalized);
    const pathname = url.pathname.replace(/\/+$/, "");
    const suffix = "/api/den";
    if (!pathname.toLowerCase().endsWith(suffix)) {
      return normalized;
    }

    const nextPathname = pathname.slice(0, -suffix.length) || "/";
    url.pathname = nextPathname;
    return url.toString().replace(/\/+$/, "");
  } catch {
    return normalized;
  }
}

function ensureDenApiBasePath(input: string | null | undefined): string | null {
  const normalized = normalizeDenBaseUrl(input);
  if (!normalized) return null;

  try {
    const url = new URL(normalized);
    const pathname = url.pathname.replace(/\/+$/, "");
    if (pathname.toLowerCase().endsWith("/api/den")) {
      return normalized;
    }
    url.pathname = `${pathname}/api/den`.replace(/\/+/g, "/");
    return url.toString().replace(/\/+$/, "");
  } catch {
    return normalized;
  }
}

const HOSTED_DEN_APEX_HOST = "openworklabs.com";

export function isHostedDenHost(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase();
  return normalized === HOSTED_DEN_APEX_HOST || normalized.endsWith(`.${HOSTED_DEN_APEX_HOST}`);
}

function denApiOriginForDenBaseUrl(input: string | null | undefined): string | null {
  const normalized = normalizeDenBaseUrl(input);
  if (!normalized) return null;

  try {
    const url = new URL(normalized);
    const hostname = url.hostname.toLowerCase();
    const isExplicitApiHost = hostname === "api" || hostname.startsWith("api.");
    if (!isExplicitApiHost && !isHostedDenHost(hostname)) {
      return null;
    }
    if (!isExplicitApiHost) {
      url.hostname = `api.${hostname}`;
    }
    url.pathname = "";
    url.search = "";
    url.hash = "";
    return url.toString().replace(/\/+$/, "");
  } catch {
    return null;
  }
}

export function resolveDenBaseUrls(input: { baseUrl?: string | null; apiBaseUrl?: string | null } | string | null | undefined): DenBaseUrls {
  const rawBaseUrl = typeof input === "string" ? input : input?.baseUrl;
  const normalizedBaseUrl = normalizeDenBaseUrl(rawBaseUrl);
  const normalizedApiBaseUrl = typeof input === "string" ? null : normalizeDenBaseUrl(input?.apiBaseUrl);
  const gatewayOrigin = getOpenworkGatewayOrigin();

  if (gatewayOrigin) {
    const normalizedGatewayOrigin = normalizeDenBaseUrl(gatewayOrigin) ?? gatewayOrigin;
    const gatewayBaseUrl =
      normalizedBaseUrl && denOriginComparisonKey(normalizedBaseUrl) !== denOriginComparisonKey(normalizedGatewayOrigin)
        ? normalizedBaseUrl
        : DEFAULT_DEN_BASE_URL;
    const baseUrl = stripDenApiBasePath(gatewayBaseUrl) ?? DEFAULT_DEN_BASE_URL;

    return {
      baseUrl,
      apiBaseUrl: ensureDenApiBasePath(normalizedGatewayOrigin) ?? normalizedGatewayOrigin,
    };
  }

  const seedUrl = stripDenApiBasePath(normalizedBaseUrl ?? normalizedApiBaseUrl) ?? DEFAULT_DEN_BASE_URL;
  const baseUrl = stripDenApiBasePath(seedUrl) ?? DEFAULT_DEN_BASE_URL;

  const buildDenApiBaseUrl = normalizedApiBaseUrl ? null : normalizeDenBaseUrl(readBuildDenApiBaseUrl());
  const deterministicApiBaseUrl = denApiOriginForDenBaseUrl(baseUrl);

  return {
    baseUrl,
    apiBaseUrl: normalizedApiBaseUrl
      ? normalizedApiBaseUrl
      : buildDenApiBaseUrl
        ? buildDenApiBaseUrl
        : deterministicApiBaseUrl ?? ensureDenApiBasePath(baseUrl) ?? baseUrl,
  };
}

function resolveDenClientBaseUrls(options: { baseUrl: string; apiBaseUrl?: string | null }): DenBaseUrls {
  if (options.apiBaseUrl !== undefined) {
    return resolveDenBaseUrls(options);
  }

  if (isDesktopRuntime() && typeof window.localStorage !== "undefined") {
    const settings = readDenSettings();
    if (denOriginComparisonKey(settings.baseUrl) === denOriginComparisonKey(options.baseUrl)) {
      return resolveDenBaseUrls({
        baseUrl: options.baseUrl,
        apiBaseUrl: settings.apiBaseUrl,
      });
    }
  }

  return resolveDenBaseUrls(options);
}

export function getDenMcpUrl(): string {
  const { apiBaseUrl } = resolveDenBaseUrls(readDenBootstrapConfig());
  return `${apiBaseUrl.replace(/\/+$/, "")}/mcp`;
}

export function isLegacyWebAppMcpUrl(input: string | null | undefined): boolean {
  if (!input) return false;
  try {
    const url = new URL(input);
    return isHostedWebAppHost(url.hostname) && url.pathname.replace(/\/+$/, "") === "/mcp";
  } catch {
    return false;
  }
}

export function resolveCloudMcpResourceUrl(resource: string | null | undefined): string | null {
  const trimmed = resource?.trim() ?? "";
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    const directHostedApiResource = directHostedApiMcpResourceUrl(url);
    if (directHostedApiResource) return directHostedApiResource;
    if (isLegacyWebAppMcpUrl(trimmed)) {
      url.pathname = "/api/den/mcp";
    }
    return url.toString().replace(/\/+$/, "");
  } catch {
    return null;
  }
}

function isEnterpriseDesktop(): boolean {
  return isDesktopRuntime() && readDesktopDistributionInfo().flavor === "enterprise";
}

function resolveDenBootstrapConfig(
  input: {
    baseUrl: string;
    apiBaseUrl?: string | null;
    requireSignin?: boolean | null;
    requireActivation?: boolean | null;
    brandAppName?: string | null;
    brandLogoUrl?: string | null;
    brandIconUrl?: string | null;
    fromFile?: boolean | null;
    source?: DenBootstrapSource | null;
    claimLinks?: DenBootstrapConfig["claimLinks"];
    handoff?: DenBootstrapHandoff | null;
    prepared?: DenBootstrapPrepared | null;
    enterpriseActivation?: DenEnterpriseActivation | null;
  },
): DenBootstrapConfig {
  const boundApiBaseUrl = isEnterpriseDesktop() ? input.enterpriseActivation?.denApiBaseUrl : null;
  return {
    ...resolveDenBaseUrls(input),
    ...(boundApiBaseUrl ? { apiBaseUrl: normalizeDenBaseUrl(boundApiBaseUrl) ?? boundApiBaseUrl } : {}),
    source: input.source === "file" || input.fromFile === true ? "file" : "default",
    requireSignin: input.requireSignin === true,
    ...(typeof input.requireActivation === "boolean"
      ? { requireActivation: input.requireActivation }
      : {}),
    ...(input.brandAppName?.trim() ? { brandAppName: input.brandAppName.trim().slice(0, 64) } : {}),
    ...(input.brandLogoUrl?.trim() ? { brandLogoUrl: input.brandLogoUrl.trim() } : {}),
    ...(input.brandIconUrl?.trim() ? { brandIconUrl: input.brandIconUrl.trim() } : {}),
    ...(input.claimLinks ? { claimLinks: input.claimLinks } : {}),
    ...(input.handoff ? { handoff: input.handoff } : {}),
    ...(input.prepared ? { prepared: input.prepared } : {}),
    ...(input.enterpriseActivation ? { enterpriseActivation: input.enterpriseActivation } : {}),
  };
}

function denRuntimeConfigUrl(baseUrl: string): string | null {
  const normalized = normalizeDenBaseUrl(baseUrl);
  if (!normalized) return null;

  try {
    const url = new URL(normalized);
    url.pathname = "/api/runtime-config";
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch {
    return null;
  }
}

function readRuntimeConfigDenApiUrl(payload: unknown): string | null {
  if (!isRecord(payload)) return null;
  const denApiUrl = typeof payload.denApiUrl === "string" ? payload.denApiUrl.trim() : "";
  return normalizeDenBaseUrl(denApiUrl);
}

async function fetchDenRuntimeConfig(baseUrl: string): Promise<unknown> {
  const url = denRuntimeConfigUrl(baseUrl);
  if (!url) return null;

  try {
    const response = await fetchWithTimeout(
      resolveFetch(url),
      url,
      {
        method: "GET",
        headers: { Accept: "application/json" },
        credentials: "omit",
        cache: "no-store",
      },
      2_000,
    );
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  }
}

async function fetchRuntimeConfigDenApiUrl(baseUrl: string): Promise<string | null> {
  return readRuntimeConfigDenApiUrl(await fetchDenRuntimeConfig(baseUrl));
}

export async function openworkWebOrigin(): Promise<string> {
  if (!isDesktopRuntime()) return window.location.origin;
  const config = await fetchDenRuntimeConfig(readDenSettings().baseUrl);
  const address = isRecord(config) && typeof config.openworkWebUrl === "string" ? normalizeDenBaseUrl(config.openworkWebUrl) : null;
  if (!address) throw new Error("Open this extension on the web to copy a link.");
  return new URL(address).origin;
}

async function resolveDenBootstrapConfigWithRuntimeApi(
  input: Parameters<typeof resolveDenBootstrapConfig>[0],
): Promise<DenBootstrapConfig> {
  const resolved = resolveDenBootstrapConfig(input);
  if (!isDesktopRuntime() || isEnterpriseDesktop()) {
    return resolved;
  }

  const runtimeApiBaseUrl = await fetchRuntimeConfigDenApiUrl(resolved.baseUrl);
  if (!runtimeApiBaseUrl) {
    return resolved;
  }

  return {
    ...resolved,
    apiBaseUrl: resolveDenBaseUrls({
      baseUrl: resolved.baseUrl,
      apiBaseUrl: runtimeApiBaseUrl,
    }).apiBaseUrl,
  };
}

async function resolveBootBootstrapConfig(
  input: Parameters<typeof resolveDenBootstrapConfig>[0],
): Promise<DenBootstrapConfig> {
  const resolved = resolveDenBootstrapConfig(input);
  if (enterpriseActivationRequired(readDesktopDistributionInfo(), resolved)) {
    return resolved;
  }
  return resolveDenBootstrapConfigWithRuntimeApi(input);
}

export async function resolveDenBaseUrlsForDestination(
  input: { baseUrl: string; apiBaseUrl?: string | null; allowPrompt?: boolean },
): Promise<DenBaseUrls & { approvalToken?: string }> {
  if (isEnterpriseDesktop()) {
    const result = await resolveEnterpriseActivationTarget({
      baseUrl: input.baseUrl,
      ...(input.allowPrompt !== undefined ? { allowPrompt: input.allowPrompt } : {}),
    });
    if (result.status === "confirmation_required") {
      throw new DenActivationError(result.reason, result.message);
    }
    if (result.status === "approved") {
      return { baseUrl: result.webOrigin, apiBaseUrl: result.apiBaseUrl ?? result.apiOrigin, approvalToken: result.approvalToken };
    }
    if (result.status === "declined") {
      throw new DenActivationError("activation_declined", "Linking was cancelled.");
    }
    if (result.status === "invalid") {
      throw new DenActivationError("activation_invalid", result.message ?? "Enter a valid OpenWork server address.");
    }
    throw new DenActivationError("activation_unavailable", result.message ?? "Open OpenWork and try again.");
  }
  const resolved = resolveDenBaseUrls(input);
  if (input.apiBaseUrl || !isDesktopRuntime()) {
    return resolved;
  }

  const runtimeApiBaseUrl = await fetchRuntimeConfigDenApiUrl(resolved.baseUrl);
  if (!runtimeApiBaseUrl || !destinationApiOriginVerified(resolved.baseUrl, runtimeApiBaseUrl)) {
    return resolved;
  }

  return {
    ...resolved,
    apiBaseUrl: resolveDenBaseUrls({
      baseUrl: resolved.baseUrl,
      apiBaseUrl: runtimeApiBaseUrl,
    }).apiBaseUrl,
  };
}

function destinationApiOriginVerified(webBaseUrl: string, candidate: string): boolean {
  try {
    const webOrigin = new URL(webBaseUrl).origin;
    const candidateOrigin = new URL(candidate).origin;
    if (candidateOrigin === webOrigin) return true;
    const deterministic = denApiOriginForDenBaseUrl(webBaseUrl);
    return deterministic !== null && new URL(deterministic).origin === candidateOrigin;
  } catch {
    return false;
  }
}

function getPendingBootstrapConfig(next: DenSettings): DenBootstrapConfig | null {
  if (next.baseUrl === undefined && next.apiBaseUrl === undefined) {
    return null;
  }

  const previous = readDenBootstrapConfig();
  return resolveDenBootstrapConfig({
    baseUrl: next.baseUrl ?? previous.baseUrl,
    apiBaseUrl: next.apiBaseUrl ?? previous.apiBaseUrl,
    requireSignin: previous.requireSignin,
    requireActivation: previous.requireActivation,
    brandAppName: previous.brandAppName,
    brandLogoUrl: previous.brandLogoUrl,
    brandIconUrl: previous.brandIconUrl,
    source: previous.source,
    claimLinks: previous.claimLinks,
    handoff: previous.handoff,
    prepared: previous.prepared,
    enterpriseActivation: previous.enterpriseActivation,
  });
}

function applyDesktopBootstrapConfig(config: DenBootstrapConfig) {
  desktopBootstrapConfig = config;
  desktopBootstrapResolution = "resolved";
}

function readStoredDenSessionOrigin(): string | null {
  if (typeof window === "undefined" || typeof window.localStorage === "undefined") return null;
  return (window.localStorage.getItem(STORAGE_SESSION_ORIGIN) ?? "").trim() || null;
}

function readStoredDenAuthToken(): string | null {
  if (typeof window === "undefined" || typeof window.localStorage === "undefined") return null;
  return (window.localStorage.getItem(STORAGE_AUTH_TOKEN) ?? "").trim() || null;
}

function adoptUntaggedDenSessionOrigin() {
  if (!isDesktopRuntime() || desktopBootstrapResolution !== "resolved") return;
  if (!readStoredDenAuthToken() || readStoredDenSessionOrigin()) return;
  const origin = denOriginComparisonKey(desktopBootstrapConfig.baseUrl);
  if (!origin) return;
  try {
    window.localStorage.setItem(STORAGE_SESSION_ORIGIN, origin);
  } catch {
  }
}

function shouldWithholdDenCredentials(bootstrapBaseUrl: string): boolean {
  if (!isDesktopRuntime()) return false;
  if (!readStoredDenAuthToken()) return false;

  const sessionOrigin = readStoredDenSessionOrigin();
  const configOrigin = denOriginComparisonKey(bootstrapBaseUrl);
  const withheld = sessionOrigin
    ? sessionOrigin !== configOrigin
    : desktopBootstrapResolution !== "resolved";

  const logKey = withheld
    ? (sessionOrigin ? "origin-mismatch" : "bootstrap-unresolved")
    : null;
  if (logKey !== lastCredentialGateLog) {
    lastCredentialGateLog = logKey;
    if (logKey === "bootstrap-unresolved") {
      console.warn(
        "[den-session] Desktop bootstrap is unresolved; retained Den credentials are quarantined until the control plane origin is proven.",
      );
    } else if (logKey === "origin-mismatch") {
      console.warn(
        "[den-session] Retained Den session belongs to a different control plane origin than the resolved bootstrap; credentials are quarantined.",
      );
    }
  }
  return withheld;
}

export function readDenBootstrapConfig(): DenBootstrapConfig {
  const gatewayOrigin = getOpenworkGatewayOrigin();
  if (gatewayOrigin) {
    if (
      gatewayBootstrapConfig &&
      gatewayBootstrapConfigOrigin === gatewayOrigin &&
      gatewayBootstrapConfigSource === desktopBootstrapConfig
    ) {
      return gatewayBootstrapConfig;
    }

    gatewayBootstrapConfig = {
      ...desktopBootstrapConfig,
      ...resolveDenBaseUrls({
        baseUrl: desktopBootstrapConfig.baseUrl,
        apiBaseUrl: gatewayOrigin,
      }),
    };
    gatewayBootstrapConfigOrigin = gatewayOrigin;
    gatewayBootstrapConfigSource = desktopBootstrapConfig;
    return gatewayBootstrapConfig;
  }

  return desktopBootstrapConfig;
}

export async function initializeDenBootstrapConfig(): Promise<DenBootstrapConfig> {
  const generation = ++desktopBootstrapGeneration;

  if (!isDesktopRuntime()) {
    const gatewayOrigin = getOpenworkGatewayOrigin();
    if (readForceEnvDenSettings() && typeof window !== "undefined") {
      try {
        window.localStorage.removeItem(STORAGE_BASE_URL);
      } catch {
      }
    }
    desktopBootstrapConfig = resolveDenBootstrapConfig({
      baseUrl: BUILD_DEN_BASE_URL,
      ...(gatewayOrigin ? { apiBaseUrl: gatewayOrigin } : {}),
      requireSignin: BUILD_DEN_REQUIRE_SIGNIN,
    });
    desktopBootstrapResolution = "resolved";
    return desktopBootstrapConfig;
  }

  const initialBootstrap = readInitialDesktopBootstrapConfig();
  if (initialBootstrap) {
    const resolved = await resolveBootBootstrapConfig(initialBootstrap);
    if (generation !== desktopBootstrapGeneration) return readDenBootstrapConfig();
    applyDesktopBootstrapConfig(resolved);
    adoptUntaggedDenSessionOrigin();
    return desktopBootstrapConfig;
  }

  const SHELL_BOOTSTRAP_ATTEMPTS = 3;
  const SHELL_BOOTSTRAP_RETRY_DELAY_MS = 350;
  for (let attempt = 1; attempt <= SHELL_BOOTSTRAP_ATTEMPTS; attempt += 1) {
    try {
      const bootstrap = await getDesktopBootstrapConfigFromShell();
      const resolved = await resolveBootBootstrapConfig(bootstrap);
      if (generation !== desktopBootstrapGeneration) return readDenBootstrapConfig();
      applyDesktopBootstrapConfig(resolved);
      adoptUntaggedDenSessionOrigin();
      return desktopBootstrapConfig;
    } catch (error) {
      console.error("[den-bootstrap] shell read failed", attempt, error);
      if (generation !== desktopBootstrapGeneration) return readDenBootstrapConfig();
      if (attempt < SHELL_BOOTSTRAP_ATTEMPTS) {
        await new Promise((resolve) => setTimeout(resolve, SHELL_BOOTSTRAP_RETRY_DELAY_MS));
      }
    }
  }

  if (generation !== desktopBootstrapGeneration) return readDenBootstrapConfig();

  desktopBootstrapConfig = resolveDenBootstrapConfig({
    baseUrl: HOSTED_DEFAULT_DEN_BASE_URL,
    requireSignin: BUILD_DEN_REQUIRE_SIGNIN,
  });
  desktopBootstrapResolution = "unresolved";
  console.warn(
    "[den-bootstrap] Shell bootstrap is unavailable; using an in-memory placeholder and withholding Den credentials until the real config is read.",
  );

  void (async () => {
    for (let attempt = 0; attempt < 15; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      if (generation !== desktopBootstrapGeneration) return;
      try {
        const bootstrap = await getDesktopBootstrapConfigFromShell();
        const resolved = await resolveBootBootstrapConfig(bootstrap);
        if (generation !== desktopBootstrapGeneration) return;
        applyDesktopBootstrapConfig(resolved);
        adoptUntaggedDenSessionOrigin();
        dispatchDenSettingsChanged({ settings: readDenSettings() });
        return;
      } catch {
      }
    }
  })();

  return desktopBootstrapConfig;
}

export async function refreshDenBootstrapConfigFromShell(): Promise<DenBootstrapConfig> {
  if (isDesktopRuntime()) {
    const generation = ++desktopBootstrapGeneration;
    try {
      const bootstrap = await getDesktopBootstrapConfigFromShell();
      const resolved = await resolveBootBootstrapConfig(bootstrap);
      if (generation === desktopBootstrapGeneration) {
        applyDesktopBootstrapConfig(resolved);
        adoptUntaggedDenSessionOrigin();
        dispatchDenSettingsChanged({ settings: readDenSettings() });
      }
    } catch {
    }
  }
  return readDenBootstrapConfig();
}

export async function setDenBootstrapConfig(
  next: ShellDesktopBootstrapConfig & { enterpriseApprovalToken?: string },
  options?: { dispatchSettingsChanged?: boolean },
): Promise<DenBootstrapConfig> {
  const previous = readDenBootstrapConfig();
  const normalized = await resolveDenBootstrapConfigWithRuntimeApi({
    ...next,
    enterpriseActivation:
      next.enterpriseActivation !== undefined
        ? next.enterpriseActivation
        : previous.enterpriseActivation,
  });

  if (isDesktopRuntime()) {
    desktopBootstrapGeneration += 1;
    const persisted = await setDesktopBootstrapConfigInShell({
      ...(next.enterpriseApprovalToken ? { enterpriseApprovalToken: next.enterpriseApprovalToken } : {}),
      baseUrl: normalized.baseUrl,
      apiBaseUrl: normalized.apiBaseUrl,
      requireSignin: normalized.requireSignin,
      ...(typeof normalized.requireActivation === "boolean"
        ? { requireActivation: normalized.requireActivation }
        : {}),
      ...(normalized.brandAppName ? { brandAppName: normalized.brandAppName } : {}),
      ...(normalized.brandLogoUrl ? { brandLogoUrl: normalized.brandLogoUrl } : {}),
      ...(normalized.brandIconUrl ? { brandIconUrl: normalized.brandIconUrl } : {}),
      ...(normalized.handoff ? { handoff: normalized.handoff } : {}),
      ...(normalized.prepared ? { prepared: normalized.prepared } : {}),
      ...(normalized.enterpriseActivation ? { enterpriseActivation: normalized.enterpriseActivation } : {}),
    });

    applyDesktopBootstrapConfig(await resolveDenBootstrapConfigWithRuntimeApi({ ...persisted, source: "file" }));
  } else {
    applyDesktopBootstrapConfig(normalized);
  }

  if (options?.dispatchSettingsChanged !== false) {
    dispatchDenSettingsChanged({
      settings: readDenSettings(),
    });
  }

  return readDenBootstrapConfig();
}

function canUseCloudWebAuthReturn(origin: string): boolean {
  try {
    const url = new URL(origin);
    if (url.protocol !== "https:") return false;
    const host = url.hostname.trim().toLowerCase();
    if (
      host === "localhost"
      || host === "0.0.0.0"
      || host === "::1"
      || host === "[::1]"
      || /^127(?:\.\d{1,3}){3}$/.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function buildDenAuthUrl(baseUrl: string, mode: "sign-in" | "sign-up"): string {
  const target = new URL(resolveDenBaseUrls(baseUrl).baseUrl);
  target.searchParams.set("mode", mode);
  const webReturnOrigin =
    isWebDeployment() && typeof window !== "undefined" ? window.location.origin : null;
  if (
    isDesktopDeployment()
    || import.meta.env?.VITE_OPENWORK_FORCE_MANUAL_AUTH === "1"
    || (webReturnOrigin !== null && !canUseCloudWebAuthReturn(webReturnOrigin))
  ) {
    target.searchParams.set("desktopAuth", "1");
    target.searchParams.set("desktopScheme", "openwork");
  } else if (webReturnOrigin !== null) {
    target.searchParams.set("webAuth", "1");
    target.searchParams.set("webAuthReturn", webReturnOrigin);
    if (isHostedPhone()) target.searchParams.set("prompt", "select_account");
  }
  return target.toString();
}

function resolveRequestBaseUrl(baseUrls: DenBaseUrls, path: string): string {
  if (isDesktopRuntime() && path.startsWith("/api/auth/")) {
    return baseUrls.apiBaseUrl;
  }
  return path.startsWith("/api/") ? baseUrls.baseUrl : baseUrls.apiBaseUrl;
}

export function readDenSettings(): DenSettings {
  if (typeof window === "undefined") {
    return {
      ...readDenBootstrapConfig(),
      authToken: null,
      activeOrgId: null,
      activeOrgSlug: null,
      activeOrgName: null,
    };
  }

  const bootstrapConfig = readDenBootstrapConfig();
  const baseUrls = resolveDenBaseUrls(
    isDesktopRuntime() || getOpenworkGatewayOrigin()
      ? bootstrapConfig
      : { baseUrl: window.localStorage.getItem(STORAGE_BASE_URL) ?? bootstrapConfig.baseUrl },
  );

  if (shouldWithholdDenCredentials(bootstrapConfig.baseUrl)) {
    return {
      ...baseUrls,
      authToken: null,
      activeOrgId: null,
      activeOrgSlug: null,
      activeOrgName: null,
    };
  }

  return {
    ...baseUrls,
    authToken: (window.localStorage.getItem(STORAGE_AUTH_TOKEN) ?? "").trim() || null,
    activeOrgId: (window.localStorage.getItem(STORAGE_ACTIVE_ORG_ID) ?? "").trim() || null,
    activeOrgSlug: (window.localStorage.getItem(STORAGE_ACTIVE_ORG_SLUG) ?? "").trim() || null,
    activeOrgName: (window.localStorage.getItem(STORAGE_ACTIVE_ORG_NAME) ?? "").trim() || null,
  };
}

export function getDenDesktopConfigCacheKey(): string {
  const settings = readDenSettings();
  const baseUrl = settings.baseUrl.trim();
  const activeOrgId = settings.activeOrgId?.trim() ?? "";
  if (!baseUrl) return "";
  return `${DESKTOP_CONFIG_CACHE_PREFIX}${baseUrl}::${activeOrgId}`;
}

export function readCachedDenDesktopConfig(key: string): DenDesktopConfig | null {
  if (typeof window === "undefined" || !key) return null;

  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    return normalizeDenDesktopConfig(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function writeCachedDenDesktopConfig(key: string, config: DenDesktopConfig) {
  if (typeof window === "undefined" || !key) return false;
  try {
    window.localStorage.setItem(
      key,
      JSON.stringify(normalizeDenDesktopConfig(config)),
    );
    return true;
  } catch {
    return false;
  }
}

export function seedDenDesktopConfigConnectPolicy(input: {
  organizationId: string;
  connectEnabled: boolean | null;
}): boolean {
  if (input.connectEnabled === null) return false;

  const organizationId = input.organizationId.trim();
  const activeOrgId = readDenSettings().activeOrgId?.trim() ?? "";
  if (!organizationId || activeOrgId !== organizationId) return false;

  const key = getDenDesktopConfigCacheKey();
  const cached = readCachedDenDesktopConfig(key) ?? {};
  writeCachedDenDesktopConfig(key, { ...cached, connectEnabled: input.connectEnabled });
  return true;
}

function mergePassiveDenField(
  current: string | null | undefined,
  next: string | null | undefined,
): string | null {
  const trimmed = next?.trim() ?? "";
  return trimmed || current || null;
}

export function mergePassiveDenSettings(current: DenSettings, next: DenSettings): DenSettings {
  return {
    ...resolveDenBaseUrls(next),
    authToken: mergePassiveDenField(current.authToken, next.authToken),
    activeOrgId: mergePassiveDenField(current.activeOrgId, next.activeOrgId),
    activeOrgSlug: mergePassiveDenField(current.activeOrgSlug, next.activeOrgSlug),
    activeOrgName: mergePassiveDenField(current.activeOrgName, next.activeOrgName),
  };
}

function warnOnUnexpectedActiveOrgDrop(input: {
  previousActiveOrgId: string | null | undefined;
  nextActiveOrgId: string | null | undefined;
  intentionalActiveOrgClear?: boolean;
}) {
  if (!import.meta.env.DEV || typeof window === "undefined" || input.intentionalActiveOrgClear) {
    return;
  }

  const previousActiveOrgId = input.previousActiveOrgId?.trim() ?? "";
  const nextActiveOrgId = input.nextActiveOrgId?.trim() ?? "";
  if (!previousActiveOrgId || nextActiveOrgId) return;

  const message = `[den-settings] activeOrgId dropped unexpectedly from ${previousActiveOrgId}`;
  const stack = new Error(message).stack ?? message;
  try {
    window.__openworkOrgDropWarnings ??= [];
    window.__openworkOrgDropWarnings.push(stack);
    console.warn(stack);
  } catch {
  }
}

export function writeDenSettings(
  next: DenSettings,
  options?: { persistBootstrap?: boolean; intentionalActiveOrgClear?: boolean },
) {
  if (typeof window === "undefined") {
    return;
  }

  const pendingBootstrap = getPendingBootstrapConfig(next);
  const previous = readDenSettings();
  const resolved = resolveDenBaseUrls(next);
  const baseUrl = resolved.baseUrl;
  const apiBaseUrl = resolved.apiBaseUrl;
  const authToken = next.authToken?.trim() ?? "";
  const activeOrgId = next.activeOrgId?.trim() ?? "";
  const activeOrgSlug = next.activeOrgSlug?.trim() ?? "";
  const activeOrgName = next.activeOrgName?.trim() ?? "";

  if (
    previous.baseUrl === baseUrl &&
    (previous.apiBaseUrl ?? "") === apiBaseUrl &&
    (previous.authToken ?? "") === authToken &&
    (previous.activeOrgId ?? "") === activeOrgId &&
    (previous.activeOrgSlug ?? "") === activeOrgSlug &&
    (previous.activeOrgName ?? "") === activeOrgName &&
    (isDesktopRuntime() || window.localStorage.getItem(STORAGE_BASE_URL) === baseUrl)
  ) {
    return;
  }

  warnOnUnexpectedActiveOrgDrop({
    previousActiveOrgId: previous.activeOrgId,
    nextActiveOrgId: activeOrgId,
    intentionalActiveOrgClear: options?.intentionalActiveOrgClear,
  });

  const preserveQuarantinedSession =
    !authToken
    && readStoredDenAuthToken() !== null
    && shouldWithholdDenCredentials(readDenBootstrapConfig().baseUrl);

  if (isDesktopRuntime()) {
    window.localStorage.removeItem(STORAGE_BASE_URL);
  } else {
    window.localStorage.setItem(STORAGE_BASE_URL, baseUrl);
  }
  window.localStorage.removeItem(LEGACY_STORAGE_API_BASE_URL);
  if (previous.baseUrl !== baseUrl || (previous.authToken ?? "") !== authToken) {
    window.localStorage.removeItem(CLOUD_MCP_SYNC_MARKER_STORAGE_KEY);
    if (previous.authToken && !preserveQuarantinedSession) clearWebHandoffs();
  }
  if (!preserveQuarantinedSession) {
    if (authToken) {
      window.localStorage.setItem(STORAGE_AUTH_TOKEN, authToken);
      const sessionOrigin = denOriginComparisonKey(baseUrl);
      if (sessionOrigin) {
        window.localStorage.setItem(STORAGE_SESSION_ORIGIN, sessionOrigin);
      } else {
        window.localStorage.removeItem(STORAGE_SESSION_ORIGIN);
      }
    } else {
      window.localStorage.removeItem(STORAGE_AUTH_TOKEN);
      window.localStorage.removeItem(STORAGE_SESSION_ORIGIN);
    }

    if (activeOrgId) {
      window.localStorage.setItem(STORAGE_ACTIVE_ORG_ID, activeOrgId);
    } else {
      window.localStorage.removeItem(STORAGE_ACTIVE_ORG_ID);
    }

    if (activeOrgSlug) {
      window.localStorage.setItem(STORAGE_ACTIVE_ORG_SLUG, activeOrgSlug);
    } else {
      window.localStorage.removeItem(STORAGE_ACTIVE_ORG_SLUG);
    }

    if (activeOrgName) {
      window.localStorage.setItem(STORAGE_ACTIVE_ORG_NAME, activeOrgName);
    } else {
      window.localStorage.removeItem(STORAGE_ACTIVE_ORG_NAME);
    }
  }

  if (options?.persistBootstrap !== false && pendingBootstrap) {
    const currentBootstrap = readDenBootstrapConfig();
    if (
      pendingBootstrap.baseUrl !== currentBootstrap.baseUrl
    ) {
      void setDenBootstrapConfig({
        baseUrl: pendingBootstrap.baseUrl,
        apiBaseUrl: pendingBootstrap.apiBaseUrl,
        requireSignin: currentBootstrap.requireSignin,
        requireActivation: currentBootstrap.requireActivation,
        brandAppName: currentBootstrap.brandAppName,
        brandLogoUrl: currentBootstrap.brandLogoUrl,
        brandIconUrl: currentBootstrap.brandIconUrl,
      }).catch(() => undefined);
    }
  }

  dispatchDenSettingsChanged({
    settings: readDenSettings(),
  });
}

export function clearDenSession(options?: { includeBaseUrls?: boolean }) {
  if (typeof window === "undefined") {
    return;
  }

  clearWebHandoffs();
  if (import.meta.env.DEV) {
    warnOnUnexpectedActiveOrgDrop({
      previousActiveOrgId: readDenSettings().activeOrgId,
      nextActiveOrgId: null,
      intentionalActiveOrgClear: true,
    });
  }

  if (options?.includeBaseUrls) {
    window.localStorage.removeItem(STORAGE_BASE_URL);
    window.localStorage.removeItem(LEGACY_STORAGE_API_BASE_URL);
  }

  window.localStorage.removeItem(STORAGE_AUTH_TOKEN);
  window.localStorage.removeItem(STORAGE_SESSION_ORIGIN);
  window.localStorage.removeItem(STORAGE_ACTIVE_ORG_ID);
  window.localStorage.removeItem(STORAGE_ACTIVE_ORG_SLUG);
  window.localStorage.removeItem(STORAGE_ACTIVE_ORG_NAME);
  window.localStorage.removeItem(CLOUD_MCP_SYNC_MARKER_STORAGE_KEY);
  clearDashboardTileCacheStorage(window.localStorage);
  clearDesktopSignInIntent();
  clearOrgSelectionPending();

  dispatchDenSettingsChanged({
    settings: readDenSettings(),
  });
  dispatchDenSessionUpdated({
    status: "signed_out",
    baseUrl: readDenSettings().baseUrl,
  });
}

export function isDenSessionSnapshotCurrent(snapshot: DenSettings): boolean {
  const current = readDenSettings();
  return denOriginComparisonKey(current.baseUrl) === denOriginComparisonKey(snapshot.baseUrl)
    && current.apiBaseUrl === snapshot.apiBaseUrl
    && current.authToken === snapshot.authToken
    && current.activeOrgId === snapshot.activeOrgId;
}

export async function selectDenActiveOrganization(organization: DenOrgSummary, settings: DenSettings): Promise<void> {
  const selectionWasPending = readOrgSelectionPending().pending;
  const requireCurrentSession = () => {
    if (!settings.authToken?.trim() || !isDenSessionSnapshotCurrent(settings)
      || selectionWasPending !== readOrgSelectionPending().pending) {
      throw new Error("Your sign-in or organization changed. Choose an organization again.");
    }
  };
  requireCurrentSession();
  const client = createDenClient({ ...settings, token: settings.authToken });
  const user = await client.getSession();
  requireCurrentSession();
  await client.setActiveOrganization({ organizationId: organization.id });
  requireCurrentSession();
  rememberDenOrganization({
    serverKey: denOriginComparisonKey(settings.baseUrl),
    userId: user.id,
  }, organization.id);
  clearOrgSelectionPending();
  writeDenSettings({
    ...settings,
    activeOrgId: organization.id,
    activeOrgSlug: organization.slug,
    activeOrgName: organization.name,
  });
}

export async function ensureDenActiveOrganization(options?: {
  forceServerSync?: boolean;
  verifiedSession?: { userId: string; token: string; baseUrl: string };
}) {
  const settings = readDenSettings();
  const token = settings.authToken?.trim() ?? "";
  const verifiedSession = options?.verifiedSession;
  if (verifiedSession && (
    verifiedSession.token !== token
    || denOriginComparisonKey(verifiedSession.baseUrl) !== denOriginComparisonKey(settings.baseUrl)
  )) return null;
  if (!token) {
    return null;
  }

  const client = createDenClient({
    baseUrl: settings.baseUrl,
    token,
  });

  const response = await client.listOrgs();
  if (!isDenSessionSnapshotCurrent(settings)) return null;
  const selectedOrgId = settings.activeOrgId?.trim() ?? "";
  const selectedOrgSlug = settings.activeOrgSlug?.trim() ?? "";
  const targetOrg =
    response.orgs.find((org) => org.id === selectedOrgId) ??
    response.orgs.find((org) => org.slug === selectedOrgSlug) ??
    response.orgs.find((org) => org.id === response.activeOrgId) ??
    response.orgs.find((org) => org.slug === response.activeOrgSlug) ??
    (response.orgs.length === 1 ? response.orgs[0] : null);

  if (!targetOrg) {
    return null;
  }

  if (
    options?.forceServerSync &&
    (!response.activeOrgId || response.activeOrgId !== targetOrg.id)
  ) {
    await client.setActiveOrganization({ organizationId: targetOrg.id });
  }
  if (!isDenSessionSnapshotCurrent(settings)) return null;

  if (verifiedSession && selectedOrgId === targetOrg.id) {
    rememberDenOrganization({
      serverKey: denOriginComparisonKey(settings.baseUrl),
      userId: verifiedSession.userId,
    }, targetOrg.id);
  }

  writeDenSettings({
    ...settings,
    activeOrgId: targetOrg.id,
    activeOrgSlug: targetOrg.slug,
    activeOrgName: targetOrg.name,
  }, { persistBootstrap: false });

  return targetOrg;
}

function getErrorMessage(payload: unknown, fallback: string): string {
  if (typeof payload === "string" && payload.trim()) {
    return payload.trim();
  }

  if (!isRecord(payload)) {
    return fallback;
  }

  if (payload.error === "password_too_weak" && isRecord(payload.feedback)) {
    const feedback = payload.feedback;
    const messages = [
      typeof feedback.warning === "string" ? feedback.warning.trim() : "",
      ...(Array.isArray(feedback.suggestions) ? feedback.suggestions : [])
        .filter((suggestion): suggestion is string => typeof suggestion === "string" && suggestion.trim().length > 0)
        .map((suggestion) => suggestion.trim()),
    ].filter((message) => message.length > 0);

    if (messages.length > 0) {
      return messages.join("\n");
    }
  }

  if (typeof payload.message === "string" && payload.message.trim()) {
    return payload.message.trim();
  }

  if (typeof payload.error === "string" && payload.error.trim()) {
    return payload.error.trim();
  }

  return fallback;
}

function getUser(payload: unknown): DenUser | null {
  if (!isRecord(payload) || !isRecord(payload.user)) {
    return null;
  }

  const user = payload.user;
  if (typeof user.id !== "string" || typeof user.email !== "string") {
    return null;
  }

  return {
    id: user.id,
    email: user.email,
    name: typeof user.name === "string" ? user.name : null,
  };
}

function getToken(payload: unknown): string | null {
  if (!isRecord(payload) || typeof payload.token !== "string") {
    return null;
  }
  return payload.token.trim() || null;
}

function getExchangeOrganization(payload: unknown): DenDesktopHandoffExchangeOrganization | null {
  if (!isRecord(payload) || !isRecord(payload.organization)) {
    return null;
  }

  const organization = payload.organization;
  const id = typeof organization.id === "string" ? organization.id.trim() : "";
  if (!id) {
    return null;
  }

  return {
    id,
    slug: typeof organization.slug === "string" && organization.slug.trim() ? organization.slug.trim() : null,
    name: typeof organization.name === "string" && organization.name.trim() ? organization.name.trim() : null,
  };
}

function getExchangeConnectEnabled(payload: unknown): boolean | null {
  if (!isRecord(payload) || typeof payload.connectEnabled !== "boolean") {
    return null;
  }
  return payload.connectEnabled;
}

function getOrgList(payload: unknown): DenOrgSummary[] {
  if (!isRecord(payload) || !Array.isArray(payload.orgs)) {
    return [];
  }

  return payload.orgs.flatMap((entry) => {
    if (!isRecord(entry)) return [];
    if (
      typeof entry.id !== "string" ||
      typeof entry.name !== "string" ||
      typeof entry.slug !== "string" ||
      typeof entry.role !== "string" ||
      !entry.role.trim()
    ) {
      return [];
    }

    return [
      {
        id: entry.id,
        name: entry.name,
        slug: entry.slug,
        role: entry.role.trim(),
      } satisfies DenOrgSummary,
    ];
  });
}

function parseCloudInstance(payload: unknown): DenCloudInstance | null {
  if (
    !isRecord(payload) ||
    (payload.status !== "provisioning" && payload.status !== "waking" && payload.status !== "ready" && payload.status !== "failed") ||
    (typeof payload.url !== "string" && payload.url !== null)
  ) {
    return null;
  }

  const failurePayload = isRecord(payload.failure) ? payload.failure : null;
  const failureStage = failurePayload?.stage;
  const failureCode = typeof failurePayload?.code === "string" ? failurePayload.code.trim() : "";
  const failureReference = typeof failurePayload?.reference === "string" ? failurePayload.reference.trim() : "";
  const failureOccurredAt = typeof failurePayload?.occurredAt === "string" ? failurePayload.occurredAt : "";
  const failure: DenCloudStartupFailure | null = failurePayload
    && failureCode
    && (failureStage === "provisioning" || failureStage === "recovery" || failureStage === "runtime")
    && failureReference
    && Number.isFinite(Date.parse(failureOccurredAt))
    ? {
        code: failureCode,
        stage: failureStage,
        reference: failureReference,
        occurredAt: failureOccurredAt,
      }
    : null;

  return {
    status: payload.status,
    url: payload.url,
    imageVersion: typeof payload.imageVersion === "string" ? payload.imageVersion : null,
    ...(typeof payload.instanceName === "string" ? { instanceName: payload.instanceName } : {}),
    latestVersion: typeof payload.latestVersion === "string" ? payload.latestVersion : null,
    ...(failure ? { failure } : {}),
  };
}

function parseCloudInstanceUpdateResult(payload: unknown): DenCloudInstanceUpdateResult | null {
  if (!isRecord(payload) || typeof payload.ok !== "boolean") {
    return null;
  }

  if (payload.ok === true && payload.status === "update_requested") {
    return { ok: true, status: "update_requested" };
  }

  if (
    payload.ok === false
    && (payload.error === "already_current"
      || payload.error === "flush_failed"
      || payload.error === "busy"
      || payload.error === "activity_unknown")
  ) {
    return { ok: false, error: payload.error };
  }

  return null;
}

export function parseDenMcpToken(payload: unknown): DenMcpToken | null {
  if (
    !isRecord(payload) ||
    typeof payload.token !== "string" ||
    typeof payload.expiresAt !== "string" ||
    typeof payload.organizationId !== "string" ||
    typeof payload.resource !== "string"
  ) {
    return null;
  }
  return {
    token: payload.token,
    expiresAt: payload.expiresAt,
    organizationId: payload.organizationId,
    scopes: Array.isArray(payload.scopes)
      ? payload.scopes.filter((entry): entry is string => typeof entry === "string")
      : [],
    resource: payload.resource,
    ...(typeof payload.appHostToken === "string" && typeof payload.appHostExpiresAt === "string"
      ? { appHostToken: payload.appHostToken, appHostExpiresAt: payload.appHostExpiresAt }
      : {}),
  };
}

function parseJsonRecord(value: unknown): Record<string, unknown> {
  if (isRecord(value)) return value;
  if (typeof value !== "string") return {};
  try {
    const parsed: unknown = JSON.parse(value);
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function parseDenOrgLlmProviderModel(value: unknown): DenOrgLlmProviderModel | null {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.name !== "string") {
    return null;
  }

  return {
    id: value.id,
    name: value.name,
    config: parseJsonRecord(value.config),
    createdAt: typeof value.createdAt === "string" ? value.createdAt : null,
  };
}

function parseDenOrgLlmProviderAccess(value: Record<string, unknown>): DenOrgLlmProviderAccess {
  const teams = Array.isArray(value.teams) ? value.teams : [];
  return {
    allMembers: value.allMembers === true,
    teamNames: teams.flatMap((team) => isRecord(team) && typeof team.name === "string" && team.name.trim() ? [team.name.trim()] : []),
    memberCount: Array.isArray(value.members) ? value.members.length : 0,
  };
}

function parseDenOrgLlmProvider(value: unknown): DenOrgLlmProvider | null {
  if (
    !isRecord(value) ||
    typeof value.id !== "string" ||
    typeof value.providerId !== "string" ||
    typeof value.name !== "string" ||
    (value.source !== "models_dev" &&
      value.source !== "custom" &&
      value.source !== "openwork")
  ) {
    return null;
  }

  return {
    id: value.id,
    source: value.source,
    providerId: value.providerId,
    name: value.name,
    providerConfig: parseJsonRecord(value.providerConfig),
    hasApiKey: value.hasApiKey === true,
    runtimeEnvKeys: parseStringList(value.runtimeEnvKeys),
    pinnedModelIds: [...new Set(parseStringList(value.pinnedModelIds))],
    ...(typeof value.hasMyCredential === "boolean" ? { hasMyCredential: value.hasMyCredential } : {}),
    ...(value.credentialMode === "shared" || value.credentialMode === "per_member" ? { credentialMode: value.credentialMode } : {}),
    ...(isRecord(value.access) ? { access: parseDenOrgLlmProviderAccess(value.access) } : {}),
    models: Array.isArray(value.models)
      ? value.models.flatMap((model) => {
          const parsed = parseDenOrgLlmProviderModel(model);
          return parsed ? [parsed] : [];
        })
      : [],
    createdAt: typeof value.createdAt === "string" ? value.createdAt : null,
    updatedAt: typeof value.updatedAt === "string" ? value.updatedAt : null,
  };
}

function getDenOrgLlmProviders(payload: unknown): DenOrgLlmProvider[] {
  if (!isRecord(payload) || !Array.isArray(payload.llmProviders)) {
    return [];
  }

  return payload.llmProviders.flatMap((provider) => {
    const parsed = parseDenOrgLlmProvider(provider);
    return parsed ? [parsed] : [];
  });
}

function getDenOrgGatewayProviders(payload: unknown): DenOrgGatewayProvider[] {
  const invalidPayload = () => new DenApiError(
    500,
    "invalid_gateway_providers_payload",
    "AI Gateway provider response was invalid.",
  );
  if (!isRecord(payload) || !Array.isArray(payload.inferenceProviders)) {
    throw invalidPayload();
  }

  return payload.inferenceProviders.map((provider: unknown) => {
    if (
      !isRecord(provider) ||
      typeof provider.id !== "string" || !provider.id.trim() ||
      typeof provider.providerId !== "string" || !provider.providerId.trim() ||
      typeof provider.name !== "string" || !provider.name.trim() ||
      provider.source !== "openwork_gateway"
    ) {
      throw invalidPayload();
    }
    return {
      id: provider.id,
      providerId: provider.providerId,
      name: provider.name,
      source: provider.source,
    };
  });
}

function parseDenOrgUsableGatewayProvider(value: unknown): DenOrgUsableGatewayProvider | null {
  if (
    !isRecord(value) ||
    typeof value.id !== "string" || !/^ipr_/i.test(value.id) ||
    typeof value.providerId !== "string" || !value.providerId.trim() ||
    typeof value.name !== "string" || !value.name.trim() ||
    value.source !== "openwork_gateway" ||
    (value.credentialStatus !== "ready" && value.credentialStatus !== "member_auth_required" && value.credentialStatus !== "org_credential_missing")
  ) {
    return null;
  }
  const models = Array.isArray(value.models)
    ? value.models.flatMap((model) => {
        const parsed = parseGatewayUsableModel(model);
        return parsed ? [parsed] : [];
      })
    : [];
  const authorizationRequests: GatewayAuthorizationRequest[] = Array.isArray(value.authorizationRequests)
    ? value.authorizationRequests.flatMap((request) => {
        if (
          !isRecord(request) ||
          typeof request.credentialSetId !== "string" || !/^gcs_[0-7][0-9a-hjkmnp-tv-z]{25}$/.test(request.credentialSetId) ||
          typeof request.name !== "string" || !request.name.trim() ||
          typeof request.authUrl !== "string" || !request.authUrl.trim()
        ) {
          return [];
        }
        const credentialSetId = request.credentialSetId;
        return [{
          credentialSetId,
          name: request.name,
          authUrl: request.authUrl,
          ...(Array.isArray(request.models)
            ? { models: request.models.flatMap((model) => {
                const parsed = parseGatewayUsableModel(model, credentialSetId);
                return parsed ? [parsed] : [];
              }) }
            : {}),
        }];
      })
    : [];
  const config = isRecord(value.providerConfig) ? value.providerConfig : null;
  const configOptions = isRecord(config?.options) ? config.options : null;
  const gatewayBaseUrl = typeof configOptions?.baseURL === "string" ? configOptions.baseURL : config?.api;
  return {
    id: value.id,
    ...(typeof gatewayBaseUrl === "string" ? { gatewayBaseUrl } : {}),
    ...(typeof config?.npm === "string" ? { providerNpm: config.npm } : {}),
    providerId: value.providerId,
    name: value.name,
    source: value.source,
    credentialStatus: value.credentialStatus,
    updatedAt: typeof value.updatedAt === "string" ? value.updatedAt : "",
    models,
    authorizationRequests,
  };
}

function getDenOrgUsableGatewayProviders(payload: unknown): DenOrgUsableGatewayProvider[] {
  if (!isRecord(payload) || !Array.isArray(payload.inferenceProviders)) {
    throw new DenApiError(500, "invalid_gateway_providers_payload", "AI Gateway provider response was invalid.");
  }
  return payload.inferenceProviders.flatMap((provider: unknown) => {
    const parsed = parseDenOrgUsableGatewayProvider(provider);
    return parsed ? [parsed] : [];
  });
}

const CONNECTION_READINESS_FAILURES = ["sign_in_required", "sign_in_rejected", "setup_required", "provider_setup_required", "unavailable", "timed_out", "settings_changed", "tools_unreadable"] as const;
export type DenConnectionReadinessFailure = (typeof CONNECTION_READINESS_FAILURES)[number];

function parseConnectionReadinessFailure(value: unknown): DenConnectionReadinessFailure | null {
  return CONNECTION_READINESS_FAILURES.find((failure) => failure === value) ?? null;
}

export function parseConnectionReadiness(value: unknown): DenExternalMcpConnection["readiness"] {
  if (value === undefined) return undefined;
  if (!isRecord(value) || (value.status !== "ready" && value.status !== "could_not_verify")
    || typeof value.checkedAt !== "string" || !Number.isFinite(Date.parse(value.checkedAt))) return null;
  return {
    status: value.status,
    checkedAt: value.checkedAt,
    lastSuccessfulAt: typeof value.lastSuccessfulAt === "string" ? value.lastSuccessfulAt : null,
    reason: typeof value.reason === "string" ? value.reason : null,
    failure: parseConnectionReadinessFailure(value.failure),
    ...(typeof value.referenceId === "string" && value.referenceId.trim() ? { referenceId: value.referenceId } : {}),
    ...(typeof value.providerSettingsUrl === "string" && value.providerSettingsUrl.trim() ? { providerSettingsUrl: value.providerSettingsUrl } : {}),
  };
}

function parseDenExternalMcpConnection(value: unknown): DenExternalMcpConnection | null {
  if (
    !isRecord(value) ||
    typeof value.id !== "string" ||
    typeof value.name !== "string" ||
    typeof value.url !== "string" ||
    (value.authType !== "oauth" && value.authType !== "apikey" && value.authType !== "none") ||
    (value.credentialMode !== "shared" && value.credentialMode !== "per_member")
  ) {
    return null;
  }

  return {
    id: value.id,
    ...(value.readiness !== undefined ? { readiness: parseConnectionReadiness(value.readiness) } : {}),
    ...(typeof value.setupRequired === "boolean" ? { setupRequired: value.setupRequired } : {}),
    ...(value.credentialHealth === "unknown" || value.credentialHealth === "ready" || value.credentialHealth === "reconnect_required"
      ? { credentialHealth: value.credentialHealth } : {}),
    name: value.name,
    url: value.url,
    authType: value.authType,
    credentialMode: value.credentialMode,
    exposeDirectly: value.exposeDirectly === true,
    connected: value.connected === true,
    connectedAt: typeof value.connectedAt === "string" ? value.connectedAt : null,
    connectedForMe: value.connectedForMe === true,
    reauthorizeSupported: value.reauthorizeSupported === true,
    ...(typeof value.needsReconnect === "boolean" ? { needsReconnect: value.needsReconnect } : {}),
    ...(typeof value.issuerReviewRequired === "boolean" ? { issuerReviewRequired: value.issuerReviewRequired } : {}),
    ...(value.reconnectActionOwner === "member" || value.reconnectActionOwner === "organization_admin" || value.reconnectActionOwner === null
      ? { reconnectActionOwner: value.reconnectActionOwner }
      : {}),
    ...(Array.isArray(value.missingFeatures) ? { missingFeatures: readStringArray(value.missingFeatures) } : {}),
    ...(typeof value.externalAccountId === "string" || value.externalAccountId === null ? { externalAccountId: value.externalAccountId } : {}),
    ...(Array.isArray(value.grantedScopes) ? { grantedScopes: readStringArray(value.grantedScopes) } : {}),
    ...(typeof value.tenantId === "string" || value.tenantId === null ? { tenantId: value.tenantId } : {}),
    ...(typeof value.nativeProviderKey === "string" || value.nativeProviderKey === null ? { nativeProviderKey: value.nativeProviderKey } : {}),
    ...(typeof value.createdByName === "string" ? { createdByName: value.createdByName.trim() } : {}),
    ...(typeof value.createdByYou === "boolean" ? { createdByYou: value.createdByYou } : {}),
    ...(isRecord(value.access) ? {
      access: { orgWide: value.access.orgWide === true, memberIds: readStringArray(value.access.memberIds), teamIds: readStringArray(value.access.teamIds) },
    } : {}),
    ...(Array.isArray(value.requiredBy) ? { requiredByCount: value.requiredBy.length } : {}),
  };
}

function getDenExternalMcpConnections(payload: unknown): DenExternalMcpConnection[] {
  if (!isRecord(payload) || !Array.isArray(payload.connections)) {
    return [];
  }

  return payload.connections.flatMap((connection) => {
    const parsed = parseDenExternalMcpConnection(connection);
    return parsed ? [parsed] : [];
  });
}

function parseDenExternalMcpPreset(value: unknown): DenExternalMcpPreset | null {
  if (
    !isRecord(value) ||
    typeof value.presetId !== "string" ||
    typeof value.displayName !== "string" ||
    typeof value.description !== "string" ||
    typeof value.url !== "string" ||
    (value.authType !== "oauth" && value.authType !== "apikey" && value.authType !== "none")
  ) {
    return null;
  }

  const registration = mcpRegistrationStatusSchema.safeParse(value.registrationStatus);
  return {
    ...(registration.success ? { registrationStatus: registration.data } : {}),
    presetId: value.presetId,
    displayName: value.displayName,
    description: value.description,
    url: value.url,
    authType: value.authType,
    ...(value.requiresOAuthClient === true ? { requiresOAuthClient: true } : {}),
    ...(typeof value.defaultOAuthClientId === "string" && value.defaultOAuthClientId.trim()
      ? { defaultOAuthClientId: value.defaultOAuthClientId }
      : {}),
  };
}

function getDenExternalMcpPresets(payload: unknown): DenExternalMcpPreset[] {
  if (!isRecord(payload) || !Array.isArray(payload.presets)) {
    return [];
  }

  return payload.presets.flatMap((preset) => {
    const parsed = parseDenExternalMcpPreset(preset);
    return parsed ? [parsed] : [];
  });
}

function getDenMcpConnectionConnectStart(payload: unknown): DenMcpConnectionConnectStart | null {
  if (
    !isRecord(payload) ||
    (payload.status !== "connected" && payload.status !== "needs_auth")
  ) {
    return null;
  }

  return {
    status: payload.status,
    authorizeUrl: typeof payload.authorizeUrl === "string" ? payload.authorizeUrl : null,
  };
}

function getDenOrgLlmProviderConnection(payload: unknown): DenOrgLlmProviderConnection | null {
  if (!isRecord(payload) || !payload.llmProvider) {
    return null;
  }

  const provider = parseDenOrgLlmProvider(payload.llmProvider);
  if (!provider || !isRecord(payload.llmProvider)) {
    return null;
  }

  return {
    ...provider,
    apiKey: typeof payload.llmProvider.apiKey === "string" ? payload.llmProvider.apiKey : null,
    apiKeys: parseApiKeysRecord(payload.llmProvider.apiKeys),
  };
}

function parseApiKeysRecord(value: unknown): Record<string, string> | null {
  if (!isRecord(value)) {
    return null;
  }

  const entries = Object.entries(value).filter(
    (entry): entry is [string, string] =>
      typeof entry[1] === "string" && entry[1].trim().length > 0,
  );
  return entries.length > 0 ? Object.fromEntries(entries) : null;
}

function parsePluginConfigObjectType(value: unknown): DenPluginConfigObjectType | null {
  if (value === "script") return "workflow";
  return value === "skill" || value === "agent" || value === "command" || value === "tool" ||
    value === "mcp" || value === "hook" || value === "context" || value === "custom" || value === "workflow"
    ? value
    : null;
}

function parsePluginConfigObjectVersion(value: unknown): DenPluginConfigObjectVersion | null {
  if (!isRecord(value) || typeof value.id !== "string") return null;
  return {
    id: value.id,
    rawSourceText: typeof value.rawSourceText === "string" ? value.rawSourceText : null,
    normalizedPayloadJson: isRecord(value.normalizedPayloadJson) ? value.normalizedPayloadJson : null,
    sourceRevisionRef: typeof value.sourceRevisionRef === "string" ? value.sourceRevisionRef : null,
    createdAt: typeof value.createdAt === "string" ? value.createdAt : null,
  };
}

function parsePluginConfigObject(value: unknown): DenPluginConfigObject | null {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.title !== "string") return null;
  const objectType = parsePluginConfigObjectType(value.objectType);
  if (!objectType) return null;
  return {
    id: value.id,
    objectType,
    title: value.title,
    description: typeof value.description === "string" ? value.description : null,
    currentFileName: typeof value.currentFileName === "string" ? value.currentFileName : null,
    currentFileExtension: typeof value.currentFileExtension === "string" ? value.currentFileExtension : null,
    currentRelativePath: typeof value.currentRelativePath === "string" ? value.currentRelativePath : null,
    status: typeof value.status === "string" ? value.status : "active",
    updatedAt: typeof value.updatedAt === "string" ? value.updatedAt : null,
    latestVersion: parsePluginConfigObjectVersion(value.latestVersion),
  };
}

function parseExtensionSourceFormat(value: unknown): OpenWorkExtensionSourceFormat | null {
  switch (value) {
    case "agent-plugin":
    case "openwork-builtin":
    case "openwork-extension-manifest":
    case "claude-plugin":
    case "opencode-plugin":
    case "mcp-directory":
    case "manual":
      return value;
    default:
      return null;
  }
}

function parseExtensionSourceOrigin(value: unknown): OpenWorkExtensionSource["origin"] | undefined {
  switch (value) {
    case "builtin":
    case "den":
    case "workspace":
    case "local":
      return value;
    default:
      return undefined;
  }
}

function parseExtensionSource(value: unknown): OpenWorkExtensionSource | null {
  if (!isRecord(value) || typeof value.trusted !== "boolean") return null;
  const format = parseExtensionSourceFormat(value.format);
  if (!format) return null;
  const origin = parseExtensionSourceOrigin(value.origin);
  return {
    format,
    trusted: value.trusted,
    ...(origin ? { origin } : {}),
    ...(typeof value.reference === "string" ? { reference: value.reference } : {}),
  };
}

function parseStringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) return undefined;
  return value;
}

function parseExtensionResourceType(value: unknown): OpenWorkExtensionResourceType | null {
  switch (value) {
    case "skill":
    case "agent":
    case "command":
    case "tool":
    case "mcp":
    case "opencode-plugin":
    case "provider":
    case "hook":
    case "context":
    case "secret":
    case "file":
    case "local-service":
    case "native-binary":
      return value;
    default:
      return null;
  }
}

function parseExtensionLocalCommandRef(value: unknown): OpenWorkExtensionResource["localCommandRef"] | undefined {
  switch (value) {
    case "openwork.uiMcp":
      return value;
    default:
      return undefined;
  }
}

function parseExtensionResource(value: unknown): OpenWorkExtensionResource | null {
  if (!isRecord(value) || typeof value.id !== "string") return null;
  const type = parseExtensionResourceType(value.type);
  if (!type) return null;
  const command = parseStringList(value.command);
  const localCommandRef = parseExtensionLocalCommandRef(value.localCommandRef);
  return {
    type,
    id: value.id,
    ...(typeof value.label === "string" ? { label: value.label } : {}),
    ...(typeof value.description === "string" ? { description: value.description } : {}),
    ...(typeof value.path === "string" ? { path: value.path } : {}),
    ...(command ? { command } : {}),
    ...(typeof value.envKey === "string" ? { envKey: value.envKey } : {}),
    ...(typeof value.packageName === "string" ? { packageName: value.packageName } : {}),
    ...(typeof value.providerId === "string" ? { providerId: value.providerId } : {}),
    ...(typeof value.mcpServerName === "string" ? { mcpServerName: value.mcpServerName } : {}),
    ...(localCommandRef ? { localCommandRef } : {}),
    ...(typeof value.required === "boolean" ? { required: value.required } : {}),
  };
}

function parseExtensionContributionType(value: unknown): OpenWorkExtensionContributionType | null {
  switch (value) {
    case "settings-panel":
    case "setup-instructions":
    case "composer-prompt":
    case "session-side-panel":
    case "session-rail-item":
    case "control-actions":
    case "server-route":
    case "native-capability":
    case "test-action":
      return value;
    default:
      return null;
  }
}

function parseExtensionContributionLocation(value: unknown): OpenWorkExtensionContribution["location"] | undefined {
  switch (value) {
    case "settings-detail":
    case "composer":
    case "session-right-pane":
    case "session-rail":
    case "server":
    case "native":
      return value;
    default:
      return undefined;
  }
}

function parseExtensionContribution(value: unknown): OpenWorkExtensionContribution | null {
  if (!isRecord(value)) return null;
  const type = parseExtensionContributionType(value.type);
  if (!type) return null;
  const location = parseExtensionContributionLocation(value.location);
  return {
    type,
    ...(typeof value.ref === "string" ? { ref: value.ref } : {}),
    ...(typeof value.label === "string" ? { label: value.label } : {}),
    ...(typeof value.description === "string" ? { description: value.description } : {}),
    ...(typeof value.prompt === "string" ? { prompt: value.prompt } : {}),
    ...(location ? { location } : {}),
  };
}

function parseExtensionSetup(value: unknown): OpenWorkExtensionSetup | undefined {
  if (!isRecord(value)) return undefined;
  const requiredEnv = parseStringList(value.requiredEnv);
  return {
    ...(typeof value.instructions === "string" ? { instructions: value.instructions } : {}),
    ...(typeof value.primaryCta === "string" ? { primaryCta: value.primaryCta } : {}),
    ...(typeof value.secondaryCta === "string" ? { secondaryCta: value.secondaryCta } : {}),
    ...(requiredEnv ? { requiredEnv } : {}),
    ...(typeof value.testActionRef === "string" ? { testActionRef: value.testActionRef } : {}),
  };
}

function parseReloadReason(value: unknown): ReloadReason | null {
  switch (value) {
    case "plugins":
    case "skills":
    case "mcp":
    case "config":
    case "agents":
    case "commands":
      return value;
    default:
      return null;
  }
}

function parseReloadReasons(value: unknown): ReloadReason[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const reasons = value.flatMap((item) => {
    const reason = parseReloadReason(item);
    return reason ? [reason] : [];
  });
  return reasons.length === value.length ? reasons : undefined;
}

function parseExtensionLifecycle(value: unknown): OpenWorkExtensionLifecycle | undefined {
  if (!isRecord(value)) return undefined;
  const reload = parseReloadReasons(value.reload);
  const detection = parseStringList(value.detection);
  return {
    ...(reload ? { reload } : {}),
    ...(detection ? { detection } : {}),
  };
}

function parseExtensionPlatform(value: unknown): OpenWorkExtensionManifest["platform"] | undefined {
  if (!Array.isArray(value)) return undefined;
  const platforms = value.flatMap((item) => {
    switch (item) {
      case "darwin":
      case "linux":
      case "windows":
      case "web":
        return [item];
      default:
        return [];
    }
  });
  return platforms.length === value.length ? platforms : undefined;
}

function parseOpenWorkExtensionManifest(value: unknown): OpenWorkExtensionManifest | null {
  if (
    !isRecord(value) ||
    value.schemaVersion !== 1 ||
    typeof value.id !== "string" ||
    typeof value.name !== "string" ||
    typeof value.description !== "string" ||
    !Array.isArray(value.resources)
  ) {
    return null;
  }
  const source = parseExtensionSource(value.source);
  if (!source) return null;
  const resources = value.resources.flatMap((entry) => {
    const resource = parseExtensionResource(entry);
    return resource ? [resource] : [];
  });
  if (resources.length !== value.resources.length) return null;
  const contributions = Array.isArray(value.contributions)
    ? value.contributions.flatMap((entry) => {
        const contribution = parseExtensionContribution(entry);
        return contribution ? [contribution] : [];
      })
    : undefined;
  if (Array.isArray(value.contributions) && contributions?.length !== value.contributions.length) return null;
  const setup = parseExtensionSetup(value.setup);
  const lifecycle = parseExtensionLifecycle(value.lifecycle);
  const platform = parseExtensionPlatform(value.platform);
  if (Array.isArray(value.platform) && !platform) return null;
  return {
    schemaVersion: 1,
    id: value.id,
    name: value.name,
    description: value.description,
    source,
    ...(isRecord(value.icon)
      ? { icon: {
          ...(typeof value.icon.src === "string" ? { src: value.icon.src } : {}),
          ...(typeof value.icon.simpleIconSlug === "string" ? { simpleIconSlug: value.icon.simpleIconSlug } : {}),
        } }
      : {}),
    ...(isRecord(value.composer) && typeof value.composer.prompt === "string" ? { composer: { prompt: value.composer.prompt } } : {}),
    ...(setup ? { setup } : {}),
    resources,
    ...(contributions ? { contributions } : {}),
    ...(lifecycle ? { lifecycle } : {}),
    ...(typeof value.defaultEnabled === "boolean" ? { defaultEnabled: value.defaultEnabled } : {}),
    ...(typeof value.defaultHidden === "boolean" ? { defaultHidden: value.defaultHidden } : {}),
    ...(platform ? { platform } : {}),
  };
}

function parseDenExtensionProjection(value: unknown): DenOrgExtensionProjection | null {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.name !== "string") return null;
  const sourceFormat = parseExtensionSourceFormat(value.sourceFormat);
  if (!sourceFormat) return null;
  return {
    id: value.id,
    name: value.name,
    description: typeof value.description === "string" ? value.description : null,
    sourceFormat,
    manifest: parseOpenWorkExtensionManifest(value.manifest),
  };
}

function parsePluginCloudReadinessState(value: unknown): DenPluginCloudReadinessState | null {
  switch (value) {
    case "ready":
    case "needs_signin":
    case "needs_admin_setup":
    case "desktop_only":
    case "not_synced":
      return value;
    default:
      return null;
  }
}

function parsePluginCloudReadinessConnection(value: unknown): DenPluginCloudReadinessConnection | null {
  if (!isRecord(value) || typeof value.name !== "string" || typeof value.url !== "string") return null;
  if (value.id !== null && typeof value.id !== "string") return null;
  const credentialMode = value.credentialMode === "shared" || value.credentialMode === "per_member"
    ? value.credentialMode
    : undefined;
  return {
    id: value.id,
    name: value.name,
    url: value.url,
    ...(typeof value.configObjectId === "string" ? { configObjectId: value.configObjectId } : {}),
    ...(typeof value.serverName === "string" ? { serverName: value.serverName } : {}),
    ...(credentialMode ? { credentialMode } : {}),
    ...(typeof value.connectedForMe === "boolean" ? { connectedForMe: value.connectedForMe } : {}),
  };
}

function parsePluginCloudReadiness(value: unknown): DenPluginCloudReadiness | null {
  if (!isRecord(value) || typeof value.hasInstructional !== "boolean" || !Array.isArray(value.connections)) return null;
  const state = parsePluginCloudReadinessState(value.state);
  if (!state) return null;
  return {
    state,
    hasInstructional: value.hasInstructional,
    connections: value.connections.flatMap((entry) => {
      const connection = parsePluginCloudReadinessConnection(entry);
      return connection ? [connection] : [];
    }),
  };
}

function parseOrgPlugin(value: unknown): DenOrgPlugin | null {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.name !== "string") return null;
  const counts = isRecord(value.componentCounts)
    ? Object.fromEntries(
        Object.entries(value.componentCounts).filter((entry): entry is [string, number] =>
          typeof entry[0] === "string" && typeof entry[1] === "number" && Number.isFinite(entry[1]) && entry[1] >= 0,
        ),
      )
    : {};
  return {
    id: value.id,
    name: value.name,
    description: typeof value.description === "string" ? value.description : null,
    status: typeof value.status === "string" ? value.status : "active",
    memberCount: typeof value.memberCount === "number" && Number.isFinite(value.memberCount) ? value.memberCount : 0,
    updatedAt: typeof value.updatedAt === "string" ? value.updatedAt : null,
    componentCounts: counts,
    extension: parseDenExtensionProjection(value.extension),
    ...(value.cloudReadiness === undefined ? {} : { cloudReadiness: parsePluginCloudReadiness(value.cloudReadiness) ?? undefined }),
  };
}

function parseOrgMarketplace(value: unknown): DenOrgMarketplace | null {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.name !== "string") return null;
  return {
    id: value.id,
    name: value.name,
    description: typeof value.description === "string" ? value.description : null,
    status: typeof value.status === "string" ? value.status : "active",
    pluginCount: typeof value.pluginCount === "number" && Number.isFinite(value.pluginCount) ? value.pluginCount : 0,
    updatedAt: typeof value.updatedAt === "string" ? value.updatedAt : null,
  };
}

function parsePluginMembership(value: unknown): DenPluginMembership | null {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.pluginId !== "string" || typeof value.configObjectId !== "string") {
    return null;
  }
  const configObject = parsePluginConfigObject(value.configObject);
  return {
    id: value.id,
    pluginId: value.pluginId,
    configObjectId: value.configObjectId,
    ...(configObject ? { configObject } : {}),
  };
}

function getOrgMarketplaces(payload: unknown): DenOrgMarketplace[] {
  if (!isRecord(payload) || !Array.isArray(payload.items)) return [];
  return payload.items.flatMap((item) => {
    const marketplace = parseOrgMarketplace(item);
    return marketplace ? [marketplace] : [];
  });
}

function getOrgMarketplaceResolved(payload: unknown): DenOrgMarketplaceResolved | null {
  if (!isRecord(payload) || !isRecord(payload.item)) return null;
  const marketplace = parseOrgMarketplace(payload.item.marketplace);
  if (!marketplace || !Array.isArray(payload.item.plugins)) return null;
  return {
    marketplace,
    plugins: payload.item.plugins.flatMap((item) => {
      const plugin = parseOrgPlugin(item);
      return plugin ? [plugin] : [];
    }),
  };
}

function getOrgPluginResolved(plugin: DenOrgPlugin, payload: unknown): DenOrgPluginResolved {
  const memberships = isRecord(payload) && Array.isArray(payload.items)
    ? payload.items.flatMap((item) => {
        const membership = parsePluginMembership(item);
        return membership ? [membership] : [];
      })
    : [];
  return { plugin, memberships };
}

function hasModeledObjectType(value: unknown): boolean {
  return !isRecord(value) || typeof value.objectType !== "string" || parsePluginConfigObjectType(value.objectType) !== null;
}

function getAssignedMarketplaceCapabilities(payload: unknown): DenAssignedMarketplaceCapability[] {
  if (!isRecord(payload) || !Array.isArray(payload.items)) return [];
  return payload.items.flatMap((item) => {
    if (
      !isRecord(item)
      || typeof item.configObjectId !== "string"
      || (item.marketplaceId !== null && typeof item.marketplaceId !== "string")
      || typeof item.objectType !== "string"
      || typeof item.pluginId !== "string"
    ) {
      return [];
    }
    const objectType = parsePluginConfigObjectType(item.objectType);
    return objectType ? [{
      configObjectId: item.configObjectId,
      marketplaceId: item.marketplaceId,
      objectType,
      pluginId: item.pluginId,
    }] : [];
  });
}

function getMeLibraryPlugins(payload: unknown): DenMeLibraryPlugin[] {
  if (!isRecord(payload) || !Array.isArray(payload.items)) return [];
  return payload.items.flatMap((item) => {
    if (!isRecord(item) || item.type !== "plugin" || typeof item.id !== "string" || typeof item.name !== "string") {
      return [];
    }
    return [{
      id: item.id,
      name: item.name,
      description: typeof item.description === "string" ? item.description : null,
    }];
  });
}

export function parseDenOpenWorkWebAccess(payload: unknown): DenOpenWorkWebAccess | null {
  if (!isRecord(payload) || !isRecord(payload.billing)) return null;
  const stripe = payload.billing.stripe;
  if (!isRecord(stripe) || !isRecord(stripe.web)) return null;

  const web = stripe.web;
  const accessSource: DenOpenWorkWebAccessSource | undefined =
    web.accessSource === "subscription" || web.accessSource === "complimentary"
      ? web.accessSource
      : web.accessSource === null
        ? null
        : undefined;
  if (
    typeof web.hasAccess !== "boolean"
    || accessSource === undefined
    || web.hasAccess !== (accessSource !== null)
    || (accessSource === "subscription" && web.hasEligibleSubscription !== true)
    || (accessSource === "complimentary" && web.complimentaryAccess !== true)
  ) {
    return null;
  }

  return {
    hasAccess: web.hasAccess,
    accessSource,
    memberHasAccess: web.hasAccess && web.memberHasAccess !== false,
    ...(typeof web.memberCanChat === "boolean" && { memberCanChat: web.memberCanChat }),
    ...(typeof web.chatReady === "boolean" && { chatReady: web.chatReady }),
  };
}

export const resolveFetch = (url: string): FetchLike => {
  if (!isDesktopRuntime()) return globalThis.fetch;
  try {
    if (typeof window !== "undefined" && new URL(url).origin === window.location.origin) {
      return desktopFetch;
    }
  } catch {
  }
  return (input, init) => desktopFetchViaMain(input, init);
};

type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

type DenRequestOptions = {
  method?: string;
  cache?: RequestCache;
  credentials?: RequestCredentials;
  redirect?: "error";
  cancellable?: boolean;
  token?: string | null;
  body?: unknown;
  timeoutMs?: number;
  organizationId?: string | null;
  automationModelAttentionCapable?: boolean;
  browserUploadPermissionsCapable?: boolean;
  signal?: AbortSignal;
  unobserved?: boolean;
  explainFailure?: boolean;
};

async function fetchWithTimeout(fetchImpl: FetchLike, url: string, init: RequestInit, timeoutMs: number, onTimeout?: () => void) {
  if (isOpenworkGatewayRuntime() && !isDesktopRuntime() && (init.method ?? "GET").toUpperCase() === "GET") {
    init = { ...init, signal: webReadSignal(init.signal) };
  }
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return fetchImpl(url, init);
  }

  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const signal = controller?.signal;
  const initWithSignal = signal && !init.signal
    ? { ...init, signal }
    : signal && init.signal && typeof AbortSignal.any === "function"
      ? { ...init, signal: AbortSignal.any([init.signal, signal]) }
      : init;

  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => {
      onTimeout?.();
      try {
        controller?.abort();
      } catch {
      }
      reject(new Error("Request timed out."));
    }, timeoutMs);
  });

  try {
    return await Promise.race([fetchImpl(url, initWithSignal), timeoutPromise]);
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
}

const FEATURE_USAGE_FLUSH_MS = 2_000;
const reportedFeatureUsage = new Set<string>();
const pendingFeatureUsage = new Set<string>();
let featureUsageTimer: ReturnType<typeof setTimeout> | null = null;

function flushFeatureUsage() {
  featureUsageTimer = null;
  const features = [...pendingFeatureUsage];
  pendingFeatureUsage.clear();
  const settings = readDenSettings();
  const token = settings.authToken?.trim() ?? "";
  const orgId = settings.activeOrgId?.trim() ?? "";
  if (features.length === 0) return;
  if (!token || !orgId) {
    for (const key of features) reportedFeatureUsage.delete(key);
    return;
  }
  void createDenClient({ ...settings, token }).reportFeatureUsage(orgId, features).catch(() => {
  });
}

export function markFeatureUsed(key: string): void {
  if (reportedFeatureUsage.has(key)) return;
  reportedFeatureUsage.add(key);
  pendingFeatureUsage.add(key);
  featureUsageTimer ??= setTimeout(flushFeatureUsage, FEATURE_USAGE_FLUSH_MS);
}

async function requestJsonRaw<T>(
  input: string | DenBaseUrls,
  path: string,
  options: DenRequestOptions = {},
): Promise<RawJsonResponse<T>> {
  const baseUrls = typeof input === "string" ? resolveDenBaseUrls(input) : input;
  const url = `${resolveRequestBaseUrl(baseUrls, path)}${path}`;
  const headers: Record<string, string> = { Accept: "application/json" };
  const token = options.token?.trim() ?? "";
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  const organizationId = options.organizationId?.trim() ?? "";
  if (organizationId) {
    headers[ORG_SCOPE_HEADER] = organizationId;
    headers[ORG_PROXY_HEADER] = organizationId;
  }
  if (options.browserUploadPermissionsCapable) {
    headers["X-OpenWork-Browser-Upload-Permissions"] = "1";
  }
  if (path === "/v1/me/desktop-config") {
    headers["X-OpenWork-Sandbox-Only"] = "1";
    headers["X-OpenWork-Sandbox-Modes"] = "1";
  }
  if (options.automationModelAttentionCapable) {
    headers[AUTOMATION_MODEL_ATTENTION_CAPABILITY_HEADER] = AUTOMATION_MODEL_ATTENTION_CAPABILITY;
    headers[AUTOMATION_SCHEDULE_KINDS_HEADER] = AUTOMATION_SCHEDULE_KINDS.join(",");
  }
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
  }

  const send = async (onTimeout?: () => void): Promise<RawJsonResponse<T>> => {
    const response = await fetchWithTimeout(
      resolveFetch(url),
      url,
      {
        method: options.method ?? "GET",
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        credentials: options.credentials ?? "include",
        ...(options.redirect ? { redirect: options.redirect } : {}),
        ...(options.cancellable ? { cancellable: true } : {}),
        ...(options.cache ? { cache: options.cache } : {}),
        ...(options.signal ? { signal: options.signal } : {}),
      },
      options.timeoutMs ?? DEFAULT_DEN_TIMEOUT_MS,
      onTimeout,
    );

    const text = await response.text();
    let json: T | null = null;
    try {
      json = text ? (JSON.parse(text) as T) : null;
    } catch {
      json = null;
    }
    const retryAfter = response.ok ? "" : response.headers?.get("Retry-After")?.trim() ?? "";
    return { ok: response.ok, status: response.status, json, ...(/^\d{1,6}$/.test(retryAfter) ? { retryAfterSeconds: Number(retryAfter) } : {}) };
  };
  return options.unobserved ? send() : observeDenRequest(send);
}

async function requestJson<T>(
  input: string | DenBaseUrls,
  path: string,
  options: DenRequestOptions = {},
): Promise<T> {
  const raw = await requestJsonRaw<T>(input, path, options);
  if (!raw.ok) {
    const payload = raw.json;
    const code = isRecord(payload) && typeof payload.error === "string" ? payload.error : "request_failed";
    const message = getErrorMessage(payload, `Request failed with ${raw.status}.`);
    const error = new DenApiError(raw.status, code, message, isRecord(payload) ? payload.details : undefined);
    if (isRecord(payload) && typeof payload.retryable === "boolean") error.retryable = payload.retryable;
    if (raw.retryAfterSeconds !== undefined) error.retryAfterSeconds = raw.retryAfterSeconds;
    throw error;
  }
  return raw.json as T;
}

function isComputerTerminalApiUrl(value: string): boolean {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  if (url.username || url.password || /[?#]/.test(value)) return false;
  const loopback = url.hostname === "localhost" || url.hostname === "[::1]" || /^127(?:\.\d{1,3}){3}$/.test(url.hostname);
  return url.protocol === "https:" || (url.protocol === "http:" && loopback);
}

export type TerminalClientRequest = {
  computerId: string;
  code: string;
  after: number;
  action?: "open" | "input" | "resize" | "close" | "detach";
  data?: string;
  cols?: number;
  rows?: number;
};

export async function requestComputerTerminal(body: TerminalClientRequest | undefined, signal?: AbortSignal): Promise<unknown> {
  signal?.throwIfAborted();
  const settings = readDenSettings();
  const { authToken: token, activeOrgId: organizationId, apiBaseUrl, baseUrl } = settings;
  const sessionOrigin = readStoredDenSessionOrigin();
  if (!token || !organizationId || !organizationIdPattern.test(organizationId) || readOrgSelectionPending().pending
    || (sessionOrigin && sessionOrigin !== denOriginComparisonKey(baseUrl))) {
    throw new DenApiError(401, "session_required", "Sign in to a Den organization to use computer terminals.");
  }
  if (!apiBaseUrl || !isComputerTerminalApiUrl(apiBaseUrl)) {
    throw new Error("Computer terminals require an HTTPS or loopback Den API.");
  }

  const requireCurrentSession = () => {
    signal?.throwIfAborted();
    if (!isDenSessionSnapshotCurrent(settings) || readOrgSelectionPending().pending) {
      throw new DOMException("Your Den sign-in or organization changed.", "AbortError");
    }
  };
  const path = body === undefined ? "/v1/computer-terminals" : "/v1/computer-terminals/client";
  const response = await requestJsonRaw<unknown>({ baseUrl, apiBaseUrl }, path, {
    method: body === undefined ? "GET" : "POST",
    body,
    token,
    organizationId,
    cache: "no-store",
    credentials: "omit",
    redirect: "error",
    cancellable: true,
    unobserved: true,
    signal,
  }).catch(() => {
    requireCurrentSession();
    throw new Error("Could not reach Den for the computer terminal request.");
  });
  requireCurrentSession();
  if (!response.ok) {
    throw new DenApiError(response.status, "computer_terminal_request_failed", `Computer terminal request failed (${response.status}).`);
  }
  return response.json;
}

async function requestBinary(
  input: string | DenBaseUrls,
  path: string,
  options: DenRequestOptions = {},
): Promise<Response> {
  const baseUrls = typeof input === "string" ? resolveDenBaseUrls(input) : input;
  const url = `${resolveRequestBaseUrl(baseUrls, path)}${path}`;
  const headers: Record<string, string> = {};
  const token = options.token?.trim() ?? "";
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  const organizationId = options.organizationId?.trim() ?? "";
  if (organizationId) {
    headers[ORG_SCOPE_HEADER] = organizationId;
    headers[ORG_PROXY_HEADER] = organizationId;
  }
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  const send = async (onTimeout?: () => void) => fetchWithTimeout(
    resolveFetch(url),
    url,
    {
      method: options.method ?? "GET",
      headers,
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      credentials: "include",
      cache: "no-store",
      ...(options.redirect ? { redirect: options.redirect } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
    },
    options.timeoutMs ?? DEFAULT_DEN_TIMEOUT_MS,
    onTimeout,
  );
  const response = options.unobserved ? await send() : await observeDenRequest(send);
  if (!response.ok) {
    const payload: unknown = options.explainFailure ? await response.json().catch(() => null) : null;
    const code = isRecord(payload) && typeof payload.error === "string" ? payload.error : "request_failed";
    throw new DenApiError(response.status, code, getErrorMessage(payload, `Request failed with ${response.status}.`));
  }
  return response;
}

const organizationIdPattern = /^org_[0-7][0-9a-hjkmnp-tv-z]{25}$/;
const organizationContextSchema = z.looseObject({
  view: z.literal("settings").optional(),
  orgMode: z.enum(["multi_org", "single_org"]).optional(),
  organization: z.looseObject({ id: z.string().regex(organizationIdPattern), name: z.string().min(1), slug: z.string().min(1) }),
  currentMember: z.looseObject({
    id: z.string().min(1), userId: z.string().min(1), role: z.string().min(1), isOwner: z.boolean(), permissions: z.array(z.string()),
  }),
  features: z.record(z.string(), z.boolean()),
  capabilities: z.record(z.string(), z.unknown()),
  deploymentCapabilities: z.record(z.string(), z.unknown()),
  members: z.array(z.unknown()).optional(),
  teams: z.array(z.unknown()).optional(),
  invitations: z.array(z.unknown()).optional(),
});

export type DenOrganizationContext = z.infer<typeof organizationContextSchema>;
type OrganizationView = "settings" | "full";
type OrganizationRead = {
  organizationId: string;
  representation: OrganizationView;
  signal?: AbortSignal;
};
type OrganizationRequest = DenBaseUrls & OrganizationRead & {
  token: string | null;
  controller: AbortController;
  readers: number;
  promise: Promise<unknown>;
};

const organizationReads = new Set<OrganizationRequest>();
const organizationFeatureContexts = new WeakMap<Record<string, boolean>, {
  context: DenOrganizationContext;
  matches: (settings: DenSettings) => boolean;
}>();

export function getOrganizationFeatureContext(features: Record<string, boolean> | undefined, settings: DenSettings) {
  const source = features && organizationFeatureContexts.get(features);
  return source?.matches(settings) ? source.context : null;
}

function parseOrganizationContext(payload: unknown, orgId: string, representation: OrganizationView) {
  const result = organizationContextSchema.safeParse(payload);
  if (!result.success || result.data.organization.id !== orgId) return null;
  if (representation === "full") {
    return result.data.view || !result.data.members || !result.data.teams || !result.data.invitations ? null : result.data;
  }
  const { members, teams, invitations, organization: { owner, ...organization }, ...context } = result.data;
  return { ...context, organization, view: "settings" } satisfies DenOrganizationContext;
}

async function readOrganizationPayload(baseUrls: DenBaseUrls, token: string | null, input: OrganizationRead) {
  const { organizationId, representation, signal } = input;
  signal?.throwIfAborted();
  const pending = Array.from(organizationReads).find(read =>
    read.baseUrl === baseUrls.baseUrl && read.apiBaseUrl === baseUrls.apiBaseUrl && read.token === token
    && read.organizationId === organizationId && !read.controller.signal.aborted
    && read.representation === representation);
  const start = (): OrganizationRequest => {
    const controller = new AbortController();
    const options = { token, organizationId, cache: "no-store", redirect: "error", signal: controller.signal } satisfies DenRequestOptions;
    const full = () => requestJson<unknown>(baseUrls, "/v1/org", options);
    const promise = representation === "full" ? full() :
      requestJson<unknown>(baseUrls, "/v1/org?view=settings", options).catch(error => {
        if (error instanceof DenApiError && error.status === 400 && !controller.signal.aborted) return full();
        throw error;
      });
    const request = { ...baseUrls, token, organizationId, representation, controller, promise, readers: 0 };
    organizationReads.add(request);
    const finish = () => organizationReads.delete(request);
    void promise.then(finish, finish);
    return request;
  };
  const read = pending ?? start();
  read.readers++;
  let aborted: (() => void) | undefined;
  try {
    if (!signal) return await read.promise;
    return await Promise.race([read.promise, new Promise<never>((_, reject) => {
      aborted = () => reject(signal.reason);
      signal.addEventListener("abort", aborted, { once: true });
      if (signal.aborted) aborted();
    })]);
  } finally {
    if (aborted) signal?.removeEventListener("abort", aborted);
    if (--read.readers === 0 && signal?.aborted) read.controller.abort();
  }
}

const organizationResources = new Set([
  "agent-permissions", "api-keys", "app-version", "artifact-views", "audit", "automation-runs", "automations", "billing",
  "cloud-coding", "computers", "config-blobs", "config-objects", "connector-accounts", "connector-instances", "connectors",
  "desktop-policies", "gateway", "inference", "inference-providers", "invitations", "library-usage", "llm-provider-catalog",
  "llm-providers", "managed-deployments", "marketplaces", "mcp-apps", "mcp-connections", "members", "oauth-providers",
  "org", "permissions", "plugins", "remote-devices", "resolved-plugins", "scim", "sso", "teams", "telemetry", "tool-activity",
  "workbot-usage", "workflow-runs", "workflows",
]);

function organizationRequestTarget(baseUrls: DenBaseUrls, path: string, method: string) {
  const pathname = path.split("?")[0];
  const normalized = new URL(path, baseUrls.apiBaseUrl);
  const extraRead = method === "GET" && ["/health", "/v1/me/library"].includes(pathname);
  if ((!extraRead && (!path.startsWith("/v1/") || !organizationResources.has(pathname.split("/")[2]))) || pathname !== normalized.pathname
    || /[\\#\u0000-\u001f]/.test(path) || /%(?:2f|5c)/i.test(pathname)
    || !["GET", "POST", "PATCH", "PUT", "DELETE"].includes(method)
    || (pathname === "/v1/org" && !["GET", "PATCH", "DELETE"].includes(method))
    || (pathname === "/v1/app-version" && method !== "GET")) {
    throw new Error("Unsupported organization request.");
  }
  if (pathname === "/v1/billing" && method === "GET") normalized.searchParams.set("includePortalUrl", "false");
  return { url: baseUrls.apiBaseUrl + pathname + normalized.search, pathname };
}

function organizationHeaders(organizationId: string, token: string, pathname: string, init: RequestInit) {
  const requested = new Headers(init.headers);
  for (const name of [ORG_SCOPE_HEADER, ORG_PROXY_HEADER]) {
    if (requested.has(name) && requested.get(name) !== organizationId) throw new Error("Organization changed.");
  }
  const headers = new Headers();
  for (const name of ["Accept", "Content-Type", "X-OpenWork-Audit-Correlation"]) {
    const value = requested.get(name);
    if (value) headers.set(name, value);
  }
  if (pathname === "/v1/app-version" || pathname === "/health") return headers;
  headers.set("Authorization", "Bearer " + token);
  headers.set(ORG_SCOPE_HEADER, organizationId);
  headers.set(ORG_PROXY_HEADER, organizationId);
  if (pathname === "/v1/agent-permissions" || pathname.startsWith("/v1/agent-permissions/")) {
    for (const header of ["X-OpenWork-Browser-Upload-Permissions", "X-OpenWork-File-Send-Permissions",
      AGENT_SANDBOX_ONLY_CAPABILITY_HEADER, AGENT_SANDBOX_MODES_CAPABILITY_HEADER,
      AGENT_PRIVATE_VALUES_CAPABILITY_HEADER, PRIVATE_VALUE_LAYERS_CAPABILITY_HEADER, AGENT_MCP_SKILLS_CAPABILITY_HEADER]) {
      headers.set(header, "1");
    }
  }
  return headers;
}

async function billingWithoutPortal(response: Response) {
  const payload: unknown = await response.json();
  const billing = isRecord(payload) && isRecord(payload.billing) ? payload.billing : null;
  if (billing && isRecord(billing.stripe)) {
    billing.stripe.portalUrl = null;
    if (isRecord(billing.stripe.web)) billing.stripe.web.portalUrl = null;
  }
  return Response.json(payload, { status: response.status, headers: { "Cache-Control": "private, no-store" } });
}

async function ensureActiveOrganization(
  baseUrls: DenBaseUrls,
  token: string | null,
  input: { organizationId?: string | null; organizationSlug?: string | null },
) {
  const organizationId = input.organizationId?.trim() ?? "";
  const organizationSlug = input.organizationSlug?.trim() ?? "";
  if (!token || (!organizationId && !organizationSlug)) {
    return;
  }

  await requestJson<unknown>(baseUrls, "/v1/me/active-organization", {
    method: "POST",
    token,
    body: {
      organizationId: organizationId || undefined,
      organizationSlug: organizationSlug || undefined,
    },
  });
}

export function createDenClient(options: {
  baseUrl: string;
  apiBaseUrl?: string | null;
  token?: string | null;
  requireCompleteInventory?: boolean;
}) {
  const baseUrls = resolveDenClientBaseUrls(options);
  const token = options.token?.trim() ?? null;

  async function readEvents(path: string, orgId: string, signal: AbortSignal, onEvent: (event: string, payload: unknown) => void) {
    const headers = {
      Accept: "text/event-stream",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      [ORG_SCOPE_HEADER]: orgId.trim(),
      [ORG_PROXY_HEADER]: orgId.trim(),
    };
    const response = await fetch(`${resolveRequestBaseUrl(baseUrls, path)}${path}`, {
      method: "GET", headers, signal, cache: "no-store", redirect: "error",
    });
    if (!response.ok || !response.body) {
      throw new DenApiError(response.status, "stream_failed", `Event stream returned ${response.status}`);
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let eventType = "";
    let dataLines: string[] = [];
    try {
      while (!signal.aborted) {
        const chunk = await reader.read();
        if (chunk.done || signal.aborted) break;
        buffer += decoder.decode(chunk.value, { stream: true });
        for (;;) {
          const newline = buffer.indexOf("\n");
          if (newline < 0) break;
          const line = buffer.slice(0, newline).replace(/\r$/, "");
          buffer = buffer.slice(newline + 1);
          if (line === "") {
            if (dataLines.length > 0) {
              try { onEvent(eventType, JSON.parse(dataLines.join("\n"))); } catch {}
            }
            eventType = "";
            dataLines = [];
          } else if (line.startsWith("event:")) {
            eventType = line.slice(6).trim();
          } else if (line.startsWith("data:")) {
            dataLines.push(line.slice(5).replace(/^ /, ""));
          }
        }
      }
    } finally {
      void reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  }

  function verifyInventory(payload: unknown, key: string, parsedCount: number, accept?: (item: unknown) => boolean) {
    if (!options.requireCompleteInventory) return;
    const rows = isRecord(payload) ? payload[key] : null;
    if (!Array.isArray(rows)
      || rows.filter(accept ?? (() => true)).length !== parsedCount
      || (isRecord(payload) && (payload.hasMore === true || payload.hasNextPage === true || Boolean(payload.nextCursor)))) {
      throw new DenApiError(502, "incomplete_inventory", "The resource inventory could not be verified.");
    }
  }

  function pluginResolvedFrom(plugin: DenOrgPlugin, payload: unknown): DenOrgPluginResolved {
    const resolved = getOrgPluginResolved(plugin, payload);
    verifyInventory(
      payload,
      "items",
      resolved.memberships.filter((item) => item.configObject).length,
      (item) => !isRecord(item) || hasModeledObjectType(item.configObject),
    );
    return resolved;
  }

  async function getPluginResolved(orgId: string, plugin: DenOrgPlugin): Promise<DenOrgPluginResolved> {
    const payload = await requestJson<unknown>(
      baseUrls,
      `/v1/plugins/${encodeURIComponent(plugin.id)}/resolved`,
      { method: "GET", token, organizationId: orgId },
    );
    return pluginResolvedFrom(plugin, payload);
  }

  function pluginResolvedFromBatch(plugin: DenOrgPlugin, payload: unknown): DenOrgPluginResolved {
    const failure = isRecord(payload) && isRecord(payload.failures) ? payload.failures[plugin.id] : null;
    if (isRecord(failure)) {
      const status = typeof failure.status === "number" ? failure.status : 500;
      const code = typeof failure.error === "string" ? failure.error : "request_failed";
      throw new DenApiError(status, code, getErrorMessage(failure, `Request failed with ${status}.`));
    }
    const body = isRecord(payload) && isRecord(payload.plugins) ? payload.plugins[plugin.id] : null;
    if (!isRecord(body)) {
      throw new DenApiError(502, "incomplete_inventory", "The resource inventory could not be verified.");
    }
    return pluginResolvedFrom(plugin, body);
  }

  return {
    baseUrls,

    async readOrganization(input: OrganizationRead): Promise<DenOrganizationContext> {
      if (!token || !organizationIdPattern.test(input.organizationId)) throw new Error("A verified organization is required.");
      const payload = await readOrganizationPayload(baseUrls, token, input);
      const context = parseOrganizationContext(payload, input.organizationId, input.representation);
      if (!context) throw new DenApiError(502, "invalid_organization", "The organization could not be verified.");
      return context;
    },

    async requestOrganization(organizationId: string, path: string, init: RequestInit = {}, timeoutMs?: number): Promise<Response> {
      if (!token || !organizationIdPattern.test(organizationId)) throw new Error("A verified organization is required.");
      const method = (init.method ?? "GET").toUpperCase();
      const { pathname, url } = organizationRequestTarget(baseUrls, path, method);
      const headers = organizationHeaders(organizationId, token, pathname, init);
      const duration = timeoutMs ?? (pathname.startsWith("/v1/config-blobs/") ? 120_000
        : pathname.startsWith("/v1/audit/") || pathname === "/v1/inference-providers/usage" ? 15_000 : DEFAULT_DEN_TIMEOUT_MS);
      const request = {
        method, headers, body: init.body, signal: init.signal, redirect: "error",
        ...(isDesktopRuntime() ? { cancellable: true } : {}),
        cache: pathname === "/v1/app-version" ? "default" : "no-store",
        credentials: pathname === "/v1/app-version" || pathname === "/health" ? "omit" : "include",
      } satisfies RequestInit;
      const response = await observeDenRequest(async onTimeout => {
        let timedOut = false;
        try {
          const stream = method === "GET" && pathname.startsWith("/v1/org/extensions/") && pathname.endsWith("/frames")
            && headers.get("accept") === "application/vnd.openwork.frames" && isDesktopRuntime() && hasDesktopStreamFetch();
          return await fetchWithTimeout(stream ? desktopStreamFetch : resolveFetch(url), url, request, duration, () => {
            timedOut = true;
            onTimeout();
          });
        } catch (error) {
          if (timedOut) throw new DOMException("Request timed out.", "TimeoutError");
          throw error;
        }
      });
      if (pathname === "/v1/billing" && method === "GET" && response.ok) return billingWithoutPortal(response);
      return response;
    },

    async setActiveOrganization(input: { organizationId?: string | null; organizationSlug?: string | null }): Promise<void> {
      await ensureActiveOrganization(baseUrls, token, input);
    },

    async signInEmail(email: string, password: string): Promise<DenAuthResult> {
      const payload = await requestJson<unknown>(baseUrls, "/api/auth/sign-in/email", {
        method: "POST",
        body: {
          email: email.trim(),
          password,
        },
      });
      return { user: getUser(payload), token: getToken(payload) };
    },


    async sendAccountVerificationCode(email: string) {
      await requestJson(baseUrls, "/api/auth/email-otp/send-verification-otp", {
        method: "POST", token, body: { email, type: "email-verification" },
      });
    },

    async verifyAccountEmail(email: string, otp: string) {
      await requestJson(baseUrls, "/api/auth/email-otp/verify-email", {
        method: "POST", token, body: { email, otp },
      });
    },

    async signOut() {
      await requestJson<unknown>(baseUrls, "/api/auth/sign-out", {
        method: "POST",
        token,
        body: {},
      });
    },

    async getSession(): Promise<DenUser> {
      const payload = await requestJson<unknown>(baseUrls, "/v1/me", {
        method: "GET",
        token,
      });
      const user = getUser(payload);
      if (!user) {
        throw new DenApiError(500, "invalid_session_payload", "Session response did not include a user.");
      }
      return user;
    },

    async reportDesktopStartup(
      report: DesktopStartupReport,
      options: { organizationId?: string | null; timeoutMs?: number } = {},
    ): Promise<number> {
      const response = await requestJsonRaw<unknown>(baseUrls, "/v1/diagnostics/desktop-startup", {
        method: "POST",
        token,
        body: report,
        organizationId: options.organizationId ?? null,
        timeoutMs: options.timeoutMs,
        unobserved: true,
      });
      return response.status;
    },

    async getAppVersionMetadata(): Promise<DenAppVersionMetadata> {
      const payload = await requestJson<unknown>(baseUrls, "/v1/app-version", {
        method: "GET",
      });
      const appVersionMetadata = getDenAppVersionMetadata(payload);
      if (!appVersionMetadata) {
        throw new DenApiError(500, "invalid_app_version_payload", "App version response was missing version details.");
      }
      return appVersionMetadata;
    },

    async setPersonalChatModel(orgId: string, model: DefaultModelChoice | null) {
      return personalChatModelSchema.parse(await requestJson<unknown>(baseUrls, "/v1/me/chat-model", {
        method: "PUT", token, organizationId: orgId, body: { model },
      }));
    },

    async getDesktopConfig(orgId?: string | null): Promise<DenDesktopConfig> {
      const payload = await requestJson<unknown>(baseUrls, "/v1/me/desktop-config", {
        method: "GET",
        token,
        organizationId: orgId,
        browserUploadPermissionsCapable: true,
      });
      return normalizeDenDesktopConfig(payload);
    },

    async getResourceSnapshot(orgId?: string | null): Promise<DenResourceSnapshot> {
      const payload = await requestJson<unknown>(baseUrls, "/v1/resources", {
        method: "GET",
        token,
        organizationId: orgId,
      });
      const snapshot = normalizeDenResourceSnapshot(payload);
      if (!snapshot) {
        throw new DenApiError(500, "invalid_resource_snapshot_payload", "Resource snapshot response was invalid.");
      }
      return snapshot;
    },

    async exchangeDesktopHandoff(grant: string): Promise<DenDesktopHandoffExchange> {
      const payload = await requestJson<unknown>(baseUrls, "/v1/auth/desktop-handoff/exchange", {
        method: "POST",
        body: { grant },
      });
      return {
        user: getUser(payload),
        token: getToken(payload),
        organization: getExchangeOrganization(payload),
        connectEnabled: getExchangeConnectEnabled(payload),
      };
    },

    async listOrgs(): Promise<{ orgs: DenOrgSummary[]; activeOrgId: string | null; activeOrgSlug: string | null; defaultOrgId: string | null }> {
      const payload = await requestJson<unknown>(baseUrls, "/v1/me/orgs", {
        method: "GET",
        token,
      });

      const activeOrgId = isRecord(payload) && typeof payload.activeOrgId === "string"
        ? payload.activeOrgId
        : null;
      const activeOrgSlug = isRecord(payload) && typeof payload.activeOrgSlug === "string"
        ? payload.activeOrgSlug
        : null;

      return {
        orgs: getOrgList(payload),
        activeOrgId,
        activeOrgSlug,
        defaultOrgId: activeOrgId,
      };
    },

    async getActivation(orgId: string): Promise<ActivationState | null> {
      try {
        return activationStateSchema.parse(await requestJson<unknown>(baseUrls, "/v1/me/activation", { method: "GET", token, organizationId: orgId }));
      } catch (error) {
        if (error instanceof DenApiError && error.status === 404) return null;
        throw error;
      }
    },

    async recordActivationEvent(orgId: string, event: ActivationEventRequest): Promise<ActivationState | null> {
      try {
        return activationStateSchema.parse(await requestJson<unknown>(baseUrls, "/v1/me/activation/events", { method: "POST", token, organizationId: orgId, body: event }));
      } catch (error) {
        if (error instanceof DenApiError && error.status === 404) return null;
        throw error;
      }
    },

    async listRemoteDevices(orgId: string): Promise<RemoteDevice[]> {
      return remoteDeviceListResponseSchema.parse(await requestJson<unknown>(baseUrls, "/v1/remote-devices", {
        method: "GET", token, organizationId: orgId,
      })).devices;
    },

    async listComputers(orgId: string): Promise<ListedComputer[]> {
      return computerListResponseSchema.parse(await requestJson<unknown>(baseUrls, "/v1/computers", {
        method: "GET", token, organizationId: orgId,
      })).computers;
    },

    async setComputerAccess(orgId: string, computerId: string, input: ComputerAccessSetting): Promise<ListedComputer> {
      const payload = await requestJson<{ computer: unknown }>(baseUrls, `/v1/computers/${encodeURIComponent(computerId)}/access`, {
        method: "PUT", token, organizationId: orgId, body: input,
      });
      return listedComputerSchema.parse(payload?.computer);
    },

    async getRemoteDevice(orgId: string, deviceId: string): Promise<RemoteDeviceDetailResponse> {
      return remoteDeviceDetailResponseSchema.parse(await requestJson<unknown>(baseUrls, `/v1/remote-devices/${encodeURIComponent(deviceId)}`, {
        method: "GET", token, organizationId: orgId,
      }));
    },

    async registerRemoteDevice(orgId: string, input: RemoteDeviceRegisterRequest): Promise<RemoteDevice> {
      return remoteDeviceResponseSchema.parse(await requestJson<unknown>(baseUrls, "/v1/remote-devices", {
        method: "POST", token, organizationId: orgId, body: input,
      })).device;
    },

    async renameRemoteDevice(orgId: string, deviceId: string, label: string): Promise<RemoteDevice> {
      return remoteDeviceResponseSchema.parse(await requestJson<unknown>(baseUrls, `/v1/remote-devices/${encodeURIComponent(deviceId)}`, {
        method: "PATCH", token, organizationId: orgId, body: { label },
      })).device;
    },

    async disconnectRemoteDevice(orgId: string, deviceId: string): Promise<RemoteDeviceDisconnectResponse> {
      return remoteDeviceDisconnectResponseSchema.parse(await requestJson<unknown>(baseUrls, `/v1/remote-devices/${encodeURIComponent(deviceId)}/disconnect`, {
        method: "POST", token, organizationId: orgId, body: {},
      }));
    },

    async removeRemoteDevice(orgId: string, deviceId: string): Promise<void> {
      await requestJson<unknown>(baseUrls, `/v1/remote-devices/${encodeURIComponent(deviceId)}`, {
        method: "DELETE", token, organizationId: orgId,
      });
    },

    async reportThisComputer(orgId: string, report: RemoteDeviceDesktopReport): Promise<RemoteDeviceDesktopReportResponse> {
      return remoteDeviceDesktopReportResponseSchema.parse(await requestJson<unknown>(baseUrls, "/v1/remote-devices/this-computer", {
        method: "PUT", token, organizationId: orgId, body: report, unobserved: true,
      }));
    },

    async reportFeatureUsage(orgId: string, features: readonly string[]): Promise<void> {
      await requestJson<unknown>(baseUrls, "/v1/org/feature-usage", { method: "POST", token, organizationId: orgId, body: { features }, unobserved: true });
    },

    async getGatewayUsageStatus(orgId: string) {
      if (!token || !orgId.trim()) throw new Error("Sign in and select an organization to view usage limits.");
      const status = gatewayUsageStatusSchema.parse(await requestJson<unknown>(baseUrls, "/v1/gateway/usage-limits/me", {
        method: "GET", token, organizationId: orgId, cache: "no-store",
      }));
      if (status.organizationId !== orgId) throw new Error("Usage response belongs to a different organization.");
      return status;
    },
    async getGatewayMemberUsage(orgId: string) {
      if (!token || !orgId.trim()) throw new Error("Sign in and select an organization to view your usage.");
      return gatewayMemberUsageResponseSchema.parse(await requestJson<unknown>(baseUrls, `/v1/gateway/usage/me?days=${GATEWAY_MEMBER_USAGE_DAYS}`, {
        method: "GET", token, organizationId: orgId, cache: "no-store",
      }));
    },
    async requestGatewayUsageReset(orgId: string, input: { bucketId: string; reason: string }) {
      if (!token || !orgId.trim()) throw new Error("Sign in and select an organization to request an increase.");
      const reason = input.reason.trim();
      if (!reason || reason.length > 2000 || !input.bucketId || input.bucketId.length > 64) {
        throw new Error("Choose a usage bucket and enter a reason (1–2000 characters).");
      }
      return gatewayUsageResetRequestSchema.parse(await requestJson<unknown>(baseUrls, "/v1/gateway/usage-limit-reset-requests", {
        method: "POST", token, organizationId: orgId, body: { bucketId: input.bucketId, reason },
      }));
    },
    async resolveCloudArtifact(orgId: string, appId: string, revisionId: string, signal?: AbortSignal) {
      const payload = await requestJson<unknown>(baseUrls, `/v1/cloud/artifacts/${encodeURIComponent(appId)}/${encodeURIComponent(revisionId)}`, {
        token, organizationId: orgId, signal, redirect: "error",
      });
      return z.object({ html: z.string().min(1), csp: mcpAppCspSchema, serverName: z.string() }).parse(payload);
    },
    async callCloudArtifact(orgId: string, appId: string, revisionId: string, body: {
      name: string; arguments?: Record<string, unknown>; approved?: boolean; checkOnly?: boolean;
    }, signal?: AbortSignal) {
      return requestJson<OpenworkMcpAppToolResult>(baseUrls, `/v1/cloud/artifacts/${encodeURIComponent(appId)}/${encodeURIComponent(revisionId)}/call`, {
        method: "POST", token, organizationId: orgId, body, signal, redirect: "error", timeoutMs: 120_000,
      });
    },
    async listBuiltMcpApps(orgId: string): Promise<BuiltMcpAppCatalogEntry[]> {
      const payload = await requestJson<unknown>(baseUrls, "/v1/mcp-apps", {
        method: "GET", token, organizationId: orgId,
      });
      return builtMcpAppCatalogSchema.parse(payload).apps;
    },
    async listSavedApps(orgId: string) {
      const payload = await requestJson<unknown>(baseUrls, "/v1/apps", {
        method: "GET", token, organizationId: orgId,
      });
      if (!isRecord(payload) || !Array.isArray(payload.items) || typeof payload.enabled !== "boolean") {
        throw new Error("Your artifacts could not be loaded.");
      }
      return { enabled: payload.enabled, sharingEnabled: payload.sharingEnabled === true, items: payload.items.map((item) => savedAppSummarySchema.parse(item)) };
    },
    async getSavedApp(orgId: string, appId: string, options: { revisionId?: string; receiptId?: string; timeZone?: string } = {}) {
      const params = new URLSearchParams();
      if (options.revisionId) params.set("revisionId", options.revisionId);
      if (options.receiptId) params.set("receiptId", options.receiptId);
      if (options.timeZone) params.set("timeZone", options.timeZone);
      return savedAppDetailSchema.parse(await requestJson<unknown>(baseUrls, `/v1/apps/${encodeURIComponent(appId)}?${params}`, {
        method: "GET", token, organizationId: orgId,
      }));
    },
    async saveApp(orgId: string, appId: string, input: SaveApp) {
      return generatedArtifactViewSchema.parse(await requestJson<unknown>(baseUrls, `/v1/apps/${encodeURIComponent(appId)}/save`, {
        method: "POST", token, organizationId: orgId, body: input,
      }));
    },
    async deleteApp(orgId: string, appId: string) {
      await requestJson<unknown>(baseUrls, `/v1/artifact-views/${encodeURIComponent(appId)}/retire`, {
        method: "POST", token, organizationId: orgId,
      });
    },
    async shareSavedApp(orgId: string, appId: string, email: string) {
      await requestJson<unknown>(baseUrls, `/v1/apps/${encodeURIComponent(appId)}/share`, {
        method: "POST", token, organizationId: orgId, body: { email },
      });
    },
    async setAppOnDashboard(orgId: string, appId: string, added: boolean) {
      await requestJson<unknown>(baseUrls, `/v1/apps/${encodeURIComponent(appId)}/dashboard`, {
        method: "POST", token, organizationId: orgId, body: { added },
      });
    },

    async mintMcpToken(orgId: string): Promise<DenMcpToken> {
      const payload = await requestJson<unknown>(baseUrls, "/v1/mcp/token", {
        method: "POST",
        token,
        organizationId: orgId,
        body: { scopes: ["mcp:read", "mcp:write"] },
      });
      const minted = parseDenMcpToken(payload);
      if (!minted) {
        throw new DenApiError(500, "invalid_mcp_token_payload", "MCP token response was missing required values.");
      }
      return minted;
    },

    async getCloudInstance(orgId: string): Promise<DenCloudInstance> {
      const payload = await requestJson<unknown>(baseUrls, "/v1/cloud/instance", {
        method: "GET",
        token,
        organizationId: orgId,
      });
      const instance = parseCloudInstance(payload);
      if (!instance) {
        throw new DenApiError(500, "invalid_cloud_instance_payload", "Cloud instance response was invalid.");
      }
      return instance;
    },

    async retryCloudInstance(orgId: string): Promise<DenCloudInstance> {
      let payload: unknown;
      try {
        payload = await requestJson<unknown>(baseUrls, "/v1/cloud/instance/retry", {
          method: "POST",
          token,
          organizationId: orgId,
          body: {},
        });
      } catch (error) {
        if (!(error instanceof DenApiError) || error.status !== 404) throw error;
        payload = await requestJson<unknown>(baseUrls, "/v1/cloud/instance", {
          method: "GET",
          token,
          organizationId: orgId,
        });
      }
      const instance = parseCloudInstance(payload);
      if (!instance) {
        throw new DenApiError(500, "invalid_cloud_instance_payload", "Cloud retry response was invalid.");
      }
      return instance;
    },

    async getChatSetup(orgId: string, signal?: AbortSignal) {
      const payload = await requestJson<unknown>(baseUrls, "/v1/billing/web?offers=true", {
        method: "GET", token, organizationId: orgId, signal,
      });
      const access = parseDenOpenWorkWebAccess(payload);
      if (!access?.memberCanChat) throw new DenApiError(403, "chat_unavailable", "Chat is unavailable.");
      const { billing: { stripe: { web } } } = z.object({
        billing: z.object({ stripe: z.object({ web: z.object({ setup: chatSetupSchema }) }) }),
      }).parse(payload);
      return { ...web.setup, hasComputer: access.memberHasAccess };
    },

    async startChatCheckout(orgId: string, chatCheckout: ChatCheckout) {
      const payload = await requestJson<unknown>(baseUrls, "/v1/billing/stripe/checkout", {
        method: "POST", token, organizationId: orgId, body: { type: chatCheckout.product, chatCheckout },
      });
      const result = checkoutStartResponseSchema.extend({ sessionId: z.string().min(1) }).parse(payload);
      const target = new URL(result.url);
      if (target.origin !== "https://checkout.stripe.com" || target.username || target.password) {
        throw new DenApiError(502, "invalid_checkout_url", "Couldn’t verify the checkout link.");
      }
      return result;
    },

    async checkChatCheckout(orgId: string, receipt: Pick<ChatCheckout, "reference" | "product"> & { sessionId: string }, intent: "check" | "claim" | "withdraw") {
      const payload = await requestJson<unknown>(baseUrls, "/v1/billing/stripe/checkout/sync", {
        method: "POST", token, organizationId: orgId, body: {
          sessionId: receipt.sessionId, intent,
          receiptContext: { kind: receipt.product === "web" ? "web" : "models", chatReference: receipt.reference, returnTo: null },
        },
      });
      return chatReceiptSchema.parse(payload);
    },

    async inviteChatTeammate(orgId: string, email: string, additionalMonthly: number) {
      const result = await requestJson<unknown>(baseUrls, "/v1/invitations", {
        method: "POST", token, organizationId: orgId, body: { email, role: "member", chatQuote: { additionalMonthly } },
      });
      return z.object({ invitationId: z.string().min(1), email: z.string() }).parse(result);
    },

    async getOpenWorkWebAccess(orgId: string): Promise<DenOpenWorkWebAccess> {
      const context = await readOrganizationPayload(baseUrls, token, { organizationId: orgId, representation: "settings" });
      const capabilities = isRecord(context) && isRecord(context.capabilities)
        ? context.capabilities
        : null;
      if (capabilities?.openworkWeb !== true) {
        return { hasAccess: false, accessSource: null, memberHasAccess: false };
      }

      const payload = await requestJson<unknown>(baseUrls, "/v1/billing/web?chat=true", {
        method: "GET",
        token,
        organizationId: orgId,
      });
      const access = parseDenOpenWorkWebAccess(payload);
      if (!access) {
        throw new DenApiError(500, "invalid_openwork_web_access_payload", "OpenWork Web access response was invalid.");
      }
      return access;
    },

    async updateCloudInstance(orgId: string): Promise<DenCloudInstanceUpdateResult> {
      const payload = await requestJson<unknown>(baseUrls, "/v1/cloud/instance/update", {
        method: "POST",
        token,
        organizationId: orgId,
        body: { acceptsDeferral: true },
      });
      const result = parseCloudInstanceUpdateResult(payload);
      if (!result) {
        throw new DenApiError(500, "invalid_cloud_update_payload", "Cloud update response was invalid.");
      }
      return result;
    },

    async listOrgLlmProviders(orgId: string): Promise<DenOrgLlmProvider[]> {
      const payload = await requestJson<unknown>(baseUrls, "/v1/llm-providers", {
        method: "GET",
        token,
        organizationId: orgId,
      });
      const providers = getDenOrgLlmProviders(payload);
      verifyInventory(payload, "llmProviders", providers.length);
      return providers;
    },

    async getModelRemovalInventory(orgId: string): Promise<ModelRemovalInventory> {
      const [legacy, gateway] = await Promise.all([
        requestJson<unknown>(baseUrls, "/v1/llm-providers", {
          method: "GET", token, organizationId: orgId, cache: "no-store",
        }),
        requestJson<unknown>(baseUrls, "/v1/inference-providers?scope=usable", {
          method: "GET", token, organizationId: orgId, cache: "no-store",
        }),
      ]);
      return parseModelRemovalInventory(legacy, gateway);
    },

    async listOrgGatewayProviders(orgId: string): Promise<DenOrgGatewayProvider[]> {
      try {
        const payload = await requestJson<unknown>(baseUrls, "/v1/inference-providers?scope=usable", {
          method: "GET",
          token,
          organizationId: orgId,
        });
        return getDenOrgGatewayProviders(payload);
      } catch (error) {
        if (!options.requireCompleteInventory && error instanceof DenApiError && [404, 405, 501].includes(error.status)) return [];
        throw error;
      }
    },

    async teamProviderCatalog(orgId: string): Promise<DeviceShareOptions> {
      const response = await requestJson<unknown>(baseUrls, "/v1/inference-providers/device-share-options?catalog=shareable", {
        token, organizationId: orgId, cache: "no-store",
      });
      return deviceShareOptionsSchema.parse(response);
    },

    async providerTestModels(orgId: string, providerId: string) {
      const response = await requestJson<unknown>(baseUrls, `/v1/llm-provider-catalog/${encodeURIComponent(providerId)}`, {
        token, organizationId: orgId, timeoutMs: 20_000,
      });
      const provider = isRecord(response) ? response.provider : null;
      if (!isRecord(provider) || provider.id !== providerId || !isRecord(provider.config) || !Array.isArray(provider.models)) {
        throw new DenApiError(502, "invalid_catalog", "Could not load models.");
      }
      const config = provider.config;
      const models = provider.models.flatMap((model: unknown) => {
        if (!isRecord(model) || typeof model.id !== "string" || !model.id || !isRecord(model.config)) return [];
        const item = { id: model.id, name: typeof model.name === "string" && model.name ? model.name : model.id, config: model.config };
        return canAnswerTestPrompt(item) && !gatewayModelConfigurationError(config, [item.config]) ? [item] : [];
      });
      return sortModelsNewestFirst(models).map(({ id, name }) => ({ id, name }));
    },

    async testTeamProvider(orgId: string, providerId: string, model: string, key: string) {
      const result = await requestJson<unknown>(baseUrls, "/v1/inference-providers/test-connection", {
        method: "POST", token, organizationId: orgId, timeoutMs: 45_000,
        body: { providerId, model, credential: { kind: "api_key", secret: key } },
      });
      if (!isRecord(result) || result.model !== model || result.ok !== true || typeof result.status !== "number" || result.status < 200 || result.status >= 300) {
        const code = isRecord(result) && result.ok === false && typeof result.code === "string" ? result.code : "test_failed";
        throw new DenApiError(502, code, "The provider test did not succeed.");
      }
    },

    async addTeamProvider(orgId: string, provider: { id: string; name: string }, key: string, access: {
      allMembers: boolean; teamIds: string[]; memberIds: string[]; modelIds: string[] | "all";
    }) {
      if (access.modelIds.length === 0 || (!access.allMembers && !access.teamIds.length && !access.memberIds.length)) {
        throw new DenApiError(400, "selection_required", "Choose who can use this provider and at least one model.");
      }
      const response = await requestJson<unknown>(baseUrls, "/v1/inference-providers", {
        method: "POST", token, organizationId: orgId,
        body: {
          providerId: provider.id, name: provider.name, credential: { kind: "api_key", secret: key },
          modelIds: access.modelIds === "all" ? [] : access.modelIds,
          ...(access.allMembers ? { allMembers: true, shareFromDevice: true }
            : { allMembers: false, teamIds: access.teamIds, memberIds: access.memberIds }),
        },
      });
      const created = isRecord(response) ? response.inferenceProvider : null;
      if (!isRecord(created) || typeof created.id !== "string" || !created.id) {
        throw new DenApiError(502, "share_unconfirmed", "Could not confirm the new provider.");
      }
      return { inferenceProviderId: created.id, name: provider.name };
    },

    async getDeviceShareOptions(orgId: string, providerIds: readonly string[]): Promise<DeviceShareOptions | null> {
      try {
        const payload = await requestJson<unknown>(baseUrls, `/v1/inference-providers/device-share-options?providerIds=${encodeURIComponent(providerIds.join(","))}`, {
          method: "GET",
          token,
          organizationId: orgId,
          cache: "no-store",
        });
        const options = deviceShareOptionsSchema.safeParse(payload);
        return options.success ? options.data : null;
      } catch (error) {
        if (error instanceof DenApiError && [400, 404, 405, 501].includes(error.status)) return null;
        throw error;
      }
    },

    async startGatewayProviderOAuth(orgId: string, providerId: string, credentialSetId?: string, signal?: AbortSignal) {
      const query = credentialSetId ? `?credentialSetId=${encodeURIComponent(credentialSetId)}` : "";
      const payload = await requestJson<unknown>(baseUrls, `/v1/inference-providers/${encodeURIComponent(providerId)}/oauth/start${query}`, {
        token, organizationId: orgId, signal, cache: "no-store", redirect: "error",
      });
      const raw = isRecord(payload) ? payload.authUrl : null;
      const url = typeof raw === "string" && URL.canParse(raw) ? new URL(raw) : null;
      if (!url || url.origin !== new URL(baseUrls.baseUrl).origin || url.pathname !== "/gateway/connect"
        || (url.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
        || url.username || url.password || url.hash || !/^\?attempt=entry\.[A-Za-z0-9_-]{43}$/.test(url.search)) {
        throw new Error("Sign-in did not start. Try again.");
      }
      return { authorizationUrl: url.href };
    },

    async listOrgUsableGatewayProviders(orgId: string): Promise<DenOrgUsableGatewayProvider[]> {
      try {
        const payload = await requestJson<unknown>(baseUrls, "/v1/inference-providers?scope=usable", {
          method: "GET",
          token,
          organizationId: orgId,
          cache: "no-store",
        });
        return getDenOrgUsableGatewayProviders(payload);
      } catch (error) {
        if (error instanceof DenApiError && [404, 405, 501].includes(error.status)) return [];
        throw error;
      }
    },

    async listAutomations(
      orgId: string,
      options: { cursor?: string; limit?: number } = {},
    ): Promise<AutomationList> {
      const params = new URLSearchParams();
      if (options.cursor) params.set("cursor", options.cursor);
      if (options.limit) params.set("limit", String(options.limit));
      const query = params.size > 0 ? `?${params.toString()}` : "";
      return requestJson<AutomationList>(baseUrls, `/v1/automations${query}`, {
        method: "GET",
        token,
        organizationId: orgId,
        automationModelAttentionCapable: true,
      });
    },

    async getAutomationDesktopRunnerPresence(orgId: string): Promise<AutomationDesktopRunnerPresence | null> {
      try {
        return await requestJson<AutomationDesktopRunnerPresence>(baseUrls, "/v1/automation-runners/presence", {
          method: "GET",
          token,
          organizationId: orgId,
          automationModelAttentionCapable: true,
        });
      } catch (error) {
        if (error instanceof DenApiError && error.status === 404) return null;
        throw error;
      }
    },

    async listAutomationRunners(orgId: string): Promise<AutomationExecutionTargetList | null> {
      try {
        return await requestJson<AutomationExecutionTargetList>(baseUrls, "/v1/automation-runners", {
          method: "GET",
          token,
          organizationId: orgId,
          automationModelAttentionCapable: true,
        });
      } catch (error) {
        if (error instanceof DenApiError && error.status === 404) return null;
        throw error;
      }
    },

    async mintAutomationRunnerToken(orgId: string, registration: AutomationDesktopRunnerRegistration): Promise<AutomationRunnerTokenResponse> {
      return requestJson<AutomationRunnerTokenResponse>(baseUrls, "/v1/automation-runners/token", {
        method: "POST",
        token,
        organizationId: orgId,
        body: registration,
        automationModelAttentionCapable: true,
      });
    },

    async mintSessionRunnerToken(orgId: string, registration: AutomationDesktopRunnerRegistration): Promise<AutomationRunnerTokenResponse> {
      return requestJson<AutomationRunnerTokenResponse>(baseUrls, "/v1/session-runners/token", {
        method: "POST",
        token,
        organizationId: orgId,
        body: registration,
      });
    },

    async createAutomation(orgId: string, input: CreateAutomation): Promise<AutomationDetail> {
      return requestJson<AutomationDetail>(baseUrls, "/v1/automations", {
        method: "POST",
        token,
        organizationId: orgId,
        body: input,
        automationModelAttentionCapable: true,
      });
    },

    async createCloudAutomation(orgId: string, input: CreateCloudAutomation): Promise<AutomationDetail> {
      return requestJson<AutomationDetail>(baseUrls, "/v1/cloud-automations", {
        method: "POST",
        token,
        organizationId: orgId,
        body: input,
        automationModelAttentionCapable: true,
      });
    },

    async getWorkflow(orgId: string, configObjectId: string): Promise<WorkflowDetail & { canSchedule: boolean }> {
      const payload = await requestJson<{ script: WorkflowDetail; workflow: { role: WorkflowAccessRole } }>(
        baseUrls,
        `/v1/workflows/${encodeURIComponent(configObjectId)}?maxAgeMs=86400000`,
        { method: "GET", token, organizationId: orgId },
      );
      return { ...payload.script, canSchedule: canScheduleWorkflow(payload.workflow?.role) };
    },

    async getAutomation(orgId: string, automationId: string): Promise<AutomationDetail> {
      return requestJson<AutomationDetail>(
        baseUrls,
        `/v1/automations/${encodeURIComponent(automationId)}`,
        { method: "GET", token, organizationId: orgId, automationModelAttentionCapable: true },
      );
    },

    async updateAutomation(
      orgId: string,
      automationId: string,
      input: UpdateAutomation,
    ): Promise<AutomationDetail> {
      return requestJson<AutomationDetail>(
        baseUrls,
        `/v1/automations/${encodeURIComponent(automationId)}`,
        { method: "PATCH", token, organizationId: orgId, body: input, automationModelAttentionCapable: true },
      );
    },

    async getAutomationSharing(orgId: string, automationId: string): Promise<AutomationSharing> {
      return requestJson<AutomationSharing>(baseUrls, `/v1/automations/${encodeURIComponent(automationId)}/sharing`, {
        method: "GET", token, organizationId: orgId, automationModelAttentionCapable: true,
      });
    },

    async updateAutomationSharing(orgId: string, automationId: string, input: UpdateAutomationSharing): Promise<AutomationSharing> {
      return requestJson<AutomationSharing>(baseUrls, `/v1/automations/${encodeURIComponent(automationId)}/sharing`, {
        method: "PUT", token, organizationId: orgId, body: input, automationModelAttentionCapable: true,
      });
    },

    async listSharedAutomations(orgId: string): Promise<SharedAutomationList> {
      return requestJson<SharedAutomationList>(baseUrls, "/v1/shared-automations", {
        method: "GET", token, organizationId: orgId, automationModelAttentionCapable: true,
      });
    },

    async copySharedAutomation(orgId: string, automationId: string, input: CopySharedAutomation = {}): Promise<AutomationDetail> {
      return requestJson<AutomationDetail>(baseUrls, `/v1/shared-automations/${encodeURIComponent(automationId)}/copy`, {
        method: "POST", token, organizationId: orgId, body: input, automationModelAttentionCapable: true,
      });
    },

    async getAutomationSharingContext(orgId: string) {
      const payload = await readOrganizationPayload(baseUrls, token, { organizationId: orgId, representation: "full" });
      const member = isRecord(payload) && isRecord(payload.currentMember) ? payload.currentMember : null;
      return {
        directory: parseDenLibraryOrgDirectory(payload),
        canShareOrgWide: readStringArray(member?.permissions).includes("sharing.share_org_wide"),
      };
    },

    async activateAutomation(orgId: string, automationId: string): Promise<AutomationDetail> {
      return requestJson<AutomationDetail>(
        baseUrls,
        `/v1/automations/${encodeURIComponent(automationId)}/activate`,
        { method: "POST", token, organizationId: orgId, body: {}, automationModelAttentionCapable: true },
      );
    },

    async deactivateAutomation(orgId: string, automationId: string): Promise<AutomationDetail> {
      return requestJson<AutomationDetail>(
        baseUrls,
        `/v1/automations/${encodeURIComponent(automationId)}/deactivate`,
        { method: "POST", token, organizationId: orgId, body: {}, automationModelAttentionCapable: true },
      );
    },

    async archiveAutomation(orgId: string, automationId: string): Promise<AutomationDetail> {
      return requestJson<AutomationDetail>(
        baseUrls,
        `/v1/automations/${encodeURIComponent(automationId)}`,
        { method: "DELETE", token, organizationId: orgId, automationModelAttentionCapable: true },
      );
    },

    async runAutomationNow(orgId: string, automationId: string, options: RunAutomationNow = {}): Promise<AutomationRun> {
      const payload = await requestJson<{ run: AutomationRun }>(
        baseUrls,
        `/v1/automations/${encodeURIComponent(automationId)}/run`,
        {
          method: "POST",
          token,
          organizationId: orgId,
          body: options.executionTarget ? { executionTarget: options.executionTarget } : {},
          automationModelAttentionCapable: true,
        },
      );
      return payload.run;
    },

    async listAutomationRuns(
      orgId: string,
      automationId: string,
      options: { cursor?: string; limit?: number } = {},
    ): Promise<{ items: AutomationRun[]; nextCursor: string | null }> {
      const params = new URLSearchParams();
      if (options.cursor) params.set("cursor", options.cursor);
      if (options.limit) params.set("limit", String(options.limit));
      const query = params.size > 0 ? `?${params.toString()}` : "";
      return requestJson<{ items: AutomationRun[]; nextCursor: string | null }>(
        baseUrls,
        `/v1/automations/${encodeURIComponent(automationId)}/runs${query}`,
        { method: "GET", token, organizationId: orgId, automationModelAttentionCapable: true },
      );
    },

    async getPersonalAgentMemory(orgId: string, agentId: string): Promise<PersonalAgentMemory> {
      return requestJson<PersonalAgentMemory>(baseUrls, `/v1/personal-agents/${encodeURIComponent(agentId)}/memory`, { method: "GET", token, organizationId: orgId });
    },

    async setPersonalAgentMemory(orgId: string, agentId: string, input: SetPersonalAgentMemory): Promise<PersonalAgentMemory> {
      return requestJson<PersonalAgentMemory>(baseUrls, `/v1/personal-agents/${encodeURIComponent(agentId)}/memory`, { method: "PUT", token, organizationId: orgId, body: input });
    },

    async rememberForPersonalAgent(orgId: string, agentId: string, input: RememberForPersonalAgent): Promise<PersonalAgentMemory | PersonalAgentPendingChange> {
      return requestJson<PersonalAgentMemory | PersonalAgentPendingChange>(baseUrls, `/v1/personal-agents/${encodeURIComponent(agentId)}/memory/notes`, { method: "POST", token, organizationId: orgId, body: input });
    },

    async listCloudCodingApprovals(orgId: string) {
      const payload = await requestJson<unknown>(baseUrls, "/v1/cloud-coding/approvals?status=pending", { method: "GET", token, organizationId: orgId });
      return cloudCodingPushApprovalListSchema.parse(payload).approvals;
    },

    async getCloudCodingApproval(orgId: string, approvalId: string) {
      const payload = await requestJson<unknown>(baseUrls, `/v1/cloud-coding/approvals/${encodeURIComponent(approvalId)}`, { method: "GET", token, organizationId: orgId });
      return cloudCodingPushApprovalSchema.parse(payload);
    },

    async decideCloudCodingApproval(orgId: string, approvalId: string, decision: CloudCodingPushDecisionInput["decision"]) {
      const body = cloudCodingPushDecisionInputSchema.parse({ decision });
      const payload = await requestJson<unknown>(baseUrls, `/v1/cloud-coding/approvals/${encodeURIComponent(approvalId)}/decision`, { method: "POST", token, organizationId: orgId, body });
      return cloudCodingPushApprovalSchema.parse(payload);
    },

    async requestCloudCodingAdmin(orgId: string) {
      const payload = await requestJson<unknown>(baseUrls, "/v1/cloud-coding/admin-requests", { method: "POST", token, organizationId: orgId });
      if (!isRecord(payload) || payload.sent !== true) throw new Error("The request was not confirmed.");
      return { sent: true } as const;
    },

    async getCloudCodingOverview(orgId: string) {
      const payload = await requestJson<unknown>(baseUrls, "/v1/cloud-coding", { method: "GET", token, organizationId: orgId });
      return cloudCodingOverviewSchema.parse(payload);
    },

    async startCloudCodingGitHubLink(orgId: string) {
      const payload = await requestJson<unknown>(baseUrls, "/v1/cloud-coding/github/link/start", { method: "POST", token, organizationId: orgId });
      return cloudCodingRedirectSchema.parse(payload);
    },

    async listToolApprovals(orgId: string): Promise<ToolApprovalList> {
      return requestJson<ToolApprovalList>(baseUrls, "/v1/tool-approvals", { method: "GET", token, organizationId: orgId });
    },

    async decideToolApproval(orgId: string, approvalId: string, input: DecideToolApproval): Promise<ToolApproval> {
      return requestJson<ToolApproval>(baseUrls, `/v1/tool-approvals/${encodeURIComponent(approvalId)}/decision`, { method: "POST", token, organizationId: orgId, body: input });
    },

    async listPersonalAgents(orgId: string): Promise<PersonalAgentList> {
      return requestJson<PersonalAgentList>(baseUrls, "/v1/personal-agents?limit=100", { method: "GET", token, organizationId: orgId });
    },

    async createPersonalAgent(orgId: string, input: CreatePersonalAgent): Promise<PersonalAgentDetail> {
      return requestJson<PersonalAgentDetail>(baseUrls, "/v1/personal-agents", { method: "POST", token, organizationId: orgId, body: input });
    },

    async listPersonalAgentRoutines(orgId: string, agentId: string): Promise<PersonalAgentRoutineList> {
      return requestJson<PersonalAgentRoutineList>(
        baseUrls,
        `/v1/personal-agents/${encodeURIComponent(agentId)}/routines`,
        { method: "GET", token, organizationId: orgId },
      );
    },

    async createPersonalAgentRoutine(orgId: string, agentId: string, input: CreatePersonalAgentRoutine): Promise<AutomationDetail | PersonalAgentPendingChange> {
      return requestJson<AutomationDetail | PersonalAgentPendingChange>(
        baseUrls,
        `/v1/personal-agents/${encodeURIComponent(agentId)}/routines`,
        { method: "POST", token, organizationId: orgId, body: input },
      );
    },

    async runPersonalAgentNow(orgId: string, agentId: string, input: RunPersonalAgentNow = {}): Promise<PersonalAgentRunResponse> {
      return requestJson<PersonalAgentRunResponse>(
        baseUrls,
        `/v1/personal-agents/${encodeURIComponent(agentId)}/run`,
        { method: "POST", token, organizationId: orgId, body: input },
      );
    },

    async updatePersonalAgent(orgId: string, agentId: string, input: UpdatePersonalAgent): Promise<PersonalAgentDetail | PersonalAgentPendingChange> {
      return requestJson<PersonalAgentDetail | PersonalAgentPendingChange>(baseUrls, `/v1/personal-agents/${encodeURIComponent(agentId)}`, { method: "PATCH", token, organizationId: orgId, body: input });
    },

    async archivePersonalAgent(orgId: string, agentId: string): Promise<PersonalAgentDetail> {
      return requestJson<PersonalAgentDetail>(baseUrls, `/v1/personal-agents/${encodeURIComponent(agentId)}`, { method: "DELETE", token, organizationId: orgId });
    },

    async duplicatePersonalAgent(orgId: string, agentId: string): Promise<PersonalAgentDetail> {
      return requestJson<PersonalAgentDetail>(baseUrls, `/v1/personal-agents/${encodeURIComponent(agentId)}/duplicate`, { method: "POST", token, organizationId: orgId });
    },

    async setPersonalAgentSharedLogin(orgId: string, agentId: string, connectionId: string, shared: boolean): Promise<PersonalAgentToolCatalog> {
      return requestJson<PersonalAgentToolCatalog>(
        baseUrls,
        `/v1/personal-agents/${encodeURIComponent(agentId)}/shared-logins/${encodeURIComponent(connectionId)}`,
        { method: "PUT", token, organizationId: orgId, body: { shared } },
      );
    },

    async setPersonalAgentSkill(orgId: string, agentId: string, skillId: string, granted: boolean): Promise<PersonalAgentToolCatalog> {
      return requestJson<PersonalAgentToolCatalog>(
        baseUrls,
        `/v1/personal-agents/${encodeURIComponent(agentId)}/skills/${encodeURIComponent(skillId)}`,
        { method: "PUT", token, organizationId: orgId, body: { granted } },
      );
    },

    async updatePersonalAgentRoutine(orgId: string, agentId: string, routineId: string, input: UpdatePersonalAgentRoutine): Promise<AutomationDetail | PersonalAgentPendingChange> {
      return requestJson<AutomationDetail | PersonalAgentPendingChange>(
        baseUrls,
        `/v1/personal-agents/${encodeURIComponent(agentId)}/routines/${encodeURIComponent(routineId)}`,
        { method: "PATCH", token, organizationId: orgId, body: input },
      );
    },

    async listPersonalAgentRuns(orgId: string, agentId: string, limit = 10): Promise<PersonalAgentRunList> {
      return requestJson<PersonalAgentRunList>(baseUrls, `/v1/personal-agents/${encodeURIComponent(agentId)}/runs?limit=${limit}`, { method: "GET", token, organizationId: orgId });
    },

    async getPersonalAgentRun(orgId: string, agentId: string, runId: string): Promise<AutomationRunReceipt> {
      return requestJson<AutomationRunReceipt>(
        baseUrls,
        `/v1/personal-agents/${encodeURIComponent(agentId)}/runs/${encodeURIComponent(runId)}`,
        { method: "GET", token, organizationId: orgId },
      );
    },

    async listPersonalAgentShares(orgId: string, agentId: string): Promise<PersonalAgentShareList> {
      return requestJson<PersonalAgentShareList>(baseUrls, `/v1/personal-agents/${encodeURIComponent(agentId)}/shares`, { method: "GET", token, organizationId: orgId });
    },

    async setPersonalAgentShare(orgId: string, agentId: string, memberId: string, role: PersonalAgentShareRole): Promise<PersonalAgentShareList> {
      return requestJson<PersonalAgentShareList>(
        baseUrls,
        `/v1/personal-agents/${encodeURIComponent(agentId)}/shares/${encodeURIComponent(memberId)}`,
        { method: "PUT", token, organizationId: orgId, body: { role } },
      );
    },

    async removePersonalAgentShare(orgId: string, agentId: string, memberId: string): Promise<PersonalAgentShareList> {
      return requestJson<PersonalAgentShareList>(
        baseUrls,
        `/v1/personal-agents/${encodeURIComponent(agentId)}/shares/${encodeURIComponent(memberId)}`,
        { method: "DELETE", token, organizationId: orgId },
      );
    },

    async getPersonalAgentChat(orgId: string, agentId: string, workspaceId: string): Promise<PersonalAgentChatResponse> {
      return requestJson<PersonalAgentChatResponse>(
        baseUrls,
        `/v1/personal-agents/${encodeURIComponent(agentId)}/chat?workspaceId=${encodeURIComponent(workspaceId)}`,
        { method: "GET", token, organizationId: orgId },
      );
    },

    async setPersonalAgentChat(orgId: string, agentId: string, input: SetPersonalAgentChat): Promise<PersonalAgentChatResponse> {
      return requestJson<PersonalAgentChatResponse>(baseUrls, `/v1/personal-agents/${encodeURIComponent(agentId)}/chat`, { method: "PUT", token, organizationId: orgId, body: input });
    },

    async getPersonalAgentThread(orgId: string, agentId: string, signal?: AbortSignal) {
      const payload = await requestJson<unknown>(baseUrls, `/v1/personal-agents/${encodeURIComponent(agentId)}/standing-chat`, {
        method: "GET", token, organizationId: orgId, signal, cache: "no-store",
      });
      return personalAgentStandingChatSchema.parse(payload);
    },

    async sendPersonalAgentThreadMessage(orgId: string, agentId: string, input: SendPersonalAgentChatMessage) {
      const payload = await requestJson<unknown>(baseUrls, `/v1/personal-agents/${encodeURIComponent(agentId)}/standing-chat`, {
        method: "POST", token, organizationId: orgId, body: input,
      });
      return personalAgentChatTurnResponseSchema.parse(payload);
    },

    async getPersonalAgentThreadFile(orgId: string, agentId: string, fileId: string, options?: { inline?: boolean; signal?: AbortSignal }): Promise<Response> {
      const query = options?.inline ? "?inline=1" : "";
      return requestBinary(
        baseUrls,
        `/v1/personal-agents/${encodeURIComponent(agentId)}/standing-chat/files/${encodeURIComponent(fileId)}${query}`,
        { method: "GET", token, organizationId: orgId, signal: options?.signal, timeoutMs: 60_000 },
      );
    },

    async getPersonalAgentThreadFilePreview(orgId: string, agentId: string, fileId: string, signal?: AbortSignal): Promise<PersonalAgentFilePreviewManifest | null> {
      const raw = await requestJsonRaw<unknown>(
        baseUrls,
        `/v1/personal-agents/${encodeURIComponent(agentId)}/standing-chat/files/${encodeURIComponent(fileId)}/preview`,
        { method: "GET", token, organizationId: orgId, signal, cache: "no-store", timeoutMs: 60_000 },
      );
      if (raw.status === 404) return null;
      if (!raw.ok) throw new DenApiError(raw.status, "preview_unavailable", "The preview couldn't load.");
      const parsed = personalAgentFilePreviewManifestSchema.safeParse(raw.json);
      return parsed.success ? parsed.data : null;
    },

    async getPersonalAgentThreadFilePreviewPage(orgId: string, agentId: string, fileId: string, page: number, signal?: AbortSignal): Promise<Response> {
      return requestBinary(
        baseUrls,
        `/v1/personal-agents/${encodeURIComponent(agentId)}/standing-chat/files/${encodeURIComponent(fileId)}/preview/${page}`,
        { method: "GET", token, organizationId: orgId, signal, timeoutMs: 60_000 },
      );
    },

    async openPersonalAgentThreadApp(orgId: string, agentId: string, appId: string, signal?: AbortSignal): Promise<PersonalAgentOpenAppResponse> {
      const payload = await requestJson<unknown>(
        baseUrls,
        `/v1/personal-agents/${encodeURIComponent(agentId)}/standing-chat/apps/${encodeURIComponent(appId)}/open`,
        { method: "POST", token, organizationId: orgId, signal, timeoutMs: 45_000 },
      );
      return personalAgentOpenAppResponseSchema.parse(payload);
    },

    async callPersonalAgentThreadApp(orgId: string, agentId: string, appId: string, input: PersonalAgentCallApp): Promise<PersonalAgentCallAppResponse> {
      const payload = await requestJson<unknown>(
        baseUrls,
        `/v1/personal-agents/${encodeURIComponent(agentId)}/standing-chat/apps/${encodeURIComponent(appId)}/call`,
        { method: "POST", token, organizationId: orgId, body: input, timeoutMs: 45_000 },
      );
      return personalAgentCallAppResponseSchema.parse(payload);
    },

    async openPersonalAgentThreadDesktopViewer(
      orgId: string,
      agentId: string,
      input: PersonalAgentDesktopViewerRequest,
      signal?: AbortSignal,
    ): Promise<{ ok: true; data: PersonalAgentDesktopViewerResponse } | { ok: false; status: number; error?: string; message?: string }> {
      const raw = await requestJsonRaw<unknown>(
        baseUrls,
        `/v1/personal-agents/${encodeURIComponent(agentId)}/standing-chat/desktop/viewer`,
        { method: "POST", token, organizationId: orgId, body: input, signal, timeoutMs: 195_000 },
      );
      if (!raw.ok) {
        const error = isRecord(raw.json) && typeof raw.json.error === "string" ? raw.json.error : undefined;
        const message = getErrorMessage(raw.json, raw.status === 403 ? "Computer access is off for this agent." : "Your computer is unavailable. Try reconnecting.");
        return { ok: false, status: raw.status, error, message };
      }
      const parsed = personalAgentDesktopViewerResponseSchema.safeParse(raw.json);
      if (!parsed.success) return { ok: false, status: 502, message: "Your computer is unavailable. Try reconnecting." };
      return { ok: true, data: parsed.data };
    },

    async runPersonalAgentThreadDesktopAction(
      orgId: string,
      agentId: string,
      input: PersonalAgentDesktopActionRequest,
    ): Promise<{ ok: true } | { ok: false; error?: string; message?: string }> {
      const raw = await requestJsonRaw<unknown>(
        baseUrls,
        `/v1/personal-agents/${encodeURIComponent(agentId)}/standing-chat/desktop/action`,
        { method: "POST", token, organizationId: orgId, body: input, timeoutMs: 195_000 },
      );
      if (!raw.ok) {
        const error = isRecord(raw.json) && typeof raw.json.error === "string" ? raw.json.error : undefined;
        return { ok: false, error, message: getErrorMessage(raw.json, "Your computer didn't respond. Try again.") };
      }
      return { ok: true };
    },

    async uploadPersonalAgentThreadImage(orgId: string, agentId: string, input: { name: string; mediaType: string; data: string }) {
      return requestJson<import("@openwork/types/den/personal-agents").PersonalAgentImage>(baseUrls,
        `/v1/personal-agents/${encodeURIComponent(agentId)}/standing-chat/images`,
        { method: "POST", token, organizationId: orgId, body: input, timeoutMs: 120_000 });
    },

    async stopPersonalAgentThread(orgId: string, agentId: string): Promise<void> {
      await requestJson<unknown>(
        baseUrls,
        `/v1/personal-agents/${encodeURIComponent(agentId)}/standing-chat/stop`,
        { method: "POST", token, organizationId: orgId, timeoutMs: 15_000 },
      );
    },

    async checkAgentSlackPosting(orgId: string, agentId: string, target?: { teamId: string; channelId: string }) {
      const query = target ? "?" + new URLSearchParams(target).toString() : "";
      return requestJson<{ workspaces: string[]; channel: string | null }>(baseUrls, `/v1/personal-agents/${encodeURIComponent(agentId)}/slack-posting${query}`, { method: "GET", token, organizationId: orgId });
    },

    async testAgentSlackPosting(orgId: string, agentId: string, target: { teamId: string; channelId: string }) {
      return requestJson<{ messageTs: string }>(baseUrls, `/v1/personal-agents/${encodeURIComponent(agentId)}/slack-posting/test`, { method: "POST", token, organizationId: orgId, body: target });
    },

    async getPersonalAgentTools(orgId: string, agentId: string): Promise<PersonalAgentToolCatalog> {
      return requestJson<PersonalAgentToolCatalog>(baseUrls, `/v1/personal-agents/${encodeURIComponent(agentId)}/tools`, { method: "GET", token, organizationId: orgId });
    },

    async listPersonalAgentRequests(orgId: string, agentId: string): Promise<PersonalAgentRequestList> {
      return requestJson<PersonalAgentRequestList>(baseUrls, `/v1/personal-agents/${encodeURIComponent(agentId)}/requests`, { method: "GET", token, organizationId: orgId });
    },

    async createPersonalAgentChangeRequest(orgId: string, agentId: string, input: CreatePersonalAgentChangeRequest): Promise<PersonalAgentRequest> {
      return requestJson<PersonalAgentRequest>(baseUrls, `/v1/personal-agents/${encodeURIComponent(agentId)}/requests`, { method: "POST", token, organizationId: orgId, body: input });
    },

    async decidePersonalAgentRequest(orgId: string, agentId: string, requestId: string, decision: PersonalAgentRequestDecision): Promise<PersonalAgentRequest> {
      return requestJson<PersonalAgentRequest>(
        baseUrls,
        `/v1/personal-agents/${encodeURIComponent(agentId)}/requests/${encodeURIComponent(requestId)}/decision`,
        { method: "POST", token, organizationId: orgId, body: { decision } },
      );
    },

    async getAutomationRun(orgId: string, runId: string): Promise<AutomationRunReceipt> {
      return requestJson<AutomationRunReceipt>(
        baseUrls,
        `/v1/automation-runs/${encodeURIComponent(runId)}`,
        { method: "GET", token, organizationId: orgId, automationModelAttentionCapable: true },
      );
    },

    async cancelAutomationRun(orgId: string, runId: string): Promise<AutomationRun> {
      const payload = await requestJson<{ run: AutomationRun }>(
        baseUrls,
        `/v1/automation-runs/${encodeURIComponent(runId)}/cancel`,
        { method: "POST", token, organizationId: orgId, body: {}, automationModelAttentionCapable: true },
      );
      return payload.run;
    },

    async startRegisteredSession(
      orgId: string,
      { computerId, prompt, idempotencyKey }: { computerId: string; prompt: string; idempotencyKey: string },
    ): Promise<{ commandId: string; computerId: string; workspaceId: string | null; target: "registered"; state: "queued" }> {
      const receipt = await requestJson<unknown>(baseUrls, "/v1/remote-sessions/registered", {
        method: "POST", token, organizationId: orgId, body: { computerId, prompt, idempotencyKey },
        timeoutMs: 35_000, redirect: "error",
      });
      if (!isRecord(receipt) || receipt.target !== "registered" || receipt.state !== "queued" || receipt.computerId !== computerId
        || typeof receipt.commandId !== "string" || !receipt.commandId || receipt.commandId !== receipt.commandId.trim()
        || (receipt.workspaceId !== null && (typeof receipt.workspaceId !== "string" || !receipt.workspaceId || receipt.workspaceId !== receipt.workspaceId.trim()))) {
        throw new DenApiError(502, "unconfirmed_registered_session", "Couldn’t confirm the task on the selected computer. Try again.");
      }
      return { commandId: receipt.commandId, computerId, workspaceId: receipt.workspaceId, target: receipt.target, state: receipt.state };
    },

    async getRemoteSessionStatus(orgId: string, input: RemoteSessionStatusRequest & { cloudChat?: true }, options: { signal?: AbortSignal } = {}): Promise<RemoteSessionStatusResult> {
      const payload = await requestJson<unknown>(baseUrls, "/v1/remote-sessions/status", {
        method: "POST", token, organizationId: orgId, body: input, signal: options.signal,
        timeoutMs: (input.waitMs ?? 0) + DEFAULT_DEN_TIMEOUT_MS,
      });
      return remoteSessionStatusResultSchema.parse(payload);
    },

    async remoteSessionAction(orgId: string, action: "read" | "send" | "stop" | "answer", input: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
      const sendsCloudFiles = action === "send" && input.cloudChat === true && Array.isArray(input.files) && input.files.length > 0;
      if (sendsCloudFiles) signal?.throwIfAborted();
      return requestJson<unknown>(baseUrls, `/v1/remote-sessions/${action}`, {
        method: "POST", token, organizationId: orgId, body: input, signal,
        timeoutMs: sendsCloudFiles ? CLOUD_CHAT_FILE_TRANSFER_TIMEOUT_MS : 35_000,
        ...(sendsCloudFiles ? { redirect: "error", cache: "no-store", cancellable: true } : {}),
      });
    },

    async getCloudChatComposer(orgId: string, signal?: AbortSignal) {
      const payload = await requestJson<unknown>(baseUrls, "/v1/cloud/chats/composer", {
        method: "GET", token, organizationId: orgId, signal, cache: "no-store", redirect: "error",
      });
      return cloudChatComposerSchema.parse(payload);
    },

    async downloadCloudChatFile(orgId: string, sessionId: string, messageId: string, index: number, signal?: AbortSignal): Promise<Blob> {
      if (!sessionId || !messageId || sessionId === "." || sessionId === ".." || messageId === "." || messageId === ".."
        || !Number.isSafeInteger(index) || index < 0) {
        throw new DenApiError(400, "invalid_cloud_chat_file", "This attachment couldn’t be found.");
      }
      signal?.throwIfAborted();
      const response = await requestBinary(
        baseUrls,
        `/v1/cloud/chats/${encodeURIComponent(sessionId)}/messages/${encodeURIComponent(messageId)}/files/${index}`,
        { method: "GET", token, organizationId: orgId, signal, redirect: "error", timeoutMs: CLOUD_CHAT_FILE_TRANSFER_TIMEOUT_MS },
      );
      const blob = await response.blob();
      signal?.throwIfAborted();
      return blob;
    },

    async reviewSlackRequest(orgId: string, input: SlackReviewRequest, signal?: AbortSignal) {
      const payload = await requestJson<unknown>(baseUrls, "/v1/cloud/chats/slack-review", {
        method: "POST", token, organizationId: orgId, body: input, signal, cache: "no-store", timeoutMs: 35_000,
      });
      return slackReviewResponseSchema.parse(payload);
    },

    async listCloudChats(orgId: string, cursor?: string, signal?: AbortSignal) {
      const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
      const payload = await requestJson<unknown>(baseUrls, `/v1/cloud/chats${query}`, {
        method: "GET", token, organizationId: orgId, signal, cache: "no-store", timeoutMs: 35_000,
      });
      return cloudChatListSchema.parse(payload);
    },

    async createCloudChat(orgId: string, input: CreateCloudChat, signal?: AbortSignal) {
      const payload = await requestJson<unknown>(baseUrls, "/v1/cloud/chats", {
        method: "POST", token, organizationId: orgId, body: input, signal, timeoutMs: 35_000,
      });
      return cloudChatSchema.parse(payload);
    },

    async listCloudChatComputers(orgId: string, signal?: AbortSignal) {
      const payload = await requestJson<unknown>(baseUrls, "/v1/cloud/chats/computers", {
        method: "GET", token, organizationId: orgId, signal, cache: "no-store",
      });
      return cloudChatComputersSchema.parse(payload);
    },

    async getCloudChatRuns(orgId: string, sessionId: string, signal?: AbortSignal): Promise<CloudChatRuns> {
      const payload = await requestJson<unknown>(baseUrls, `/v1/cloud/chats/${encodeURIComponent(sessionId)}/runs`, {
        method: "GET", token, organizationId: orgId, signal, cache: "no-store",
      });
      return cloudChatRunsSchema.parse(payload);
    },

    async getCloudChatLiveReply(orgId: string, sessionId: string, cursor: string, signal?: AbortSignal): Promise<CloudChatLiveReply> {
      const id = cloudChatSessionIdSchema.parse(sessionId);
      const position = cloudChatLiveCursorSchema.parse(cursor);
      signal?.throwIfAborted();
      const payload = await requestJson<unknown>(baseUrls, `/v1/cloud/chats/${encodeURIComponent(id)}/live?cursor=${encodeURIComponent(position)}`, {
        method: "GET", token, organizationId: orgId, signal, cache: "no-store", redirect: "error",
        timeoutMs: CLOUD_CHAT_LIVE_HOLD_MS + DEFAULT_DEN_TIMEOUT_MS,
      });
      signal?.throwIfAborted();
      return cloudChatLiveReplySchema.parse(payload);
    },

    async getCloudChatBinding(orgId: string, sessionId: string, signal?: AbortSignal) {
      const payload = await requestJson<unknown>(baseUrls, `/v1/cloud/chats/${encodeURIComponent(sessionId)}/computer`, {
        method: "GET", token, organizationId: orgId, signal, cache: "no-store",
      });
      return cloudChatBindingSchema.parse(payload);
    },

    async cloudWorkspaceFile(orgId: string, sessionId: string, input: ChatWorkspaceFileRequest, signal?: AbortSignal) {
      const payload = await requestJson<unknown>(baseUrls, `/v1/cloud/chats/${encodeURIComponent(sessionId)}/computer/workspace`, {
        method: "POST", token, organizationId: orgId, body: input, signal, redirect: "error", timeoutMs: CLOUD_CHAT_FILE_TRANSFER_TIMEOUT_MS,
      });
      return chatWorkspaceFileResponseSchema.parse(payload);
    },

    async readCloudChatFile(orgId: string, sessionId: string, input: { path: string; revision: string }, signal?: AbortSignal) {
      const payload = await requestJson<unknown>(baseUrls, `/v1/cloud/chats/${encodeURIComponent(sessionId)}/computer/file`, {
        method: "POST", token, organizationId: orgId, body: input, signal,
      });
      return cloudChatSharedFileSchema.parse(payload);
    },

    async readCloudChatFileBytes(orgId: string, sessionId: string, input: { path: string; revision: string }, signal?: AbortSignal) {
      signal?.throwIfAborted();
      const response = await requestBinary(baseUrls, `/v1/cloud/chats/${encodeURIComponent(sessionId)}/computer/file/bytes`, {
        method: "POST", token, organizationId: orgId, body: input, signal, redirect: "error", explainFailure: true,
        timeoutMs: CLOUD_CHAT_FILE_TRANSFER_TIMEOUT_MS,
      });
      const data = await response.arrayBuffer();
      signal?.throwIfAborted();
      return { data, contentType: response.headers.get("content-type") ?? "application/octet-stream" };
    },

    async setCloudChatBinding(orgId: string, sessionId: string, input: { computerId: string | null; revision: string | null; approval?: "auto" | "ask" }, signal?: AbortSignal) {
      const payload = await requestJson<unknown>(baseUrls, `/v1/cloud/chats/${encodeURIComponent(sessionId)}/computer`, {
        method: "PUT", token, organizationId: orgId, body: input, signal,
      });
      return cloudChatBindingSchema.parse(payload);
    },

    async listMemberSessions(orgId: string, signal?: AbortSignal): Promise<MemberSessionListResponse> {
      const payload = await requestJson<unknown>(baseUrls, "/v1/sessions", {
        method: "GET", token, organizationId: orgId, signal, cache: "no-store",
      });
      return memberSessionListResponseSchema.parse(payload);
    },

    async getBoundRemoteSessions(
      orgId: string,
      options: { parentSessionId?: string; limit?: number; signal?: AbortSignal } = {},
    ): Promise<BoundRemoteSession[]> {
      const params = new URLSearchParams();
      if (options.parentSessionId) params.set("parentSessionId", options.parentSessionId);
      if (options.limit !== undefined) params.set("limit", String(options.limit));
      const suffix = params.size > 0 ? `?${params.toString()}` : "";
      const payload = await requestJson<unknown>(baseUrls, `/v1/remote-sessions/bound${suffix}`, {
        method: "GET", token, organizationId: orgId, signal: options.signal, cache: "no-store",
      });
      return boundRemoteSessionsResponseSchema.parse(payload).sessions;
    },

    async getRemoteSessionTail(
      orgId: string,
      threadKey: string,
      options: { signal?: AbortSignal } = {},
    ): Promise<RemoteSessionTailResponse> {
      const payload = await requestJson<unknown>(baseUrls, `/v1/remote-sessions/tail/${encodeURIComponent(threadKey)}`, {
        method: "GET", token, organizationId: orgId, signal: options.signal, cache: "no-store",
      });
      return remoteSessionTailResponseSchema.parse(payload);
    },

    async openProviderInventoryStream(orgId: string, signal: AbortSignal, onRevision: (revision: string) => void) {
      return readEvents("/v1/inference-providers/inventory/events", orgId, signal, (event, data) => {
        if (event === "inventory.changed" && isRecord(data) && typeof data.revision === "string" && data.revision) onRevision(data.revision);
      });
    },

    async openRemoteSessionStream(
      orgId: string,
      options: {
        signal: AbortSignal;
        onSnapshot: (event: RemoteSessionStreamSnapshotEvent) => void;
        onUpdate: (event: RemoteSessionStreamUpdateEvent) => void;
      },
    ): Promise<void> {
      return readEvents("/v1/remote-sessions/stream", orgId, options.signal, (event, payload) => {
        if (event === "snapshot") options.onSnapshot(remoteSessionStreamSnapshotEventSchema.parse(payload));
        else if (event === "update") options.onUpdate(remoteSessionStreamUpdateEventSchema.parse(payload));
      });
    },

    async getDeploymentFeatures(options: { cache?: RequestCache } = {}): Promise<Record<string, boolean>> {
      const payload = await requestJson<unknown>(baseUrls, "/v1/features", { method: "GET", ...(options.cache ? { cache: options.cache } : {}) });
      const features = isRecord(payload) && isRecord(payload.features) ? payload.features : {};
      return Object.fromEntries(Object.entries(features).filter((entry): entry is [string, boolean] => typeof entry[1] === "boolean"));
    },

    async getSandboxStatus(orgId: string, signal?: AbortSignal) {
      const payload = await requestJson<unknown>(baseUrls, "/v1/org/sandbox-status", {
        method: "GET", token, organizationId: orgId, signal, cache: "no-store",
      });
      return memberSandboxStatusSchema.parse(payload).state;
    },

    async listMyNotifications(orgId: string): Promise<Notification[]> {
      const payload = await requestJson<unknown>(baseUrls, "/v1/notifications?limit=20", { method: "GET", token, organizationId: orgId });
      return notificationListSchema.parse(payload).notifications;
    },

    async claimDesktopNotification(orgId: string, notificationId: string): Promise<boolean> {
      const payload = await requestJson<unknown>(baseUrls, `/v1/notifications/${encodeURIComponent(notificationId)}/desktop-claim`, { method: "POST", token, organizationId: orgId });
      return claimNotificationResponseSchema.parse(payload).claimed;
    },

    async getOrgDeployment(orgId: string): Promise<"cloud" | "self_hosted" | null> {
      const payload = await readOrganizationPayload(baseUrls, token, { organizationId: orgId, representation: "settings" });
      const capabilities = isRecord(payload) && isRecord(payload.deploymentCapabilities) ? payload.deploymentCapabilities : null;
      const deployment = capabilities?.deployment;
      return deployment === "cloud" || deployment === "self_hosted" ? deployment : null;
    },

    async getOrgFeatures(orgId: string): Promise<Record<string, boolean>> {
      const payload = await readOrganizationPayload(baseUrls, token, { organizationId: orgId, representation: "settings" });
      const features = isRecord(payload) && isRecord(payload.features) ? payload.features : {};
      const flags = Object.fromEntries(Object.entries(features).filter((entry): entry is [string, boolean] => typeof entry[1] === "boolean"));
      if (token && (flags.organizationSetting || flags.computerTerminals || flags.personalDrives)) {
        const context = parseOrganizationContext(payload, orgId, "settings");
        if (context) {
          organizationFeatureContexts.set(flags, {
            context,
            matches: settings => settings.activeOrgId === orgId && settings.authToken === token
              && settings.baseUrl === baseUrls.baseUrl && settings.apiBaseUrl === baseUrls.apiBaseUrl,
          });
        }
      }
      return flags;
    },

    async getOrgLlmProviderConnection(orgId: string, llmProviderId: string): Promise<DenOrgLlmProviderConnection> {
      const payload = await requestJson<unknown>(
        baseUrls,
        `/v1/llm-providers/${encodeURIComponent(llmProviderId)}/connect`,
        {
          method: "GET",
          token,
          organizationId: orgId,
        },
      );
      const provider = getDenOrgLlmProviderConnection(payload);
      if (!provider) {
        throw new DenApiError(500, "invalid_llm_provider_payload", "LLM provider response was missing connection details.");
      }
      return provider;
    },

    async listMcpConnections(orgId: string, scope: "usable" | "manageable" = "usable"): Promise<DenExternalMcpConnection[]> {
      const payload = await requestJson<unknown>(
        baseUrls,
        `/v1/mcp-connections?scope=${scope}`,
        { method: "GET", token, organizationId: orgId },
      );
      const connections = getDenExternalMcpConnections(payload);
      verifyInventory(payload, "connections", connections.length);
      return connections;
    },

    async listConnectorAccessRequests(orgId: string) {
      try {
        return await listAllConnectorRequests(cursor => requestJson<unknown>(baseUrls,
          `/v1/mcp-connections/access-requests${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`,
          { method: "GET", token, organizationId: orgId }));
      } catch (error) {
        if (error instanceof DenApiError && error.status === 404) return null;
        throw error;
      }
    },

    async requestConnectorAccess(orgId: string, input: { presetId: string; name: string }) {
      const result = await requestJson<unknown>(baseUrls, "/v1/mcp-connections/access-requests", {
        method: "POST", token, organizationId: orgId, body: input,
      });
      return connectorAccessRequestResponseSchema.parse(result).item;
    },

    async listMcpConnectionPresets(orgId: string): Promise<DenExternalMcpPreset[]> {
      const payload = await requestJson<unknown>(
        baseUrls,
        "/v1/mcp-connections/presets",
        { method: "GET", token, organizationId: orgId },
      );
      return getDenExternalMcpPresets(payload);
    },

    async discoverMcpConnectionRequirements(orgId: string, url: string): Promise<DenMcpDiscovery> {
      const payload = await requestJson<unknown>(
        baseUrls,
        "/v1/mcp-connections/discover",
        { method: "POST", token, organizationId: orgId, body: { url } },
      );
      const discovery = parseDenMcpDiscovery(payload);
      if (!discovery) {
        throw new DenApiError(500, "invalid_mcp_discovery_payload", "MCP discovery response was invalid.");
      }
      return discovery;
    },

    async createPersonalMcpConnection(
      orgId: string,
      input: { name: string; url: string; authType: "oauth" | "none" },
    ): Promise<string> {
      const payload = await requestJson<unknown>(baseUrls, "/v1/mcp-connections", {
        method: "POST",
        token,
        organizationId: orgId,
        body: {
          name: input.name,
          url: input.url,
          authType: input.authType,
          credentialMode: input.authType === "oauth" ? "per_member" : "shared",
          access: { orgWide: false, memberIds: [], teamIds: [] },
        },
      });
      const id = isRecord(payload) && typeof payload.id === "string" ? payload.id : "";
      if (!id) throw new DenApiError(500, "invalid_mcp_connection_payload", "MCP connection create response was invalid.");
      return id;
    },

    async setMcpConnectionAccess(orgId: string, connectionId: string, access: DenConnectionAccess): Promise<void> {
      await requestJson<unknown>(baseUrls, `/v1/mcp-connections/${encodeURIComponent(connectionId)}/access`, {
        method: "PUT", token, organizationId: orgId, body: { access },
      });
    },

    async deleteMcpConnection(orgId: string, connectionId: string): Promise<void> {
      await requestJson<unknown>(baseUrls, `/v1/mcp-connections/${encodeURIComponent(connectionId)}`, {
        method: "DELETE", token, organizationId: orgId,
      });
    },

    async checkMcpConnection(orgId: string, connectionId: string): Promise<void> {
      await requestJson<unknown>(baseUrls, `/v1/mcp-connections/${encodeURIComponent(connectionId)}/check`, {
        method: "POST", token, organizationId: orgId,
      });
    },

    async startMcpConnectionConnect(orgId: string, connectionId: string): Promise<DenMcpConnectionConnectStart> {
      const payload = await requestJson<unknown>(
        baseUrls,
        `/v1/mcp-connections/${encodeURIComponent(connectionId)}/connect/start`,
        { method: "GET", token, organizationId: orgId },
      );
      const result = getDenMcpConnectionConnectStart(payload);
      if (!result) {
        throw new DenApiError(500, "invalid_mcp_connection_payload", "MCP connection connect response was invalid.");
      }
      return result;
    },

    async disconnectOauthProviderAccount(orgId: string, providerId: string): Promise<void> {
      await requestJson<unknown>(
        baseUrls,
        `/v1/oauth-providers/${encodeURIComponent(providerId)}/disconnect`,
        { method: "POST", token, organizationId: orgId },
      );
    },

    async setMyMcpCredential(orgId: string, connectionId: string, apiKey: string): Promise<void> {
      await requestJson<unknown>(
        baseUrls,
        `/v1/mcp-connections/${encodeURIComponent(connectionId)}/my-credential`,
        { method: "PUT", token, organizationId: orgId, body: { apiKey } },
      );
    },

    async saveMcpConnectionSharedKey(orgId: string, connectionId: string, apiKey: string, options: { expectedUpdatedAt?: string } = {}): Promise<void> {
      await requestJson<unknown>(
        baseUrls,
        `/v1/mcp-connections/${encodeURIComponent(connectionId)}/shared-credential`,
        { method: "PUT", token, organizationId: orgId, body: { apiKey, ...(options.expectedUpdatedAt ? { expectedUpdatedAt: options.expectedUpdatedAt } : {}) } },
      );
    },

    async savePluginConnectionKey(orgId: string, input: { pluginId: string; configObjectId: string; serverName: string; apiKey: string }): Promise<void> {
      await requestJson<unknown>(
        baseUrls,
        `/v1/plugins/${encodeURIComponent(input.pluginId)}/mcp-connections`,
        { method: "POST", token, organizationId: orgId, body: { configObjectId: input.configObjectId, serverName: input.serverName, authType: "apikey", credentialMode: "shared", apiKey: input.apiKey } },
      );
    },

    async gatewayCredentialSetReady(orgId: string, inferenceProviderId: string, credentialSetId: string): Promise<boolean> {
      const payload = await requestJson<unknown>(
        baseUrls,
        `/v1/inference-providers/${encodeURIComponent(inferenceProviderId)}/credential-sets`,
        { method: "GET", token, organizationId: orgId },
      );
      const sets = isRecord(payload) && Array.isArray(payload.credentialSets) ? payload.credentialSets : [];
      return sets.some((set) => isRecord(set) && set.id === credentialSetId && set.credentialStatus === "ready");
    },

    async saveGatewayProviderCredential(orgId: string, inferenceProviderId: string, credentialSetId: string, body: { credential: { kind: "aws_keys" | "gcp_service_account"; secret: string } } | { apiKeys: Record<string, string> }): Promise<void> {
      await requestJson<unknown>(
        baseUrls,
        `/v1/inference-providers/${encodeURIComponent(inferenceProviderId)}/credential-sets/${encodeURIComponent(credentialSetId)}`,
        { method: "PATCH", token, organizationId: orgId, body },
      );
    },

    async saveGatewayProviderKey(orgId: string, inferenceProviderId: string, credentialSetId: string, apiKey: string): Promise<void> {
      await requestJson<unknown>(
        baseUrls,
        `/v1/inference-providers/${encodeURIComponent(inferenceProviderId)}/credential-sets/${encodeURIComponent(credentialSetId)}`,
        { method: "PATCH", token, organizationId: orgId, body: { credential: { kind: "api_key", secret: apiKey } } },
      );
    },

    async disconnectMyMcpConnectionAccount(orgId: string, connectionId: string): Promise<void> {
      await requestJson<unknown>(
        baseUrls,
        `/v1/mcp-connections/${encodeURIComponent(connectionId)}/disconnect-my-account`,
        { method: "POST", token, organizationId: orgId },
      );
    },

    async listOrgMarketplaces(orgId: string): Promise<DenOrgMarketplace[]> {
      const payload = await requestJson<unknown>(
        baseUrls,
        `/v1/marketplaces?status=active&limit=100`,
        { method: "GET", token, organizationId: orgId },
      );
      return getOrgMarketplaces(payload);
    },

    async listAssignedMarketplaceCapabilities(orgId: string): Promise<DenAssignedMarketplaceCapability[]> {
      const payload = await requestJson<unknown>(
        baseUrls,
        "/v1/resources/marketplace-capabilities",
        { method: "GET", token, organizationId: orgId },
      );
      const capabilities = getAssignedMarketplaceCapabilities(payload);
      verifyInventory(payload, "items", capabilities.length, hasModeledObjectType);
      return capabilities;
    },

    async listMeLibraryPlugins(orgId: string): Promise<DenMeLibraryPlugin[]> {
      const payload = await requestJson<unknown>(
        baseUrls,
        "/v1/me/library",
        { method: "GET", token, organizationId: orgId },
      );
      const plugins = getMeLibraryPlugins(payload);
      verifyInventory(payload, "items", plugins.length, (item) => isRecord(item) && item.type === "plugin");
      return plugins;
    },

    async getInventoryRevision(orgId: string): Promise<string | null> {
      try {
        const payload = await requestJson<unknown>(
          baseUrls,
          "/v1/org/inventory-revision",
          { method: "GET", token, organizationId: orgId },
        );
        return isRecord(payload) && typeof payload.revision === "string" ? payload.revision : null;
      } catch (error) {
        if (error instanceof DenApiError && [404, 405, 501].includes(error.status)) return null;
        throw error;
      }
    },

    async getOrgMarketplaceResolved(orgId: string, marketplaceId: string): Promise<DenOrgMarketplaceResolved> {
      const payload = await requestJson<unknown>(
        baseUrls,
        `/v1/marketplaces/${encodeURIComponent(marketplaceId)}/resolved`,
        { method: "GET", token, organizationId: orgId },
      );
      const resolved = getOrgMarketplaceResolved(payload);
      if (!resolved) {
        throw new DenApiError(500, "invalid_marketplace_payload", "Marketplace response was missing plugin details.");
      }
      verifyInventory(isRecord(payload) ? payload.item : null, "plugins", resolved.plugins.length);
      return resolved;
    },

    getOrgPluginResolved: getPluginResolved,

    async getOrgPluginsResolved(orgId: string, plugins: DenOrgPlugin[]): Promise<DenOrgPluginResolved[]> {
      const batches: DenOrgPlugin[][] = [];
      for (let start = 0; start < plugins.length; start += RESOLVED_PLUGINS_BATCH_SIZE) {
        batches.push(plugins.slice(start, start + RESOLVED_PLUGINS_BATCH_SIZE));
      }
      try {
        return (await Promise.all(batches.map(async (batch) => {
          const payload = await requestJson<unknown>(
            baseUrls,
            `/v1/resolved-plugins?pluginIds=${batch.map((plugin) => encodeURIComponent(plugin.id)).join(",")}`,
            { method: "GET", token, organizationId: orgId },
          );
          return batch.map((plugin) => pluginResolvedFromBatch(plugin, payload));
        }))).flat();
      } catch (error) {
        if (!(error instanceof DenApiError) || error.status !== 404) throw error;
        return Promise.all(plugins.map((plugin) => getPluginResolved(orgId, plugin)));
      }
    },

    async createOrgPlugin(
      orgId: string,
      input: {
        name: string;
        description?: string | null;
        components: Array<{
          type: "skill" | "command" | "agent" | "mcp";
          input: {
            rawSourceText?: string;
            normalizedPayloadJson?: Record<string, unknown>;
            metadata: { name: string; description?: string };
          };
          connection?: {
            authType: "oauth" | "apikey" | "none";
            credentialMode: "per_member" | "shared";
            apiKey?: string;
            oauthClient?: { clientId: string; clientSecret?: string };
          };
        }>;
        orgWide?: boolean;
        marketplaceId?: string;
      },
    ): Promise<string> {
      const marketplaceId = input.marketplaceId?.trim() || undefined;
      const payload = await requestJson<unknown>(
        baseUrls,
        "/v1/plugins",
        {
          method: "POST",
          token,
          organizationId: orgId,
          body: {
            name: input.name,
            description: input.description ?? null,
            components: input.components,
            orgWide: input.orgWide === true,
            ...(marketplaceId ? { marketplaceId } : {}),
          },
        },
      );
      const item = isRecord(payload) && isRecord(payload.item) ? payload.item : null;
      const pluginId = item && typeof item.id === "string" ? item.id : null;
      if (!pluginId) {
        throw new DenApiError(500, "invalid_plugin_payload", "Plugin was created but no id was returned.");
      }
      return pluginId;
    },

    async listMeLibraryItems(orgId: string): Promise<DenLibraryItem[]> {
      const payload = await requestJson<unknown>(baseUrls, "/v1/me/library", { method: "GET", token, organizationId: orgId });
      return parseDenLibraryItems(payload);
    },

    async getLibraryOrgDirectory(orgId: string): Promise<DenLibraryOrgDirectory> {
      const payload = await readOrganizationPayload(baseUrls, token, { organizationId: orgId, representation: "full" });
      return parseDenLibraryOrgDirectory(payload);
    },

    async listPluginAccess(orgId: string, pluginId: string): Promise<DenLibraryAccessGrant[]> {
      const payload = await requestJson<unknown>(
        baseUrls,
        `/v1/plugins/${encodeURIComponent(pluginId)}/access?limit=100`,
        { method: "GET", token, organizationId: orgId },
      );
      return parseDenLibraryAccessGrants(payload);
    },

    async listManagedPluginAccess(orgId: string): Promise<Map<string, DenLibraryAccessGrant[]>> {
      const payload = await requestJson<unknown>(
        baseUrls,
        "/v1/plugins?status=active&limit=100&includeAccess=true",
        { method: "GET", token, organizationId: orgId },
      );
      return parseDenPluginListAccess(payload);
    },

    async grantPluginAccess(
      orgId: string,
      pluginId: string,
      target: { teamId: string } | { orgMembershipId: string } | { orgWide: true },
    ): Promise<DenLibraryAccessGrant | null> {
      const payload = await requestJson<unknown>(
        baseUrls,
        `/v1/plugins/${encodeURIComponent(pluginId)}/access`,
        { method: "POST", token, organizationId: orgId, body: { ...target, role: "viewer" } },
      );
      return parseDenLibraryAccessGrant(payload);
    },

    async revokePluginAccess(orgId: string, pluginId: string, grantId: string): Promise<void> {
      await requestJson<unknown>(
        baseUrls,
        `/v1/plugins/${encodeURIComponent(pluginId)}/access/${encodeURIComponent(grantId)}`,
        { method: "DELETE", token, organizationId: orgId },
      );
    },

    async getBuiltMcpAppPublicSharing(orgId: string, appId: string): Promise<DenBuiltMcpAppPublicSharing> {
      const payload = await requestJson<unknown>(
        baseUrls,
        `/v1/mcp-apps/${encodeURIComponent(appId)}/public-sharing`,
        { method: "GET", token, organizationId: orgId, cache: "no-store" },
      );
      return parseBuiltMcpAppPublicSharing(payload);
    },

    async getBuiltMcpAppShareLink(orgId: string, appId: string): Promise<{ url: string }> {
      const payload = await requestJson<unknown>(
        baseUrls,
        `/v1/mcp-apps/${encodeURIComponent(appId)}/share-link`,
        { method: "GET", token, organizationId: orgId, cache: "no-store" },
      );
      if (!isRecord(payload) || typeof payload.url !== "string" || !URL.canParse(payload.url)) {
        throw new Error("Invalid artifact share link response.");
      }
      const { protocol } = new URL(payload.url);
      if (protocol !== "https:" && protocol !== "http:") throw new Error("Invalid artifact share link response.");
      return { url: payload.url };
    },

    async setBuiltMcpAppPublicSharing(
      orgId: string,
      appId: string,
      body: { public: boolean; expectedRevisionId: string },
    ): Promise<DenBuiltMcpAppPublicSharing> {
      const payload = await requestJson<unknown>(
        baseUrls,
        `/v1/mcp-apps/${encodeURIComponent(appId)}/public-sharing`,
        { method: "PUT", token, organizationId: orgId, body },
      );
      return parseBuiltMcpAppPublicSharing(payload);
    },

    async deleteBuiltMcpApp(orgId: string, appId: string): Promise<void> {
      await requestJson<unknown>(
        baseUrls,
        `/v1/config-objects/${encodeURIComponent(appId)}/delete`,
        { method: "POST", token, organizationId: orgId, body: {} },
      );
    },

    async archivePlugin(orgId: string, pluginId: string): Promise<void> {
      await requestJson<unknown>(
        baseUrls,
        `/v1/plugins/${encodeURIComponent(pluginId)}/archive`,
        { method: "POST", token, organizationId: orgId, body: {} },
      );
    },

    async restorePlugin(orgId: string, pluginId: string): Promise<void> {
      await requestJson<unknown>(
        baseUrls,
        `/v1/plugins/${encodeURIComponent(pluginId)}/restore`,
        { method: "POST", token, organizationId: orgId, body: {} },
      );
    },

    async listPluginFiles(orgId: string, pluginId: string): Promise<DenLibraryPluginFile[]> {
      const payload = await requestJson<unknown>(
        baseUrls,
        `/v1/plugins/${encodeURIComponent(pluginId)}/config-objects`,
        { method: "GET", token, organizationId: orgId },
      );
      return parseDenLibraryPluginFiles(payload);
    },

    async getLatestConfigObjectVersion(orgId: string, configObjectId: string): Promise<DenLibraryConfigObjectVersion | null> {
      const payload = await requestJson<unknown>(
        baseUrls,
        `/v1/config-objects/${encodeURIComponent(configObjectId)}/versions/latest`,
        { method: "GET", token, organizationId: orgId },
      );
      return parseDenLibraryConfigObjectVersion(payload);
    },

    async createConfigObjectVersion(
      orgId: string,
      configObjectId: string,
      input: { rawSourceText: string; metadata: { name: string; description?: string } },
    ): Promise<void> {
      await requestJson<unknown>(
        baseUrls,
        `/v1/config-objects/${encodeURIComponent(configObjectId)}/versions`,
        { method: "POST", token, organizationId: orgId, body: { input } },
      );
    },
  };
}

export type DenClient = ReturnType<typeof createDenClient>;

export type DenMcpTokenMintContext = {
  baseUrl: string;
  authToken: string | null;
  orgId: string | null;
};

export async function mintCloudControlMcpToken(context?: DenMcpTokenMintContext): Promise<DenMcpToken | null> {
  const settings = context ?? readDenSettings();
  const token = settings.authToken?.trim() ?? "";
  const orgId = ("orgId" in settings ? settings.orgId : settings.activeOrgId)?.trim() ?? "";
  if (!token || !orgId) {
    return null;
  }
  const client = createDenClient({
    baseUrl: settings.baseUrl,
    token,
  });
  return client.mintMcpToken(orgId);
}
