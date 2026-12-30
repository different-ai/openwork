import { useState, type ReactNode } from "react";
import { Ellipsis } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import {
  CLAUDE_AGENT_HOST_PROVIDER_ID,
  CLAUDE_AGENT_PROVIDER_ID,
  CLAUDE_CODE_NAME,
  claudeAgentConnected,
  claudeAgentProblem,
} from "@/app/lib/claude-agent";
import { t } from "@/i18n";
import type { AiSettingsViewProps, ConnectedProvider } from "./ai-view";
import { accountMethod, ProviderAccessError } from "@/react-app/infra/provider-accounts";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { PersonalProviderTestDialog } from "@/react-app/design-system/personal-provider-test";
import { ProviderAccountsDialog } from "./provider-accounts-dialog";
import { ProviderList, ProviderRow } from "./provider-rows";

export function ProviderActions({ label, children, disabled = false, personal = false }: {
  label: string;
  children: ReactNode;
  disabled?: boolean;
  personal?: boolean;
}) {
  return (
    <PublicPart path="settings.providers.device.menu" active={personal} value={{ Icon: Ellipsis, disabled }}>
      {({ Icon }) => (
        <DropdownMenu>
          <DropdownMenuTrigger
            disabled={disabled}
            render={<Button variant="ghost" size="icon-sm" aria-label={`Manage ${label}`} className="text-muted-foreground" />}
          >
            <Icon />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">{children}</DropdownMenuContent>
        </DropdownMenu>
      )}
    </PublicPart>
  );
}

export function AudienceRow({
  id,
  iconId = id,
  connectionId,
  modelCount,
  quota,
  name,
  state,
  children,
  team,
  testId,
}: {
  id: string;
  iconId?: string;
  connectionId?: string;
  modelCount?: number;
  quota?: ReactNode;
  name: string;
  state: ReactNode;
  children?: ReactNode;
  team?: boolean;
  testId?: string;
}) {
  return (
    <ProviderRow
      audience
      scope={team ? "organization" : "device"}
      providerId={id}
      connectionId={connectionId}
      modelCount={modelCount}
      quota={quota}
      testId={testId}
      iconId={iconId}
      name={name}
      status={state}
      actions={children}
    />
  );
}

