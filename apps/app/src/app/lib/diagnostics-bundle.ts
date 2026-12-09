import { isHostedDenHost, readDenBootstrapConfig, readDenSettings } from "./den";
import { readDevLogs, type DevLogRecord } from "./dev-log";
import { connectionDiagnosticHistory } from "./connection-diagnostic-history";
import {
  appBuildInfo,
  engineInfo,
  openworkServerInfo,
  readDesktopDistributionInfo,
  runtimeStatus,
  type AppBuildInfo,
  type EngineInfo,
  type OpencodeExecutionSnapshot,
  type OpenworkServerInfo,
} from "./desktop";
import { readPerfLogs, type PerfLogRecord } from "./perf-log";
import { sanitizeCloudMcpHealthDiagnostic } from "./diagnostic-sanitizer";
import {
  readOpenworkServerSettings,
  type OpenworkServerSettings,
  type OpenworkServerStatus,
} from "./openwork-server";
import { isDesktopRuntime } from "../utils";

export type DiagnosticsBundleContext = {
  anyActiveRuns?: boolean;
  canReloadWorkspace?: boolean;
  clientConnected?: boolean;
  developerMode?: boolean;
  hostConnectUrl?: string;
  hostConnectUrlUsesMdns?: boolean;
  hostInfo?: OpenworkServerInfo | null;
  openworkServerStatus?: OpenworkServerStatus;
  openworkServerUrl?: string;
  runtimeWorkspaceId?: string | null;
  cloudMcpHealth?: unknown;
};

export type DiagnosticsBundleInputs = {
  capturedAt: string;
  desktopRuntime: boolean;
  appInfo: AppBuildInfo | null;
  desktopStartupLog?: unknown;
  engineInfo: EngineInfo | null;
  openworkServerSettings: OpenworkServerSettings;
  hostInfo: OpenworkServerInfo | null;
  developerLogs: DevLogRecord[];
  perfLogs: PerfLogRecord[];
  context?: DiagnosticsBundleContext;
  cloudMcpHealth?: unknown;
};

type DiagnosticsExecution = {
  command: string;
  args: string[];
  cwd: string;
  env: Array<{
    name: string;
    value: string;
    redacted: boolean;
  }>;
};

function pickAppInfo(info: AppBuildInfo | null) {
  if (!info) return null;
  return {
    version: info.version,
    gitSha: info.gitSha ?? null,
    buildEpoch: info.buildEpoch ?? null,
    openworkDevMode: info.openworkDevMode ?? null,
  };
}

function pickExecution(execution: OpencodeExecutionSnapshot | null): DiagnosticsExecution | null {
  if (!execution) return null;
  return {
    command: execution.command,
    args: execution.args.map((arg) => arg),
    cwd: execution.cwd,
    env: execution.env.map((entry) => ({
      name: entry.name,
      value: entry.value,
      redacted: entry.redacted,
    })),
  };
}

function pickEngineInfo(info: EngineInfo | null) {
  if (!info) return null;
  return {
    running: info.running,
    runtime: info.runtime,
    managedByServer: info.managedByServer,
    baseUrl: info.baseUrl,
    projectDir: info.projectDir,
    hostname: info.hostname,
    port: info.port,
    pid: info.pid,
    opencodeBinPath: info.opencodeBinPath,
    opencodeBinSource: info.opencodeBinSource,
    lastStdout: info.lastStdout,
    lastStderr: info.lastStderr,
    execution: pickExecution(info.execution),
  };
}

function pickHostInfo(info: OpenworkServerInfo | null) {
  if (!info) return null;
  return {
    running: Boolean(info.running),
    baseUrl: info.baseUrl ?? null,
    lastStdout: info.lastStdout ?? null,
    lastStderr: info.lastStderr ?? null,
  };
}

function defaultHostConnectUrl(hostInfo: OpenworkServerInfo | null) {
  return hostInfo?.baseUrl ?? "";
}

function addSecretValue(secrets: string[], value: string | null | undefined) {
  const secret = value?.trim() ?? "";
  if (secret.length < 4 || secrets.includes(secret)) return;
  secrets.push(secret);
}

function collectSecretValues(input: DiagnosticsBundleInputs) {
  const secrets: string[] = [];
  addSecretValue(secrets, readDenSettings().authToken);
  addSecretValue(secrets, input.openworkServerSettings.token);
  addSecretValue(secrets, input.openworkServerSettings.hostToken);
  addSecretValue(secrets, input.hostInfo?.clientToken);
  addSecretValue(secrets, input.hostInfo?.ownerToken);
  addSecretValue(secrets, input.hostInfo?.hostToken);
  addSecretValue(secrets, input.engineInfo?.opencodePassword);
  return secrets;
}

function scrubKnownSecretValues(value: string, secrets: string[]) {
  let output = value;
  for (const secret of secrets) {
    output = output.split(secret).join("[redacted]");
  }
  return output;
}

