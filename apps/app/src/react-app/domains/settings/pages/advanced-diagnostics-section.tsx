/** @jsxImportSource react */
import { useEffect, useRef, useState } from "react";
import { ChevronRight, Copy } from "lucide-react";

import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { formatControlPlaneHost } from "../cloud/control-plane-url";
import type { OpenworkCloudMcpHealth } from "@/app/lib/openwork-server";
import { sanitizeCloudMcpHealthDiagnostic } from "@/app/lib/diagnostic-sanitizer";
import { RefreshButton, SettingsInset, SettingsNotice, SettingsStatusBadge } from "../settings-section";
import {
  LayoutSection,
  LayoutSectionHeader,
  LayoutSectionItem,
  LayoutSectionTitle,
} from "../settings-layout";
import { diagnosticsVersionLine, summarizeDiagnostics } from "./diagnostics-summary";

function DiagnosticRow(props: { label: string; value: string }) {
  return (
    <div className="grid gap-1 rounded-lg border border-gray-6 bg-gray-2/50 p-2 sm:grid-cols-[12rem_minmax(0,1fr)]">
      <div className="text-[11px] font-semibold text-gray-9">{props.label}</div>
      <div className="min-w-0 break-all font-mono text-[11px] text-gray-12">{props.value}</div>
    </div>
  );
}

function joinList(values: string[]): string {
  return values.length ? values.join(", ") : t("settings.diagnostics.none_lower");
}

function formatMaybe(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined || value === "") return t("settings.diagnostics.unknown_lower");
  return String(value);
}

function formatMetadataRecord(value: Record<string, string | number | boolean | null> | null | undefined): string {
  if (!value || Object.keys(value).length === 0) return t("settings.diagnostics.none_lower");
  return Object.entries(value).map(([key, nested]) => `${key}=${formatMaybe(nested)}`).join(", ");
}

function formatSupportedFeatures(features: OpenworkCloudMcpHealth["compatibility"]["supportedFeatures"]): string {
  return Object.entries(features).map(([key, enabled]) => `${key}:${enabled ? t("settings.diagnostics.yes_lower") : t("settings.diagnostics.no_lower")}`).join(", ");
}

function formatPluginHashes(hashes: OpenworkCloudMcpHealth["compatibility"]["pluginFileHashes"]): string {
  if (hashes.length === 0) return t("settings.diagnostics.none_lower");
  return hashes.map((hash) => `${hash.name}=${hash.sha256 ? hash.sha256.slice(0, 12) : `${t("settings.diagnostics.unavailable_lower")}${hash.error ? ` (${hash.error})` : ""}`}`).join(", ");
}

function formatMcpToolExposure(input: { checked: boolean; includesMcpTools: boolean | null; present: string[]; missing: string[]; limitation?: string }): string {
  if (!input.checked) return t("settings.diagnostics.not_checked_lower");
  const includes = input.includesMcpTools === null ? t("settings.diagnostics.unknown_lower") : input.includesMcpTools ? t("settings.diagnostics.yes_lower") : t("settings.diagnostics.no_lower");
  return t("settings.diagnostics.mcp_exposure", { includes, present: joinList(input.present), missing: joinList(input.missing), limitation: input.limitation ? `${t("settings.diagnostics.limitation_prefix")}${input.limitation}` : "" });
}

function formatCheckedAt(checkedAt: string): string | null {
  const date = new Date(checkedAt);
  if (Number.isNaN(date.getTime())) return null;
  return t("settings.diagnostics.checked_at", { time: date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) });
}

