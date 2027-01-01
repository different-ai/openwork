/** @jsxImportSource react */
import { formatRelativeTime } from "@/app/utils";
import type { CloudImportedPlugin, CloudImportedProvider } from "../../../../app/cloud/import-state";
import type {
  DenOrgMarketplaceResolved,
  DenOrgLlmProvider,
  DenOrgPlugin,
} from "../../../../app/lib/den";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { cva } from "class-variance-authority";
import fuzzysort from "fuzzysort";
import * as React from "react";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  RefreshButton,
  SettingsSection,
  SettingsNotice,
  SettingsPill,
  SettingsSectionHeader,
  SettingsSectionHeaderActions,
  SettingsSectionHeaderContent,
  SettingsSectionHeaderDescription,
  SettingsSectionHeaderTitle,
} from "../settings-section";
import {
  SettingsList,
  SettingsListItemActions,
  SettingsListEmptyState,
  SettingsListItem,
  SettingsListItemContent,
  SettingsListItemDescription,
  SettingsListTitle,
  SettingsListItemTitle,
  SettingsListSearchInput,
} from "../settings-list";
import { t } from "@/i18n";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { useCloudSession } from "./cloud-session-provider";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { AudienceRow, ProviderActions } from "../pages/audience-rows";
import { GatewayCredentialIssues, type GatewayRepairActions, type credentialIssues } from "../pages/gateway-credential-issues";
import { ArrowUpRight, Lock, RefreshCcw, Users } from "lucide-react";
import { shareLockedLine, type OrganizationShareEmptyState } from "../provider-share/device-provider-share";
import { OrganizationMark, ProviderHeading, ProviderList, ProviderMeta, ProviderRow, ProviderSection, ProviderStatus } from "../pages/provider-rows";

export type CloudProviderRowStatus =
  | "connected"
  | "credential_unverified"
  | "credential_rejected"
  | "syncing"
  | "error"
  | "conflict"
  | "blocked"
  | "needs_credential"
  | "needs_server"
  | "unavailable";

export type CloudProviderRow = {
  key: string;
  cloudProviderId: string;
  provider: DenOrgLlmProvider | null;
  imported: CloudImportedProvider | null;
  status: CloudProviderRowStatus;
  name: string;
  detail: string;
  metaId?: string;
  sourceProviderId?: string | null;
  modelCount?: number;
  modelCountLabel?: string | null;
  access?: string | null;
  credentialReady?: boolean;
  issues?: ReturnType<typeof credentialIssues>;
};

export type CloudPluginRow = {
  marketplaceId: string;
  plugin: DenOrgPlugin;
  imported: CloudImportedPlugin | null;
  status: "available" | "imported" | "out_of_sync";
};

const statusBadgeVariants = cva("", {
  variants: {
    tone: {
      ready: "border-green-7/30 bg-green-3/20 text-green-11",
      warning: "border-dls-border bg-dls-hover text-dls-text",
      error: "border-red-7/30 bg-red-3/20 text-red-11",
      neutral: "border-gray-6/60 bg-gray-3/20 text-gray-11",
    },
  },
});

const pluginSearchKeys = ["plugin.name"];
const nameSearchKeys = ["name"];

function resourceStatusTone(status: string) {
  switch (status) {
    case "installed":
    case "imported":
      return "ready" as const;
    case "out_of_sync":
      return "warning" as const;
    case "removed_from_cloud":
      return "error" as const;
    default:
      return "neutral" as const;
  }
}

function cloudProviderStatusLabel(status: CloudProviderRowStatus) {
  switch (status) {
    case "credential_unverified":
      return "Not checked yet";
    case "credential_rejected":
      return "Key not accepted";
    case "connected":
      return t("den.cloud_provider_connected");
    case "syncing":
      return t("den.cloud_provider_syncing");
    case "error":
      return t("den.cloud_provider_error");
    case "conflict":
      return t("den.cloud_provider_conflict");
    case "blocked":
      return t("den.cloud_provider_blocked");
    case "needs_credential":
      return t("den.cloud_provider_needs_credential");
    case "needs_server":
      return t("den.cloud_provider_needs_server");
    case "unavailable":
      return t("den.cloud_provider_imports_unavailable");
  }
}

