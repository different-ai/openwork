import { useState, type ReactNode } from "react";
import { CLAUDE_AGENT_HOST_PROVIDER_ID, CLAUDE_AGENT_PROVIDER_ID, CLAUDE_CODE_NAME, claudeAgentConnected, claudeAgentProblem, type ClaudeAgentSetupState } from "@/app/lib/claude-agent";
import { ChevronRight, Lock, Plus } from "lucide-react";
import { DisconnectProviderDialog, PersonalProviders } from "./audience-rows";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { DesktopFreePreferences } from "@/app/lib/openwork-server";
import { t } from "@/i18n";
import { gatewayConnectProviderKey, type GatewayConnectProvider, isCloudManagedProviderKey, type LiveGatewayProvider } from "../../connections/provider-auth/cloud-provider-config";
import { isKeylessZenProvider } from "../../connections/provider-auth/provider-policy";
import type { PersonalProviderTest } from "@openwork/types/personal-provider-test";
import type { ProviderAuthProvider, ProviderLoadState } from "../../connections/provider-auth/store";
import { credentialHealthKey, useProviderCredentialHealth, type ProviderCredentialHealth } from "../../connections/provider-auth/credential-health";
import type { LocalProviderEngineState } from "../../connections/provider-auth/local-provider-engine-state";
import { AUTO_PROVIDER_ID } from "@/react-app/domains/models/model-catalog";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { SettingsNotice } from "../settings-section";
import { LayoutStack } from "../settings-layout";
import { SettingsPanel, SettingsPanelDescription, SettingsPanelHeading, SettingsPanelTitle } from "../shell/panel";
import { getSettingsTabLabel } from "../shell/settings-page";
import { cleanProviderSlug, CredentialHealthStatus, formatGatewayModelPreview, LocalProviderStatus, ProviderHeading, ProviderList, ProviderMeta, ProviderRow, ProviderSection, ProviderStatus } from "./provider-rows";
import type { DeviceProviderShareRow } from "../provider-share/device-provider-share";

import { accountMethod, type ProviderAccount } from "@/react-app/infra/provider-accounts";

export type ConnectedProvider = {
  accounts?: ProviderAccount[];
  environment?: string;
  id: string;
  name: string;
  source?: "env" | "api" | "config" | "custom";
};

export type ProviderSettingsScope = "device" | "organization";

export type AiSettingsViewProps = {
  audience?: boolean;
  scope?: ProviderSettingsScope;
  onScopeChange?: (scope: ProviderSettingsScope) => void;
  testProvider?: PersonalProviderTest;
  testCatalog?: ProviderAuthProvider[];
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
  if (source === "api") return "API key";
  if (source === "env") return "Environment credential";
  return "Configured on this device";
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
      providerId={provider.sourceProviderId || provider.providerId}
      connectionId={gatewayConnectProviderKey(provider)}
      modelCount={provider.models?.length}
      name={provider.name}
      status={<PublicPart path="settings.providers.gateway.status" value={{ ready: false }}>
        <ProviderStatus tone="attention">Needs your sign-in</ProviderStatus>
      </PublicPart>}
      meta={<ProviderMeta id={cleanProviderSlug(provider.sourceProviderId ?? provider.providerId)} parts={[
        "AI Gateway",
        "Each member signs in",
        formatGatewayModelPreview((provider.models ?? []).map((model) => model.name)),
      ]} />}
      aside={modelCount > 0 ? (
        <PublicPart path="settings.providers.gateway.modelCount" value={{ count: modelCount }}>
          <span className="tabular-nums">{modelCount === 1 ? "1 model" : `${modelCount} models`}</span>
        </PublicPart>
      ) : null}
      actions={<>
        <PublicPart path="settings.providers.gateway.signIn" value={{ busy, disabled: busy || !onConnect }}>
          <Button variant="outline" size="sm" disabled={busy || !onConnect} aria-label={busy ? undefined : `Sign in to ${provider.name}`} onClick={() => void onConnect?.(provider)}>{busy ? "Waiting for sign-in…" : "Sign in"}</Button>
        </PublicPart>
        {busy && onCancel ? <PublicPart path="settings.providers.gateway.cancel" value={{ label: "Stop waiting" }}>
          {({ label }) => <Button variant="ghost" size="sm" onClick={onCancel}>{label}</Button>}
        </PublicPart> : null}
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
      providerId={provider.providerId || provider.id}
      connectionId={provider.id}
      modelCount={modelCount}
      iconId={provider.providerId}
      name={provider.name}
      status={<PublicPart path="settings.providers.gateway.status" value={{ ready: true }}>
        <ProviderStatus tone="ready">Ready to use</ProviderStatus>
      </PublicPart>}
      meta={<ProviderMeta id={provider.id} parts={["OpenWork Gateway", modelCount === 1 ? "1 model" : `${modelCount} models`]} />}
    />
  );
}

