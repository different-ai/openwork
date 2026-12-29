/** @jsxImportSource react */
import { useEffect, useState, type ComponentProps, type ReactNode } from "react";
import { Cpu, RefreshCcw, Server } from "lucide-react";
import type { Glyph } from "@openwork/ui/modules";
import { PublicPart } from "@/react-app/kernel/modules/public-part";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { OpenworkServerClient, OpenworkRuntimeConfigStatus } from "@/app/lib/openwork-server";
import { sanitizeDiagnosticRecord } from "@/app/lib/diagnostic-sanitizer";
import {
  DEFAULT_DEN_API_BASE_URL,
  DEFAULT_DEN_BASE_URL,
  readDenBootstrapConfig,
  readDenSettings,
} from "@/app/lib/den";
import {
  describeCloudMcpTarget,
  describeDenEndpointSource,
  type DenEndpointSource,
} from "@/app/lib/den-endpoint-sources";
import { useOpencodeEngineControls } from "@/react-app/shell/opencode-engine-controls";
import { desktopBridge } from "@/app/lib/desktop";
import { isDesktopRuntime, isElectronRuntime, isMacPlatform } from "@/app/utils";
import { t } from "@/i18n";
import { ControlPlaneUrlEditor } from "../cloud/control-plane-url-editor";
import { usePlatform } from "../../../kernel/platform";
import { useFeatureFlagsPreferences } from "../state/feature-flags-preferences";
import { useDesktopRestriction } from "../../cloud/desktop-config-provider";
import {
  displayCustomControlPlaneUrl,
  isValidControlPlaneUrl,
} from "../cloud/control-plane-url";
import {
  SettingsInset,
  SettingsNotice,
  SettingsStatusBadge,
} from "../settings-section";
import {
  LayoutSection,
  LayoutSectionDescription,
  LayoutSectionHeader,
  LayoutSectionItem,
  LayoutSectionItemDescription,
  LayoutSectionItemFootnote,
  LayoutSectionItemHeader,
  LayoutSectionItemHeaderActions,
  LayoutSectionItemTitle,
  LayoutSectionTitle,
} from "../settings-layout";

type SettingsTone = ComponentProps<typeof SettingsStatusBadge>["tone"];

const DESKTOP_BOOTSTRAP_PATH_HINT = "~/.config/openwork/desktop-bootstrap.json";

function sourceBadgeLabel(source: DenEndpointSource): string {
  switch (source) {
    case "custom":
      return t("settings.server_endpoints_source_custom");
    case "bootstrap":
      return t("settings.server_endpoints_source_bootstrap");
    case "default":
      return t("settings.server_endpoints_source_default");
  }
}

function sourceBadgeClass(source: DenEndpointSource): string {
  switch (source) {
    case "custom":
      return "border-blue-7/40 bg-blue-3 text-blue-11";
    case "bootstrap":
      return "border-amber-7/40 bg-amber-3 text-amber-11";
    case "default":
      return "border-gray-7/50 bg-gray-3 text-gray-11";
  }
}

function EndpointSourceBadge(props: { source: DenEndpointSource }) {
  return (
    <Badge variant="outline" className={sourceBadgeClass(props.source)}>
      {sourceBadgeLabel(props.source)}
    </Badge>
  );
}

function EndpointWarningBadge(props: { children: ReactNode }) {
  return (
    <Badge variant="outline" className="border-amber-7/40 bg-amber-3 text-amber-11">
      {props.children}
    </Badge>
  );
}

function EndpointRow(props: { label: string; value: string; children?: ReactNode }) {
  return (
    <div className="grid gap-1 rounded-xl border border-gray-6/50 bg-gray-1/60 p-3 sm:grid-cols-[9rem_minmax(0,1fr)] sm:gap-3">
      <div className="text-[11px] font-medium uppercase tracking-wide text-gray-9">
        {props.label}
      </div>
      <div className="min-w-0 space-y-2">
        <div className="truncate font-mono text-xs text-gray-12" title={props.value}>
          {props.value}
        </div>
        {props.children ? <div className="flex flex-wrap gap-1.5">{props.children}</div> : null}
      </div>
    </div>
  );
}

function bootstrapValueWhenNotDefault(value: string, buildDefault: string): string | null {
  const fallback = describeDenEndpointSource({
    storedValue: null,
    bootstrapValue: null,
    buildDefault,
  });
  return value === fallback.effective ? null : value;
}

