/** @jsxImportSource react */
import {
  CircleAlert,
  Copy,
  Download,
  ExternalLink,
  HardDrive,
  RefreshCcw,
  Smartphone,
} from "lucide-react";

import type {
  OpenworkAuditEntry,
  OpenworkRuntimeConfigStatus,
  OpenworkServerCapabilities,
  OpenworkServerDiagnostics,
} from "../../../../app/lib/openwork-server";
import type { NukeManifestPreview } from "../../../../app/lib/desktop";
import type {
  OpencodeConnectStatus,
  ReleaseChannel,
  StartupPreference,
} from "../../../../app/types";
import type { OpencodeExecutionSnapshot } from "../../../../app/lib/desktop-types";
import { formatRelativeTime, isDesktopRuntime } from "../../../../app/utils";
import { t } from "../../../../i18n";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { Checkbox } from "@/components/ui/checkbox";
import {
  AgentContextDiagnosticsSection,
  type AgentContextDiagnosticsSectionProps,
} from "./agent-context-diagnostics-section";
import { AgentAccessCard } from "@/react-app/domains/settings/cloud/agent-access-card";
import type {
  OpenworkCloudMcpHealth,
  OpenworkCloudMcpProviderModelContext,
  OpenworkServerClient,
} from "@/app/lib/openwork-server";

const sectionHeaderClass = "flex flex-col gap-1 pb-2";
const sectionTitleClass = "text-[15px] font-semibold tracking-[-0.2px] text-dls-text";
const sectionDescClass = "text-[12px] text-dls-secondary";
const cardClass =
  "rounded-2xl border border-dls-border bg-dls-surface/95 p-5 space-y-4";
const subCardClass = "rounded-xl border border-dls-border bg-dls-sidebar/40 p-4 space-y-3";
const monoPreClass =
  "max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-dls-border bg-dls-sidebar/40 p-3 text-[11px] font-mono text-dls-text";
const miniPreClass =
  "max-h-28 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-dls-border bg-dls-sidebar/30 p-2 text-[11px] font-mono text-dls-text";
const compactDangerActionClass =
  "inline-flex h-9 items-center gap-2 rounded-xl border border-red-7/40 bg-red-9 px-4 text-xs font-medium text-white transition-colors hover:bg-red-10 disabled:cursor-not-allowed disabled:opacity-60";

type RuntimeSummary = {
  appVersionLabel: string;
  appCommitLabel: string;
  opencodeVersionLabel: string;
  openworkServerVersionLabel: string;
};

type StatusPill = {
  label: string;
  className: string;
};

type RuntimeServiceCard = StatusPill & {
  lines: string[];
  stdout?: string | null;
  stderr?: string | null;
  execution?: OpencodeExecutionSnapshot | null;
  error?: string | null;
};

type OpenCodeConnectDebugCard = StatusPill & {
  lines: string[];
  metricsLines: string[];
  error?: string | null;
};

type ServiceStatus = { tone: "success" | "error"; message: string } | null;

export type DebugViewProps = {
  developerMode: boolean;
  agentContextDiagnostics: AgentContextDiagnosticsSectionProps;
  agentAccess?: {
    client: OpenworkServerClient | null;
    workspaceId: string | null;
    currentModel: OpenworkCloudMcpProviderModelContext | null;
    onHealthChange?: (health: OpenworkCloudMcpHealth | null) => void;
  } | null;
  busy: boolean;
  anyActiveRuns: boolean;
  startupPreference: StartupPreference | null;
  startupLabel: string;
  startupStatus: string | null;
  runtimeSummary: RuntimeSummary;
  runtimeDebugReportJson: string;
  bootstrapConfigDebugJson: string;
  runtimeConfigStatus: OpenworkRuntimeConfigStatus | null;
  runtimeConfigStatusError: string | null;
  runtimeDebugStatus: string | null;
  onCopyRuntimeDebugReport: () => void | Promise<void>;
  onExportRuntimeDebugReport: () => void | Promise<void>;
  developerLogRecordCount: number;
  developerLogText: string;
  developerLogStatus: string | null;
  onClearDeveloperLog: () => void | Promise<void>;
  onCopyDeveloperLog: () => void | Promise<void>;
  onExportDeveloperLog: () => void | Promise<void>;
  electronMigrationAvailable: boolean;
  electronMigrationUrl: string;
  electronMigrationSha256: string;
  electronMigrationSha512: string;
  electronMigrationArtifactLabel: string | null;
  electronMigrationBusy: boolean;
  electronMigrationStatus: string | null;
  electronPreviewReleaseUrl: string;
  onSetElectronMigrationUrl: (value: string) => void;
  onSetElectronMigrationSha256: (value: string) => void;
  onSetElectronMigrationSha512: (value: string) => void;
  onOpenElectronPreviewRelease: () => void | Promise<void>;
  onResolveElectronAlphaArtifact: () => void | Promise<void>;
  onRevealElectronMigrationBackup: () => void | Promise<void>;
  onPrepareElectronMigrationSnapshot: () => void | Promise<void>;
  onInstallElectronPreviewFromTauri: () => void | Promise<void>;
  electronAlphaUpdaterAvailable: boolean;
  electronAlphaUpdaterBusy: boolean;
  electronAlphaUpdaterStatus: string | null;
  electronAlphaUpdaterChannel: ReleaseChannel;
  onSetElectronAlphaUpdaterChannel: (channel: ReleaseChannel) => void | Promise<void>;
  onCheckElectronAlphaUpdates: () => void | Promise<void>;
  onStopHost: () => void | Promise<void>;
  onResetStartupPreference: () => void | Promise<void>;
  engineSource: "path" | "sidecar" | "custom";
  onSetEngineSource: (value: "path" | "sidecar" | "custom") => void;
  engineCustomBinPath: string;
  engineCustomBinPathLabel: string;
  onPickEngineBinary: () => void | Promise<void>;
  onClearEngineCustomBinPath: () => void;
  onOpenResetModal: (mode: "onboarding" | "all") => void;
  resetModalBusy: boolean;
  resetStatus: string | null;
  opencodeRestarting: boolean;
  openworkServerRestarting: boolean;
  opencodeServiceStatus: ServiceStatus;
  openworkServiceStatus: ServiceStatus;
  opencodeLogStatus: string | null;
  openworkLogStatus: string | null;
  onCopyOpencodeLogs: () => void | Promise<void>;
  onExportOpencodeLogs: () => void | Promise<void>;
  onCopyOpenworkLogs: () => void | Promise<void>;
  onExportOpenworkLogs: () => void | Promise<void>;
  serviceRestartError: string | null;
  onRestartOpencode: () => void | Promise<void>;
  onRestartOpenworkServer: () => void | Promise<void>;
  engineCard: RuntimeServiceCard;
  opencodeConnectCard: OpenCodeConnectDebugCard;
  openworkCard: RuntimeServiceCard;
  openworkServerDiagnostics: OpenworkServerDiagnostics | null;
  runtimeWorkspaceId: string | null;
  openworkServerCapabilities: OpenworkServerCapabilities | null;
  pendingPermissions: unknown;
  events: unknown;
  workspaceDebugEvents: unknown;
  workspaceDebugEventsStatus: string | null;
  safeStringify: (value: unknown) => string;
  onClearWorkspaceDebugEvents: () => void | Promise<void>;
  openworkAuditEntries: OpenworkAuditEntry[];
  openworkAuditStatus: StatusPill;
  openworkAuditError: string | null;
  opencodeConnectStatus: OpencodeConnectStatus | null;
  opencodeDevModeEnabled: boolean;
  nukeConfigBusy: boolean;
  nukeConfigStatus: string | null;
  nukePreviewBusy: boolean;
  nukeDialogOpen: boolean;
  nukeConfirmationText: string;
  nukeDeleteBootstrap: boolean;
  nukeManifestPreview: NukeManifestPreview | null;
  onOpenNukeDialog: () => void | Promise<void>;
  onCloseNukeDialog: () => void;
  onSetNukeConfirmationText: (value: string) => void;
  onSetNukeDeleteBootstrap: (value: boolean) => void | Promise<void>;
  onConfirmNukeOpenworkAndOpencodeConfig: () => void | Promise<void>;
};