function TechnicalDetails(props: { health: OpenworkCloudMcpHealth }) {
  const health = props.health;
  const projection = health.tools.providerProjection;
  const compatibility = health.compatibility;

  return (
    <details className="group">
      <summary className="flex w-fit cursor-pointer items-center gap-1 text-xs text-muted-foreground">
        <ChevronRight className="size-3 transition-transform group-open:rotate-90 motion-reduce:transition-none" />
        {t("settings.diagnostics.technical_details")}
      </summary>
      <div className="mt-3 grid gap-2">
        <DiagnosticRow label={t("settings.diagnostics.active_workspace")} value={`${health.workspace.id} (${health.workspace.directory ?? t("settings.diagnostics.no_directory")})`} />
        <DiagnosticRow label={t("settings.diagnostics.desired_revision")} value={health.desired.revision ?? t("settings.diagnostics.none_lower")} />
        <DiagnosticRow label={t("settings.diagnostics.applied_revision")} value={health.delivery.appliedRevision ?? t("settings.diagnostics.none_lower")} />
        <DiagnosticRow label={t("settings.diagnostics.delivery")} value={`${health.delivery.state}${health.delivery.trigger ? ` / ${health.delivery.trigger}` : ""}`} />
        <DiagnosticRow label={t("settings.diagnostics.engine_status")} value={health.engine.status} />
        {health.engineInspection?.checked ? (
          <DiagnosticRow
            label={t("settings.diagnostics.engine_mcp_servers")}
            value={(health.engineInspection.servers ?? []).length
              ? (health.engineInspection.servers ?? []).map((server) => `${server.name} ${server.status}${server.error ? ` (${server.error})` : ""}`).join("; ")
              : t("settings.diagnostics.none_tracked")}
          />
        ) : null}
        <DiagnosticRow label={t("settings.diagnostics.provider_model")} value={projection?.checked ? t("settings.diagnostics.provider_model_value", { provider: projection.provider ?? t("settings.diagnostics.unknown_lower"), model: projection.model ?? t("settings.diagnostics.unknown_lower"), source: projection.source ?? t("settings.diagnostics.unknown_lower"), toolCalling: formatMaybe(projection.toolCalling), present: joinList(projection.present), missing: joinList(projection.missing), limitation: projection.limitation ? `${t("settings.diagnostics.limitation_prefix")}${projection.limitation}` : "" }) : t("settings.diagnostics.not_checked_lower")} />
        <DiagnosticRow label={t("settings.diagnostics.cloud_tools")} value={t("settings.diagnostics.cloud_tools_value", { present: joinList(health.tools.present), missing: joinList(health.tools.missing) })} />
        <DiagnosticRow label={t("settings.diagnostics.direct_tools_list")} value={t("settings.diagnostics.direct_tools_value", { checked: health.tools.direct.checked ? t("settings.diagnostics.yes_lower") : t("settings.diagnostics.no_lower"), present: joinList(health.tools.direct.present), missing: joinList(health.tools.direct.missing) })} />
        {health.tools.direct.trace ? (
          <DiagnosticRow
            label={t("settings.diagnostics.direct_probe")}
            value={t("settings.diagnostics.direct_probe_value", { endpoint: health.tools.direct.trace.endpoint ?? t("settings.diagnostics.unknown_endpoint"), latency: health.tools.direct.trace.latencyMs, steps: health.tools.direct.trace.steps.map((step) => t("settings.diagnostics.probe_step", { step: step.step, result: step.ok ? t("settings.diagnostics.ok_lower") : t("settings.diagnostics.failed_lower"), http: step.httpStatus !== undefined ? t("settings.diagnostics.http_status", { status: step.httpStatus }) : "", latency: Math.max(0, Math.round(step.latencyMs)) })).join(" → ") || t("settings.diagnostics.no_steps") })}
          />
        ) : null}
        {health.firstFailure ? (
          <DiagnosticRow
            label={t("settings.diagnostics.first_failure")}
            value={t("settings.diagnostics.first_failure_value", { code: health.firstFailure.code, stage: health.firstFailure.stage, retryable: health.firstFailure.retryable ? t("settings.diagnostics.retryable") : t("settings.diagnostics.not_retryable"), message: health.firstFailure.message })}
          />
        ) : null}
        <DiagnosticRow label={t("settings.diagnostics.plugin_canaries")} value={t("settings.diagnostics.presence_value", { present: joinList(health.pluginCanaries.present), missing: joinList(health.pluginCanaries.missing) })} />
        <DiagnosticRow label={t("settings.diagnostics.safe_capabilities")} value={t("settings.diagnostics.safe_capabilities_value", { version: health.schemaVersion, catalog: health.connectCatalogEnabled ? t("settings.diagnostics.enabled_lower") : t("settings.diagnostics.disabled_lower") })} />
        {compatibility ? (
          <>
            <DiagnosticRow label={t("settings.diagnostics.openwork_versions")} value={t("settings.diagnostics.openwork_versions_value", { server: formatMaybe(compatibility.openwork.serverVersion), app: formatMetadataRecord(compatibility.openwork.app) })} />
            <DiagnosticRow label={t("settings.diagnostics.opencode_compatibility")} value={t("settings.diagnostics.opencode_compatibility_value", { expected: formatMaybe(compatibility.opencode.expectedVersion), actual: formatMaybe(compatibility.opencode.actualVersion), probe: compatibility.opencode.probe })} />
            <DiagnosticRow label={t("settings.diagnostics.feature_probes")} value={formatSupportedFeatures(compatibility.supportedFeatures)} />
            <DiagnosticRow label={t("settings.diagnostics.experimental_tool_ids")} value={formatMcpToolExposure(compatibility.experimentalToolIds)} />
            <DiagnosticRow label={t("settings.diagnostics.experimental_provider_tools")} value={formatMcpToolExposure(compatibility.experimentalProviderTools)} />
            <DiagnosticRow label={t("settings.diagnostics.plugin_hashes")} value={formatPluginHashes(compatibility.pluginFileHashes)} />
          </>
        ) : null}
        <DiagnosticRow label={t("settings.diagnostics.live_verification")} value={health.checkedAt} />
        <details className="rounded-lg bg-gray-3 p-2">
          <summary className="cursor-pointer text-[11px] font-medium text-gray-11">{t("settings.diagnostics.sanitized_json")}</summary>
          <pre className="mt-2 max-h-72 overflow-auto font-mono text-[11px] text-gray-11">
            {JSON.stringify(sanitizeCloudMcpHealthDiagnostic(health), null, 2)}
          </pre>
        </details>
      </div>
    </details>
  );
}