interface UseSearchProps<T> {
  items: T[];
  keys: string[];
  query: string;
}

function useSearch<T>({ items, keys, query }: UseSearchProps<T>) {
  return React.useMemo(() => {
    if (!query.trim()) {
      return items;
    }

    return fuzzysort.go(query, items, { keys }).map((result) => result.obj);
  }, [items, keys, query]);
}

interface MarketplacePluginListItemProps {
  actionId: string | null;
  row: CloudPluginRow;
  onImportPlugin: (marketplaceId: string | null, plugin: DenOrgPlugin) => void | Promise<void>;
}

function MarketplacePluginListItem({
  actionId,
  row,
  onImportPlugin,
}: MarketplacePluginListItemProps) {
  const actionBusy = actionId === row.plugin.id;
  const counts = Object.entries(row.plugin.componentCounts).flatMap(([type, count]) =>
    count > 0 ? [`${count} ${type}${count === 1 ? "" : "s"}`] : [],
  );

  return (
    <SettingsListItem>
      <SettingsListItemContent>
        <SettingsListTitle>
          <SettingsListItemTitle>{row.plugin.name}</SettingsListItemTitle>
          {row.status !== "available" ? (
            <SettingsPill className={statusBadgeVariants({ tone: resourceStatusTone(row.status) })}>
              {row.status === "imported" ? t("den.imported_badge") : t("den.out_of_sync_badge")}
            </SettingsPill>
          ) : null}
          {counts.map((label) => (
            <SettingsPill key={label}>{label}</SettingsPill>
          ))}
        </SettingsListTitle>
        <SettingsListItemDescription>
          {row.plugin.description || "No description provided."}
        </SettingsListItemDescription>
        {row.imported?.files.length ? (
          <div className="mt-1 truncate text-xs text-muted-foreground">
            Installed files: {row.imported.files.map((file) => file.path).join(", ")}
          </div>
        ) : null}
      </SettingsListItemContent>
      <Button
        variant="outline"
        size="sm"
        onClick={() => void onImportPlugin(row.marketplaceId, row.plugin)}
        disabled={actionId !== null}
      >
        {actionBusy ? t("den.importing_plugin") : row.status === "available" ? t("den.import_plugin") : t("den.sync")}
      </Button>
    </SettingsListItem>
  );
}

export type OpenWorkModelsToggle =
  | { managed?: false; turnedOff: boolean; busy: boolean; onToggle: (enabled: boolean) => void | Promise<void> }
  | { managed: true };

interface CloudProviderListItemProps {
  actionId: string | null;
  renderProviderQuota?: (connectionId: string) => React.ReactNode;
  row: CloudProviderRow;
  onRetry: (cloudProviderId: string) => void | Promise<void>;
  openWorkModelsToggle?: OpenWorkModelsToggle;
  organizationName?: string;
}

function cloudProviderRowStatus(status: CloudProviderRowStatus) {
  switch (status) {
    case "connected":
      return <ProviderStatus tone="ready">Ready to use</ProviderStatus>;
    case "error":
    case "conflict":
      return <ProviderStatus tone="error">{cloudProviderStatusLabel(status)}</ProviderStatus>;
    case "blocked":
      return <ProviderStatus tone="locked">{cloudProviderStatusLabel(status)}</ProviderStatus>;
    case "credential_rejected":
    case "needs_credential":
    case "needs_server":
      return <ProviderStatus tone="attention">{cloudProviderStatusLabel(status)}</ProviderStatus>;
    default:
      return <ProviderStatus tone="neutral">{cloudProviderStatusLabel(status)}</ProviderStatus>;
  }
}

function cloudRowIdentity(row: CloudProviderRow, renderProviderQuota?: (connectionId: string) => React.ReactNode) {
  const source = row.sourceProviderId ?? row.imported?.sourceProviderId ?? row.provider?.providerId;
  const eligible = row.imported?.source === "openwork_gateway" && row.cloudProviderId === row.imported.cloudProviderId
    && row.imported.modelIds.length > 0 && (row.status === "connected" || row.status === "credential_unverified");
  return {
    iconId: source ?? "",
    providerId: source || row.imported?.providerId || row.cloudProviderId,
    connectionId: row.cloudProviderId,
    modelCount: row.modelCount,
    quota: eligible ? renderProviderQuota?.(row.cloudProviderId) : null,
  };
}