function ServerEndpointsCard(props: { cloudMcpUrl: string | null }) {
  const settings = readDenSettings();
  const effectiveApiBaseUrl = settings.apiBaseUrl ?? DEFAULT_DEN_API_BASE_URL;
  const bootstrap = readDenBootstrapConfig();
  const organizationServer = describeDenEndpointSource({
    storedValue: null,
    bootstrapValue: bootstrapValueWhenNotDefault(bootstrap.baseUrl, DEFAULT_DEN_BASE_URL),
    buildDefault: DEFAULT_DEN_BASE_URL,
  });
  const apiEndpoint = describeDenEndpointSource({
    storedValue: null,
    bootstrapValue: bootstrapValueWhenNotDefault(bootstrap.apiBaseUrl, DEFAULT_DEN_API_BASE_URL),
    buildDefault: DEFAULT_DEN_API_BASE_URL,
  });
  const cloudMcp = describeCloudMcpTarget({
    mcpUrl: props.cloudMcpUrl,
    effectiveApiBaseUrl,
  });
  const hasBootstrapSource = organizationServer.source === "bootstrap" || apiEndpoint.source === "bootstrap";

  return (
    <SettingsInset className="space-y-3 bg-gray-1/40">
      <div className="space-y-1">
        <div className="text-sm font-medium text-gray-12">{t("settings.server_endpoints_title")}</div>
        <div className="text-xs text-gray-9">{t("settings.server_endpoints_desc")}</div>
      </div>

      <div className="space-y-2">
        <EndpointRow label={t("settings.server_endpoints_org")} value={settings.baseUrl}>
          <EndpointSourceBadge source={organizationServer.source} />
        </EndpointRow>
        <EndpointRow label={t("settings.server_endpoints_api")} value={effectiveApiBaseUrl}>
          <EndpointSourceBadge source={apiEndpoint.source} />
        </EndpointRow>
        <EndpointRow
          label={t("settings.server_endpoints_cloud_mcp")}
          value={cloudMcp.url ?? t("settings.server_endpoints_not_configured")}
        >
          {cloudMcp.url && cloudMcp.isLocalhost ? (
            <EndpointWarningBadge>{t("settings.server_endpoints_local_dev")}</EndpointWarningBadge>
          ) : null}
          {cloudMcp.url && !cloudMcp.matchesApi ? (
            <EndpointWarningBadge>{t("settings.server_endpoints_mismatch")}</EndpointWarningBadge>
          ) : null}
        </EndpointRow>
      </div>

      {hasBootstrapSource ? (
        <div className="text-[11px] text-amber-11">
          {t("settings.server_endpoints_bootstrap_hint", { path: DESKTOP_BOOTSTRAP_PATH_HINT })}
        </div>
      ) : null}
    </SettingsInset>
  );
}

interface AdvancedOrganizationServerSectionProps {
  authBusy: boolean;
  baseUrl: string;
  baseUrlBusy: boolean;
  baseUrlDraft: string;
  baseUrlError: string | null;
  onApplyBaseUrl: () => void | Promise<void>;
  onBaseUrlDraftChange: (value: string) => void;
  onClearServerConfiguration: () => void | Promise<void>;
  onResetBaseUrlToDefault: () => void | Promise<void>;
  sessionBusy: boolean;
  cloudMcpUrl: string | null;
}