export interface AdvancedDiagnosticsSectionProps {
  controlPlaneUrl?: string;
  appVersion: string | null;
  signedIn: boolean;
  orgSelected: boolean;
  cloudMcpHealth: OpenworkCloudMcpHealth | null;
  canCheck: boolean;
  onRefresh: () => Promise<OpenworkCloudMcpHealth | null>;
  onCopyReport: () => Promise<void>;
}

export function AdvancedDiagnosticsSection(props: AdvancedDiagnosticsSectionProps) {
  const [checking, setChecking] = useState(false);
  const [copying, setCopying] = useState(false);
  const [checkError, setCheckError] = useState<string | null>(null);
  const autoChecked = useRef(false);

  const check = async () => {
    setChecking(true);
    setCheckError(null);
    try {
      await props.onRefresh();
    } catch (error) {
      setCheckError(error instanceof Error ? error.message : t("settings.diagnostics.check_failed"));
    } finally {
      setChecking(false);
    }
  };

  const copy = async () => {
    setCopying(true);
    try {
      await props.onCopyReport();
    } finally {
      setCopying(false);
    }
  };

  useEffect(() => {
    if (autoChecked.current || props.cloudMcpHealth || !props.canCheck || !props.signedIn || !props.orgSelected) return;
    autoChecked.current = true;
    void check();
  }, [props.cloudMcpHealth, props.canCheck, props.signedIn, props.orgSelected]);

  const summary = summarizeDiagnostics({
    checking,
    canCheck: props.canCheck,
    signedIn: props.signedIn,
    orgSelected: props.orgSelected,
    health: props.cloudMcpHealth,
  });
  const facts = [
    props.controlPlaneUrl ? t("den.server_summary", { host: formatControlPlaneHost(props.controlPlaneUrl) }) : null,
    diagnosticsVersionLine({ appVersion: props.appVersion, health: props.cloudMcpHealth }),
    props.cloudMcpHealth ? formatCheckedAt(props.cloudMcpHealth.checkedAt) : null,
  ].filter((fact): fact is string => Boolean(fact));

  return (
    <LayoutSection id="advanced-agent-access">
      <LayoutSectionHeader>
        <LayoutSectionTitle>{t("settings.diagnostics.title")}</LayoutSectionTitle>
      </LayoutSectionHeader>

      <LayoutSectionItem>
        <SettingsInset className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 space-y-1" data-testid="diagnostics-summary">
            <SettingsStatusBadge
              className="min-h-0 px-0 text-sm text-foreground"
              tone={summary.tone}
              label={summary.label}
            />
            <div className="text-sm text-muted-foreground">{summary.detail}</div>
            {facts.length > 0 ? (
              <div className="text-xs text-muted-foreground" data-testid="diagnostics-versions">
                {facts.join(" — ")}
              </div>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <RefreshButton busy={checking} disabled={checking || !props.canCheck} onRefresh={check}>
              {t("settings.diagnostics.check_again")}
            </RefreshButton>
            <Button
              type="button"
              size="sm"
              title={t("settings.diagnostics.copy_report_hint")}
              onClick={() => void copy()}
              disabled={copying}
            >
              <Copy size={14} />
              {t("connect.diagnostics_copy")}
            </Button>
          </div>
        </SettingsInset>

        {checkError ? <SettingsNotice tone="error">{checkError}</SettingsNotice> : null}
        {props.cloudMcpHealth ? <TechnicalDetails health={props.cloudMcpHealth} /> : null}
      </LayoutSectionItem>
    </LayoutSection>
  );
}
