import { useState, type ReactNode } from "react";
import { CLAUDE_AGENT_HOST_PROVIDER_ID, CLAUDE_AGENT_PROVIDER_ID, CLAUDE_CODE_NAME, claudeAgentConnected, claudeAgentProblem, type ClaudeAgentSetupState } from "@/app/lib/claude-agent";
import { ChevronRight, Lock, Plus } from "lucide-react";
import { DisconnectProviderDialog, PersonalProviders } from "./audience-rows";
import { Button } from "@/components/ui/button";
import type { DesktopFreePreferences } from "@/app/lib/openwork-server";
import { t } from "@/i18n";
import { gatewayConnectProviderKey, type GatewayConnectProvider, isCloudManagedProviderKey, type LiveGatewayProvider } from "../../connections/provider-auth/cloud-provider-config";
import { isKeylessZenProvider } from "../../connections/provider-auth/provider-policy";
import type { ProviderLoadState } from "../../connections/provider-auth/store";
import { credentialHealthKey, useProviderCredentialHealth, type ProviderCredentialHealth } from "../../connections/provider-auth/credential-health";
import type { LocalProviderEngineState } from "../../connections/provider-auth/local-provider-engine-state";
import { AUTO_PROVIDER_ID } from "@/react-app/domains/models/model-catalog";
import { SettingsNotice } from "../settings-section";
import { LayoutStack } from "../settings-layout";
import { SettingsPanel, SettingsPanelDescription, SettingsPanelHeading, SettingsPanelTitle } from "../shell/panel";
import { getSettingsTabLabel } from "../shell/settings-page";
import { cleanProviderSlug, CredentialHealthStatus, formatGatewayModelPreview, LocalProviderStatus, ProviderList, ProviderMeta, ProviderRow, ProviderStatus, ProviderTile } from "./provider-rows";
import type { DeviceProviderShareRow } from "../provider-share/device-provider-share";

import { accountMethod, type ProviderAccount } from "@/react-app/infra/provider-accounts";

export type ConnectedProvider = {
  accounts?: ProviderAccount[];
  environment?: string;
  id: string;
  name: string;
  source?: "env" | "api" | "config" | "custom";
};

export type AiSettingsViewProps = {
  audience?: boolean;
  onLocalModels?: () => void;
  claudeAgent?: ClaudeAgentSetupState;
  onOpenClaudeAgent?: () => void | Promise<void>;
  busy: boolean;
  runtimeWorkspaceId?: string | null;
  onAddAccount?: (providerId: string) => void;
  onChangeAccount?: (providerId: string, credentialID: string, label?: string) => Promise<void>;
  onReplaceProviderKey?: (providerId: string, account?: ProviderAccount) => void | Promise<void>;
  providerAuthBusy: boolean;
  providerStatusLabel: string;
  providerStatusStyle: string;
  providerSummary: string;
  providerLoadState: ProviderLoadState;
  onRetryProviders: () => void | Promise<void>;
  connectedProviders: ConnectedProvider[];
  disconnectingProviderId: string | null;
  providerConnectError: string | null;
  providerDisconnectStatus: string | null;
  providerDisconnectError: string | null;
  onOpenProviderAuth: () => void | Promise<void>;
  onDisconnectProvider: (providerId: string, credentialID?: string) => void | Promise<void>;
  canDisconnectProvider: (provider: ConnectedProvider) => boolean;
  disabledProviders?: { id: string; name: string }[];
  enablingProviderId?: string | null;
  onEnableProvider?: (providerId: string) => void | Promise<void>;
  autoSwitchedOff?: boolean;
  canAddProviders: boolean;
  signedIn?: boolean;
  organizationName?: string;
  cloudProviderIds?: Set<string>;
  gatewayProviderIds?: ReadonlySet<string>;
  gatewayConnectProviders?: GatewayConnectProvider[];
  connectingGatewayProviderId?: string | null;
  onConnectGatewayProvider?: (provider: GatewayConnectProvider) => void | Promise<void>;
  onCancelGatewayConnect?: () => void;
  showOpenWorkModelsConnect?: boolean;
  showOpenWorkModelsSyncing?: boolean;
  onDismissOpenWorkModels?: () => void | Promise<void>;
  cloudProvidersView?: ReactNode;
  autoPreferences?: DesktopFreePreferences | null;
  autoBusy?: boolean;
  autoError?: string | null;
  autoNotice?: string | null;
  onSetAutoEnabled?: (enabled: boolean) => void | Promise<void>;
  showOpenWorkModelsDeviceRow?: boolean;
  organizationProviderIds?: ReadonlySet<string>;
  localProviderStates?: ReadonlyMap<string, LocalProviderEngineState>;
  onOpenDen?: () => void;
  shareRows?: ReadonlyMap<string, DeviceProviderShareRow>;
  onShareProvider?: (provider: { id: string; name: string }) => void;
};

