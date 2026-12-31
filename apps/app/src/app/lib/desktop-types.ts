import type { WorkspaceWire } from "@openwork/types/workspace";

export type {
  AppBuildInfo,
  BrandIconApplyResult,
  BrandIconState,
  CacheResetResult,
  DesktopBootstrapConfig,
  DesktopDistributionInfo,
  DesktopIntegrationIssue,
  DesktopIntegrationResult,
  DesktopIntegrationStatus,
  DesktopCommandArgs,
  DesktopCommandInvokers,
  DesktopCommandMap,
  DesktopCommandName,
  DesktopCommandResult,
  DesktopBinaryDownloadResult,
  DesktopFetchInit,
  DesktopFetchResult,
  DesktopStartupTimings,
  EngineDoctorResult,
  EngineInfo,
  EvalRelaunchResult,
  ExecResult,
  LocalSkillCard,
  LocalSkillContent,
  NativeContextMenuItem,
  NativeContextMenuRequest,
  NukeManifestPreview,
  NukeOptions,
  NukeReceipt,
  NukeReceiptError,
  OpencodeCommandDraft,
  OpencodeConfigFile,
  OpencodeExecutionEnvEntry,
  OpencodeExecutionSnapshot,
  OpenworkDockerCleanupResult,
  OpenworkServerInfo,
  UpdaterEnvironment,
  WorkspaceCreateInput,
  WorkspaceExportSummary,
  WorkspaceList,
  WorkspaceOpenworkConfig,
} from "@openwork/types/desktop-ipc";

export type WorkspaceInfo = WorkspaceWire;

export type { BrowserPanelTab } from "@openwork/browser-tabs";

export type LocalBackendPinRef = Pick<import("@openwork/types/extensions").ExtensionPin, "id" | "revision" | "digest">;

export type LocalBackendStatus = {
  granted: boolean;
  agentTools: boolean;
  state: string;
  restarts: number;
  lastError: string | null;
  platformSupported: boolean;
  mcpUrl: string | null;
  cancelled?: boolean;
};

export type DesktopLocalBackendPortHandle = {
  postMessage: (data: unknown) => void;
  close: () => void;
};

export type DesktopLocalBackendBridge = {
  syncSession: (payload: {
    organizationId: string;
    userId: string;
    memberId: string;
    pins: Array<Pick<import("@openwork/types/extensions").ExtensionPin, "id" | "revision" | "digest" | "localBackend">>;
  }) => Promise<{ ok: true }>;
  status: (scope: {
    organizationId: string;
    memberId: string;
    providerId: string;
    digest?: string;
  }) => Promise<LocalBackendStatus>;
  register: (payload: {
    organizationId: string;
    memberId: string;
    provider: LocalBackendPinRef;
    release: import("@openwork/types/extensions").ExtensionRelease;
  }) => Promise<LocalBackendStatus>;
  enable: (payload: {
    organizationId: string;
    memberId: string;
    provider: LocalBackendPinRef;
    release: import("@openwork/types/extensions").ExtensionRelease;
    agentTools?: boolean;
  }) => Promise<LocalBackendStatus>;
  disable: (scope: {
    organizationId: string;
    memberId: string;
    providerId: string;
    digest?: string;
  }) => Promise<LocalBackendStatus>;
  connect: (
    payload: {
      organizationId: string;
      memberId: string;
      consumer: LocalBackendPinRef;
      provider: LocalBackendPinRef;
      permissions: readonly string[];
      allowSelf?: boolean;
    },
    onMessage: (data: unknown) => void,
    onClose: () => void,
  ) => DesktopLocalBackendPortHandle;
};