function CloudProviderListItem({ actionId, row, onRetry, openWorkModelsToggle, organizationName, renderProviderQuota }: CloudProviderListItemProps) {
  const actionBusy = actionId === row.cloudProviderId;
  const status = actionBusy ? "syncing" : row.status;
  const identity = cloudRowIdentity(row, renderProviderQuota);
  const aside = row.access
    ? <><Users className="size-4" strokeWidth={1.5} aria-hidden />{row.access}</>
    : row.modelCountLabel ? <span className="tabular-nums">{row.modelCountLabel}</span> : null;
  const toggle = row.provider?.source === "openwork" ? openWorkModelsToggle : undefined;
  const turnedOff = toggle && !toggle.managed && toggle.turnedOff;
  const statusNode = (
    <PublicPart path="settings.providers.cloud.status" value={{ status: turnedOff ? "off" : status, audience: false }}>
      {turnedOff ? <ProviderStatus tone="neutral">Turned off</ProviderStatus> : row.issues?.length
        ? <ProviderStatus tone="attention">Needs attention</ProviderStatus> : cloudProviderRowStatus(status)}
    </PublicPart>
  );

  if (toggle?.managed) {
    return (
      <ProviderRow
        {...identity}
        testId="org-openwork-models-provider"
        scope="organization"
        name={row.name}
        status={statusNode}
        meta={<ProviderMeta id={row.metaId} parts={[row.detail, organizationName ? `Managed by ${organizationName}` : "Managed by your organization"]} />}
        aside={aside}
      />
    );
  }

  if (toggle) {
    return (
      <ProviderRow
        {...identity}
        testId="org-openwork-models-provider"
        scope="organization"
        name={row.name}
        status={statusNode}
        meta={<ProviderMeta id={row.metaId} parts={[toggle.turnedOff ? "Turned off on this device" : row.detail]} />}
        aside={aside}
        actions={<PublicPart path="settings.providers.cloud.toggle" value={{ menu: false, enabled: !toggle.turnedOff, disabled: toggle.busy }}>
          <Button variant="ghost" disabled={toggle.busy} onClick={() => void toggle.onToggle(toggle.turnedOff)}>{toggle.turnedOff ? "Turn on" : "Turn off"}</Button>
        </PublicPart>}
      />
    );
  }

  return (
    <ProviderRow
      {...identity}
      scope="organization"
      name={row.name}
      status={statusNode}
      meta={<ProviderMeta id={row.metaId} parts={[row.detail]} />}
      aside={aside}
      actions={status === "credential_rejected" ? (
        <PublicPart path="settings.providers.cloud.rejected" value={{}}>
          <span className="text-xs text-muted-foreground">Contact your admin</span>
        </PublicPart>
      ) : row.status === "error" && row.provider ? (
        <PublicPart path="settings.providers.cloud.retry" value={{ audience: false, busy: actionBusy, disabled: actionId !== null }}>
          <Button
            variant="outline"
            size="sm"
            onClick={() => void onRetry(row.cloudProviderId)}
            disabled={actionId !== null}
          >
            {actionBusy ? t("den.cloud_provider_syncing") : t("den.cloud_provider_retry")}
          </Button>
        </PublicPart>
      ) : null}
    />
  );
}

export interface CloudProvidersSectionProps {
  repairs?: GatewayRepairActions;
  audience?: boolean;
  renderProviderQuota?: (connectionId: string) => React.ReactNode;
  shareEmptyState?: OrganizationShareEmptyState;
  actionError: string | null;
  actionId: string | null;
  busy: boolean;
  rows: CloudProviderRow[];
  onRefresh: () => void | Promise<void>;
  onRetry: (cloudProviderId: string) => void | Promise<void>;
  onOpenDen?: () => void;
  onManageGateway?: () => void;
  onManageProvider?: (id: string) => void;
  onOpenModelConnections?: () => void;
  lastVerifiedAt?: string | number | null;
  additionalRows?: React.ReactNode;
  additionalProviderIds?: readonly string[];
  waitingRows?: readonly CloudProviderRow[];
  openWorkModelsToggle?: OpenWorkModelsToggle;
}