function deviceSourceLabel(source: ConnectedProvider["source"]) {
  if (source === "api") return t("settings.ai.api_key");
  if (source === "env") return t("settings.ai.environment_credential");
  return t("settings.ai.configured_here");
}

export function GatewayConnectRow({ provider, busy, onConnect, onCancel }: {
  provider: GatewayConnectProvider;
  busy: boolean;
  onConnect?: (provider: GatewayConnectProvider) => void | Promise<void>;
  onCancel?: () => void;
}) {
  const modelCount = provider.models?.length ?? 0;
  return (
    <ProviderRow
      scope="organization"
      tile={<ProviderTile providerId={provider.sourceProviderId || provider.providerId} name={provider.name} />}
      name={provider.name}
      status={<ProviderStatus tone="attention">{t("settings.ai.sign_in_needed")}</ProviderStatus>}
      meta={<ProviderMeta id={cleanProviderSlug(provider.sourceProviderId ?? provider.providerId)} parts={[
        "AI Gateway",
        t("settings.ai.per_member"),
        formatGatewayModelPreview((provider.models ?? []).map((model) => model.name)),
      ]} />}
      aside={modelCount > 0 ? <span className="tabular-nums">{t("settings.ai.model_count", { count: modelCount })}</span> : null}
      actions={<>
        <Button variant="outline" size="sm" disabled={busy || !onConnect} aria-label={busy ? undefined : t("settings.ai.sign_in_to", { name: provider.name })} onClick={() => void onConnect?.(provider)}>{busy ? t("settings.ai.waiting_for_sign_in") : t("den.signin_button")}</Button>
        {busy && onCancel ? <Button variant="ghost" size="sm" onClick={onCancel}>{t("settings.ai.stop_waiting")}</Button> : null}
      </>}
    />
  );
}

export function GatewayReadyRow({ provider }: { provider: LiveGatewayProvider }) {
  const modelCount = provider.models.length;
  return (
    <ProviderRow
      testId={`gateway-provider-${provider.id}`}
      scope="organization"
      tile={<ProviderTile providerId={provider.providerId} name={provider.name} />}
      name={provider.name}
      status={<ProviderStatus tone="ready">{t("settings.ai.ready")}</ProviderStatus>}
      meta={<ProviderMeta id={provider.id} parts={["OpenWork Gateway", t("settings.ai.model_count", { count: modelCount })]} />}
    />
  );
}

export function aiProvidersDescription(input: { signedIn: boolean; organizationName?: string; canShare?: boolean }) {
  const base = input.canShare
    ? t("settings.ai.description_shareable")
    : t("settings.ai.description_private");
  const organization = input.organizationName || t("settings.ai.your_organization");
  return input.signedIn
    ? `${base} ${t("settings.ai.description_org", { organization })}`
    : `${base} ${t("settings.ai.description_signin")}`;
}