export function AdvancedOrganizationServerSection(props: AdvancedOrganizationServerSectionProps) {
  const platform = usePlatform();
  const [clearConfirming, setClearConfirming] = useState(false);
  const controlsDisabled = [props.authBusy, props.baseUrlBusy, props.sessionBusy].some(Boolean);
  const customUrl = displayCustomControlPlaneUrl(props.baseUrlDraft);
  const currentUrl = displayCustomControlPlaneUrl(props.baseUrl);
  const clearServerConfiguration = () => {
    if (!clearConfirming) {
      setClearConfirming(true);
      return;
    }
    setClearConfirming(false);
    void props.onClearServerConfiguration();
  };

  return (
    <LayoutSection id="advanced-organization-server">
      <LayoutSectionHeader>
        <LayoutSectionTitle>{t("settings.organization_server_title")}</LayoutSectionTitle>
        <LayoutSectionDescription>{t("settings.organization_server_desc")}</LayoutSectionDescription>
      </LayoutSectionHeader>

      <LayoutSectionItem>
        <ControlPlaneUrlEditor
          disabled={controlsDisabled}
          hint={t("settings.organization_server_url_hint")}
          label={t("settings.organization_server_url_label")}
          onReset={props.onResetBaseUrlToDefault}
          onSave={props.onApplyBaseUrl}
          onValueChange={props.onBaseUrlDraftChange}
          placeholder={DEFAULT_DEN_BASE_URL}
          resetLabel={t("common.reset")}
          saveDisabled={!isValidControlPlaneUrl(customUrl)}
          saveLabel={t("common.save")}
          value={customUrl}
        />
        <LayoutSectionItemFootnote>
          {currentUrl
            ? t("settings.organization_server_current", { url: currentUrl })
            : t("settings.organization_server_default")}
        </LayoutSectionItemFootnote>
        {isDesktopRuntime() ? <ServerEndpointsCard cloudMcpUrl={props.cloudMcpUrl} /> : null}
        {platform.capabilities.desktopBootstrap ? (
          <div className="flex flex-wrap items-center gap-2 text-[11px] text-gray-9">
            <Button
              variant={clearConfirming ? "destructive" : "outline"}
              size="sm"
              onClick={clearServerConfiguration}
              disabled={controlsDisabled}
            >
              {clearConfirming
                ? t("den.cloud_control_plane_clear_confirm")
                : t("den.cloud_control_plane_clear")}
            </Button>
            <span>
              {clearConfirming
                ? t("den.cloud_control_plane_clear_confirm_hint")
                : t("den.cloud_control_plane_clear_hint")}
            </span>
          </div>
        ) : null}
        {props.baseUrlError ? <SettingsNotice tone="error">{props.baseUrlError}</SettingsNotice> : null}
      </LayoutSectionItem>
    </LayoutSection>
  );
}

interface RuntimeStatusCardProps {
  service: "server" | "engine";
  icon: Glyph;
  title: string;
  description: string;
  statusLabel: string;
  tone: SettingsTone;
  detailLines?: string[];
}

function RuntimeStatusCard(props: RuntimeStatusCardProps) {
  return (
    <SettingsInset className="space-y-3">
      <PublicPart
        path="settings.diagnostics.runtime.service.heading"
        value={{ service: props.service, tone: props.tone, label: props.title, Icon: props.icon }}
      >
        {({ label, Icon }) => (
          <div className="flex items-start gap-3">
            <div className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-gray-6/60 bg-gray-1/70 text-gray-12">
              <Icon size={18} />
            </div>
            <div>
              <div className="text-sm font-medium text-gray-12">{label}</div>
              <div className="text-xs text-gray-9">{props.description}</div>
            </div>
          </div>
        )}
      </PublicPart>
      <PublicPart path="settings.diagnostics.runtime.service.status" value={{ service: props.service, tone: props.tone }}>
        <SettingsStatusBadge className="inline-flex min-h-0 justify-start px-0 py-0" tone={props.tone} label={props.statusLabel} />
      </PublicPart>
      {props.detailLines?.length ? (
        <div className="space-y-1 border-t border-gray-6/50 pt-2 text-[11px] text-gray-9">
          {props.detailLines.map((line) => (
            <div key={line} className="truncate" title={line}>
              {line}
            </div>
          ))}
        </div>
      ) : null}
    </SettingsInset>
  );
}

interface AdvancedRuntimeSectionProps {
  clientStatusLabel: string;
  clientTone: SettingsTone;
  clientDetailLines: string[];
  openworkStatusLabel: string;
  openworkTone: SettingsTone;
  openworkDetailLines: string[];
}

export function AdvancedRuntimeSection(props: AdvancedRuntimeSectionProps) {
  return (
    <LayoutSection id="advanced-runtime">
      <LayoutSectionHeader>
        <PublicPart path="settings.diagnostics.runtime.heading" value={{ label: t("settings.runtime_title") }}>
          {({ label }) => <LayoutSectionTitle>{label}</LayoutSectionTitle>}
        </PublicPart>
        <LayoutSectionDescription>{t("settings.runtime_desc")}</LayoutSectionDescription>
      </LayoutSectionHeader>

      <div className="grid gap-3 sm:grid-cols-2">
        <RuntimeStatusCard
          service="engine"
          icon={Cpu}
          title={t("settings.opencode_engine_label")}
          description={t("settings.opencode_engine_desc")}
          statusLabel={props.clientStatusLabel}
          tone={props.clientTone}
          detailLines={props.clientDetailLines}
        />
        <RuntimeStatusCard
          service="server"
          icon={Server}
          title={t("settings.openwork_server_label")}
          description={t("settings.openwork_server_desc")}
          statusLabel={props.openworkStatusLabel}
          tone={props.openworkTone}
          detailLines={props.openworkDetailLines}
        />
      </div>
    </LayoutSection>
  );
}

