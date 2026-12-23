import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { TextInput } from "@/react-app/design-system/text-input";
import { accountMethod, ProviderAccessError, type ProviderAccount } from "@/react-app/infra/provider-accounts";
import type { AiSettingsViewProps, ConnectedProvider } from "./ai-view";
import { t } from "@/i18n";

export function ProviderAccountsDialog({ provider, settings, onClose }: {
  provider: ConnectedProvider;
  settings: Pick<AiSettingsViewProps, "canAddProviders" | "onChangeAccount" | "onAddAccount" | "busy" | "providerAuthBusy">;
  onClose: () => void;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState("");
  const busy = pending || settings.providerAuthBusy || settings.busy;
  const change = async (account: ProviderAccount, label?: string) => {
    if (busy || !settings.onChangeAccount) return;
    setPending(true);
    setFailure("");
    try {
      await settings.onChangeAccount(provider.id, account.id, label);
      setEditing(null);
    } catch (error) {
      setFailure(error instanceof ProviderAccessError ? error.message : t("settings.couldnt_update_this_account_refresh_the_list"));
    } finally {
      setPending(false);
    }
  };
  return (
    <Dialog open onOpenChange={open => { if (!open && !pending) onClose(); }}>
      <DialogContent showCloseButton={!pending}>
        <DialogTitle>{t("settings.accounts_2", { name: provider.name })}</DialogTitle>
        <div className="max-h-[55vh] overflow-y-auto divide-y divide-dls-border">
          {provider.accounts?.map((account, index) => (
            <div key={account.id} className="flex flex-wrap items-center gap-2 py-3">
              {editing === account.id ? (
                <form className="w-full space-y-3" onSubmit={event => { event.preventDefault(); void change(account, name.trim()); }}>
                  <TextInput label={t("settings.account_name")} value={name} onChange={event => setName(event.currentTarget.value)}
                    maxLength={64} disabled={busy} autoComplete="off" />
                  <div className="flex justify-end gap-2">
                    <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => setEditing(null)}>{t("common.cancel")}</Button>
                    <Button type="submit" size="sm" disabled={busy || !name.trim() || name.trim() === account.label}>{t("settings.devices.save_name")}</Button>
                  </div>
                </form>
              ) : (
                <>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium" title={account.label}>{account.label}</div>
                    <div className="text-xs text-muted-foreground">
                      {accountMethod(provider.id, account)}{account.needsAuth ? ` ${t("settings.needs_attention")}` : ""}{index === 0 ? ` ${t("settings.active_2")}` : ""}
                    </div>
                  </div>
                  <Button variant="ghost" size="sm" disabled={busy} aria-label={t("settings.rename", { label: account.label })}
                    onClick={() => { setFailure(""); setName(account.label); setEditing(account.id); }}>{t("session_management.rename_side_chat")}</Button>
                  {index !== 0 && <Button variant="outline" size="sm" disabled={busy || !!editing} aria-label={t("settings.use", { label: account.label })}
                    onClick={() => void change(account)}>{t("settings.use_account")}</Button>}
                </>
              )}
            </div>
          ))}
        </div>
        {provider.environment && <p className="break-words text-xs text-muted-foreground">{t("settings.also_configured_by", { environment: provider.environment })}</p>}
        {failure && <p role="alert" className="text-sm text-destructive">{failure}</p>}
        <Button variant="outline" disabled={busy || !settings.canAddProviders} onClick={() => {
          onClose();
          settings.onAddAccount?.(provider.id);
        }}>{t("settings.add_another_account")}</Button>
      </DialogContent>
    </Dialog>
  );
}