export function OrganizationShareEmpty({ state, organizationName, onOpenDen }: {
  state: NonNullable<OrganizationShareEmptyState>;
  organizationName: string;
  onOpenDen?: () => void;
}) {
  return (
    <PublicPart path="settings.providers.cloud.empty" value={{ audience: false, state: state.kind }}>
      {state.kind === "locked" ? (
        <p data-testid="organization-share-empty" data-state="locked" className="flex items-center gap-2 rounded-2xl border border-dashed border-dls-border px-5 py-4 text-sm text-muted-foreground">
          <Lock className="size-4 shrink-0" strokeWidth={1.5} aria-hidden />
          <span>{shareLockedLine(state.managerName, organizationName)}</span>
        </p>
      ) : (
        <div data-testid="organization-share-empty" data-state={state.kind} className="flex flex-col gap-3 rounded-2xl border border-dashed border-dls-border px-5 py-4 sm:flex-row sm:items-center">
          <p className="min-w-0 flex-1 text-sm text-muted-foreground">
            {state.kind === "share"
              ? `Nothing shared with ${organizationName} yet. Teammates can't use the keys on this device.`
              : `Nothing shared with ${organizationName} yet.`}
          </p>
          {state.kind === "add" && onOpenDen ? (
            <PublicPart path="settings.providers.cloud.empty.add" value={{ label: "Add a provider" }}>
              {({ label }) => <Button variant="outline" className="shrink-0 self-start sm:self-center" onClick={onOpenDen}>{label}<ArrowUpRight className="size-3.5" aria-hidden /></Button>}
            </PublicPart>
          ) : null}
        </div>
      )}
    </PublicPart>
  );
}