export function AiSettingsView(props: AiSettingsViewProps) {
  const [removing, setRemoving] = useState<ConnectedProvider | null>(null);
  const healthEntries = useProviderCredentialHealth((state) => state.entries);
  const providerHealth = (providerId: string): ProviderCredentialHealth =>
    (props.runtimeWorkspaceId ? healthEntries[credentialHealthKey(props.runtimeWorkspaceId, providerId)]?.status : undefined) ?? "unverified";
  const ready = props.providerLoadState.status === "ready";
  const loading = props.providerLoadState.status === "loading" || props.providerLoadState.status === "idle";
  const error = props.providerLoadState.error;
  const signedIn = props.signedIn ?? Boolean(props.organizationName);
  const managed = (provider: ConnectedProvider) => provider.id !== AUTO_PROVIDER_ID && (isCloudManagedProviderKey(provider.id) || props.cloudProviderIds?.has(provider.id) || props.gatewayProviderIds?.has(provider.id));
  const local = props.connectedProviders.filter((provider) => provider.id !== CLAUDE_AGENT_PROVIDER_ID && !managed(provider) && provider.id !== AUTO_PROVIDER_ID && !isKeylessZenProvider(provider));
  const organization = props.connectedProviders.filter(provider => managed(provider) && (!props.audience || provider.id !== "openwork"));
  const disabled = props.onEnableProvider ? props.disabledProviders ?? [] : [];
  const showAuto = props.showOpenWorkModelsDeviceRow !== false && !props.autoSwitchedOff && Boolean(props.autoPreferences || props.connectedProviders.some((provider) => provider.id === AUTO_PROVIDER_ID));
  const autoOff = props.autoPreferences?.enabled === false;
  const autoAvailable = props.autoPreferences?.available ?? ready;
  const autoRow = showAuto ? <ProviderRow
    testId="settings-auto-provider"
    scope="device"
    tile={<ProviderTile providerId="openwork" />}
    name="OpenWork Free"
    status={props.autoBusy ? <ProviderStatus tone="neutral">{t("common.saving")}</ProviderStatus>
      : autoOff ? <ProviderStatus tone="neutral">{t("settings.ai.turned_off")}</ProviderStatus>
      : !props.autoPreferences && props.autoError ? <ProviderStatus tone="error">{t("settings.ai.could_not_verify")}</ProviderStatus>
      : autoAvailable ? <ProviderStatus tone="ready">{t("settings.ai.ready")}</ProviderStatus>
      : <ProviderStatus tone="neutral">{t("settings.ai.unavailable")}</ProviderStatus>}
    meta={<span className="text-xs text-muted-foreground">{t("settings.ai.device_only")}</span>}
    actions={props.onSetAutoEnabled ? <Button variant="outline" size="sm"
      aria-label={autoOff ? t("settings.ai.enable_free") : t("settings.ai.disable_free")}
      disabled={props.autoBusy || (autoOff && !props.autoPreferences?.canEnable)}
      onClick={() => void props.onSetAutoEnabled?.(autoOff)}>
      {autoOff ? t("settings.ai.turn_on") : t("settings.ai.turn_off")}
    </Button> : null}
  /> : null;
  const locked = !props.canAddProviders;
  const claudeConnected = claudeAgentConnected(props.claudeAgent);
  const claudeProblem = claudeAgentProblem(props.claudeAgent);
  const deviceCount = local.length + Number(showAuto) + Number(claudeConnected);
  const rowsBusy = props.busy || props.providerAuthBusy || props.disconnectingProviderId !== null;
  const organizationLabel = props.organizationName || "your organization";
  const shareState = (providerId: string) => props.shareRows?.get(providerId)?.state ?? null;
  const needsCredentialRecovery = (providerId: string) => (providerHealth(providerId) === "rejected"
    || !!local.find(provider => provider.id === providerId)?.accounts?.[0]?.needsAuth)
    && props.localProviderStates?.get(providerId) !== "managed_by_organization"
    && (props.localProviderStates?.get(providerId) !== "not_on_engine"
      || !!local.find(provider => provider.id === providerId)?.accounts?.length);

  return <LayoutStack>
    {removing && <DisconnectProviderDialog settings={props} removing={removing} onClose={() => setRemoving(null)} />}
    <SettingsPanel>
      <SettingsPanelHeading className="max-w-xl">
        <SettingsPanelTitle>{getSettingsTabLabel("ai")}</SettingsPanelTitle>
        {!props.audience ? <SettingsPanelDescription>{aiProvidersDescription({ signedIn, organizationName: props.organizationName, canShare: Boolean(props.shareRows?.size) })}</SettingsPanelDescription> : null}
      </SettingsPanelHeading>
      <Button className="shrink-0 self-start" disabled={locked || props.busy || props.providerAuthBusy || (!ready && !props.claudeAgent)} onClick={() => void props.onOpenProviderAuth()}>
        {locked ? <Lock className="size-4" /> : <Plus className="size-4" />}{props.audience ? t("settings.ai.add_provider") : t("settings.connect_provider")}
      </Button>
    </SettingsPanel>

    {locked ? <p className="-mt-3 text-xs text-muted-foreground">{t("settings.ai.managed_notice")}</p> : null}
    {error ? <SettingsNotice tone="error" className="flex flex-wrap items-center justify-between gap-3"><div role="alert"><p>{props.claudeAgent ? t("settings.ai.other_settings_unavailable") : error}</p>{props.connectedProviders.length ? <p>{t("settings.providers_not_refreshed")}</p> : null}</div><Button variant="outline" disabled={props.busy || loading} aria-busy={loading} onClick={() => void props.onRetryProviders()}>{t("settings.providers_retry")}</Button></SettingsNotice> : null}

    <section className="flex flex-col gap-3" aria-labelledby="ai-providers-device">
      {props.audience ? <h2 id="ai-providers-device" className="text-base font-medium">{t("settings.ai.just_me")}</h2> : <div className="space-y-1">
        <div className="flex items-baseline justify-between gap-3">
          <h2 id="ai-providers-device" className="text-base font-medium text-dls-text">{t("settings.ai.this_device")}</h2>
          {ready ? <span className="text-xs text-muted-foreground">{t("settings.ai.provider_count", { count: deviceCount })}</span> : null}
        </div>
        <p className="text-sm text-muted-foreground">{signedIn ? props.shareRows?.size ? t("settings.ai.shareable_device_keys") : t("settings.ai.private_device_keys") : t("settings.ai.signed_out_device_keys")}</p>
      </div>}

      {loading && !props.connectedProviders.length ? <div role="status" aria-label={t("settings.loading_providers")} className="grid gap-2">{[0, 1].map((key) => <div key={key} className="h-16 animate-pulse rounded-2xl bg-muted" />)}</div> : null}

      {props.audience ? <PersonalProviders onRemove={setRemoving} settings={props} local={local} rejected={needsCredentialRecovery}>{props.onSetAutoEnabled ? autoRow : null}</PersonalProviders>
        : claudeConnected || showAuto || local.length || disabled.length ? <ProviderList>
        {claudeConnected ? <ProviderRow
          testId="local-provider-claude-agent"
          scope="device"
          tile={<ProviderTile providerId={CLAUDE_AGENT_HOST_PROVIDER_ID} name={CLAUDE_CODE_NAME} />}
          name={CLAUDE_CODE_NAME}
          status={claudeProblem ? <ProviderStatus tone="attention">{t("settings.ai.sign_in_needed")}</ProviderStatus>
            : props.claudeAgent?.checking ? <ProviderStatus tone="neutral">{t("settings.ai.checking")}</ProviderStatus>
            : props.claudeAgent?.verified ? <ProviderStatus tone="ready">{t("settings.ai.ready")}</ProviderStatus>
            : <ProviderStatus tone="neutral">{t("settings.ai.not_checked")}</ProviderStatus>}
          meta={<ProviderMeta id={CLAUDE_AGENT_PROVIDER_ID} parts={[claudeProblem ? claudeProblem.message : t("settings.ai.claude_code_login")]} />}
          actions={<>
            {claudeProblem ? <Button disabled={rowsBusy || props.claudeAgent?.busy || !props.onOpenClaudeAgent} onClick={() => void props.onOpenClaudeAgent?.()}>{t("settings.ai.sign_in_again")}</Button> : null}
            <Button variant="ghost" disabled={rowsBusy || props.claudeAgent?.busy} onClick={() => void Promise.resolve(props.onDisconnectProvider(CLAUDE_AGENT_PROVIDER_ID)).catch(() => undefined)}>{t("settings.disconnect")}</Button>
          </>}
        /> : null}
        {autoRow}
        {local.map((provider) => <ProviderRow
          key={provider.id}
          testId={`local-provider-${provider.id}`}
          scope="device"
          tile={<ProviderTile providerId={provider.id} name={provider.name} />}
          name={provider.name}
          status={needsCredentialRecovery(provider.id) && provider.accounts?.[0]?.method === "oauth"
            ? <ProviderStatus tone="attention">{t("settings.ai.sign_in_again")}</ProviderStatus>
            : <LocalProviderStatus state={provider.accounts?.length && props.localProviderStates?.get(provider.id) === "not_on_engine" ? undefined : props.localProviderStates?.get(provider.id)} organizationName={props.organizationName} credentialHealth={providerHealth(provider.id)} />}
          meta={<ProviderMeta id={cleanProviderSlug(provider.id)} parts={[provider.accounts?.[0] ? accountMethod(provider.id, provider.accounts[0]) : deviceSourceLabel(provider.source), shareState(provider.id) === "shared" ? t("settings.ai.also_available", { organization: organizationLabel }) : props.organizationProviderIds?.has(provider.id) ? t("settings.ai.also_available", { organization: organizationLabel }) : null, needsCredentialRecovery(provider.id) && !provider.accounts?.length && provider.source === "env" ? t("settings.ai.update_env_credential") : null]} />}
          actions={needsCredentialRecovery(provider.id) && !provider.accounts?.length && provider.source === "env"
            ? <span className="text-xs text-muted-foreground" title={t("settings.ai.update_env_credential")}>{t("settings.ai.update_env")}</span>
            : needsCredentialRecovery(provider.id)
            ? <Button variant="outline" disabled={rowsBusy || !ready || locked || !props.onReplaceProviderKey} onClick={() => void props.onReplaceProviderKey?.(provider.id, provider.accounts?.[0])}>{provider.accounts?.[0]?.method === "oauth" ? t("settings.ai.sign_in_again") : t("settings.ai.replace_key")}</Button>
            : <>
              {shareState(provider.id) === "shareable" && props.onShareProvider ? <Button variant="outline" data-testid={`share-provider-${provider.id}`} aria-label={t("settings.ai.share_with", { name: provider.name, organization: organizationLabel })} title={t("settings.ai.share_with", { name: provider.name, organization: organizationLabel })} disabled={rowsBusy} onClick={() => props.onShareProvider?.({ id: provider.id, name: provider.name })}>{t("extensions.detail_share")}</Button> : null}
              {provider.accounts?.[0]?.method === "key" && props.onReplaceProviderKey && !locked && props.localProviderStates?.get(provider.id) !== "managed_by_organization" &&
                <Button variant="outline" disabled={rowsBusy || !ready} onClick={() => void props.onReplaceProviderKey?.(provider.id, provider.accounts?.[0])}>{t("settings.ai.replace_key")}</Button>}
              <Button variant="ghost" disabled={rowsBusy || !ready || !props.canDisconnectProvider(provider)} onClick={() => setRemoving(provider)}>{props.disconnectingProviderId === provider.id ? t("settings.disconnecting") : props.canDisconnectProvider(provider) ? t("settings.disconnect") : props.localProviderStates?.get(provider.id) === "managed_by_organization" ? t("settings.ai.managed") : t("settings.managed_by_env")}</Button>
            </>}
        />)}
        {disabled.map((provider) => <ProviderRow
          key={`disabled:${provider.id}`}
          testId="disabled-provider"
          scope="device"
          tile={<ProviderTile providerId={provider.id} name={provider.name} />}
          name={provider.name}
          status={<ProviderStatus tone="neutral">{t("settings.provider_disabled_badge")}</ProviderStatus>}
          meta={<ProviderMeta id={cleanProviderSlug(provider.id)} parts={[t("settings.provider_disabled_hint")]} />}
          actions={<Button variant="ghost" disabled={rowsBusy || (props.enablingProviderId ?? null) !== null} onClick={() => void props.onEnableProvider?.(provider.id)}>{props.enablingProviderId === provider.id ? t("settings.enabling_provider") : t("settings.enable_provider")}</Button>}
        />)}
      </ProviderList> : ready ? <p className="text-sm text-muted-foreground">{t("settings.no_providers_connected")}</p> : null}

      {props.autoError ? <SettingsNotice tone="error">{props.autoError}</SettingsNotice> : null}
      {props.autoNotice ? <SettingsNotice><span role="status">{props.autoNotice}</span></SettingsNotice> : null}
      {showAuto && props.autoPreferences && !props.autoPreferences.canEnable ? <p className="text-xs text-muted-foreground">{t("settings.ai.free_unavailable")}</p> : null}
      {props.providerConnectError ? <SettingsNotice tone="error">{props.providerConnectError}</SettingsNotice> : null}
      {props.providerDisconnectStatus ? <SettingsNotice>{props.providerDisconnectStatus}</SettingsNotice> : null}
      {props.providerDisconnectError ? <SettingsNotice tone="error">{props.providerDisconnectError}</SettingsNotice> : null}
    </section>

    {props.cloudProvidersView ?? (organization.length || props.gatewayConnectProviders?.length ? <section className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-base font-medium text-dls-text">{t("settings.ai.from_org", { organization: props.organizationName || t("settings.ai.your_organization") })}</h2>
        {props.onOpenDen ? <Button variant="ghost" onClick={props.onOpenDen}>{t("extensions.open_in_den")}</Button> : null}
      </div>
      <ProviderList>
        {organization.map((provider) => <ProviderRow key={provider.id} scope="organization" tile={<ProviderTile providerId={provider.id} name={provider.name} />} name={provider.name} status={<CredentialHealthStatus health={providerHealth(provider.id)} />} meta={<ProviderMeta id={cleanProviderSlug(provider.id)} parts={[t("settings.ai.managed_in_den")]} />} actions={providerHealth(provider.id) === "rejected" ? <span className="text-xs text-muted-foreground">{t("settings.ai.contact_admin")}</span> : null} />)}
        {props.gatewayConnectProviders?.map((provider) => <GatewayConnectRow key={gatewayConnectProviderKey(provider)} provider={provider} busy={props.connectingGatewayProviderId === gatewayConnectProviderKey(provider)} onConnect={props.onConnectGatewayProvider} onCancel={props.onCancelGatewayConnect} />)}
      </ProviderList>
    </section> : null)}
    {props.audience ? <div className="flex flex-wrap items-center justify-between gap-2 border-t border-dls-border pt-3">
      <Button variant="ghost" size="sm" className="-ml-3 text-muted-foreground" onClick={props.onLocalModels}><ChevronRight />{t("settings.ai.local_models")}</Button>
    </div> : null}
  </LayoutStack>;
}