function formatActor(entry: OpenworkAuditEntry) {
  if (entry.actor.type === "host") return t("settings.audit_actor_host");
  if (entry.actor.clientId) return entry.actor.clientId;
  if (entry.actor.tokenHash) return entry.actor.tokenHash;
  return t("settings.audit_actor_remote");
}

function formatCapability(value: { read: boolean; write: boolean }) {
  if (value.read && value.write) return t("settings.cap_read_write");
  if (value.read) return t("settings.cap_read_only");
  if (value.write) return t("settings.cap_write_only");
  return t("settings.disabled");
}

function formatUptime(ms: number) {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${seconds}s`;
  return `${seconds}s`;
}

function DebugLines(props: { lines: string[] }) {
  let offset = 0;
  return props.lines.map((line) => (
    (() => {
      const key = `${offset}:${line}`;
      offset += line.length + 1;
      return (
        <div key={key} className="truncate text-[11px] font-mono text-dls-secondary">
          {line}
        </div>
      );
    })()
  ));
}

function StatusBanner(props: { tone: "success" | "error" | "info"; message: string }) {
  const cls =
    props.tone === "success"
      ? "border-green-6 bg-green-3/40 text-green-11"
      : props.tone === "error"
        ? "border-red-6 bg-red-3/40 text-red-11"
        : "border-dls-border bg-dls-sidebar/40 text-dls-secondary";
  return (
    <div className={`rounded-lg border px-3 py-2 text-[11px] ${cls}`}>{props.message}</div>
  );
}

function shellQuote(value: string) {
  if (/^[A-Za-z0-9_/:=.,@+-]+$/.test(value)) return value;
  return `'${value.replace(/'/g, `'"'"'`)}'`;
}

function formatExecutionCommand(execution: OpencodeExecutionSnapshot) {
  return [execution.command, ...execution.args].map(shellQuote).join(" ");
}