export function CloudProvidersSection({ audience, renderProviderQuota, actionError, actionId, busy, rows, waitingRows = [], onRefresh, onRetry, onOpenDen, onManageGateway = onOpenDen, onManageProvider, onOpenModelConnections, lastVerifiedAt, additionalRows, additionalProviderIds = [], shareEmptyState, openWorkModelsToggle, repairs }: CloudProvidersSectionProps) {
  const { hasActiveOrg, activeOrgName } = useCloudSession();
  const organizationName = activeOrgName || "your organization";
  const verified = lastVerifiedAt ? new Date(lastVerifiedAt) : null;
  const timestamp = verified && Number.isFinite(verified.getTime()) ? formatRelativeTime(verified.getTime()) : null;
  const providerCount = new Set([...rows, ...waitingRows].map((row) => row.cloudProviderId).concat(additionalProviderIds)).size;
  const credentialCount = rows.filter((row) => row.credentialReady).length;
  const syncDisabled = busy || !hasActiveOrg;
  const withIssues = (row: CloudProviderRow, content: React.ReactNode) => row.issues?.length
    ? <div key={row.key}>{content}<GatewayCredentialIssues providerId={row.cloudProviderId} providerType={row.sourceProviderId ?? undefined}
        name={row.name} issues={row.issues} actions={repairs ?? {}} /></div>
    : content;
  const errorNotice = actionError ? (
    <PublicPart path="settings.providers.cloud.error" value={{ audience: Boolean(audience) }}>
      <SettingsNotice tone="error">{actionError}</SettingsNotice>
    </PublicPart>
  ) : null;
  if (audience) {
    const visible = [...rows, ...waitingRows].filter(row => row.provider?.source !== "openwork" && row.imported?.source !== "openwork" && row.metaId !== "openwork");
    const count = visible.length + additionalProviderIds.length;
    const entireTeam = visible.length > 0 && !additionalProviderIds.length && visible.every(row => row.provider?.access?.allMembers);
    return <ProviderSection scope="organization" audience className="space-y-3" labelledBy="ai-providers-organization">
      <div className="flex items-center justify-between">
        <ProviderHeading scope="organization" audience id="ai-providers-organization" className="text-base font-medium">{entireTeam ? "My entire organization" : "My organization"}</ProviderHeading>
        <PublicPart path="settings.providers.section.actions" value={{ scope: "organization", audience }}>
          <ProviderActions label="organization providers">
            <PublicPart path="settings.providers.cloud.sync" value={{ busy, disabled: syncDisabled, menu: true }}>
              <DropdownMenuItem disabled={syncDisabled} onClick={() => void onRefresh()}>Sync now</DropdownMenuItem>
            </PublicPart>
            {onOpenModelConnections ? <PublicPart path="settings.providers.cloud.connections" value={{ label: "My model connections", menu: true }}>
              {({ label }) => <DropdownMenuItem onClick={onOpenModelConnections}>{label}</DropdownMenuItem>}
            </PublicPart> : null}
            {onOpenDen ? <PublicPart path="settings.providers.cloud.gateway" value={{ label: "Manage in AI Gateway", location: "section" }}>
              {({ label }) => <DropdownMenuItem onClick={onManageGateway}>{label}</DropdownMenuItem>}
            </PublicPart> : null}
            {openWorkModelsToggle && !openWorkModelsToggle.managed ? (
              <PublicPart path="settings.providers.cloud.toggle" value={{ menu: true, enabled: !openWorkModelsToggle.turnedOff, disabled: openWorkModelsToggle.busy }}>
                <DropdownMenuItem disabled={openWorkModelsToggle.busy} onClick={() => void openWorkModelsToggle.onToggle(openWorkModelsToggle.turnedOff)}>
                  {openWorkModelsToggle.turnedOff ? "Turn on OpenWork Models" : "Turn off OpenWork Models"}
                </DropdownMenuItem>
              </PublicPart>
            ) : null}
          </ProviderActions>
        </PublicPart>
      </div>
      {errorNotice}
      {!count ? (
        <PublicPart path="settings.providers.cloud.empty" value={{
          audience: true, state: busy ? "loading" : !hasActiveOrg ? "choose" : shareEmptyState?.kind === "locked" ? "locked" : "empty",
        }}>
          <p className="text-muted-foreground" role="status">{busy ? "Loading organization providers…" : !hasActiveOrg ? t("den.choose_org_for_providers") : shareEmptyState?.kind === "locked" ? shareLockedLine(shareEmptyState.managerName, organizationName) : "No providers shared with you yet."}</p>
        </PublicPart>
      ) : <ProviderList scope="organization">
        {visible.map(row => {
          const { providerId, ...identity } = cloudRowIdentity(row, renderProviderQuota);
          const access = row.provider?.access?.allMembers ? `Everyone at ${organizationName}` : row.access || `Managed by ${organizationName}`;
          const normal = row.status === "connected" || row.status === "credential_unverified";
          return withIssues(row, <AudienceRow key={row.key} team id={providerId} {...identity} name={row.name} state={(
            <PublicPart path="settings.providers.cloud.status" value={{ status: row.status, audience: true }}>
              {normal ? access : cloudProviderStatusLabel(row.status)}
            </PublicPart>
          )}>
            {row.status === "error" && row.provider ? (
              <PublicPart path="settings.providers.cloud.retry" value={{ audience: true, busy: actionId === row.cloudProviderId, disabled: actionId !== null }}>
                <Button variant="outline" size="sm" disabled={actionId !== null} onClick={() => void onRetry(row.cloudProviderId)}>Retry</Button>
              </PublicPart>
            ) : null}
            {onOpenDen ? <ProviderActions label={row.name}>
              {onManageProvider && row.cloudProviderId.startsWith("ipr_") ? (
                <PublicPart path="settings.providers.cloud.access" value={{ label: "Manage models and access" }}>
                  {({ label }) => <DropdownMenuItem onClick={() => onManageProvider(row.cloudProviderId)}>{label}</DropdownMenuItem>}
                </PublicPart>
              ) : (
                <PublicPart path="settings.providers.cloud.gateway" value={{ label: "Manage in AI Gateway", location: "row" }}>
                  {({ label }) => <DropdownMenuItem onClick={onManageGateway}>{label}</DropdownMenuItem>}
                </PublicPart>
              )}
            </ProviderActions> : null}
          </AudienceRow>);
        })}
        {additionalRows}
      </ProviderList>}
    </ProviderSection>;
  }
  const renderRow = (row: CloudProviderRow) => withIssues(row, <CloudProviderListItem key={row.key} actionId={actionId} row={row} renderProviderQuota={renderProviderQuota} onRetry={onRetry} openWorkModelsToggle={openWorkModelsToggle} organizationName={activeOrgName} />);
  return <ProviderSection scope="organization" className="flex flex-col gap-3" labelledBy="ai-providers-organization">
    <div className="space-y-1">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
          {activeOrgName ? <OrganizationMark name={activeOrgName} /> : null}
          <ProviderHeading scope="organization" id="ai-providers-organization" className="min-w-0 truncate text-base font-medium text-dls-text">From {organizationName}</ProviderHeading>
          <PublicPart path="settings.providers.cloud.managed" value={{}}>
            <span className="shrink-0 rounded-full bg-blue-3 px-2 py-0.5 text-xs font-medium text-blue-11">Managed in Den</span>
          </PublicPart>
        </div>
        <PublicPart path="settings.providers.section.actions" value={{ scope: "organization", audience: false }}>
          <div className="-mr-2 flex shrink-0 items-center gap-1">
            {onOpenModelConnections ? <PublicPart path="settings.providers.cloud.connections" value={{ label: "My model connections", menu: false }}>
              {({ label }) => <Button variant="ghost" size="sm" onClick={onOpenModelConnections}>{label}</Button>}
            </PublicPart> : null}
            {onOpenDen ? <PublicPart path="settings.providers.cloud.open" value={{ label: "Manage in AI Gateway" }}>
              {({ label }) => <Button variant="ghost" size="sm" onClick={onOpenDen}>{label}</Button>}
            </PublicPart> : null}
          </div>
        </PublicPart>
      </div>
      <PublicPart path="settings.providers.cloud.guidance" value={{}}>
        <p className="text-sm text-muted-foreground">Your organization pays for and manages these. Members call them through the OpenWork Gateway; upstream credentials never reach this device.</p>
      </PublicPart>
    </div>
    {errorNotice}
    {busy && !providerCount ? <PublicPart path="settings.providers.loading" value={{ scope: "organization" }}>
      <div role="status" aria-label="Loading organization providers" className="grid gap-2">{[0, 1].map((key) => <div key={key} className="h-16 animate-pulse rounded-2xl bg-muted" />)}</div>
    </PublicPart> : null}
    {!busy && !providerCount ? hasActiveOrg && shareEmptyState
      ? <OrganizationShareEmpty state={shareEmptyState} organizationName={organizationName} onOpenDen={onManageGateway} />
      : <PublicPart path="settings.providers.cloud.empty" value={{ audience: false, state: hasActiveOrg ? "empty" : "choose" }}>
        <SettingsListEmptyState>{hasActiveOrg ? t("den.no_cloud_providers") : t("den.choose_org_for_providers")}</SettingsListEmptyState>
      </PublicPart> : null}
    {providerCount ? <ProviderList scope="organization">
      {rows.map(renderRow)}
      {additionalRows}
      {waitingRows.map(renderRow)}
      <PublicPart path="settings.providers.section.sync" value={{ providerCount, credentialCount, busy }}>
        <div className="flex flex-wrap items-center justify-between gap-3 bg-dls-surface-muted px-4 py-2.5 text-xs text-muted-foreground">
          <PublicPart path="settings.providers.cloud.summary" value={{ verified: Boolean(timestamp), providerCount, credentialCount }}>
            <span className="inline-flex items-center gap-2"><RefreshCcw className="size-3.5" aria-hidden />{timestamp ? `Synced with Den ${timestamp}` : "Not synced with Den yet"} · {providerCount === 1 ? "1 provider" : `${providerCount} providers`}, {credentialCount === 1 ? "1 credential" : `${credentialCount} credentials`}</span>
          </PublicPart>
          <PublicPart path="settings.providers.cloud.sync" value={{ busy, disabled: syncDisabled, menu: false }}>
            <Button variant="ghost" size="sm" disabled={syncDisabled} onClick={() => void onRefresh()}>{busy ? "Syncing…" : "Sync now"}</Button>
          </PublicPart>
        </div>
      </PublicPart>
    </ProviderList> : null}
  </ProviderSection>;
}