export function PersonalProviders({
  children,
  settings,
  local,
  rejected,
  verified,
  onRemove,
}: {
  children?: ReactNode;
  onRemove: (provider: ConnectedProvider) => void;
  settings: AiSettingsViewProps;
  local: ConnectedProvider[];
  rejected: (id: string) => boolean;
  verified: (id: string) => boolean;
}) {
  const workspace = settings.runtimeWorkspaceId ?? null;
  const [testing, setTesting] = useState<string | null>(null);
  const testTarget = local.find(provider => provider.id === testing);
  const testOptions = settings.testCatalog?.find(item => item.id === testing);
  const [managing, setManaging] = useState<{ workspace: string | null; providerId: string } | null>(null);
  const managedProvider = managing?.workspace === workspace && settings.onChangeAccount && settings.onAddAccount
    ? local.find(provider => provider.id === managing.providerId && provider.accounts?.length
      && settings.localProviderStates?.get(provider.id) !== "managed_by_organization")
    : undefined;
  if (managing && !managedProvider) setManaging(null);
  const busy = settings.busy || settings.providerAuthBusy || settings.disconnectingProviderId !== null;
  const ready = settings.providerLoadState.status === "ready";
  const recoveryDisabled = busy || !ready || !settings.canAddProviders;
  const agentDisabled = busy || !settings.canAddProviders;
  const enableDisabled = busy || !!settings.enablingProviderId;
  const claude = claudeAgentConnected(settings.claudeAgent);
  const problem = claudeAgentProblem(settings.claudeAgent);
  const disabled = settings.onEnableProvider ? (settings.disabledProviders ?? []) : [];
  const state = (provider: ConnectedProvider) => {
    const engine = settings.localProviderStates?.get(provider.id);
    if (engine === "managed_by_organization") return "Managed by your organization";
    const active = provider.accounts?.[0];
    if (engine === "not_on_engine" && !active) return "Unavailable on this device";
    if (active && !rejected(provider.id) && provider.accounts && provider.accounts.length > 1) {
      return `${active.label} · ${accountMethod(provider.id, active)} · ${provider.accounts.length} accounts`;
    }
    if (active?.method === "oauth") return rejected(provider.id) ? "Sign-in needs attention" : accountMethod(provider.id, active);
    if (rejected(provider.id))
      return !active && provider.source === "env" ? (
        <PublicPart path="settings.providers.device.environment" value={{}}>Update the environment key and restart</PublicPart>
      ) : "Key not accepted";
    if (settings.testProvider && (active?.method === "key" || provider.source !== "env")) {
      return verified(provider.id) ? "Working" : "Saved, not tested";
    }
    if (active?.method === "key") return "API key saved on this device";
    if (provider.source === "env") return t("settings.managed_by_env");
    if (provider.source === "api") return "API key saved on this device";
    return "Configured on this device";
  };
  const menu = (provider: ConnectedProvider, isClaude = false) => {
    const share = settings.shareRows?.get(provider.id)?.state === "shareable" && settings.onShareProvider;
    const managed = settings.localProviderStates?.get(provider.id) === "managed_by_organization";
    const canRemove = isClaude || (!managed && settings.canDisconnectProvider(provider));
    const canTest = !managed && !isClaude && settings.testProvider && provider.accounts?.[0]?.method !== "oauth";
    if (!share && !canRemove && !canTest) return null;
    const menuDisabled = busy || (isClaude ? Boolean(settings.claudeAgent?.busy) : !ready);
    return (
      <ProviderActions personal label={provider.name} disabled={menuDisabled}>
        {canTest ? <PublicPart path="settings.providers.device.test" value={{ disabled: menuDisabled }}>
          <DropdownMenuItem disabled={menuDisabled} onClick={() => setTesting(provider.id)}>Test connection</DropdownMenuItem>
        </PublicPart> : null}
        {!managed && !!provider.accounts?.length && settings.onChangeAccount && settings.onAddAccount && (
          <PublicPart path="settings.providers.device.accounts.open" value={{ label: "Manage accounts", disabled: menuDisabled }}>
            {({ label }) => <DropdownMenuItem disabled={menuDisabled} onClick={() => setManaging({ workspace, providerId: provider.id })}>{label}</DropdownMenuItem>}
          </PublicPart>
        )}
        {share ? (
          <PublicPart path="settings.providers.device.share" value={{ disabled: menuDisabled }}>
            <DropdownMenuItem disabled={menuDisabled} onClick={() => share(provider)}>
              Share with {settings.organizationName || "my organization"}
            </DropdownMenuItem>
          </PublicPart>
        ) : null}
        {!managed && provider.accounts?.[0]?.method === "key" && !rejected(provider.id) && settings.canAddProviders && settings.onReplaceProviderKey && (
          <PublicPart path="settings.providers.device.replace" value={{ disabled: menuDisabled }}>
            <DropdownMenuItem disabled={menuDisabled} onClick={() => void settings.onReplaceProviderKey?.(provider.id, provider.accounts?.[0])}>
              Replace key
            </DropdownMenuItem>
          </PublicPart>
        )}
        {canRemove ? (
          <PublicPart path="settings.providers.device.disconnect" value={{ agent: isClaude, disabled: menuDisabled }}>
            <DropdownMenuItem variant="destructive" disabled={menuDisabled} onClick={() => onRemove(provider)}>
              Disconnect
            </DropdownMenuItem>
          </PublicPart>
        ) : null}
      </ProviderActions>
    );
  };
  if (!children && !claude && !local.length && !disabled.length)
    return ready ? <PublicPart path="settings.providers.device.empty" value={{ label: "No personal providers yet." }}>
      {({ label }) => <p className="text-sm text-muted-foreground">{label}</p>}
    </PublicPart> : null;
  return (
    <>
      {testTarget && settings.testProvider && <PublicPart path="connections.provider.test.panel" value={{ source: "settings" }}>
        <PersonalProviderTestDialog provider={testTarget.id} models={testOptions?.models}
        endpoint={testOptions?.endpoint} check={settings.testProvider} close={() => setTesting(null)} source="settings" />
      </PublicPart>}
      {managedProvider && (
        <ProviderAccountsDialog provider={managedProvider} settings={settings} onClose={() => setManaging(null)} />
      )}
      <ProviderList scope="device">
        {children}
        {claude ? (
          <AudienceRow
            id={CLAUDE_AGENT_PROVIDER_ID}
            iconId={CLAUDE_AGENT_HOST_PROVIDER_ID}
            name={CLAUDE_CODE_NAME}
            testId="local-provider-claude-agent"
            state={
              problem
                ? "Sign in again"
                : settings.claudeAgent?.verified
                  ? "Signed in on this device"
                  : "Configured on this device"
            }
          >
            {problem && settings.onOpenClaudeAgent ? (
              <PublicPart path="settings.providers.device.recover" value={{ method: "agent", disabled: agentDisabled }}>
                <Button variant="outline" size="sm" disabled={agentDisabled} onClick={() => void settings.onOpenClaudeAgent?.()}>
                  Sign in
                </Button>
              </PublicPart>
            ) : null}
            {menu({ id: CLAUDE_AGENT_PROVIDER_ID, name: CLAUDE_CODE_NAME }, true)}
          </AudienceRow>
        ) : null}
        {local.map((provider) => (
          <AudienceRow
            key={provider.id}
            id={provider.id}
            connectionId={settings.localProviderStates?.get(provider.id) === "managed_by_organization" ? undefined : provider.accounts?.[0]?.id}
            name={provider.name}
            state={state(provider)}
            testId={`local-provider-${provider.id}`}
          >
            {rejected(provider.id) && (!!provider.accounts?.length || provider.source !== "env") && settings.onReplaceProviderKey ? (
              <PublicPart path="settings.providers.device.recover" value={{ method: provider.accounts?.[0]?.method ?? "key", disabled: recoveryDisabled }}>
                <Button size="sm" variant="outline" disabled={recoveryDisabled}
                  onClick={() => void settings.onReplaceProviderKey?.(provider.id, provider.accounts?.[0])}>
                  {provider.accounts?.[0]?.method === "oauth" ? "Sign in again" : "Replace key"}
                </Button>
              </PublicPart>
            ) : null}
            {menu(provider)}
          </AudienceRow>
        ))}
        {disabled.map((provider) => (
          <AudienceRow key={provider.id} id={provider.id} name={provider.name} state="Turned off">
            <PublicPart path="settings.providers.device.enable" value={{ busy: settings.enablingProviderId === provider.id, disabled: enableDisabled }}>
              <Button size="sm" variant="outline" disabled={enableDisabled} onClick={() => void settings.onEnableProvider?.(provider.id)}>
                Turn on
              </Button>
            </PublicPart>
          </AudienceRow>
        ))}
      </ProviderList>
    </>
  );
}