function diagnosticDenUrl(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url : null;
  } catch {
    return null;
  }
}

export function composeDiagnosticsBundleJson(input: DiagnosticsBundleInputs): string {
  const bootstrap = readDenBootstrapConfig();
  const distribution = readDesktopDistributionInfo();
  const baseUrl = diagnosticDenUrl(bootstrap.baseUrl);
  const apiUrl = diagnosticDenUrl(bootstrap.apiBaseUrl);
  const context = input.context;
  const urlOverride = input.openworkServerSettings.urlOverride?.trim() ?? "";
  const token = input.openworkServerSettings.token?.trim() ?? "";
  const hostConnectUrl = context?.hostConnectUrl ?? defaultHostConnectUrl(input.hostInfo);
  const hostConnectUrlUsesMdns = context?.hostConnectUrlUsesMdns ?? hostConnectUrl.includes(".local");
  const clientConnected = context?.clientConnected === true;
  const bundle = {
    capturedAt: input.capturedAt,
    connectionHistory: connectionDiagnosticHistory.read(),
    app: pickAppInfo(input.appInfo),
    desktopStartupLog: input.desktopStartupLog ?? null,
    opencodeEngine: pickEngineInfo(input.engineInfo),
    runtime: {
      tauri: input.desktopRuntime,
      developerMode: context?.developerMode === true,
    },
    workspace: {
      runtimeWorkspaceId: context?.runtimeWorkspaceId ?? null,
      clientConnected,
      anyActiveRuns: context?.anyActiveRuns === true,
    },
    openworkServer: {
      status: context?.openworkServerStatus ?? (clientConnected ? "connected" : "disconnected"),
      url: context?.openworkServerUrl ?? "",
      settings: {
        urlOverride: urlOverride || null,
        tokenPresent: Boolean(token),
      },
      host: pickHostInfo(input.hostInfo),
    },
    controlPlane: {
      baseUrl: baseUrl?.origin ?? null,
      apiBaseUrl: apiUrl?.pathname.replace(/\/+$/, "").endsWith("/api/den") ? `${apiUrl.origin}/api/den` : apiUrl?.origin ?? null,
      isHosted: Boolean(baseUrl && isHostedDenHost(baseUrl.hostname)),
      source: bootstrap.source,
      distributionFlavor: distribution.flavor,
      enterpriseActivated: Boolean(bootstrap.enterpriseActivation?.activatedAt && bootstrap.enterpriseActivation.denBaseUrl),
    },
    cloudMcp: sanitizeCloudMcpHealthDiagnostic(input.cloudMcpHealth ?? context?.cloudMcpHealth ?? null),
    reload: {
      canReloadWorkspace: context?.canReloadWorkspace === true,
    },
    sharing: {
      hostConnectUrl: hostConnectUrl || null,
      hostConnectUrlUsesMdns,
    },
    performance: {
      retainedEntries: input.perfLogs.length,
      recent: input.perfLogs,
    },
    developerLogs: {
      retainedEntries: input.developerLogs.length,
      recent: input.developerLogs,
    },
  };
  return scrubKnownSecretValues(JSON.stringify(bundle, null, 2), collectSecretValues(input));
}

async function readAppInfo(desktopRuntime: boolean) {
  if (!desktopRuntime) return null;
  try {
    return await appBuildInfo();
  } catch {
    return null;
  }
}

async function readEngineInfo(desktopRuntime: boolean) {
  if (!desktopRuntime) return null;
  try {
    return await engineInfo();
  } catch {
    return null;
  }
}

async function readHostInfo(desktopRuntime: boolean) {
  if (!desktopRuntime) return null;
  try {
    return await openworkServerInfo();
  } catch {
    return null;
  }
}

async function readDesktopStartupLog(desktopRuntime: boolean) {
  if (!desktopRuntime) return null;
  try {
    const status = await runtimeStatus();
    return status && typeof status === "object" && "desktopStartupLog" in status ? status.desktopStartupLog : null;
  } catch {
    return null;
  }
}

export async function buildDiagnosticsBundleJson(context?: DiagnosticsBundleContext): Promise<string> {
  const desktopRuntime = isDesktopRuntime();
  const hasContextHostInfo = context !== undefined && "hostInfo" in context;
  const appInfo = await readAppInfo(desktopRuntime);
  const engine = await readEngineInfo(desktopRuntime);
  const fetchedHostInfo = hasContextHostInfo ? null : await readHostInfo(desktopRuntime);
  const hostInfo = hasContextHostInfo && context ? context.hostInfo ?? null : fetchedHostInfo;
  return composeDiagnosticsBundleJson({
    capturedAt: new Date().toISOString(),
    desktopRuntime,
    appInfo,
    desktopStartupLog: await readDesktopStartupLog(desktopRuntime),
    engineInfo: engine,
    openworkServerSettings: readOpenworkServerSettings(),
    hostInfo,
    developerLogs: readDevLogs(80),
    perfLogs: readPerfLogs(80),
    context,
  });
}