interface AdvancedRuntimeConfigSourcesSectionProps {
  busy: boolean;
  canInspect: boolean;
  configStatus: OpenworkRuntimeConfigStatus | null;
  configStatusBusy: boolean;
  configStatusError: string | null;
  onRefresh: () => Promise<void>;
}

function formatKeys(keys: string[]) {
  return keys.length ? keys.join(", ") : "none";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function sanitizedConfig(config: Record<string, unknown>): Record<string, unknown> {
  return sanitizeDiagnosticRecord(config);
}

function countRecord(value: unknown) {
  return isRecord(value) ? Object.keys(value).length : 0;
}

function countArray(value: unknown) {
  return Array.isArray(value) ? value.length : 0;
}

function providerModelCount(config: Record<string, unknown>) {
  const providers = isRecord(config.provider) ? config.provider : {};
  return Object.values(providers).reduce<number>((total, provider) => {
    if (!isRecord(provider)) return total;
    return total + countRecord(provider.models);
  }, 0);
}

function RuntimeConfigSummary(props: { config: Record<string, unknown> }) {
  const config = props.config;
  const providers = countRecord(config.provider);
  const models = providerModelCount(config);
  const agents = countRecord(config.agent);
  const plugins = countArray(config.plugin);
  const mcps = countRecord(config.mcp);
  const permissions = countRecord(config.permission);
  const disabledProviders = countArray(config.disabled_providers);
  const defaultAgent = typeof config.default_agent === "string" ? config.default_agent : "not set";

  return (
    <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
      <div className="rounded-lg border border-gray-6 bg-gray-2/60 p-2">
        <div className="text-[10px] uppercase tracking-wide text-gray-8">Default agent</div>
        <div className="mt-1 truncate font-mono text-[11px] text-gray-12" title={defaultAgent}>{defaultAgent}</div>
      </div>
      <div className="rounded-lg border border-gray-6 bg-gray-2/60 p-2">
        <div className="text-[10px] uppercase tracking-wide text-gray-8">Providers / models</div>
        <div className="mt-1 font-mono text-[11px] text-gray-12">{providers} providers, {models} models</div>
      </div>
      <div className="rounded-lg border border-gray-6 bg-gray-2/60 p-2">
        <div className="text-[10px] uppercase tracking-wide text-gray-8">Agents / plugins</div>
        <div className="mt-1 font-mono text-[11px] text-gray-12">{agents} agents, {plugins} plugins</div>
      </div>
      <div className="rounded-lg border border-gray-6 bg-gray-2/60 p-2">
        <div className="text-[10px] uppercase tracking-wide text-gray-8">MCP / permissions</div>
        <div className="mt-1 font-mono text-[11px] text-gray-12">{mcps} MCPs, {permissions} permission keys</div>
      </div>
      {disabledProviders ? (
        <div className="rounded-lg border border-gray-6 bg-gray-2/60 p-2 sm:col-span-2 lg:col-span-4">
          <div className="text-[10px] uppercase tracking-wide text-gray-8">Disabled providers</div>
          <div className="mt-1 font-mono text-[11px] text-gray-12">{disabledProviders}</div>
        </div>
      ) : null}
    </div>
  );
}

function RuntimeConfigSourceBlock(props: {
  source: "project" | "global" | "database" | "injected";
  title: string;
  description: string;
  path?: string;
  exists?: boolean;
  keys: string[];
  config: Record<string, unknown>;
}) {
  const safeConfig = sanitizedConfig(props.config);
  return (
    <div className="space-y-2 rounded-xl border border-gray-6 bg-gray-1/70 p-3">
      <div>
        <div className="font-medium text-gray-12">{props.title}</div>
        <div className="text-[11px] text-gray-9">{props.description}</div>
        {props.path ? <div className="mt-1 break-all font-mono text-[11px] text-gray-8">{props.path}</div> : null}
        {props.exists !== undefined ? <div className="text-[11px] text-gray-9">{props.exists ? "Found" : "Not found"}</div> : null}
        <div className="text-[11px] text-gray-9">Keys: {formatKeys(props.keys)}</div>
      </div>
      <RuntimeConfigSummary config={safeConfig} />
      <PublicPart path="settings.diagnostics.config.sourceJson" value={{ source: props.source, label: "Show raw JSON" }}>
        {({ label }) => (
          <details className="rounded-lg bg-gray-3 p-2">
            <summary className="cursor-pointer text-[11px] font-medium text-gray-11">{label}</summary>
            <pre className="mt-2 max-h-56 overflow-auto font-mono text-[11px] text-gray-11">
              {JSON.stringify(safeConfig, null, 2)}
            </pre>
          </details>
        )}
      </PublicPart>
    </div>
  );
}

export function AdvancedRuntimeConfigSourcesSection(props: AdvancedRuntimeConfigSourcesSectionProps) {
  const refreshDisabled = props.busy || props.configStatusBusy || !props.canInspect;
  const effectiveRuntimeConfig = props.configStatus
    ? sanitizedConfig(props.configStatus.effectiveRuntime ?? props.configStatus.runtime)
    : null;
  const runtimeConfig = props.configStatus ? sanitizedConfig(props.configStatus.runtime) : null;
  return (
    <LayoutSection id="advanced-config-sources">
      <LayoutSectionHeader>
        <PublicPart path="settings.diagnostics.config.heading" value={{ label: "OpenCode config sources" }}>
          {({ label }) => <LayoutSectionTitle>{label}</LayoutSectionTitle>}
        </PublicPart>
        <LayoutSectionDescription>
          Inspect what OpenWork controls at runtime versus what belongs to your workspace config. This works through the OpenWork server and does not require the OpenCode engine to be healthy.
        </LayoutSectionDescription>
      </LayoutSectionHeader>

      <LayoutSectionItem>
        <LayoutSectionItemHeader>
          <PublicPart path="settings.diagnostics.config.snapshot" value={{ label: "Config source snapshot" }}>
            {({ label }) => <LayoutSectionItemTitle>{label}</LayoutSectionItemTitle>}
          </PublicPart>
          <LayoutSectionItemDescription>
            Shows the OpenWork runtime database, the injected runtime config, and the workspace-owned OpenCode config files.
          </LayoutSectionItemDescription>
          <LayoutSectionItemHeaderActions>
            <PublicPart
              path="settings.diagnostics.config.refresh"
              value={{ label: "Refresh", Icon: RefreshCcw, busy: props.configStatusBusy, disabled: refreshDisabled }}
            >
              {({ label, Icon }) => (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void props.onRefresh()}
                  disabled={refreshDisabled}
                >
                  <Icon size={14} className={props.configStatusBusy ? "animate-spin" : ""} />
                  {label}
                </Button>
              )}
            </PublicPart>
          </LayoutSectionItemHeaderActions>
        </LayoutSectionItemHeader>
        {props.configStatusError ? <SettingsNotice>{props.configStatusError}</SettingsNotice> : null}
        {props.configStatus ? (
          <div className="space-y-3 rounded-xl border border-gray-6 bg-gray-1/60 p-3 text-xs text-gray-10">
            <div className="space-y-2 rounded-xl border border-blue-6/50 bg-blue-2/40 p-3">
              <div className="font-medium text-gray-12">Desired OpenWork runtime config</div>
              <div className="text-[11px] text-gray-9">
                This is the OpenWork-built config object requested for the runtime database and injected safely by the server. Sensitive headers are redacted here.
              </div>
              <RuntimeConfigSummary config={effectiveRuntimeConfig ?? {}} />
              <PublicPart path="settings.diagnostics.config.desiredJson" value={{ label: "Show desired JSON" }}>
                {({ label }) => (
                  <details className="rounded-lg bg-gray-3 p-2">
                    <summary className="cursor-pointer text-[11px] font-medium text-gray-11">{label}</summary>
                    <pre className="mt-2 max-h-72 overflow-auto font-mono text-[11px] text-gray-11">
                      {JSON.stringify(effectiveRuntimeConfig, null, 2)}
                    </pre>
                  </details>
                )}
              </PublicPart>
            </div>
            {props.configStatus.sources ? (
              <div className="space-y-3">
                <div>
                  <div className="font-medium text-gray-12">OpenCode source breakdown</div>
                  <div className="text-[11px] text-gray-9">
                    OpenCode also reads its own project and global config files. OpenWork injects the runtime config separately; for OpenWork-managed keys, the injected config is the source to inspect.
                  </div>
                </div>
                <RuntimeConfigSourceBlock
                  source="project"
                  title="Project opencode config"
                  description="Workspace-level OpenCode config owned by the user/project."
                  path={props.configStatus.sources.projectOpencode.path}
                  exists={props.configStatus.sources.projectOpencode.exists}
                  keys={props.configStatus.sources.projectOpencode.keys}
                  config={props.configStatus.sources.projectOpencode.config}
                />
                <RuntimeConfigSourceBlock
                  source="global"
                  title="Global opencode config"
                  description="User-level OpenCode config under ~/.config/opencode."
                  path={props.configStatus.sources.globalOpencode.path}
                  exists={props.configStatus.sources.globalOpencode.exists}
                  keys={props.configStatus.sources.globalOpencode.keys}
                  config={props.configStatus.sources.globalOpencode.config}
                />
                <RuntimeConfigSourceBlock
                  source="database"
                  title="OpenWork runtime DB"
                  description="OpenWork-managed runtime values stored outside workspace files."
                  keys={props.configStatus.sources.runtimeDatabase.keys}
                  config={props.configStatus.sources.runtimeDatabase.config}
                />
                <RuntimeConfigSourceBlock
                  source="injected"
                  title="OpenWork injected config"
                  description="The object OpenWork injects into OpenCode at runtime."
                  keys={props.configStatus.sources.injected.keys}
                  config={props.configStatus.sources.injected.config}
                />
              </div>
            ) : null}
            <div>
              <div className="font-medium text-gray-12">Runtime database</div>
              <div>Stored keys: {formatKeys(props.configStatus.runtimeKeys)}</div>
            </div>
            <div>
              <div className="font-medium text-gray-12">User opencode.jsonc</div>
              <div className="break-all">{props.configStatus.userOpencode.path}</div>
              <div>{props.configStatus.userOpencode.exists ? "Found" : "Not found"}</div>
              <div>User-owned keys: {formatKeys(props.configStatus.userOpencode.keys)}</div>
            </div>
            <div>
              <div className="font-medium text-gray-12">Runtime DB JSON</div>
              <pre className="mt-1 max-h-48 overflow-auto rounded-lg bg-gray-3 p-2 font-mono text-[11px] text-gray-11">
                {JSON.stringify(runtimeConfig, null, 2)}
              </pre>
            </div>
          </div>
        ) : null}
      </LayoutSectionItem>
    </LayoutSection>
  );
}

