import type { WorkspaceWire } from "@openwork/types/workspace";

export type WorkspaceType = "local";

export type ApprovalMode = "manual" | "auto";

export type TokenScope = "owner" | "collaborator" | "viewer";

export type SandboxBackend = "none" | "docker" | "container";

export type ProviderPlacement = "in-sandbox" | "host-machine" | "client-machine" | "external";

export type LogFormat = "pretty" | "json";

export interface WorkspaceConfig {
  chatHome?: boolean;
  id?: string;
  path: string;
  name?: string;
  preset?: string;
  workspaceType?: WorkspaceType;
  baseUrl?: string;
  directory?: string;
  displayName?: string;
  sandboxBackend?: string;
  sandboxRunId?: string;
  sandboxContainerName?: string;
  opencodeUsername?: string;
  opencodePassword?: string;
}

export interface WorkspaceInfo {
  chatHome?: boolean;
  id: string;
  name: string;
  path: string;
  preset: string;
  workspaceType: WorkspaceType;
  baseUrl?: string;
  directory?: string;
  displayName?: string;
  sandboxBackend?: string;
  sandboxRunId?: string;
  sandboxContainerName?: string;
  opencodeUsername?: string;
  opencodePassword?: string;
  opencode?: {
    baseUrl?: string;
    directory?: string;
    username?: string;
    password?: string;
  };
}

type Extends<A extends B, B> = A;
type _WorkspaceInfoFitsWire = Extends<WorkspaceInfo, WorkspaceWire>;
type _WorkspaceInfoKeysKnown = Extends<keyof WorkspaceInfo, keyof WorkspaceWire>;

export interface OpencodeConfigFile {
  path: string;
  exists: boolean;
  content: string | null;
}

export interface ApprovalConfig {
  mode: ApprovalMode;
  timeoutMs: number;
}

export type LocalManagedMcpVaultKeyProvider = () => Promise<Uint8Array>;

export type DriveFileApprovalRequest = {
  provider: "google-workspace" | "microsoft-365";
  action: "push" | "overwrite" | "pull";
  path: string;
  fileId: string;
  name: string;
  webViewLink?: string | null;
  mode?: "replace" | "copy";
};

export type DesktopFreeSigner = {
  identity(): Promise<{ machineId: string }>;
  sign(input: { method: string; path: string; body: Uint8Array; authorization: string; nonce?: string }): Promise<string>;
};

export type DesktopFreeHost = Partial<DesktopFreeSigner> & {
  currentVersion: string;
  eligible: () => boolean;
};

export interface ServerConfig {
  imageProviders?: readonly import("./extensions/image-service.js").ImageProvider[];
  imageMeter?: import("./extensions/image-service.js").ImageMeter;
  sessionHarnesses?: readonly import("./session-harness.js").SessionHarness[];
  sessionTransport?: ReturnType<typeof import("./session-harness.js").createSessionTransport>;
  transcriptionTargets?: readonly import("./extensions/speech-service.js").TranscriptionTarget[];
  confirmTranscription?: import("./extensions/speech-service.js").TranscriptionApproval;
  extensionActionAccess?: import("./extensions/action-admission.js").ActionAccess;
  extensionActions?: readonly import("./extensions/index.js").ExtensionActionContribution[];
  desktopWorkspaceMcpApps?: boolean;
  computerExecutors?: readonly import("./computers/executors/index.js").ComputerExecutorProvider[];
  sandboxProviders?: readonly import("./workspace-sandbox-provider.js").WorkspaceSandboxProvider[];
  host: string;
  port: number;
  token: string;
  hostToken: string;
  configPath?: string;
  opencodeBaseUrl?: string;
  externalOpencode?: boolean;
  opencodeDirectory?: string;
  opencodeUsername?: string;
  opencodePassword?: string;
  approval: ApprovalConfig;
  corsOrigins: string[];
  allowedHosts?: string[];
  workspaces: WorkspaceInfo[];
  authorizedRoots: string[];
  readOnly: boolean;
  startedAt: number;
  tokenSource: "cli" | "env" | "file" | "generated";
  hostTokenSource: "cli" | "env" | "file" | "generated";
  logFormat: LogFormat;
  logRequests: boolean;
  localManagedMcpVaultKey?: LocalManagedMcpVaultKeyProvider;
  driveFileApproval?: (request: DriveFileApprovalRequest) => Promise<boolean>;
  resumeInterruptedTasks?: boolean;
  anonymousInference?: { desktop: DesktopFreeHost };
  trustedDenOrigin?: string;
  onDesktopUpdateModeAnswered?: () => Promise<void>;
  engineSystemProxyEnv?: () => Promise<Record<string, string>>;
  freshInstallEngine?: "v2";
  engineAutoUpgrade?: boolean;
  engineForcePolicy?: boolean;
}