export function aiProvidersDescription(input: { signedIn: boolean; organizationName?: string; canShare?: boolean }) {
  const base = input.canShare
    ? "Models your agents can use in this workspace. Your keys stay on this device unless you share them."
    : "Models your agents can use in this workspace. Keys you add here stay on this device.";
  return input.signedIn
    ? `${base} Providers from ${input.organizationName || "your organization"} are included automatically and run through the OpenWork Gateway.`
    : `${base} Sign in to OpenWork to also get the providers your organization already pays for.`;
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
  const autoDisabled = Boolean(props.autoBusy || (autoOff && !props.autoPreferences?.canEnable));
  const autoRow = showAuto ? <ProviderRow
    testId="settings-auto-provider"
    scope="device"
    providerId={AUTO_PROVIDER_ID}
    synthetic
    iconId="openwork"
    name="OpenWork Free"
    status={props.autoBusy ? <ProviderStatus tone="neutral">Saving…</ProviderStatus>
      : autoOff ? <ProviderStatus tone="neutral">Turned off</ProviderStatus>
      : !props.autoPreferences && props.autoError ? <ProviderStatus tone="error">Could not verify</ProviderStatus>
      : autoAvailable ? <ProviderStatus tone="ready">Ready to use</ProviderStatus>
      : <ProviderStatus tone="neutral">Unavailable</ProviderStatus>}
    meta={<span className="text-xs text-muted-foreground">On this device only</span>}
    actions={props.onSetAutoEnabled ? (
      <PublicPart path="settings.providers.device.free.toggle" value={{ enabled: !autoOff, disabled: autoDisabled }}>
        <Button variant="outline" size="sm"
          aria-label={autoOff ? "Turn on OpenWork Free" : "Turn off OpenWork Free"}
          disabled={autoDisabled}
          onClick={() => void props.onSetAutoEnabled?.(autoOff)}>
          {autoOff ? "Turn on" : "Turn off"}
        </Button>
      </PublicPart>
    ) : null}
  /> : null;
  const locked = !props.canAddProviders;
  const connectDisabled = locked || props.busy || props.providerAuthBusy || (!ready && !props.claudeAgent);
  const claudeConnected = claudeAgentConnected(props.claudeAgent);
  const claudeProblem = claudeAgentProblem(props.claudeAgent);
  const deviceCount = local.length + Number(showAuto) + Number(claudeConnected);
  const hasPersonalScope = !locked || deviceCount > 0 || disabled.length > 0;
  const tabbed = Boolean(props.audience && props.onScopeChange && signedIn && props.organizationName && hasPersonalScope);
  const scope = !tabbed ? null : props.scope ?? "device";
  const rowsBusy = props.busy || props.providerAuthBusy || props.disconnectingProviderId !== null;
  const organizationLabel = props.organizationName || "your organization";
  const sharing = Boolean(props.shareRows?.size);
  const claudeBusy = rowsBusy || Boolean(props.claudeAgent?.busy);
  const retryDisabled = props.busy || loading;
  const enablingDisabled = rowsBusy || (props.enablingProviderId ?? null) !== null;
  const shareState = (providerId: string) => props.shareRows?.get(providerId)?.state ?? null;
  const needsCredentialRecovery = (providerId: string) => (providerHealth(providerId) === "rejected"
    || !!local.find(provider => provider.id === providerId)?.accounts?.[0]?.needsAuth)
    && props.localProviderStates?.get(providerId) !== "managed_by_organization"
    && (props.localProviderStates?.get(providerId) !== "not_on_engine"
      || !!local.find(provider => provider.id === providerId)?.accounts?.length);

  const deviceActions = (provider: ConnectedProvider) => {
    const account = provider.accounts?.[0];
    const managedByOrg = props.localProviderStates?.get(provider.id) === "managed_by_organization";
    if (needsCredentialRecovery(provider.id)) {
      if (!account && provider.source === "env") {
        return <PublicPart path="settings.providers.device.environment" value={{}}>
          <span className="text-xs text-muted-foreground" title="Update the environment credential, then restart the workspace.">Update environment</span>
        </PublicPart>;
      }
      const disabled = rowsBusy || !ready || locked || !props.onReplaceProviderKey;
      return <PublicPart path="settings.providers.device.recover" value={{ method: account?.method ?? "key", disabled }}>
        <Button variant="outline" disabled={disabled} onClick={() => void props.onReplaceProviderKey?.(provider.id, account)}>
          {account?.method === "oauth" ? "Sign in again" : "Replace key"}
        </Button>
      </PublicPart>;
    }
    const canDisconnect = props.canDisconnectProvider(provider);
    const disconnectDisabled = rowsBusy || !ready || !canDisconnect;
    return <>
      {shareState(provider.id) === "shareable" && props.onShareProvider ? (
        <PublicPart path="settings.providers.device.share" value={{ disabled: rowsBusy }}>
          <Button variant="outline" data-testid={`share-provider-${provider.id}`} aria-label={`Share ${provider.name} with ${organizationLabel}`}
            title={`Share ${provider.name} with ${organizationLabel}`} disabled={rowsBusy}
            onClick={() => props.onShareProvider?.({ id: provider.id, name: provider.name })}>Share</Button>
        </PublicPart>
      ) : null}
      {account?.method === "key" && props.onReplaceProviderKey && !locked && !managedByOrg && (
        <PublicPart path="settings.providers.device.replace" value={{ disabled: rowsBusy || !ready }}>
          <Button variant="outline" disabled={rowsBusy || !ready} onClick={() => void props.onReplaceProviderKey?.(provider.id, account)}>Replace key</Button>
        </PublicPart>
      )}
      <PublicPart path="settings.providers.device.disconnect" value={{ agent: false, disabled: disconnectDisabled }}>
        <Button variant="ghost" disabled={disconnectDisabled} onClick={() => setRemoving(provider)}>
          {props.disconnectingProviderId === provider.id ? t("settings.disconnecting") : canDisconnect ? t("settings.disconnect") : managedByOrg ? "Managed" : t("settings.managed_by_env")}
        </Button>
      </PublicPart>
    </>;
  };

  return <LayoutStack>
    {removing && <DisconnectProviderDialog settings={props} removing={removing} onClose={() => setRemoving(null)} />}
    <SettingsPanel>
      <SettingsPanelHeading className="max-w-xl">
        <PublicPart path="settings.providers.heading" value={{ label: getSettingsTabLabel("ai") }}>
          {({ label }) => <SettingsPanelTitle>{label}</SettingsPanelTitle>}
        </PublicPart>
        {!props.audience ? <PublicPart path="settings.providers.description" value={{ signedIn, sharing }}>
          <SettingsPanelDescription>{aiProvidersDescription({ signedIn, organizationName: props.organizationName, canShare: sharing })}</SettingsPanelDescription>
        </PublicPart> : null}
      </SettingsPanelHeading>
      <PublicPart path="settings.providers.connect" value={{ label: props.audience ? "Add provider" : "Connect a provider", disabled: connectDisabled, locked }}>
        {({ label }) => <Button className="shrink-0 self-start" disabled={connectDisabled} onClick={() => void props.onOpenProviderAuth()}>
          {locked ? <Lock className="size-4" /> : <Plus className="size-4" />}{label}
        </Button>}
      </PublicPart>
    </SettingsPanel>

    {locked ? <PublicPart path="settings.providers.policy" value={{}}>
      <p className="-mt-3 text-xs text-muted-foreground">Provider connections are managed by your organization administrator.</p>
    </PublicPart> : null}
    {error ? <PublicPart path="settings.providers.loadError" value={{ stale: props.connectedProviders.length > 0 }}>
      <SettingsNotice tone="error" className="flex flex-wrap items-center justify-between gap-3">
        <div role="alert">
          <p>{props.claudeAgent ? "Other provider settings could not be loaded." : error}</p>
          {props.connectedProviders.length ? <p>{t("settings.providers_not_refreshed")}</p> : null}
        </div>
        <PublicPart path="settings.providers.loadError.retry" value={{ label: t("settings.providers_retry"), disabled: retryDisabled, loading }}>
          {({ label }) => (
            <Button variant="outline" disabled={retryDisabled} aria-busy={loading} onClick={() => void props.onRetryProviders()}>{label}</Button>
          )}
        </PublicPart>
      </SettingsNotice>
    </PublicPart> : null}

    {tabbed ? <PublicPart path="settings.providers.scope" value={{ scope: scope ?? "device" }}><Tabs value={scope} onValueChange={(value) => props.onScopeChange?.(value === "organization" ? "organization" : "device")}>
      <TabsList aria-label="Provider scope" className="w-full max-w-72 rounded-lg bg-secondary p-0.5">
        <PublicPart path="settings.providers.scope.choice" value={{ scope: "device", label: "Personal" }}>{({ label }) => <TabsTrigger value="device" className="data-active:shadow-sm">{label}</TabsTrigger>}</PublicPart>
        <PublicPart path="settings.providers.scope.choice" value={{ scope: "organization", label: "Organization" }}>{({ label }) => <TabsTrigger value="organization" className="data-active:shadow-sm">{label}</TabsTrigger>}</PublicPart>
      </TabsList>
    </Tabs></PublicPart> : null}

    <div hidden={scope === "organization"}>
    <ProviderSection scope="device" audience={props.audience} className="flex flex-col gap-3" labelledBy="ai-providers-device">
      {props.audience ? <ProviderHeading scope="device" audience id="ai-providers-device" className={tabbed ? "sr-only" : "text-base font-medium"}>Personal</ProviderHeading> : <div className="space-y-1">
        <div className="flex items-baseline justify-between gap-3">
          <ProviderHeading scope="device" id="ai-providers-device" className="text-base font-medium text-dls-text">On this device</ProviderHeading>
          {ready ? <PublicPart path="settings.providers.device.count" value={{ count: deviceCount }}>
            <span className="text-xs text-muted-foreground">{deviceCount === 1 ? "1 provider" : `${deviceCount} providers`}</span>
          </PublicPart> : null}
        </div>
        <PublicPart path="settings.providers.device.guidance" value={{ signedIn, sharing }}>
          <p className="text-sm text-muted-foreground">{signedIn ? sharing ? "Signed in or pasted by you. A key stays on this device unless you share it, and only you can disconnect it." : "Signed in or pasted by you. Keys never leave this device and only you can disconnect them." : "Works without an account. Keys you paste never leave this device and only you can disconnect them."}</p>
        </PublicPart>
      </div>}

      {loading && !props.connectedProviders.length ? <PublicPart path="settings.providers.loading" value={{ scope: "device" }}>
        <div role="status" aria-label={t("settings.loading_providers")} className="grid gap-2">{[0, 1].map((key) => <div key={key} className="h-16 animate-pulse rounded-2xl bg-muted" />)}</div>
      </PublicPart> : null}

      {props.audience ? <PersonalProviders onRemove={setRemoving} settings={props} local={local} verified={id => providerHealth(id) === "verified"} rejected={needsCredentialRecovery}>{props.onSetAutoEnabled ? autoRow : null}</PersonalProviders>
        : claudeConnected || showAuto || local.length || disabled.length ? <ProviderList scope="device">
        {claudeConnected ? <ProviderRow
          testId="local-provider-claude-agent"
          scope="device"
          providerId={CLAUDE_AGENT_PROVIDER_ID}
          iconId={CLAUDE_AGENT_HOST_PROVIDER_ID}
          name={CLAUDE_CODE_NAME}
          status={claudeProblem ? <ProviderStatus tone="attention">Needs your sign-in</ProviderStatus>
            : props.claudeAgent?.checking ? <ProviderStatus tone="neutral">Checking</ProviderStatus>
            : props.claudeAgent?.verified ? <ProviderStatus tone="ready">Ready to use</ProviderStatus>
            : <ProviderStatus tone="neutral">Not checked yet</ProviderStatus>}
          meta={<ProviderMeta id={CLAUDE_AGENT_PROVIDER_ID} parts={[claudeProblem ? claudeProblem.message : "Claude Code login"]} />}
          actions={<>
            {claudeProblem ? <PublicPart path="settings.providers.device.recover" value={{ method: "agent", disabled: claudeBusy || !props.onOpenClaudeAgent }}>
              <Button disabled={claudeBusy || !props.onOpenClaudeAgent} onClick={() => void props.onOpenClaudeAgent?.()}>Sign in again</Button>
            </PublicPart> : null}
            <PublicPart path="settings.providers.device.disconnect" value={{ agent: true, disabled: claudeBusy }}>
              <Button variant="ghost" disabled={claudeBusy} onClick={() => void Promise.resolve(props.onDisconnectProvider(CLAUDE_AGENT_PROVIDER_ID)).catch(() => undefined)}>{t("settings.disconnect")}</Button>
            </PublicPart>
          </>}
        /> : null}
        {autoRow}
        {local.map((provider) => <ProviderRow
          key={provider.id}
          testId={`local-provider-${provider.id}`}
          scope="device"
          providerId={provider.id}
          connectionId={props.localProviderStates?.get(provider.id) === "managed_by_organization" ? undefined : provider.accounts?.[0]?.id}
          name={provider.name}
          status={needsCredentialRecovery(provider.id) && provider.accounts?.[0]?.method === "oauth"
            ? <ProviderStatus tone="attention">Sign in again</ProviderStatus>
            : <LocalProviderStatus state={provider.accounts?.length && props.localProviderStates?.get(provider.id) === "not_on_engine" ? undefined : props.localProviderStates?.get(provider.id)} organizationName={props.organizationName} credentialHealth={providerHealth(provider.id)} />}
          meta={<ProviderMeta id={cleanProviderSlug(provider.id)} parts={[provider.accounts?.[0] ? accountMethod(provider.id, provider.accounts[0]) : deviceSourceLabel(provider.source), shareState(provider.id) === "shared" ? `also available from ${organizationLabel}` : props.organizationProviderIds?.has(provider.id) ? `also available from ${organizationLabel}` : null, needsCredentialRecovery(provider.id) && !provider.accounts?.length && provider.source === "env" ? "Update the environment credential, then restart the workspace." : null]} />}
          actions={deviceActions(provider)}
        />)}
        {disabled.map((provider) => <ProviderRow
          key={`disabled:${provider.id}`}
          testId="disabled-provider"
          scope="device"
          providerId={provider.id}
          name={provider.name}
          status={<ProviderStatus tone="neutral">{t("settings.provider_disabled_badge")}</ProviderStatus>}
          meta={<ProviderMeta id={cleanProviderSlug(provider.id)} parts={[t("settings.provider_disabled_hint")]} />}
          actions={<PublicPart path="settings.providers.device.enable" value={{ busy: props.enablingProviderId === provider.id, disabled: enablingDisabled }}>
            <Button variant="ghost" disabled={enablingDisabled} onClick={() => void props.onEnableProvider?.(provider.id)}>
              {props.enablingProviderId === provider.id ? t("settings.enabling_provider") : t("settings.enable_provider")}
            </Button>
          </PublicPart>}
        />)}
      </ProviderList> : ready ? <PublicPart path="settings.providers.device.empty" value={{ label: t("settings.no_providers_connected") }}>
        {({ label }) => <p className="text-sm text-muted-foreground">{label}</p>}
      </PublicPart> : null}

      {props.autoError ? <PublicPart path="settings.providers.device.notice" value={{ kind: "free", failed: true }}>
        <SettingsNotice tone="error">{props.autoError}</SettingsNotice>
      </PublicPart> : null}
      {props.autoNotice ? <PublicPart path="settings.providers.device.notice" value={{ kind: "free", failed: false }}>
        <SettingsNotice><span role="status">{props.autoNotice}</span></SettingsNotice>
      </PublicPart> : null}
      {showAuto && props.autoPreferences && !props.autoPreferences.canEnable ? <PublicPart path="settings.providers.device.free.policy" value={{}}>
        <p className="text-xs text-muted-foreground">OpenWork Free is unavailable on this device or blocked by your organization administrator.</p>
      </PublicPart> : null}
      {props.providerConnectError ? <PublicPart path="settings.providers.device.notice" value={{ kind: "connect", failed: true }}>
        <SettingsNotice tone="error">{props.providerConnectError}</SettingsNotice>
      </PublicPart> : null}
      {props.providerDisconnectStatus ? <PublicPart path="settings.providers.device.notice" value={{ kind: "disconnect", failed: false }}>
        <SettingsNotice>{props.providerDisconnectStatus}</SettingsNotice>
      </PublicPart> : null}
      {props.providerDisconnectError ? <PublicPart path="settings.providers.device.notice" value={{ kind: "disconnect", failed: true }}>
        <SettingsNotice tone="error">{props.providerDisconnectError}</SettingsNotice>
      </PublicPart> : null}
    </ProviderSection>
    </div>

    <div hidden={scope === "device"} className="empty:hidden">
    {props.cloudProvidersView ?? (organization.length || props.gatewayConnectProviders?.length ? <ProviderSection scope="organization" audience={props.audience} className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-3">
        <ProviderHeading scope="organization" audience={props.audience} className="text-base font-medium text-dls-text">From {props.organizationName || "your organization"}</ProviderHeading>
        {props.onOpenDen ? <PublicPart path="settings.providers.section.actions" value={{ scope: "organization", audience: props.audience ?? false }}>
          <PublicPart path="settings.providers.cloud.open" value={{ label: "Open in Den" }}>
            {({ label }) => <Button variant="ghost" onClick={props.onOpenDen}>{label}</Button>}
          </PublicPart>
        </PublicPart> : null}
      </div>
      <ProviderList scope="organization">
        {organization.map((provider) => <ProviderRow
          key={provider.id}
          scope="organization"
          providerId={provider.id}
          name={provider.name}
          status={<CredentialHealthStatus health={providerHealth(provider.id)} />}
          meta={<ProviderMeta id={cleanProviderSlug(provider.id)} parts={["Managed in Den"]} />}
          actions={providerHealth(provider.id) === "rejected" ? <PublicPart path="settings.providers.cloud.rejected" value={{}}>
            <span className="text-xs text-muted-foreground">Contact your admin</span>
          </PublicPart> : null}
        />)}
        {props.gatewayConnectProviders?.map((provider) => <GatewayConnectRow key={gatewayConnectProviderKey(provider)} provider={provider} busy={props.connectingGatewayProviderId === gatewayConnectProviderKey(provider)} onConnect={props.onConnectGatewayProvider} onCancel={props.onCancelGatewayConnect} />)}
      </ProviderList>
    </ProviderSection> : null)}
    </div>
    {props.audience ? <div className="flex flex-wrap items-center justify-between gap-2 border-t border-dls-border pt-3">
      <PublicPart path="settings.providers.local.open" value={{ label: "Local models", Icon: ChevronRight }}>
        {({ label, Icon }) => (
          <Button variant="ghost" size="sm" className="-ml-3 text-muted-foreground" onClick={props.onLocalModels}><Icon />{label}</Button>
        )}
      </PublicPart>
    </div> : null}
  </LayoutStack>;
}