export function AdvancedWorkspaceRunModeSection() {
  const { workspaceRunModeEnabled, toggleWorkspaceRunMode } = useFeatureFlagsPreferences();
  const restricted = useDesktopRestriction("allowControlSettings");
  const disabled = restricted || !isDesktopRuntime();
  return (
    <LayoutSection id="advanced-workspace-run-mode">
      <LayoutSectionHeader>
        <LayoutSectionTitle>Workspace run mode</LayoutSectionTitle>
        <LayoutSectionDescription>Experimental approval controls in the composer.</LayoutSectionDescription>
      </LayoutSectionHeader>
      <LayoutSectionItem>
        <LayoutSectionItemHeader>
          <LayoutSectionItemTitle>Show workspace run mode</LayoutSectionItemTitle>
          <LayoutSectionItemDescription>
            Choose when OpenWork asks before acting, using the icon beside attachments. Off by default. Available with the standard desktop engine.
          </LayoutSectionItemDescription>
          <LayoutSectionItemHeaderActions>
            <PublicPart path="settings.diagnostics.developer.runMode" value={{ disabled }}>
              <Switch
                data-testid="workspace-run-mode-flag"
                aria-label="Show workspace run mode"
                checked={workspaceRunModeEnabled}
                disabled={disabled}
                onCheckedChange={toggleWorkspaceRunMode}
              />
            </PublicPart>
          </LayoutSectionItemHeaderActions>
        </LayoutSectionItemHeader>
        <LayoutSectionItemFootnote>
          This switch only shows or hides the control. Hiding it does not reset workspace permissions; choose Workspace defaults in the menu first if you want to remove the override.
        </LayoutSectionItemFootnote>
      </LayoutSectionItem>
    </LayoutSection>
  );
}

