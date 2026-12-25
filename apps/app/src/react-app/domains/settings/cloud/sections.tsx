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
import { useCloudSession } from "./cloud-session-provider";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { AudienceRow, ProviderActions } from "../pages/audience-rows";
import { ArrowUpRight, Lock, RefreshCcw, Users } from "lucide-react";
import { shareLockedLine, type OrganizationShareEmptyState } from "../provider-share/device-provider-share";
import { OrganizationMark, ProviderList, ProviderMeta, ProviderRow, ProviderStatus, ProviderTile } from "../pages/provider-rows";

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
  modelCountLabel?: string | null;
  access?: string | null;
  credentialReady?: boolean;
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
      return t("settings.not_checked_yet_2");
    case "credential_rejected":
      return t("settings.key_not_accepted");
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
          {row.plugin.description || t("connect.marketplace_no_description")}
        </SettingsListItemDescription>
        {row.imported?.files.length ? (
          <div className="mt-1 truncate text-xs text-muted-foreground">
            {t("settings.installed_files", { map: row.imported.files.map((file) => file.path).join(", ") })}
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
  row: CloudProviderRow;
  onRetry: (cloudProviderId: string) => void | Promise<void>;
  openWorkModelsToggle?: OpenWorkModelsToggle;
  organizationName?: string;
}

function cloudProviderRowStatus(status: CloudProviderRowStatus) {
  switch (status) {
    case "connected":
      return <ProviderStatus tone="ready">{t("connect.group_ready")}</ProviderStatus>;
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

function CloudProviderListItem({ actionId, row, onRetry, openWorkModelsToggle, organizationName }: CloudProviderListItemProps) {
  const actionBusy = actionId === row.cloudProviderId;
  const status = actionBusy ? "syncing" : row.status;
  const providerId = row.sourceProviderId ?? row.imported?.sourceProviderId ?? row.provider?.providerId ?? "";
  const aside = row.access
    ? <><Users className="size-4" strokeWidth={1.5} aria-hidden />{row.access}</>
    : row.modelCountLabel ? <span className="tabular-nums">{row.modelCountLabel}</span> : null;
  const toggle = row.provider?.source === "openwork" ? openWorkModelsToggle : undefined;

  if (toggle?.managed) {
    return (
      <ProviderRow
        testId="org-openwork-models-provider"
        scope="organization"
        tile={<ProviderTile providerId={providerId} name={row.name} />}
        name={row.name}
        status={cloudProviderRowStatus(status)}
        meta={<ProviderMeta id={row.metaId} parts={[row.detail, organizationName ? t("settings.managed_by", { organization_name: organizationName }) : t("settings.managed_by_your_organization")]} />}
        aside={aside}
      />
    );
  }

  if (toggle) {
    return (
      <ProviderRow
        testId="org-openwork-models-provider"
        scope="organization"
        tile={<ProviderTile providerId={providerId} name={row.name} />}
        name={row.name}
        status={toggle.turnedOff ? <ProviderStatus tone="neutral">{t("common.turned_off")}</ProviderStatus> : cloudProviderRowStatus(status)}
        meta={<ProviderMeta id={row.metaId} parts={[toggle.turnedOff ? t("settings.turned_off_on_this_device") : row.detail]} />}
        aside={aside}
        actions={<Button variant="ghost" disabled={toggle.busy} onClick={() => void toggle.onToggle(toggle.turnedOff)}>{toggle.turnedOff ? t("agents.computer_ask_turn_on") : t("settings.turn_off")}</Button>}
      />
    );
  }

  return (
    <ProviderRow
      scope="organization"
      tile={<ProviderTile providerId={providerId} name={row.name} />}
      name={row.name}
      status={cloudProviderRowStatus(status)}
      meta={<ProviderMeta id={row.metaId} parts={[row.detail]} />}
      aside={aside}
      actions={status === "credential_rejected" ? <span className="text-xs text-muted-foreground">{t("settings.contact_your_admin")}</span> : row.status === "error" && row.provider ? (
        <Button
          variant="outline"
          size="sm"
          onClick={() => void onRetry(row.cloudProviderId)}
          disabled={actionId !== null}
        >
          {actionBusy ? t("den.cloud_provider_syncing") : t("den.cloud_provider_retry")}
        </Button>
      ) : null}
    />
  );
}

export interface CloudProvidersSectionProps {
  audience?: boolean;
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
  if (state.kind === "locked") {
    return <p data-testid="organization-share-empty" data-state="locked" className="flex items-center gap-2 rounded-2xl border border-dashed border-dls-border px-5 py-4 text-sm text-muted-foreground">
      <Lock className="size-4 shrink-0" strokeWidth={1.5} aria-hidden />
      <span>{shareLockedLine(state.managerName, organizationName)}</span>
    </p>;
  }
  return <div data-testid="organization-share-empty" data-state={state.kind} className="flex flex-col gap-3 rounded-2xl border border-dashed border-dls-border px-5 py-4 sm:flex-row sm:items-center">
    <p className="min-w-0 flex-1 text-sm text-muted-foreground">
      {state.kind === "share"
        ? t("settings.nothing_shared_with_yet_teammates_cant_use", { organization_name: organizationName })
        : t("settings.nothing_shared_with_yet", { organization_name: organizationName })}
    </p>
    {state.kind === "add" && onOpenDen ? <Button variant="outline" className="shrink-0 self-start sm:self-center" onClick={onOpenDen}>{t("settings.add_a_provider")}<ArrowUpRight className="size-3.5" aria-hidden /></Button> : null}
  </div>;
}

export function CloudProvidersSection({ audience, actionError, actionId, busy, rows, waitingRows = [], onRefresh, onRetry, onOpenDen, onManageGateway = onOpenDen, onManageProvider, onOpenModelConnections, lastVerifiedAt, additionalRows, additionalProviderIds = [], shareEmptyState, openWorkModelsToggle }: CloudProvidersSectionProps) {
  const { hasActiveOrg, activeOrgName } = useCloudSession();
  const organizationName = activeOrgName || t("common.your_organization_2");
  const verified = lastVerifiedAt ? new Date(lastVerifiedAt) : null;
  const timestamp = verified && Number.isFinite(verified.getTime()) ? formatRelativeTime(verified.getTime()) : null;
  const providerCount = new Set([...rows, ...waitingRows].map((row) => row.cloudProviderId).concat(additionalProviderIds)).size;
  const credentialCount = rows.filter((row) => row.credentialReady).length;
  if (audience) {
    const visible = [...rows, ...waitingRows].filter(row => row.provider?.source !== "openwork" && row.imported?.source !== "openwork" && row.metaId !== "openwork");
    const count = visible.length + additionalProviderIds.length;
    const entireTeam = visible.length > 0 && !additionalProviderIds.length && visible.every(row => row.provider?.access?.allMembers);
    return <section className="space-y-3" aria-labelledby="ai-providers-organization">
      <div className="flex items-center justify-between">
        <h2 id="ai-providers-organization" className="text-base font-medium">{entireTeam ? t("common.my_entire_organization") : t("settings.my_organization")}</h2>
        <ProviderActions label={t("settings.organization_providers")}>
          <DropdownMenuItem disabled={busy || !hasActiveOrg} onClick={() => void onRefresh()}>{t("den.sync_now")}</DropdownMenuItem>
          {onOpenModelConnections ? <DropdownMenuItem onClick={onOpenModelConnections}>{t("settings.my_model_connections")}</DropdownMenuItem> : null}
          {onOpenDen ? <DropdownMenuItem onClick={onManageGateway}>{t("settings.manage_in_ai_gateway")}</DropdownMenuItem> : null}
          {openWorkModelsToggle && !openWorkModelsToggle.managed ? <DropdownMenuItem disabled={openWorkModelsToggle.busy} onClick={() => void openWorkModelsToggle.onToggle(openWorkModelsToggle.turnedOff)}>{openWorkModelsToggle.turnedOff ? t("settings.turn_on_openwork_models") : t("settings.turn_off_openwork_models")}</DropdownMenuItem> : null}
        </ProviderActions>
      </div>
      {actionError ? <SettingsNotice tone="error">{actionError}</SettingsNotice> : null}
      {!count ? <p className="text-muted-foreground" role="status">{busy ? t("settings.loading_organization_providers") : !hasActiveOrg ? t("den.choose_org_for_providers") : shareEmptyState?.kind === "locked" ? shareLockedLine(shareEmptyState.managerName, organizationName) : t("settings.no_providers_shared_with_you_yet")}</p> : <ProviderList>
        {visible.map(row => {
          const id = row.sourceProviderId ?? row.imported?.sourceProviderId ?? row.provider?.providerId ?? "";
          const access = row.provider?.access?.allMembers ? t("settings.everyone_at", { organization_name: organizationName }) : row.access || t("settings.managed_by", { organization_name: organizationName });
          const normal = row.status === "connected" || row.status === "credential_unverified";
          return <AudienceRow key={row.key} team id={id} name={row.name} state={normal ? access : cloudProviderStatusLabel(row.status)}>
            {row.status === "error" && row.provider ? <Button variant="outline" size="sm" disabled={actionId !== null} onClick={() => void onRetry(row.cloudProviderId)}>{t("common.retry")}</Button> : null}
            {onOpenDen ? <ProviderActions label={row.name}>
              {onManageProvider && row.cloudProviderId.startsWith("ipr_")
                ? <DropdownMenuItem onClick={() => onManageProvider(row.cloudProviderId)}>{t("settings.manage_models_and_access")}</DropdownMenuItem>
                : <DropdownMenuItem onClick={onManageGateway}>{t("settings.manage_in_ai_gateway")}</DropdownMenuItem>}
            </ProviderActions> : null}
          </AudienceRow>;
        })}
        {additionalRows}
      </ProviderList>}
    </section>;
  }
  const renderRow = (row: CloudProviderRow) => <CloudProviderListItem key={row.key} actionId={actionId} row={row} onRetry={onRetry} openWorkModelsToggle={openWorkModelsToggle} organizationName={activeOrgName} />;
  return <section className="flex flex-col gap-3" aria-labelledby="ai-providers-organization">
    <div className="space-y-1">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
          {activeOrgName ? <OrganizationMark name={activeOrgName} /> : null}
          <h2 id="ai-providers-organization" className="min-w-0 truncate text-base font-medium text-dls-text">{t("settings.from", { organization_name: organizationName })}</h2>
          <span className="shrink-0 rounded-full bg-blue-3 px-2 py-0.5 text-xs font-medium text-blue-11">{t("settings.managed_in_den")}</span>
        </div>
        <div className="-mr-2 flex shrink-0 items-center gap-1">
          {onOpenModelConnections ? <Button variant="ghost" size="sm" onClick={onOpenModelConnections}>{t("settings.my_model_connections")}</Button> : null}
          {onOpenDen ? <Button variant="ghost" size="sm" onClick={onOpenDen}>{t("extensions.open_in_den")}<ArrowUpRight className="size-3.5" aria-hidden /></Button> : null}
        </div>
      </div>
      <p className="text-sm text-muted-foreground">{t("settings.your_organization_pays_for_and_manages_these")}</p>
    </div>
    {actionError ? <SettingsNotice tone="error">{actionError}</SettingsNotice> : null}
    {busy && !providerCount ? <div role="status" aria-label={t("settings.loading_organization_providers_2")} className="grid gap-2">{[0, 1].map((key) => <div key={key} className="h-16 animate-pulse rounded-2xl bg-muted" />)}</div> : null}
    {!busy && !providerCount ? hasActiveOrg && shareEmptyState
      ? <OrganizationShareEmpty state={shareEmptyState} organizationName={organizationName} onOpenDen={onManageGateway} />
      : <SettingsListEmptyState>{hasActiveOrg ? t("den.no_cloud_providers") : t("den.choose_org_for_providers")}</SettingsListEmptyState> : null}
    {providerCount ? <ProviderList>
      {rows.map(renderRow)}
      {additionalRows}
      {waitingRows.map(renderRow)}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-dls-surface-muted px-4 py-2.5 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-2"><RefreshCcw className="size-3.5" aria-hidden />{timestamp ? t("settings.synced_with_den", { timestamp }) : t("settings.not_synced_with_den_yet")} · {providerCount === 1 ? t("settings.1_provider") : t("settings.providers", { provider_count: providerCount })}, {credentialCount === 1 ? t("settings.1_credential") : t("settings.credentials", { credential_count: credentialCount })}</span>
        <Button variant="ghost" size="sm" disabled={busy || !hasActiveOrg} onClick={() => void onRefresh()}>{busy ? t("settings.syncing") : t("den.sync_now")}</Button>
      </div>
    </ProviderList> : null}
  </section>;
}