export interface Capabilities {
  schemaVersion: number;
  serverVersion: string;
  opencodeVersion: string;
  providerSync: true;
  skills: { read: boolean; write: boolean; source: "openwork" | "opencode" };
  plugins: { read: boolean; write: boolean };
  mcp: { read: boolean; write: boolean };
  commands: { read: boolean; write: boolean };
  config: { read: boolean; write: boolean };
  engine: { rollover: boolean };

  approvals: { mode: ApprovalMode; timeoutMs: number };
  sandbox: { enabled: boolean; backend: SandboxBackend };
  tokens: { scoped: boolean; scopes: TokenScope[] };
  proxy: {
    opencode: boolean;
  };
  toolProviders: {
    browser: {
      enabled: boolean;
      placement: ProviderPlacement;
      mode: "none" | "headless" | "interactive";
    };
    files: {
      injection: boolean;
      outbox: boolean;
      inboxPath: string;
      outboxPath: string;
      maxBytes: number;
    };
  };
}

export type ReloadReason = "plugins" | "skills" | "mcp" | "config" | "agents" | "commands";

export type ReloadTrigger = {
  type: "skill" | "plugin" | "config" | "mcp" | "agent" | "command";
  name?: string;
  action?: "added" | "removed" | "updated";
  path?: string;
};

export interface ReloadEvent {
  id: string;
  seq: number;
  workspaceId: string;
  reason: ReloadReason;
  trigger?: ReloadTrigger;
  timestamp: number;
}

export interface ApiErrorBody {
  code: string;
  message: string;
  details?: unknown;
}

export interface PluginItem {
  spec: string;
  source: "config" | "dir.project" | "dir.global";
  scope: "project" | "global";
  path?: string;
}

export interface McpItem {
  name: string;
  config: Record<string, unknown>;
  source: "config.project" | "config.global" | "config.remote";
  disabledByTools?: boolean;
  toolDenies?: Array<{
    source: "config.project" | "config.global";
    style: "tools.deny" | "tools" | "permission" | "permissions";
    pattern: string;
    matched: string;
  }>;
}

export interface SkillItem {
  name: string;
  path: string;
  description: string;
  scope: "project" | "global";
  trigger?: string;
  error?: string;
}

export interface CommandItem {
  name: string;
  description?: string;
  template: string;
  agent?: string;
  model?: string | null;
  subtask?: boolean;
  scope: "workspace" | "global";
}

export interface Actor {
  type: "remote" | "host";
  clientId?: string;
  tokenHash?: string;
  scope?: TokenScope;
}

export interface ApprovalRequest {
  id: string;
  workspaceId: string;
  action: string;
  summary: string;
  paths: string[];
  createdAt: number;
  actor: Actor;
}

export type UiControlKind = "context" | "query" | "command";

export interface UiControlRequest {
  id: string;
  kind: UiControlKind;
  input?: unknown;
  createdAt: number;
}

export interface AuditEntry {
  id: string;
  workspaceId: string;
  actor: Actor;
  action: string;
  target: string;
  summary: string;
  timestamp: number;
}