export function AdvancedEngineV2PreviewSection(props: { client: OpenworkServerClient | null }) {
  const engine = useOpencodeEngineControls(props.client);
  if (!isDesktopRuntime()) return null;
  const runtimeError = engine.status?.enabled ? engine.status.lastError : undefined;
  const engineNote = engine.blockedReason ?? engine.v1Locked;
  return (
    <LayoutSection id="advanced-experimental-engine">
      <LayoutSectionHeader><LayoutSectionTitle>OpenCode engine</LayoutSectionTitle></LayoutSectionHeader>
      <LayoutSectionItem>
        <LayoutSectionItemHeader>
          <LayoutSectionItemTitle>Chat engine</LayoutSectionItemTitle>
          <LayoutSectionItemHeaderActions>
            <PublicPart path="settings.diagnostics.developer.engine" value={{ disabled: engine.disabled }}>
              <ToggleGroup aria-label="Chat engine" value={[engine.selected]} variant="outline" disabled={engine.disabled}
                onValueChange={(value) => { if (value[0] === "v1" || value[0] === "v2") engine.select(value[0]); }}>
                <ToggleGroupItem value="v1" data-engine="v1" disabled={Boolean(engine.v1Locked)}>OpenCode v1</ToggleGroupItem>
                <ToggleGroupItem value="v2" data-engine="v2">OpenCode v2 (preview)</ToggleGroupItem>
              </ToggleGroup>
            </PublicPart>
          </LayoutSectionItemHeaderActions>
        </LayoutSectionItemHeader>
        {engineNote ? <p className="text-xs text-muted-foreground">{engineNote}</p> : null}
        {engine.status?.enabled && !engine.status.running && !engine.status.lastError ? <p role="status" className="text-xs text-muted-foreground">OpenCode v2 is starting…</p> : null}
        {engine.error || runtimeError ? <p role="alert" className="text-xs text-destructive">{engine.error ?? runtimeError}</p> : null}
      </LayoutSectionItem>
      <PublicPart path="settings.diagnostics.developer.engineDetails" value={{ label: "Engine details" }}>
        {({ label }) => (
          <details className="text-xs text-muted-foreground">
            <summary>{label}</summary>
            {engine.status?.running ? <p>OpenCode {engine.status.version} · {engine.status.mirroredProviderIds.length} providers · {engine.status.catalogModelIds.length} models</p> : null}
          </details>
        )}
      </PublicPart>
    </LayoutSection>
  );
}

