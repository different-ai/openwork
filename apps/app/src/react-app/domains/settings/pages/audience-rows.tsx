import { useState, type ReactNode } from "react";
import { Ellipsis } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ProviderIcon } from "@/react-app/design-system/provider-icon";
import {
  CLAUDE_AGENT_PROVIDER_ID,
  CLAUDE_CODE_NAME,
  claudeAgentConnected,
  claudeAgentProblem,
} from "@/app/lib/claude-agent";
import { t } from "@/i18n";
import type { AiSettingsViewProps, ConnectedProvider } from "./ai-view";
import { accountMethod, ProviderAccessError } from "@/react-app/infra/provider-accounts";
import { ProviderAccountsDialog } from "./provider-accounts-dialog";
import { ProviderList } from "./provider-rows";

export function ProviderActions({ label, children, disabled }: { label: string; children: ReactNode; disabled?: boolean }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            disabled={disabled}
            aria-label={t("settings.manage", { label })}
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
  name,
  state,
  children,
  team,
  testId,
}: {
  id: string;
  name: string;
  state: ReactNode;
  children?: ReactNode;
  team?: boolean;
  testId?: string;
}) {
  return (
    <div
      data-testid={testId}
      data-provider-scope={team ? "organization" : "device"}
      className="flex min-h-12 items-center gap-3 px-4 py-2"
    >
      <ProviderIcon providerId={id} providerName={name} size={20} />
      <div className="flex min-w-0 flex-1 flex-col gap-x-3 @md/settings:flex-row @md/settings:items-center @md/settings:justify-between">
        <span className="truncate font-medium" title={name}>
          {name}
        </span>
        <span className="min-w-0 break-words text-muted-foreground">{state}</span>
      </div>
      {children}
    </div>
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
    if (engine === "managed_by_organization") return t("settings.managed_by_your_organization");
    const active = provider.accounts?.[0];
    if (engine === "not_on_engine" && !active) return t("settings.unavailable_on_this_device");
    if (active && !rejected(provider.id) && provider.accounts && provider.accounts.length > 1) {
      return t("settings.accounts", { label: active.label, account_method: accountMethod(provider.id, active), total: provider.accounts.length });
    }
    if (active?.method === "oauth") return rejected(provider.id) ? t("settings.sign_in_needs_attention") : accountMethod(provider.id, active);
    if (rejected(provider.id))
      return !active && provider.source === "env" ? t("settings.update_the_environment_key_and_restart") : t("settings.key_not_accepted");
    if (active?.method === "key") return t("settings.api_key_saved_on_this_device");
    if (provider.source === "env") return t("settings.managed_by_env");
    if (provider.source === "api") return t("settings.api_key_saved_on_this_device");
    return t("common.configured_on_this_device");
  };
  const menu = (provider: ConnectedProvider, isClaude = false) => {
    const share = settings.shareRows?.get(provider.id)?.state === "shareable" && settings.onShareProvider;
    const managed = settings.localProviderStates?.get(provider.id) === "managed_by_organization";
    const canRemove = isClaude || (!managed && settings.canDisconnectProvider(provider));
    if (!share && !canRemove) return null;
    return (
      <ProviderActions label={provider.name} disabled={busy || (isClaude ? settings.claudeAgent?.busy : !ready)}>
        {!managed && !!provider.accounts?.length && settings.onChangeAccount && settings.onAddAccount && (
          <DropdownMenuItem onClick={() => setManaging(provider.id)}>{t("settings.manage_accounts")}</DropdownMenuItem>
        )}
        {share ? (
          <DropdownMenuItem onClick={() => share(provider)}>
            {t("settings.share_with_2", { organization_name: settings.organizationName || t("settings.my_organization_2") })}
          </DropdownMenuItem>
        ) : null}
        {!managed && provider.accounts?.[0]?.method === "key" && !rejected(provider.id) && settings.canAddProviders && settings.onReplaceProviderKey && (
          <DropdownMenuItem onClick={() => void settings.onReplaceProviderKey?.(provider.id, provider.accounts?.[0])}>
            {t("common.replace_key")}
          </DropdownMenuItem>
        )}
        {canRemove ? (
          <DropdownMenuItem
            variant="destructive"
            onClick={() => onRemove(provider)}
          >
            {t("extensions.detail_disconnect")}
          </DropdownMenuItem>
        ) : null}
      </ProviderActions>
    );
  };
  if (!children && !claude && !local.length && !disabled.length)
    return ready ? <p className="text-sm text-muted-foreground">{t("settings.no_personal_providers_yet")}</p> : null;
  return (
    <>
      {managedProvider && <ProviderAccountsDialog provider={managedProvider} settings={settings} onClose={() => setManaging(null)} />}
      <ProviderList>
        {children}
        {claude ? (
          <AudienceRow
            id="anthropic"
            name={CLAUDE_CODE_NAME}
            testId="local-provider-claude-agent"
            state={
              problem
                ? t("settings.sign_in_again")
                : settings.claudeAgent?.verified
                  ? t("settings.signed_in_on_this_device")
                  : t("common.configured_on_this_device")
            }
          >
            {problem && settings.onOpenClaudeAgent ? (
              <Button
                variant="outline"
                size="sm"
                disabled={busy || !settings.canAddProviders}
                onClick={() => void settings.onOpenClaudeAgent?.()}
              >
                {t("den.signin_button")}
              </Button>
            ) : null}
            {menu({ id: CLAUDE_AGENT_PROVIDER_ID, name: CLAUDE_CODE_NAME }, true)}
          </AudienceRow>
        ) : null}
        {local.map((provider) => (
          <AudienceRow
            key={provider.id}
            id={provider.id}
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
                {provider.accounts?.[0]?.method === "oauth" ? t("common.sign_in_again") : t("common.replace_key")}
              </Button>
            ) : null}
            {menu(provider)}
          </AudienceRow>
        ))}
        {disabled.map((provider) => (
          <AudienceRow key={provider.id} id={provider.id} name={provider.name} state={t("settings.turned_off")}>
            <Button
              size="sm"
              variant="outline"
              disabled={busy || !!settings.enablingProviderId}
              onClick={() => void settings.onEnableProvider?.(provider.id)}
            >
              {t("agents.computer_ask_turn_on")}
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
      setFailure(error instanceof ProviderAccessError ? error.message : t("settings.couldnt_confirm_removal_refresh_the_provider"));
    } finally {
      setPending(false);
    }
  };
  return (
    <Dialog open onOpenChange={open => { if (!open && !pending) onClose(); }}>
      <DialogContent showCloseButton={!pending}>
        <DialogTitle>{t("settings.disconnect_2", { name: removing.name })}</DialogTitle>
        <DialogDescription className="break-words">
          {selected ? t("settings.remove_from_this_device_other_saved_accounts", { account_method: accountMethod(removing.id, selected), label: selected.label })
            : accounts.length ? t("settings.choose_one_account_to_disconnect_from_this")
            : unavailable ? t("settings.this_provider_is_unavailable_remove_its_saved")
            : t("settings.this_removes_your_personal_connection_from")}
        </DialogDescription>
        {accounts.length > 1 && <div className="grid max-h-[45vh] gap-1 overflow-y-auto">
          {accounts.map((account, index) => (
            <Button key={account.id} variant={selected === account ? "secondary" : "ghost"} disabled={pending}
              className="justify-start" aria-pressed={selected === account}
              onClick={() => { setSelected(account); setFailure(""); }}>
              <span className="truncate">{index + 1}. {accountMethod(removing.id, account)} · {account.label}</span>
              {index === 0 && <span className="text-muted-foreground">{t("settings.active")}</span>}
            </Button>
          ))}
        </div>}
        {failure && <p role="alert">{failure}</p>}
        <DialogFooter>
          <Button variant="ghost" disabled={pending} onClick={onClose}>{t("common.cancel")}</Button>
          <Button variant="destructive" disabled={pending || settings.busy || settings.providerAuthBusy || (!!accounts.length && !selected)}
            onClick={() => void disconnect()}>{t("extensions.detail_disconnect")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
