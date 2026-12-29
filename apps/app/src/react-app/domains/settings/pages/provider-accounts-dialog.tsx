import { useRef, useState } from "react";
import { PublicPart, useLayoutProtection } from "@openwork/ui/modules";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { TextInput } from "@/react-app/design-system/text-input";
import { accountMethod, ProviderAccessError, type ProviderAccount } from "@/react-app/infra/provider-accounts";
import { useHostSubmit } from "@/react-app/kernel/modules/host-submit";
import type { AiSettingsViewProps, ConnectedProvider } from "./ai-view";

export function ProviderAccountsDialog({ provider, settings, onClose }: {
  provider: ConnectedProvider;
  settings: Pick<AiSettingsViewProps, "canAddProviders" | "onChangeAccount" | "onAddAccount" | "busy" | "providerAuthBusy">;
  onClose: () => void;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState("");
  const inFlight = useRef(false);
  const hostSubmit = useHostSubmit();
  useLayoutProtection(editing !== null || pending);
  if (editing !== null && !provider.accounts?.some(account => account.id === editing)) {
    setEditing(null);
    setName("");
    setFailure("");
  }
  const busy = pending || settings.providerAuthBusy || settings.busy;
  const changeDisabled = busy || !settings.onChangeAccount;
  const useDisabled = changeDisabled || !!editing;
  const addDisabled = busy || !settings.canAddProviders || !settings.onAddAccount;
  const change = async (account: ProviderAccount, label?: string) => {
    if (busy || inFlight.current || !settings.onChangeAccount) return;
    inFlight.current = true;
    setPending(true);
    setFailure("");
    try {
      await settings.onChangeAccount(provider.id, account.id, label);
      setEditing(null);
    } catch (error) {
      setFailure(error instanceof ProviderAccessError ? error.message : "Couldn’t update this account. Refresh the list and try again.");
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  };

  const editor = (account: ProviderAccount) => {
    const trimmed = name.trim();
    const saveDisabled = changeDisabled || !trimmed || trimmed === account.label;
    return (
      <PublicPart path="settings.providers.device.accounts.edit" value={{}}>
        <form className="w-full space-y-3" onSubmit={event => {
          event.preventDefault();
          if (hostSubmit.accepts(event) && !saveDisabled) void change(account, trimmed);
        }}>
          <PublicPart path="settings.providers.device.accounts.edit.name" value={{ label: "Account name", disabled: busy }}>
            {({ label }) => <TextInput label={label} value={name} onChange={event => setName(event.currentTarget.value)}
              onKeyDown={hostSubmit.enter} maxLength={64} disabled={busy} autoComplete="off" />}
          </PublicPart>
          <div className="flex justify-end gap-2">
            <PublicPart path="settings.providers.device.accounts.edit.cancel" value={{ label: "Cancel", disabled: busy }}>
              {({ label }) => <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => setEditing(null)}>{label}</Button>}
            </PublicPart>
            <PublicPart path="settings.providers.device.accounts.edit.save" value={{ label: "Save name", disabled: saveDisabled }}>
              {({ label }) => <Button ref={hostSubmit.button} type="submit" size="sm" disabled={saveDisabled}>{label}</Button>}
            </PublicPart>
          </div>
        </form>
      </PublicPart>
    );
  };

  return (
    <Dialog open onOpenChange={open => { if (!open && !pending) onClose(); }}>
      <DialogContent showCloseButton={!pending}>
        <PublicPart path="settings.providers.device.accounts.heading" value={{ label: "accounts" }}>
          {({ label }) => <DialogTitle>{provider.name} {label}</DialogTitle>}
        </PublicPart>
        <PublicPart path="settings.providers.device.accounts.list" value={{}}>
          <div className="max-h-[55vh] overflow-y-auto divide-y divide-dls-border">
            {provider.accounts?.map((account, index) => (
              <PublicPart key={account.id} path="settings.providers.device.accounts.row" value={{ compact: false }}>
                {({ compact }) => (
                  <div className={cn("flex flex-wrap items-center gap-2", compact ? "py-2" : "py-3")}>
                    {editing === account.id ? editor(account) : (
                      <>
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm font-medium" title={account.label}>{account.label}</div>
                          <PublicPart path="settings.providers.device.accounts.row.status" value={{}}>
                            <div className="text-xs text-muted-foreground">
                              {accountMethod(provider.id, account)}{account.needsAuth ? " · Needs attention" : ""}{index === 0 ? " · Active" : ""}
                            </div>
                          </PublicPart>
                        </div>
                        <PublicPart path="settings.providers.device.accounts.row.rename" value={{ label: "Rename", disabled: changeDisabled }}>
                          {({ label }) => <Button type="button" variant="ghost" size="sm" disabled={changeDisabled}
                            aria-label={`${label} ${account.label}`}
                            onClick={() => { setFailure(""); setName(account.label); setEditing(account.id); }}>{label}</Button>}
                        </PublicPart>
                        {index !== 0 && <PublicPart path="settings.providers.device.accounts.row.use" value={{ disabled: useDisabled }}>
                          <Button type="button" variant="outline" size="sm" disabled={useDisabled} aria-label={`Use ${account.label}`}
                            onClick={() => void change(account)}>Use account</Button>
                        </PublicPart>}
                      </>
                    )}
                  </div>
                )}
              </PublicPart>
            ))}
          </div>
        </PublicPart>
        {provider.environment && <PublicPart path="settings.providers.device.environment" value={{}}>
          <p className="break-words text-xs text-muted-foreground">Also configured by {provider.environment}</p>
        </PublicPart>}
        {failure && <PublicPart path="settings.providers.device.accounts.error" value={{}}>
          <p role="alert" className="text-sm text-destructive">{failure}</p>
        </PublicPart>}
        <PublicPart path="settings.providers.device.accounts.add" value={{ disabled: addDisabled }}>
          <Button type="button" variant="outline" disabled={addDisabled} onClick={() => {
            onClose();
            settings.onAddAccount?.(provider.id);
          }}>Add another account</Button>
        </PublicPart>
      </DialogContent>
    </Dialog>
  );
}