interface AdvancedDeveloperSectionProps {
  busy: boolean;
  developerMode: boolean;
  opencodeDevModeEnabled: boolean;
  deepLinkOpen: boolean;
  deepLinkInput: string;
  deepLinkBusy: boolean;
  deepLinkStatus: string | null;
  onToggleDeveloperMode: () => void;
  onToggleDeepLink: () => void;
  onDeepLinkInput: (input: string) => void;
  onSubmitDeepLink: () => Promise<void>;
}

export function AdvancedDeveloperSection(props: AdvancedDeveloperSectionProps) {
  const toggleDisabled = props.busy || props.deepLinkBusy;
  const submitDisabled = toggleDisabled || !props.deepLinkInput.trim();
  return (
    <LayoutSection id="advanced-developer">
      <LayoutSectionHeader>
        <PublicPart path="settings.diagnostics.developer.heading" value={{ label: t("settings.developer") }}>
          {({ label }) => <LayoutSectionTitle>{label}</LayoutSectionTitle>}
        </PublicPart>
      </LayoutSectionHeader>

      <LayoutSectionItem>
        <PublicPart path="settings.diagnostics.developer.mode" value={{ label: t("settings.developer_mode_title") }}>
          {({ label }) => (
            <LayoutSectionItemHeader>
              <LayoutSectionItemTitle>{label}</LayoutSectionItemTitle>
              <LayoutSectionItemDescription>{t("settings.developer_mode_desc")}</LayoutSectionItemDescription>
              <LayoutSectionItemHeaderActions>
                <Switch aria-label={label} checked={props.developerMode} onCheckedChange={props.onToggleDeveloperMode} />
              </LayoutSectionItemHeaderActions>
            </LayoutSectionItemHeader>
          )}
        </PublicPart>
      </LayoutSectionItem>

      <ComputerUseRecordingItem />

      {isDesktopRuntime() && props.opencodeDevModeEnabled && props.developerMode ? (
        <LayoutSectionItem>
          <LayoutSectionItemHeader>
            <LayoutSectionItemTitle>{t("settings.open_deeplink_title")}</LayoutSectionItemTitle>
            <LayoutSectionItemDescription>{t("settings.open_deeplink_desc")}</LayoutSectionItemDescription>
            <LayoutSectionItemHeaderActions>
              <PublicPart
                path="settings.diagnostics.developer.deepLink.toggle"
                value={{
                  label: props.deepLinkOpen ? t("common.hide") : t("settings.open_deeplink_button"),
                  expanded: props.deepLinkOpen,
                  disabled: toggleDisabled,
                  invoke: () => { if (!toggleDisabled) props.onToggleDeepLink(); },
                }}
              >
                {({ label, invoke }) => (
                  <Button type="button" variant="outline" size="sm" onClick={invoke} disabled={toggleDisabled}>
                    {label}
                  </Button>
                )}
              </PublicPart>
            </LayoutSectionItemHeaderActions>
          </LayoutSectionItemHeader>

          {props.deepLinkOpen ? (
            <div className="space-y-3">
              <Field>
                <FieldLabel htmlFor="advanced-debug-deep-link">{t("settings.open_deeplink_title")}</FieldLabel>
                <PublicPart path="settings.diagnostics.developer.deepLink.field" value={{ placeholder: "openwork://..." }}>
                  {({ placeholder }) => (
                    <Textarea
                      id="advanced-debug-deep-link"
                      value={props.deepLinkInput}
                      onChange={(event) => props.onDeepLinkInput(event.currentTarget.value)}
                      rows={3}
                      placeholder={placeholder}
                      className="font-mono text-xs"
                    />
                  )}
                </PublicPart>
              </Field>
              <div className="flex flex-wrap items-center gap-2">
                <PublicPart path="settings.diagnostics.developer.deepLink.open" value={{ disabled: submitDisabled }}>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => void props.onSubmitDeepLink()}
                    disabled={submitDisabled}
                  >
                    {props.deepLinkBusy ? t("settings.opening") : t("settings.open_deeplink_action")}
                  </Button>
                </PublicPart>
                <div className="text-xs text-gray-8">{t("settings.deeplink_hint")}</div>
              </div>
            </div>
          ) : null}

          {props.deepLinkStatus ? <SettingsNotice>{props.deepLinkStatus}</SettingsNotice> : null}
        </LayoutSectionItem>
      ) : null}
    </LayoutSection>
  );
}

