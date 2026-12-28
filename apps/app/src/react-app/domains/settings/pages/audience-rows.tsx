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
    if (engine === "managed_by_organization") return t("settings.ai.managed_by_org");
    const active = provider.accounts?.[0];
    if (engine === "not_on_engine" && !active) return t("settings.ai.unavailable_here");
    if (active && !rejected(provider.id) && provider.accounts && provider.accounts.length > 1) {
      return t("settings.ai.account_summary", { label: active.label, method: accountMethod(provider.id, active), count: provider.accounts.length });
    }
    if (active?.method === "oauth") return rejected(provider.id) ? t("settings.ai.sign_in_issue") : accountMethod(provider.id, active);
    if (rejected(provider.id))
      return !active && provider.source === "env" ? t("settings.ai.update_env_key") : t("settings.ai.key_rejected");
    if (active?.method === "key") return t("settings.ai.saved_key");
    if (provider.source === "env") return t("settings.managed_by_env");
    if (provider.source === "api") return t("settings.ai.saved_key");
    return t("settings.ai.configured_here");
  };
  const menu = (provider: ConnectedProvider, isClaude = false) => {
    const share = settings.shareRows?.get(provider.id)?.state === "shareable" && settings.onShareProvider;
    const managed = settings.localProviderStates?.get(provider.id) === "managed_by_organization";
    const canRemove = isClaude || (!managed && settings.canDisconnectProvider(provider));
    if (!share && !canRemove) return null;
    return (
      <ProviderActions label={provider.name} disabled={busy || (isClaude ? settings.claudeAgent?.busy : !ready)}>
        {!managed && !!provider.accounts?.length && settings.onChangeAccount && settings.onAddAccount && (
          <DropdownMenuItem onClick={() => setManaging(provider.id)}>{t("settings.ai.manage_accounts")}</DropdownMenuItem>
        )}
        {share ? (
          <DropdownMenuItem onClick={() => share(provider)}>
            Share with {settings.organizationName || "my organization"}
          </DropdownMenuItem>
        ) : null}
        {!managed && provider.accounts?.[0]?.method === "key" && !rejected(provider.id) && settings.canAddProviders && settings.onReplaceProviderKey && (
          <DropdownMenuItem onClick={() => void settings.onReplaceProviderKey?.(provider.id, provider.accounts?.[0])}>
            {t("settings.ai.replace_key")}
          </DropdownMenuItem>
        )}
        {canRemove ? (
          <DropdownMenuItem
            variant="destructive"
            onClick={() => onRemove(provider)}
          >
            {t("settings.disconnect")}
          </DropdownMenuItem>
        ) : null}
      </ProviderActions>
    );
  };
  if (!children && !claude && !local.length && !disabled.length)
    return ready ? <p className="text-sm text-muted-foreground">{t("settings.ai.no_personal_providers")}</p> : null;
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
                ? t("settings.ai.sign_in_again")
                : settings.claudeAgent?.verified
                  ? t("settings.ai.signed_in_here")
                  : t("settings.ai.configured_here")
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
                {provider.accounts?.[0]?.method === "oauth" ? t("settings.ai.sign_in_again") : t("settings.ai.replace_key")}
              </Button>
            ) : null}
            {menu(provider)}
          </AudienceRow>
        ))}
        {disabled.map((provider) => (
          <AudienceRow key={provider.id} id={provider.id} name={provider.name} state={t("settings.ai.turned_off")}>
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
      setFailure(error instanceof ProviderAccessError ? error.message : t("settings.ai.remove_unconfirmed"));
    } finally {
      setPending(false);
    }
  };
  return (
    <Dialog open onOpenChange={open => { if (!open && !pending) onClose(); }}>
      <DialogContent showCloseButton={!pending}>
        <DialogTitle>{t("settings.ai.disconnect_title", { name: removing.name })}</DialogTitle>
        <DialogDescription className="break-words">
          {selected ? t("settings.ai.remove_account", { method: accountMethod(removing.id, selected), label: selected.label })
            : accounts.length ? t("settings.ai.choose_disconnect")
            : unavailable ? t("settings.ai.remove_unavailable")
            : t("settings.ai.disconnect_personal")}
        </DialogDescription>
        {accounts.length > 1 && <div className="grid max-h-[45vh] gap-1 overflow-y-auto">
          {accounts.map((account, index) => (
            <Button key={account.id} variant={selected === account ? "secondary" : "ghost"} disabled={pending}
              className="justify-start" aria-pressed={selected === account}
              onClick={() => { setSelected(account); setFailure(""); }}>
              <span className="truncate">{index + 1}. {accountMethod(removing.id, account)} · {account.label}</span>
              {index === 0 && <span className="text-muted-foreground">{t("settings.ai.active")}</span>}
            </Button>
          ))}
        </div>}
        {failure && <p role="alert">{failure}</p>}
        <DialogFooter>
          <Button variant="ghost" disabled={pending} onClick={onClose}>{t("common.cancel")}</Button>
          <Button variant="destructive" disabled={pending || settings.busy || settings.providerAuthBusy || (!!accounts.length && !selected)}
            onClick={() => void disconnect()}>{t("settings.disconnect")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
