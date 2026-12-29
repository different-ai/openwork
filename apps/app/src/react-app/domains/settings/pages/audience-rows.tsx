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
import { ProviderAccountsDialog } from "./provider-accounts-dialog";
import { ProviderList, ProviderRow } from "./provider-rows";

export function ProviderActions({ label, children, disabled }: { label: string; children: ReactNode; disabled?: boolean }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            disabled={disabled}
            aria-label={`Manage ${label}`}
            className="text-muted-foreground"
          />
        }
      >
        <Ellipsis />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">{children}</DropdownMenuContent>
    </DropdownMenu>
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
  onRemove,
}: {
  children?: ReactNode;
  onRemove: (provider: ConnectedProvider) => void;
  settings: AiSettingsViewProps;
  local: ConnectedProvider[];
  rejected: (id: string) => boolean;
}) {
  const [managing, setManaging] = useState<string | null>(null);
  const managedProvider = local.find(provider => provider.id === managing && provider.accounts?.length
    && settings.localProviderStates?.get(provider.id) !== "managed_by_organization");
  const busy = settings.busy || settings.providerAuthBusy || settings.disconnectingProviderId !== null;
  const ready = settings.providerLoadState.status === "ready";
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
      return !active && provider.source === "env" ? "Update the environment key and restart" : "Key not accepted";
    if (active?.method === "key") return "API key saved on this device";
    if (provider.source === "env") return t("settings.managed_by_env");
    if (provider.source === "api") return "API key saved on this device";
    return "Configured on this device";
  };
  const menu = (provider: ConnectedProvider, isClaude = false) => {
    const share = settings.shareRows?.get(provider.id)?.state === "shareable" && settings.onShareProvider;
    const managed = settings.localProviderStates?.get(provider.id) === "managed_by_organization";
    const canRemove = isClaude || (!managed && settings.canDisconnectProvider(provider));
    if (!share && !canRemove) return null;
    return (
      <ProviderActions label={provider.name} disabled={busy || (isClaude ? settings.claudeAgent?.busy : !ready)}>
        {!managed && !!provider.accounts?.length && settings.onChangeAccount && settings.onAddAccount && (
          <DropdownMenuItem onClick={() => setManaging(provider.id)}>Manage accounts</DropdownMenuItem>
        )}
        {share ? (
          <DropdownMenuItem onClick={() => share(provider)}>
            Share with {settings.organizationName || "my organization"}
          </DropdownMenuItem>
        ) : null}
        {!managed && provider.accounts?.[0]?.method === "key" && !rejected(provider.id) && settings.canAddProviders && settings.onReplaceProviderKey && (
          <DropdownMenuItem onClick={() => void settings.onReplaceProviderKey?.(provider.id, provider.accounts?.[0])}>
            Replace key
          </DropdownMenuItem>
        )}
        {canRemove ? (
          <DropdownMenuItem
            variant="destructive"
            onClick={() => onRemove(provider)}
          >
            Disconnect
          </DropdownMenuItem>
        ) : null}
      </ProviderActions>
    );
  };
  if (!children && !claude && !local.length && !disabled.length)
    return ready ? <p className="text-sm text-muted-foreground">No personal providers yet.</p> : null;
  return (
    <>
      {managedProvider && <ProviderAccountsDialog provider={managedProvider} settings={settings} onClose={() => setManaging(null)} />}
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
              <Button
                variant="outline"
                size="sm"
                disabled={busy || !settings.canAddProviders}
                onClick={() => void settings.onOpenClaudeAgent?.()}
              >
                Sign in
              </Button>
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
              <Button
                size="sm"
                variant="outline"
                disabled={busy || !ready || !settings.canAddProviders}
                onClick={() => void settings.onReplaceProviderKey?.(provider.id, provider.accounts?.[0])}
              >
                {provider.accounts?.[0]?.method === "oauth" ? "Sign in again" : "Replace key"}
              </Button>
            ) : null}
            {menu(provider)}
          </AudienceRow>
        ))}
        {disabled.map((provider) => (
          <AudienceRow key={provider.id} id={provider.id} name={provider.name} state="Turned off">
            <Button
              size="sm"
              variant="outline"
              disabled={busy || !!settings.enablingProviderId}
              onClick={() => void settings.onEnableProvider?.(provider.id)}
            >
              Turn on
            </Button>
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