function ComputerUseRecordingItem() {
  const shown = isElectronRuntime() && isMacPlatform();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!shown) return;
    let current = true;
    desktopBridge.computerRecordableOverlay()
      .then((value) => { if (current) setEnabled(value); })
      .catch(() => { if (current) setEnabled(false); });
    return () => { current = false; };
  }, [shown]);

  if (!shown) return null;
  const change = (next: boolean) => {
    setError("");
    desktopBridge.computerSetRecordableOverlay(next)
      .then(setEnabled)
      .catch((cause) => setError(cause instanceof Error ? cause.message : String(cause)));
  };
  return (
    <LayoutSectionItem>
      <LayoutSectionItemHeader>
        <LayoutSectionItemTitle>Show computer use in screen recordings</LayoutSectionItemTitle>
        <LayoutSectionItemDescription>
          The agent's cursor, frame and controls appear in screen recordings and screen sharing, for demos. Starts with the next app the agent uses and turns off when OpenWork quits. The agent's own screenshots never include them.
        </LayoutSectionItemDescription>
        <LayoutSectionItemHeaderActions>
          <PublicPart path="settings.diagnostics.developer.recording" value={{ disabled: enabled === null }}>
            <Switch
              aria-label="Show computer use in screen recordings"
              data-testid="settings-computer-recordable-overlay"
              checked={enabled === true}
              disabled={enabled === null}
              onCheckedChange={change}
            />
          </PublicPart>
        </LayoutSectionItemHeaderActions>
      </LayoutSectionItemHeader>
      {error ? <SettingsNotice tone="error">{error}</SettingsNotice> : null}
    </LayoutSectionItem>
  );
}