function ExecutionDetails(props: { service: "engine" | "server"; execution: OpencodeExecutionSnapshot }) {
  return (
    <div className="rounded-xl border border-blue-6/30 bg-blue-3/20 p-3">
      <div className="mb-2 flex items-center justify-between gap-3">
        <div>
          <PublicPart
            path="settings.diagnostics.debug.service.execution.heading"
            value={{ service: props.service, label: "OpenCode execution" }}
          >
            {({ label }) => <div className="text-[11px] font-semibold uppercase tracking-wider text-blue-11">{label}</div>}
          </PublicPart>
          <div className="text-[11px] text-dls-secondary">Command, working directory, and OpenWork-injected environment.</div>
        </div>
        <div className="shrink-0 rounded-full border border-blue-7/30 bg-blue-7/10 px-2 py-1 text-[10px] font-medium text-blue-11">
          redacted
        </div>
      </div>
      <div className="space-y-3">
        <div>
          <PublicPart path="settings.diagnostics.debug.service.execution.command" value={{ service: props.service, label: "Command" }}>
            {({ label }) => (
              <div className="mb-1 text-[10px] font-medium uppercase tracking-wider text-dls-secondary">{label}</div>
            )}
          </PublicPart>
          <pre className={miniPreClass}>{formatExecutionCommand(props.execution)}</pre>
        </div>
        <div>
          <PublicPart
            path="settings.diagnostics.debug.service.execution.directory"
            value={{ service: props.service, label: "Working directory" }}
          >
            {({ label }) => (
              <div className="mb-1 text-[10px] font-medium uppercase tracking-wider text-dls-secondary">{label}</div>
            )}
          </PublicPart>
          <pre className={miniPreClass}>{props.execution.cwd}</pre>
        </div>
        <div>
          <PublicPart
            path="settings.diagnostics.debug.service.execution.environment"
            value={{ service: props.service, label: "Injected environment" }}
          >
            {({ label }) => (
              <div className="mb-1 text-[10px] font-medium uppercase tracking-wider text-dls-secondary">{label}</div>
            )}
          </PublicPart>
          <div className="max-h-64 overflow-auto rounded-lg border border-dls-border bg-dls-sidebar/30">
            {props.execution.env.length > 0 ? props.execution.env.map((entry) => (
              <div key={entry.name} className="grid gap-2 border-b border-dls-border/50 p-2 last:border-b-0 md:grid-cols-[180px_minmax(0,1fr)]">
                <div className="font-mono text-[11px] font-semibold text-dls-text">{entry.name}</div>
                <pre className="whitespace-pre-wrap break-words font-mono text-[11px] text-dls-secondary">{entry.value}</pre>
              </div>
            )) : (
              <div className="p-2 text-[11px] text-dls-secondary">No injected environment captured.</div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function formatManagedFileTime(value: number | null | undefined): string {
  return typeof value === "number" && Number.isFinite(value)
    ? new Date(value).toLocaleString()
    : t("settings.runtime_config_missing");
}

function RuntimeConfigOwnershipCard(props: {
  status: OpenworkRuntimeConfigStatus | null;
  error: string | null;
}) {
  return (
    <div className={cardClass}>
      <div className={sectionHeaderClass}>
        <PublicPart path="settings.diagnostics.debug.config.heading" value={{ label: t("settings.runtime_config_ownership_title") }}>
          {({ label }) => <div className={sectionTitleClass}>{label}</div>}
        </PublicPart>
        <div className={sectionDescClass}>{t("settings.runtime_config_one_writer_rule")}</div>
      </div>

      {props.error ? <StatusBanner tone="error" message={props.error} /> : null}

      <div className="grid gap-2 text-[12px] text-dls-secondary">
        <div>
          {t("settings.runtime_config_managed_file_path", {
            path: props.status?.managedFilePath ?? "—",
          })}
        </div>
        <div>
          {t("settings.runtime_config_last_rebuilt", {
            time: formatManagedFileTime(props.status?.managedFileRebuiltAt),
          })}
        </div>
      </div>

      <PublicPart path="settings.diagnostics.debug.config.details" value={{ label: t("settings.runtime_config_redacted_content") }}>
        {({ label }) => (
          <details className="group">
            <summary className="cursor-pointer select-none text-[11px] font-medium uppercase tracking-wider text-dls-secondary">{label}</summary>
            <pre className={`${monoPreClass} mt-2`}>
              {props.status?.managedFileContentRedacted ?? t("settings.runtime_config_content_unavailable")}
            </pre>
          </details>
        )}
      </PublicPart>

    </div>
  );
}

type ServiceCardProps = {
  service: "engine" | "server";
  title: string;
  description: string;
  pill: StatusPill;
  lines: string[];
  stdout?: string | null;
  stderr?: string | null;
  execution?: OpencodeExecutionSnapshot | null;
  error?: string | null;
  restarting: boolean;
  restartLabel: string;
  onRestart: () => void | Promise<void>;
  serviceStatus: ServiceStatus;
  logStatus: string | null;
  onCopyLogs: () => void | Promise<void>;
  onExportLogs: () => void | Promise<void>;
  isDesktop: boolean;
};

function ServiceCard(props: ServiceCardProps) {
  const restartDisabled = props.restarting || !props.isDesktop;
  return (
    <div className={subCardClass}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <PublicPart path="settings.diagnostics.debug.service.heading" value={{ service: props.service, label: props.title }}>
            {({ label }) => <div className="text-sm font-semibold tracking-[-0.1px] text-dls-text">{label}</div>}
          </PublicPart>
          <div className="text-[12px] text-dls-secondary">{props.description}</div>
        </div>
        <PublicPart path="settings.diagnostics.debug.service.status" value={{ service: props.service }}>
          <div className={`rounded-full border px-2 py-1 text-[11px] font-medium ${props.pill.className}`}>
            {props.pill.label}
          </div>
        </PublicPart>
      </div>

      <div className="space-y-1"><DebugLines lines={props.lines} /></div>

      {props.execution ? <ExecutionDetails service={props.service} execution={props.execution} /> : null}

      <div className="flex flex-wrap items-center gap-2">
        <PublicPart
          path="settings.diagnostics.debug.service.restart"
          value={{ service: props.service, busy: props.restarting, disabled: restartDisabled, Icon: RefreshCcw }}
        >
          {({ Icon }) => (
            <Button
              onClick={() => void props.onRestart()}
              disabled={restartDisabled}
              size="sm"
              title={!props.isDesktop ? t("settings.sandbox_requires_desktop") : ""}
            >
              <Icon className={`mr-1.5 h-3.5 w-3.5 ${props.restarting ? "animate-spin" : ""}`} />
              {props.restarting ? t("settings.restarting") : props.restartLabel}
            </Button>
          )}
        </PublicPart>
        <PublicPart path="settings.diagnostics.debug.service.copyLogs" value={{ service: props.service, Icon: Copy }}>
          {({ Icon }) => (
            <Button
              variant="outline"
              onClick={() => void props.onCopyLogs()}
              size="sm"
            >
              <Icon size={13} className="mr-1.5" />
              {t("settings.copy_logs")}
            </Button>
          )}
        </PublicPart>
        <PublicPart path="settings.diagnostics.debug.service.exportLogs" value={{ service: props.service, Icon: Download }}>
          {({ Icon }) => (
            <Button
              variant="outline"
              onClick={() => void props.onExportLogs()}
              size="sm"
            >
              <Icon size={13} className="mr-1.5" />
              {t("settings.export_log_button")}
            </Button>
          )}
        </PublicPart>
      </div>

      {props.serviceStatus ? (
        <StatusBanner tone={props.serviceStatus.tone} message={props.serviceStatus.message} />
      ) : null}
      {props.logStatus ? <StatusBanner tone="info" message={props.logStatus} /> : null}

      <PublicPart
        path="settings.diagnostics.debug.service.output"
        value={{ service: props.service, label: `${t("settings.last_stdout")} / ${t("settings.last_stderr")}` }}
      >
        {({ label }) => (
          <details className="group">
            <summary className="cursor-pointer select-none text-[11px] font-medium uppercase tracking-wider text-dls-secondary">{label}</summary>
            <div className="mt-2 grid gap-2">
              <div>
                <PublicPart
                  path="settings.diagnostics.debug.service.output.stdout"
                  value={{ service: props.service, label: t("settings.last_stdout") }}
                >
                  {({ label }) => (
                    <div className="mb-1 text-[10px] font-medium uppercase tracking-wider text-dls-secondary">{label}</div>
                  )}
                </PublicPart>
                <pre className={miniPreClass}>{props.stdout || t("settings.no_logs_captured")}</pre>
              </div>
              <div>
                <PublicPart
                  path="settings.diagnostics.debug.service.output.stderr"
                  value={{ service: props.service, label: t("settings.last_stderr") }}
                >
                  {({ label }) => (
                    <div className="mb-1 text-[10px] font-medium uppercase tracking-wider text-dls-secondary">{label}</div>
                  )}
                </PublicPart>
                <pre className={miniPreClass}>{props.stderr || t("settings.no_logs_captured")}</pre>
              </div>
              {props.error ? (
                <div>
                  <div className="mb-1 text-[10px] font-medium uppercase tracking-wider text-dls-secondary">
                    {t("settings.last_error")}
                  </div>
                  <pre className={miniPreClass}>{props.error}</pre>
                </div>
              ) : null}
            </div>
          </details>
        )}
      </PublicPart>
    </div>
  );
}

export function DebugView(props: DebugViewProps) {
  if (!props.developerMode) return null;

  const isDesktop = isDesktopRuntime();
  const isLocalPreference = props.startupPreference !== "server";
  const canConfirmNuke = props.nukeConfirmationText.trim().toUpperCase() === "NUKE"
    && !props.nukeConfigBusy
    && !props.nukePreviewBusy;
  const nukeDeletePaths = props.nukeManifestPreview?.deletePaths ?? [];
  const nukePartitions = props.nukeManifestPreview?.partitions.join(", ") || "default";

  return (
    <>
    <section className="space-y-6 max-w-3xl w-full">
      <div className={cardClass}>
        <div className="flex items-start justify-between gap-3">
          <div>
            <PublicPart path="settings.diagnostics.debug.heading" value={{ label: t("settings.runtime_debug_title") }}>
              {({ label }) => <div className={sectionTitleClass}>{label}</div>}
            </PublicPart>
            <div className={sectionDescClass}>{t("settings.runtime_debug_desc")}</div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <PublicPart path="settings.diagnostics.debug.copy" value={{ Icon: Copy }}>
              {({ Icon }) => (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void props.onCopyRuntimeDebugReport()}
                >
                  <Icon size={13} className="mr-1.5" />
                  {t("settings.copy_json")}
                </Button>
              )}
            </PublicPart>
            <PublicPart path="settings.diagnostics.debug.exportReport" value={{ Icon: Download }}>
              {({ Icon }) => (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void props.onExportRuntimeDebugReport()}
                >
                  <Icon size={13} className="mr-1.5" />
                  {t("settings.export")}
                </Button>
              )}
            </PublicPart>
          </div>
        </div>
        <div className="grid gap-2 text-[12px] text-dls-secondary md:grid-cols-2">
          <div>{t("settings.debug_desktop_app", { version: props.runtimeSummary.appVersionLabel })}</div>
          <div>{t("settings.debug_commit", { commit: props.runtimeSummary.appCommitLabel })}</div>
          <div>
            {t("settings.debug_opencode_version", { version: props.runtimeSummary.opencodeVersionLabel })}
          </div>
          <div>
            {t("settings.debug_openwork_server_version", {
              version: props.runtimeSummary.openworkServerVersionLabel,
            })}
          </div>
        </div>
        {props.runtimeDebugStatus ? <StatusBanner tone="info" message={props.runtimeDebugStatus} /> : null}
        <PublicPart path="settings.diagnostics.debug.reportJson" value={{ label: "JSON" }}>
          {({ label }) => (
            <details className="group">
              <summary className="cursor-pointer select-none text-[11px] font-medium uppercase tracking-wider text-dls-secondary">{label}</summary>
              <pre className={`${monoPreClass} mt-2`}>{props.runtimeDebugReportJson}</pre>
            </details>
          )}
        </PublicPart>
        <div className={subCardClass}>
          <div>
            <PublicPart path="settings.diagnostics.debug.bootstrap.heading" value={{ label: "Bootstrap config" }}>
              {({ label }) => <div className="text-sm font-semibold tracking-[-0.1px] text-dls-text">{label}</div>}
            </PublicPart>
            <div className="text-[12px] text-dls-secondary">Desktop bootstrap paths, parsed config, and normalized values.</div>
          </div>
          <pre className={monoPreClass}>{props.bootstrapConfigDebugJson}</pre>
        </div>
      </div>

      <RuntimeConfigOwnershipCard
        status={props.runtimeConfigStatus}
        error={props.runtimeConfigStatusError}
      />

      <div className={cardClass}>
        <div className={sectionHeaderClass}>
          <PublicPart path="settings.diagnostics.debug.services.heading" value={{ label: t("settings.services_section_title") }}>
            {({ label }) => <div className={sectionTitleClass}>{label}</div>}
          </PublicPart>
          <div className={sectionDescClass}>{t("settings.services_section_desc")}</div>
        </div>

        <div className="grid gap-3 grid-cols-1 lg:grid-cols-2">
          <ServiceCard
            service="server"
            title={t("settings.openwork_server_label")}
            description={t("settings.openwork_config_sidecar_desc")}
            pill={props.openworkCard}
            lines={props.openworkCard.lines}
            stdout={props.openworkCard.stdout ?? null}
            stderr={props.openworkCard.stderr ?? null}
            execution={props.openworkCard.execution ?? null}
            error={props.openworkCard.error ?? null}
            restarting={props.openworkServerRestarting}
            restartLabel={t("settings.restart_openwork_server")}
            onRestart={props.onRestartOpenworkServer}
            serviceStatus={props.openworkServiceStatus}
            logStatus={props.openworkLogStatus}
            onCopyLogs={props.onCopyOpenworkLogs}
            onExportLogs={props.onExportOpenworkLogs}
            isDesktop={isDesktop}
          />

          <ServiceCard
            service="engine"
            title={t("settings.opencode_engine_sidecar")}
            description={t("settings.opencode_engine_sidecar_desc")}
            pill={props.engineCard}
            lines={props.engineCard.lines}
            stdout={props.engineCard.stdout ?? null}
            stderr={props.engineCard.stderr ?? null}
            execution={props.engineCard.execution ?? null}
            error={props.engineCard.error ?? null}
            restarting={props.opencodeRestarting}
            restartLabel={t("settings.restart_opencode")}
            onRestart={props.onRestartOpencode}
            serviceStatus={props.opencodeServiceStatus}
            logStatus={props.opencodeLogStatus}
            onCopyLogs={props.onCopyOpencodeLogs}
            onExportLogs={props.onExportOpencodeLogs}
            isDesktop={isDesktop}
          />
        </div>

        <div className={subCardClass}>
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <PublicPart path="settings.diagnostics.debug.sdk.heading" value={{ label: t("settings.opencode_sdk_title") }}>
                {({ label }) => <div className="text-sm font-semibold tracking-[-0.1px] text-dls-text">{label}</div>}
              </PublicPart>
              <div className="text-[12px] text-dls-secondary">{t("settings.opencode_sdk_desc")}</div>
            </div>
            <PublicPart path="settings.diagnostics.debug.sdk.status" value={{}}>
              <div className={`rounded-full border px-2 py-1 text-[11px] font-medium ${props.opencodeConnectCard.className}`}>
                {props.opencodeConnectCard.label}
              </div>
            </PublicPart>
          </div>
          <div className="space-y-1"><DebugLines lines={props.opencodeConnectCard.lines} /></div>
          {props.opencodeConnectCard.metricsLines.length > 0 ? (
            <div className="space-y-1 border-t border-dls-border/60 pt-1">
              <DebugLines lines={props.opencodeConnectCard.metricsLines} />
            </div>
          ) : null}
          {props.opencodeConnectCard.error ? (
            <div>
              <div className="mb-1 text-[10px] font-medium uppercase tracking-wider text-dls-secondary">
                {t("settings.last_error")}
              </div>
              <pre className={miniPreClass}>{props.opencodeConnectCard.error}</pre>
            </div>
          ) : null}
        </div>

        {props.serviceRestartError ? (
          <StatusBanner tone="error" message={props.serviceRestartError} />
        ) : null}
      </div>

      <AgentContextDiagnosticsSection {...props.agentContextDiagnostics} />

      {props.agentAccess ? (
        <div className={cardClass}>
          <div className={sectionHeaderClass}>
            <PublicPart path="settings.diagnostics.debug.agentAccess.heading" value={{}}>
              <div className={sectionTitleClass}>Agent access</div>
            </PublicPart>
            <div className={sectionDescClass}>
              Test and repair OpenWork Cloud MCP access for this workspace.
            </div>
          </div>
          <AgentAccessCard
            client={props.agentAccess.client}
            workspaceId={props.agentAccess.workspaceId}
            currentModel={props.agentAccess.currentModel}
            onHealthChange={props.agentAccess.onHealthChange}
          />
        </div>
      ) : null}

      <div className={cardClass}>
        <div className={sectionHeaderClass}>
          <PublicPart path="settings.diagnostics.debug.server.heading" value={{ label: t("settings.openwork_diagnostics_title") }}>
            {({ label }) => <div className={sectionTitleClass}>{label}</div>}
          </PublicPart>
          <div className={sectionDescClass}>
            <span className="font-mono text-[11px] text-dls-secondary">
              {props.openworkServerDiagnostics?.version ?? "—"}
            </span>
          </div>
        </div>

        {props.openworkServerDiagnostics ? (
          <div className="grid gap-2 text-[12px] text-dls-secondary md:grid-cols-2">
            <div>{t("settings.diag_started", { time: formatUptime(props.openworkServerDiagnostics.uptimeMs) })}</div>
            <div>
              {t("settings.diag_read_only", {
                value: props.openworkServerDiagnostics.readOnly ? "true" : "false",
              })}
            </div>
            <div>
              {t("settings.diag_approval", {
                mode: props.openworkServerDiagnostics.approval.mode,
                ms: String(props.openworkServerDiagnostics.approval.timeoutMs),
              })}
            </div>
            <div>{t("settings.diag_workspaces", { count: String(props.openworkServerDiagnostics.workspaceCount) })}</div>
            <div>
              {t("settings.diag_selected_workspace", {
                id: props.openworkServerDiagnostics.selectedWorkspaceId ?? "—",
              })}
            </div>
            <div>
              {t("settings.diag_runtime_workspace", {
                id: props.openworkServerDiagnostics.activeWorkspaceId ?? "—",
              })}
            </div>
            <div>
              {t("settings.diag_config_path", {
                path: props.openworkServerDiagnostics.server.configPath ?? t("settings.diag_default"),
              })}
            </div>
            <div>
              {t("settings.diag_token_source", {
                source: props.openworkServerDiagnostics.tokenSource.client,
              })}
            </div>
            <div>
              {t("settings.diag_host_token_source", {
                source: props.openworkServerDiagnostics.tokenSource.host,
              })}
            </div>
          </div>
        ) : (
          <div className="text-[12px] text-dls-secondary">{t("settings.diagnostics_unavailable")}</div>
        )}

        <div className={subCardClass}>
          <div className="flex items-center justify-between gap-3">
            <PublicPart path="settings.diagnostics.debug.server.capabilities.heading" value={{ label: t("settings.capabilities_title") }}>
              {({ label }) => <div className="text-sm font-semibold tracking-[-0.1px] text-dls-text">{label}</div>}
            </PublicPart>
            <div className="truncate font-mono text-[11px] text-dls-secondary">
              {props.runtimeWorkspaceId
                ? t("settings.worker_id_label", { id: props.runtimeWorkspaceId })
                : t("settings.worker_unresolved")}
            </div>
          </div>
          {props.openworkServerCapabilities ? (
            <div className="grid gap-2 text-[12px] text-dls-secondary md:grid-cols-2">
              <div>{t("settings.cap_skills", { value: formatCapability(props.openworkServerCapabilities.skills) })}</div>
              <div>{t("settings.cap_plugins", { value: formatCapability(props.openworkServerCapabilities.plugins) })}</div>
              <div>{t("settings.cap_mcp", { value: formatCapability(props.openworkServerCapabilities.mcp) })}</div>
              <div>{t("settings.cap_commands", { value: formatCapability(props.openworkServerCapabilities.commands) })}</div>
              <div>{t("settings.cap_config", { value: formatCapability(props.openworkServerCapabilities.config) })}</div>
              <div>
                {t("settings.cap_browser_tools", {
                  value: (() => {
                    const browser = props.openworkServerCapabilities.toolProviders?.browser;
                    if (!browser?.enabled) return t("settings.disabled");
                    return `${browser.mode} · ${browser.placement}`;
                  })(),
                })}
              </div>
              <div>
                {t("settings.cap_file_tools", {
                  value: (() => {
                    const files = props.openworkServerCapabilities.toolProviders?.files;
                    if (!files) return t("config.unavailable");
                    return [
                      files.injection ? t("settings.cap_inbox_on") : t("settings.cap_inbox_off"),
                      files.outbox ? t("settings.cap_outbox_on") : t("settings.cap_outbox_off"),
                    ].join(" · ");
                  })(),
                })}
              </div>
              <div>
                {t("settings.cap_sandbox", {
                  value: props.openworkServerCapabilities.sandbox
                    ? `${props.openworkServerCapabilities.sandbox.backend} (${props.openworkServerCapabilities.sandbox.enabled ? t("settings.on") : t("settings.off")})`
                    : t("config.unavailable"),
                })}
              </div>
            </div>
          ) : (
            <div className="text-[12px] text-dls-secondary">{t("settings.capabilities_unavailable")}</div>
          )}
        </div>
      </div>

      <div className={cardClass}>
        <div className={sectionHeaderClass}>
          <PublicPart path="settings.diagnostics.debug.activity.heading" value={{ label: t("settings.activity_section_title") }}>
            {({ label }) => <div className={sectionTitleClass}>{label}</div>}
          </PublicPart>
          <div className={sectionDescClass}>{t("settings.activity_section_desc")}</div>
        </div>

        <div className={subCardClass}>
          <div className="flex items-center justify-between gap-3">
            <PublicPart path="settings.diagnostics.debug.activity.audit.heading" value={{ label: t("settings.audit_log_title") }}>
              {({ label }) => <div className="text-sm font-semibold tracking-[-0.1px] text-dls-text">{label}</div>}
            </PublicPart>
            <PublicPart path="settings.diagnostics.debug.activity.audit.status" value={{}}>
              <div className={`rounded-full border px-2 py-1 text-[11px] font-medium ${props.openworkAuditStatus.className}`}>
                {props.openworkAuditStatus.label}
              </div>
            </PublicPart>
          </div>
          {props.openworkAuditError ? <StatusBanner tone="error" message={props.openworkAuditError} /> : null}
          {props.openworkAuditEntries.length > 0 ? (
            <div className="divide-y divide-dls-border/60">
              {props.openworkAuditEntries.map((entry) => (
                <div key={entry.id} className="flex items-start justify-between gap-4 py-2">
                  <div className="min-w-0">
                    <div className="truncate text-sm text-dls-text">{entry.summary}</div>
                    <div className="truncate text-[11px] text-dls-secondary">
                      {entry.action} · {entry.target} · {formatActor(entry)}
                    </div>
                  </div>
                  <div className="whitespace-nowrap text-[11px] text-dls-secondary">
                    {entry.timestamp ? formatRelativeTime(entry.timestamp) : "—"}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="text-[12px] text-dls-secondary">{t("settings.no_audit_entries")}</div>
          )}
        </div>

        <div className="grid gap-3 md:grid-cols-2">
          <div className={subCardClass}>
            <PublicPart
              path="settings.diagnostics.debug.activity.permissions.heading"
              value={{ label: t("settings.pending_permissions") }}
            >
              {({ label }) => (
                <div className="text-[11px] font-medium uppercase tracking-wider text-dls-secondary">{label}</div>
              )}
            </PublicPart>
            <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words text-[11px] font-mono text-dls-text">
              {props.safeStringify(props.pendingPermissions)}
            </pre>
          </div>
          <div className={subCardClass}>
            <PublicPart path="settings.diagnostics.debug.activity.events.heading" value={{ label: t("settings.recent_events") }}>
              {({ label }) => (
                <div className="text-[11px] font-medium uppercase tracking-wider text-dls-secondary">{label}</div>
              )}
            </PublicPart>
            <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words text-[11px] font-mono text-dls-text">
              {props.safeStringify(props.events)}
            </pre>
          </div>
        </div>

        <div className={subCardClass}>
          <div className="flex items-center justify-between gap-3">
            <PublicPart
              path="settings.diagnostics.debug.activity.workspace.heading"
              value={{ label: t("settings.workspace_debug_events_label") }}
            >
              {({ label }) => (
                <div className="text-[11px] font-medium uppercase tracking-wider text-dls-secondary">{label}</div>
              )}
            </PublicPart>
            <PublicPart path="settings.diagnostics.debug.activity.clear" value={{ disabled: props.busy }}>
              <Button
                variant="outline"
                size="xs"
                className="shrink-0"
                onClick={() => void props.onClearWorkspaceDebugEvents()}
                disabled={props.busy}
              >
                {t("settings.clear_button")}
              </Button>
            </PublicPart>
          </div>
          <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words text-[11px] font-mono text-dls-text">
            {props.safeStringify(props.workspaceDebugEvents)}
          </pre>
          {props.workspaceDebugEventsStatus ? (
            <StatusBanner tone="info" message={props.workspaceDebugEventsStatus} />
          ) : null}
        </div>
      </div>

      <div className={cardClass}>
        <div className="flex items-start justify-between gap-3">
          <div>
            <PublicPart path="settings.diagnostics.debug.log.heading" value={{ label: t("settings.developer_log_title") }}>
              {({ label }) => <div className={sectionTitleClass}>{label}</div>}
            </PublicPart>
            <div className={sectionDescClass}>{t("settings.developer_log_desc")}</div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <PublicPart path="settings.diagnostics.debug.log.clear" value={{}}>
              <Button variant="outline" size="sm" onClick={() => void props.onClearDeveloperLog()}>
                {t("settings.clear_button")}
              </Button>
            </PublicPart>
            <PublicPart path="settings.diagnostics.debug.log.copy" value={{ Icon: Copy }}>
              {({ Icon }) => (
                <Button variant="outline" size="sm" onClick={() => void props.onCopyDeveloperLog()}>
                  <Icon size={13} className="mr-1.5" />
                  {t("settings.copy_log_button")}
                </Button>
              )}
            </PublicPart>
            <PublicPart path="settings.diagnostics.debug.log.exportLogs" value={{ Icon: Download }}>
              {({ Icon }) => (
                <Button variant="outline" size="sm" onClick={() => void props.onExportDeveloperLog()}>
                  <Icon size={13} className="mr-1.5" />
                  {t("settings.export_log_button")}
                </Button>
              )}
            </PublicPart>
          </div>
        </div>
        <div className="text-[11px] text-dls-secondary">
          {t("settings.developer_log_count", { count: String(props.developerLogRecordCount) })}
        </div>
        <pre className={monoPreClass}>{props.developerLogText || t("settings.developer_log_empty")}</pre>
        {props.developerLogStatus ? <StatusBanner tone="info" message={props.developerLogStatus} /> : null}
      </div>

      <div className={cardClass}>
        <div className={sectionHeaderClass}>
          <PublicPart path="settings.diagnostics.debug.tools.heading" value={{ label: t("settings.tools_section_title") }}>
            {({ label }) => <div className={sectionTitleClass}>{label}</div>}
          </PublicPart>
          <div className={sectionDescClass}>{t("settings.tools_section_desc")}</div>
        </div>

        {isDesktop && (isLocalPreference || props.developerMode) ? (
          <div className={subCardClass}>
            <div>
              <PublicPart path="settings.diagnostics.debug.tools.engine.heading" value={{ label: t("settings.engine_title") }}>
                {({ label }) => <div className="text-sm font-semibold tracking-[-0.1px] text-dls-text">{label}</div>}
              </PublicPart>
              <div className="text-[12px] text-dls-secondary">{t("settings.engine_desc")}</div>
            </div>

            {!isLocalPreference ? (
              <StatusBanner tone="info" message={t("settings.startup_remote_warning")} />
            ) : null}

            <div className="space-y-3">
              <PublicPart path="settings.diagnostics.debug.tools.engine.source" value={{ label: t("settings.engine_source_debug") }}>
                {({ label }) => <div className="text-[12px] text-dls-secondary">{label}</div>}
              </PublicPart>
              <div className={props.developerMode ? "grid grid-cols-3 gap-2" : "grid grid-cols-2 gap-2"}>
                <PublicPart path="settings.diagnostics.debug.tools.engineOption" value={{ option: "sidecar", disabled: props.busy }}>
                  <Button
                    variant={props.engineSource === "sidecar" ? "secondary" : "outline"}
                    onClick={() => props.onSetEngineSource("sidecar")}
                    disabled={props.busy}
                  >
                    {t("settings.engine_bundled")}
                  </Button>
                </PublicPart>
                <PublicPart path="settings.diagnostics.debug.tools.engineOption" value={{ option: "path", disabled: props.busy }}>
                  <Button
                    variant={props.engineSource === "path" ? "secondary" : "outline"}
                    onClick={() => props.onSetEngineSource("path")}
                    disabled={props.busy}
                  >
                    {t("settings.engine_system_path")}
                  </Button>
                </PublicPart>
                {props.developerMode ? (
                  <PublicPart path="settings.diagnostics.debug.tools.engineOption" value={{ option: "custom", disabled: props.busy }}>
                    <Button
                      variant={props.engineSource === "custom" ? "secondary" : "outline"}
                      onClick={() => props.onSetEngineSource("custom")}
                      disabled={props.busy}
                    >
                      {t("settings.engine_custom_binary")}
                    </Button>
                  </PublicPart>
                ) : null}
              </div>
              <div className="text-[11px] text-dls-secondary">{t("settings.engine_bundled_hint")}</div>
            </div>

            {props.developerMode && props.engineSource === "custom" ? (
              <div className="space-y-2">
                <PublicPart path="settings.diagnostics.debug.tools.engine.binary" value={{ label: t("settings.custom_binary_label") }}>
                  {({ label }) => <div className="text-[12px] text-dls-secondary">{label}</div>}
                </PublicPart>
                <div className="flex items-center gap-2">
                  <div
                    className="min-w-0 flex-1 truncate rounded-xl border border-dls-border bg-dls-surface p-3 font-mono text-[11px] text-dls-secondary"
                    title={props.engineCustomBinPathLabel}
                  >
                    {props.engineCustomBinPathLabel}
                  </div>
                  <PublicPart path="settings.diagnostics.debug.tools.chooseBinary" value={{ disabled: props.busy }}>
                    <Button
                      variant="outline"
                      className="shrink-0"
                      onClick={() => void props.onPickEngineBinary()}
                      disabled={props.busy}
                    >
                      {t("settings.choose")}
                    </Button>
                  </PublicPart>
                  <PublicPart
                    path="settings.diagnostics.debug.tools.clearBinary"
                    value={{ disabled: props.busy || !props.engineCustomBinPath.trim() }}
                  >
                    <Button
                      variant="outline"
                      className="shrink-0"
                      onClick={props.onClearEngineCustomBinPath}
                      disabled={props.busy || !props.engineCustomBinPath.trim()}
                      title={!props.engineCustomBinPath.trim() ? t("settings.no_custom_path_set") : t("settings.clear")}
                    >
                      {t("settings.clear")}
                    </Button>
                  </PublicPart>
                </div>
                <div className="text-[11px] text-dls-secondary">{t("settings.custom_binary_hint")}</div>
              </div>
            ) : null}
          </div>
        ) : null}

        <div className={subCardClass}>
          <PublicPart path="settings.diagnostics.debug.tools.startup.heading" value={{ label: t("settings.startup_title") }}>
            {({ label }) => <div className="text-sm font-semibold tracking-[-0.1px] text-dls-text">{label}</div>}
          </PublicPart>

          <div className="flex items-center justify-between rounded-xl border border-dls-border bg-dls-surface p-3">
            <div className="flex items-center gap-3">
              <PublicPart
                path="settings.diagnostics.debug.tools.startup.mode"
                value={{ Icon: isLocalPreference ? HardDrive : Smartphone }}
              >
                {({ Icon }) => (
                  <div
                    className={`rounded-lg p-2 ${
                      isLocalPreference ? "bg-indigo-7/10 text-indigo-11" : "bg-green-7/10 text-green-11"
                    }`}
                  >
                    <Icon size={18} />
                  </div>
                )}
              </PublicPart>
              <span className="text-sm font-medium text-dls-text">{props.startupLabel}</span>
            </div>
            <PublicPart path="settings.diagnostics.debug.tools.startup.switchHost" value={{ disabled: props.busy }}>
              <Button
                variant="outline"
                size="sm"
                onClick={() => void props.onStopHost()}
                disabled={props.busy}
              >
                {t("settings.switch")}
              </Button>
            </PublicPart>
          </div>

          <PublicPart path="settings.diagnostics.debug.tools.startup.reset" value={{ Icon: RefreshCcw }}>
            {({ Icon }) => (
              <Button
                variant="outline"
                className="group w-full justify-between"
                onClick={() => void props.onResetStartupPreference()}
              >
                <span>{t("settings.reset_startup_pref")}</span>
                <Icon size={14} className="opacity-80 transition-transform group-hover:rotate-180" />
              </Button>
            )}
          </PublicPart>

          <p className="text-[11px] text-dls-secondary">{t("settings.startup_reset_hint")}</p>
          {props.startupStatus ? <StatusBanner tone="info" message={props.startupStatus} /> : null}
        </div>
      </div>

      <div className={cardClass}>
        <div className={sectionHeaderClass}>
          <PublicPart path="settings.diagnostics.debug.recovery.heading" value={{ label: t("settings.recovery_section_title") }}>
            {({ label }) => <div className={sectionTitleClass}>{label}</div>}
          </PublicPart>
          <div className={sectionDescClass}>{t("settings.recovery_section_desc")}</div>
        </div>

        <div className="flex items-center justify-between gap-3 rounded-xl border border-dls-border bg-dls-surface p-3">
          <div className="min-w-0">
            <div className="text-sm text-dls-text">{t("settings.reset_onboarding_title")}</div>
            <div className="text-[12px] text-dls-secondary">{t("settings.reset_onboarding_description")}</div>
          </div>
          <Button
            variant="outline"
            size="sm" className="shrink-0"
            onClick={() => props.onOpenResetModal("onboarding")}
            disabled={props.busy || props.resetModalBusy || props.anyActiveRuns}
            title={props.anyActiveRuns ? t("settings.stop_runs_to_reset") : ""}
          >
            {t("settings.reset_button")}
          </Button>
        </div>

        <div className="flex items-center justify-between gap-3 rounded-xl border border-dls-border bg-dls-surface p-3">
          <div className="min-w-0">
            <div className="text-sm text-dls-text">{t("settings.reset_app_data_title")}</div>
            <div className="text-[12px] text-dls-secondary">{t("settings.reset_app_data_description")}</div>
          </div>
          <Button
            variant="destructive"
            size="sm" className="shrink-0"
            onClick={() => props.onOpenResetModal("all")}
            disabled={props.busy || props.resetModalBusy || props.anyActiveRuns}
            title={props.anyActiveRuns ? t("settings.stop_runs_to_reset") : ""}
          >
            {t("settings.reset_button")}
          </Button>
        </div>

        <div className="text-[11px] text-dls-secondary">{t("settings.reset_requires_confirm")}</div>
        {props.resetStatus ? <StatusBanner tone="info" message={props.resetStatus} /> : null}
      </div>

      {props.electronMigrationAvailable ? (
        <div className={cardClass}>
          <div className="flex items-start justify-between gap-3">
            <div>
              <PublicPart path="settings.diagnostics.debug.migration.heading" value={{ label: "Electron alpha migration" }}>
                {({ label }) => <div className={sectionTitleClass}>{label}</div>}
              </PublicPart>
              <div className={sectionDescClass}>
                Debug-only Tauri controls. Preparing migration data is non-destructive; installing requires a URL and two
                confirmations.
              </div>
            </div>
            <PublicPart path="settings.diagnostics.debug.migration.release" value={{ Icon: ExternalLink }}>
              {({ Icon }) => (
                <Button
                  variant="outline"
                  size="sm" className="shrink-0"
                  onClick={() => void props.onOpenElectronPreviewRelease()}
                >
                  <Icon size={13} className="mr-1.5" />
                  Alpha release
                </Button>
              )}
            </PublicPart>
          </div>

          <div className="rounded-xl border border-green-7/25 bg-green-3/10 px-3 py-2 text-[12px] leading-relaxed text-green-11">
            Safe default: use <strong>Prepare migration data</strong> first. It writes the Electron snapshot only and does
            not replace, quit, or delete the Tauri app. The install handoff keeps rollback backup at{" "}
            <code className="font-mono">OpenWork.app.migrate-bak</code>.
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <PublicPart path="settings.diagnostics.debug.migration.resolve" value={{ disabled: props.electronMigrationBusy }}>
              <Button
                size="sm"
                onClick={() => void props.onResolveElectronAlphaArtifact()}
                disabled={props.electronMigrationBusy}
              >
                {props.electronMigrationBusy ? "Resolving…" : "Resolve latest Electron alpha"}
              </Button>
            </PublicPart>
            {props.electronMigrationArtifactLabel ? (
              <div className="min-w-0 flex-1 truncate text-[11px] text-dls-secondary">
                {props.electronMigrationArtifactLabel}
              </div>
            ) : (
              <div className="text-[11px] text-dls-secondary">Uses latest-mac.yml from the rolling alpha release.</div>
            )}
          </div>

          <details className="rounded-xl border border-dls-border bg-dls-sidebar/30 p-3">
            <summary className="cursor-pointer select-none text-[11px] font-medium uppercase tracking-wider text-dls-secondary">
              Advanced manual artifact override
            </summary>
            <div className="mt-3 grid gap-3 md:grid-cols-[minmax(0,1fr)_220px]">
              <label className="space-y-1 text-[12px] text-dls-secondary">
                <span>Electron artifact URL</span>
                <input
                  type="url"
                  value={props.electronMigrationUrl}
                  onChange={(event) => props.onSetElectronMigrationUrl(event.currentTarget.value)}
                  placeholder="Paste a trusted Electron .zip/.exe/AppImage URL"
                  className="h-10 w-full rounded-xl border border-dls-border bg-dls-surface px-3 font-mono text-[11px] text-dls-text outline-none transition-colors placeholder:text-dls-secondary focus:border-dls-accent"
                />
              </label>
              <label className="space-y-1 text-[12px] text-dls-secondary">
                <span>sha512 from latest-mac.yml</span>
                <input
                  type="text"
                  value={props.electronMigrationSha512}
                  onChange={(event) => props.onSetElectronMigrationSha512(event.currentTarget.value)}
                  placeholder="recommended"
                  className="h-10 w-full rounded-xl border border-dls-border bg-dls-surface px-3 font-mono text-[11px] text-dls-text outline-none transition-colors placeholder:text-dls-secondary focus:border-dls-accent"
                />
              </label>
              <label className="space-y-1 text-[12px] text-dls-secondary md:col-span-2">
                <span>sha256 override (legacy optional)</span>
                <input
                  type="text"
                  value={props.electronMigrationSha256}
                  onChange={(event) => props.onSetElectronMigrationSha256(event.currentTarget.value)}
                  placeholder="Only needed when the artifact provider gives sha256 instead of latest-mac.yml sha512"
                  className="h-10 w-full rounded-xl border border-dls-border bg-dls-surface px-3 font-mono text-[11px] text-dls-text outline-none transition-colors placeholder:text-dls-secondary focus:border-dls-accent"
                />
              </label>
            </div>
          </details>

          <div className="flex flex-wrap items-center gap-2">
            <PublicPart path="settings.diagnostics.debug.migration.prepare" value={{ disabled: props.electronMigrationBusy }}>
              <Button
                size="sm"
                onClick={() => void props.onPrepareElectronMigrationSnapshot()}
                disabled={props.electronMigrationBusy}
              >
                {props.electronMigrationBusy ? "Preparing…" : "Prepare migration data"}
              </Button>
            </PublicPart>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void props.onInstallElectronPreviewFromTauri()}
              disabled={props.electronMigrationBusy || !props.electronMigrationUrl.trim()}
              title="Requires a trusted artifact URL. macOS keeps OpenWork.app.migrate-bak for rollback."
            >
              Start install handoff…
            </Button>
            <PublicPart path="settings.diagnostics.debug.migration.backup" value={{ disabled: props.electronMigrationBusy }}>
              <Button
                variant="outline"
                size="sm"
                onClick={() => void props.onRevealElectronMigrationBackup()}
                disabled={props.electronMigrationBusy}
              >
                Open backup in Finder
              </Button>
            </PublicPart>
            <div className="text-[11px] text-dls-secondary">
              Release page: <span className="font-mono">{props.electronPreviewReleaseUrl}</span>
            </div>
          </div>

          {props.electronMigrationStatus ? (
            <StatusBanner tone="info" message={props.electronMigrationStatus} />
          ) : null}
        </div>
      ) : null}

      {props.electronAlphaUpdaterAvailable ? (
        <div className={cardClass}>
          <div className="flex items-start justify-between gap-3">
            <div>
              <PublicPart path="settings.diagnostics.debug.updates.heading" value={{ label: "Electron alpha channel" }}>
                {({ label }) => <div className={sectionTitleClass}>{label}</div>}
              </PublicPart>
              <div className={sectionDescClass}>
                Debug-only controls for migrated Electron users. Stable updates remain the default in Settings → Updates.
              </div>
            </div>
            <div className="rounded-full border border-dls-border bg-dls-sidebar/50 px-2.5 py-1 text-[11px] font-medium text-dls-secondary">
              {props.electronAlphaUpdaterChannel === "alpha" ? "Alpha" : "Stable"}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <PublicPart
              path="settings.diagnostics.debug.updates.feed"
              value={{ option: "alpha", disabled: props.electronAlphaUpdaterBusy }}
            >
              <Button
                variant={props.electronAlphaUpdaterChannel === "alpha" ? "secondary" : "outline"}
                size="sm"
                onClick={() => void props.onSetElectronAlphaUpdaterChannel("alpha")}
                disabled={props.electronAlphaUpdaterBusy}
              >
                Use alpha feed
              </Button>
            </PublicPart>
            <PublicPart
              path="settings.diagnostics.debug.updates.feed"
              value={{ option: "stable", disabled: props.electronAlphaUpdaterBusy }}
            >
              <Button
                variant={props.electronAlphaUpdaterChannel === "stable" ? "secondary" : "outline"}
                size="sm"
                onClick={() => void props.onSetElectronAlphaUpdaterChannel("stable")}
                disabled={props.electronAlphaUpdaterBusy}
              >
                Return to stable
              </Button>
            </PublicPart>
            <PublicPart path="settings.diagnostics.debug.updates.check" value={{ disabled: props.electronAlphaUpdaterBusy }}>
              <Button
                variant="outline"
                size="sm"
                onClick={() => void props.onCheckElectronAlphaUpdates()}
                disabled={props.electronAlphaUpdaterBusy}
              >
                {props.electronAlphaUpdaterBusy ? "Checking…" : "Check selected feed"}
              </Button>
            </PublicPart>
          </div>

          <div className="text-[11px] text-dls-secondary">
            Alpha feed: <span className="font-mono">alpha-macos-latest/latest-mac.yml</span>. Stable feed:{" "}
            <span className="font-mono">releases/latest/download/latest-mac.yml</span>.
          </div>

          {props.electronAlphaUpdaterStatus ? (
            <StatusBanner tone="info" message={props.electronAlphaUpdaterStatus} />
          ) : null}
        </div>
      ) : null}

      {isDesktop ? (
        <div className="space-y-3 rounded-2xl border border-red-7/30 bg-red-3/10 p-5">
          <div className={sectionHeaderClass}>
            <div className="text-[15px] font-semibold tracking-[-0.2px] text-red-11">
              {t("settings.danger_section_title")}
            </div>
            <div className={sectionDescClass}>{t("settings.danger_section_desc")}</div>
          </div>

          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="text-sm font-semibold tracking-[-0.1px] text-dls-text">
                {t("settings.reset_openwork_title")}
              </div>
              <div className="text-[12px] text-dls-secondary">
                {props.opencodeDevModeEnabled
                  ? t("settings.reset_openwork_desc_dev")
                  : t("settings.reset_openwork_desc_prod")}
              </div>
            </div>
            <div
              className={`shrink-0 rounded-full border px-2.5 py-1 text-[11px] font-medium ${
                props.opencodeDevModeEnabled
                  ? "border-blue-7/35 bg-blue-3/25 text-blue-11"
                  : "border-dls-border bg-dls-sidebar/50 text-dls-secondary"
              }`}
            >
              {props.opencodeDevModeEnabled
                ? t("settings.dev_mode_badge")
                : t("settings.production_mode_badge")}
            </div>
          </div>

          <div className="text-[11px] text-dls-secondary">{t("settings.quit_hint")}</div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              className={compactDangerActionClass}
              onClick={() => void props.onOpenNukeDialog()}
              disabled={props.busy || props.nukeConfigBusy || props.nukePreviewBusy}
            >
              <CircleAlert size={14} />
              {props.nukeConfigBusy
                ? t("settings.removing_local_state")
                : props.nukePreviewBusy
                  ? t("settings.nuke_previewing")
                : t("settings.delete_local_config")}
            </button>
            <div className="text-[12px] text-dls-secondary">{t("settings.nuke_hint")}</div>
          </div>

          {props.nukeConfigStatus ? <StatusBanner tone="error" message={props.nukeConfigStatus} /> : null}
        </div>
      ) : null}
    </section>
    <AlertDialog
      open={props.nukeDialogOpen}
      onOpenChange={(open) => {
        if (!open) props.onCloseNukeDialog();
      }}
    >
      <AlertDialogContent className="grid max-h-[calc(100dvh-2rem)] w-full max-w-2xl grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden sm:max-w-2xl">
        <AlertDialogHeader>
          <AlertDialogTitle>{t("settings.nuke_dialog_title")}</AlertDialogTitle>
          <AlertDialogDescription>{t("settings.nuke_dialog_desc")}</AlertDialogDescription>
        </AlertDialogHeader>

        <div className="space-y-4 overflow-y-auto pr-1 text-sm">
          <div className="rounded-xl border border-red-7/30 bg-red-3/10 p-3">
            <div className="mb-2 text-[12px] font-semibold uppercase tracking-wider text-red-11">
              {t("settings.nuke_deleted_title")}
            </div>
            <div className="max-h-40 overflow-auto rounded-lg bg-dls-sidebar/40 p-2 font-mono text-[11px] text-dls-text">
              {nukeDeletePaths.length ? (
                <ul className="space-y-1">
                  {nukeDeletePaths.map((targetPath) => (
                    <li key={targetPath} className="break-all">{targetPath}</li>
                  ))}
                </ul>
              ) : (
                <div>{t("settings.nuke_deleted_empty")}</div>
              )}
            </div>
            <div className="mt-2 text-[11px] text-dls-secondary">
              {t("settings.nuke_partitions", {
                partitions: nukePartitions,
              })}
            </div>
          </div>

          <div className="rounded-xl border border-dls-border bg-dls-sidebar/30 p-3">
            <div className="mb-2 text-[12px] font-semibold uppercase tracking-wider text-dls-secondary">
              {t("settings.nuke_survives_title")}
            </div>
            <ul className="list-disc space-y-1 pl-5 text-[12px] text-dls-secondary">
              {props.nukeDeleteBootstrap ? null : (
                <li>
                  {t("settings.nuke_survives_bootstrap", {
                    path: props.nukeManifestPreview?.bootstrapPath ?? t("settings.nuke_no_bootstrap_path"),
                  })}
                </li>
              )}
              <li>{t("settings.nuke_survives_app")}</li>
              <li>{t("settings.nuke_survives_workspaces")}</li>
            </ul>
          </div>

          <label className="flex items-start gap-2.5 rounded-xl border border-dls-border bg-dls-surface p-3">
            <Checkbox
              checked={props.nukeDeleteBootstrap}
              disabled={props.nukeConfigBusy || props.nukePreviewBusy}
              onCheckedChange={(checked) => void props.onSetNukeDeleteBootstrap(checked === true)}
              aria-label={t("settings.nuke_bootstrap_delete_label")}
              className="mt-0.5"
            />
            <span className="min-w-0">
              <span className="block text-[13px] font-medium text-dls-text">
                {t("settings.nuke_bootstrap_delete_label")}
              </span>
              <span className="mt-1 block break-all text-[11px] text-dls-secondary">
                {t("settings.nuke_bootstrap_delete_desc", {
                  path: props.nukeManifestPreview?.bootstrapPath ?? t("settings.nuke_no_bootstrap_path"),
                })}
              </span>
            </span>
          </label>

          <label className="block">
            <span className="mb-1.5 block text-[13px] font-medium text-dls-text">
              {t("settings.nuke_confirmation_label")}
            </span>
            <input
              type="text"
              value={props.nukeConfirmationText}
              placeholder={t("settings.nuke_confirmation_placeholder")}
              onChange={(event) => props.onSetNukeConfirmationText(event.currentTarget.value)}
              disabled={props.nukeConfigBusy || props.nukePreviewBusy}
              className="w-full rounded-xl border border-dls-border bg-dls-surface px-4 py-3 text-[14px] text-dls-text placeholder:text-dls-secondary focus:outline-none focus:ring-2 focus:ring-[rgba(var(--dls-accent-rgb),0.12)] disabled:cursor-not-allowed disabled:opacity-60"
            />
            <span className="mt-1.5 block text-[11px] text-dls-secondary">
              {t("settings.nuke_confirmation_hint")}
            </span>
          </label>
        </div>

        <AlertDialogFooter>
          <AlertDialogCancel disabled={props.nukeConfigBusy}>{t("settings.nuke_cancel")}</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            onClick={() => void props.onConfirmNukeOpenworkAndOpencodeConfig()}
            disabled={!canConfirmNuke}
          >
            {props.nukeConfigBusy ? t("settings.removing_local_state") : t("settings.nuke_confirm_button")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    </>
  );
}