export function DisconnectProviderDialog({ settings, removing, onClose }: {
  settings: Pick<AiSettingsViewProps, "localProviderStates" | "onDisconnectProvider" | "busy" | "providerAuthBusy">;
  removing: ConnectedProvider;
  onClose: () => void;
}) {
  const accounts = removing.accounts ?? [];
  const [selected, setSelected] = useState(accounts.length === 1 ? accounts[0] : undefined);
  const [failure, setFailure] = useState("");
  const [pending, setPending] = useState(false);
  const unavailable = settings.localProviderStates?.get(removing.id) === "not_on_engine";
  const disconnect = async () => {
    setPending(true);
    try {
      await settings.onDisconnectProvider(removing.id, selected?.id);
      onClose();
    } catch (error) {
      setFailure(error instanceof ProviderAccessError ? error.message : "Couldn’t confirm removal. Refresh the provider list and try again.");
    } finally {
      setPending(false);
    }
  };
  return (
    <Dialog open onOpenChange={open => { if (!open && !pending) onClose(); }}>
      <DialogContent showCloseButton={!pending}>
        <DialogTitle>Disconnect {removing.name}?</DialogTitle>
        <DialogDescription className="break-words">
          {selected ? `Remove ${accountMethod(removing.id, selected)} · ${selected.label} from this device? Other saved accounts will stay on this device.`
            : accounts.length ? "Choose one account to disconnect from this device."
            : unavailable ? "This provider is unavailable. Remove its saved connection from this device?"
            : "This removes your personal connection from this device. Team connections won’t change."}
        </DialogDescription>
        {accounts.length > 1 && <div className="grid max-h-[45vh] gap-1 overflow-y-auto">
          {accounts.map((account, index) => (
            <Button key={account.id} variant={selected === account ? "secondary" : "ghost"} disabled={pending}
              className="justify-start" aria-pressed={selected === account}
              onClick={() => { setSelected(account); setFailure(""); }}>
              <span className="truncate">{index + 1}. {accountMethod(removing.id, account)} · {account.label}</span>
              {index === 0 && <span className="text-muted-foreground">Active</span>}
            </Button>
          ))}
        </div>}
        {failure && <p role="alert">{failure}</p>}
        <DialogFooter>
          <Button variant="ghost" disabled={pending} onClick={onClose}>Cancel</Button>
          <Button variant="destructive" disabled={pending || settings.busy || settings.providerAuthBusy || (!!accounts.length && !selected)}
            onClick={() => void disconnect()}>Disconnect</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
