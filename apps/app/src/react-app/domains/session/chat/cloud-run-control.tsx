import { useQuery } from "@tanstack/react-query";
import { Cloud, Monitor } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { COMPACT_MENU_CONTENT_CLASS } from "../sidebar/compact-menu-style";
import { CloudComputerControl, type CloudDirectoryClient } from "../surface/composer/cloud-computer-control";
import { usePendingComputerStore } from "../surface/composer/pending-computer-store";
import { useRemoteHelperScope } from "../remote-threads/use-remote-helper-scope";
import { useCloudChatAccess, useDesktopFeature } from "../status/use-desktop-feature";
import { cloudEngineScope } from "@/react-app/kernel/cloud-engine";
import { cloudComputerDirectory, newChatComputer } from "./cloud-computer-preference";
import { t } from "@/i18n";

export type CloudRunComputerChoice = { id: string; label: string; registered?: true };

export function CloudRunControl({ cloud, available, busy, onChange }: {
  cloud: boolean; available: boolean; busy: boolean; onChange: (cloud: boolean) => void;
}) {
  const label = cloud ? t("session.run_in_cloud") : t("extensions.surface_this_device");
  const Icon = cloud ? Cloud : Monitor;
  if (!available && !cloud) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="ghost" size="xs" aria-label={t("session.run_in")} aria-description={label} title={label} disabled={busy} className="text-muted-foreground @max-[560px]/composer:size-6 @max-[560px]/composer:px-0" />}>
        <Icon aria-hidden="true" /><span className="@max-[560px]/composer:sr-only">{label}</span>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" className={COMPACT_MENU_CONTENT_CLASS}>
        <DropdownMenuRadioGroup value={cloud ? "cloud" : "device"} onValueChange={value => onChange(value === "cloud")}>
          <DropdownMenuRadioItem value="device" closeOnClick>{t("extensions.surface_this_device")}</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="cloud" closeOnClick disabled={!available}>{t("session.run_in_cloud")}</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function CloudWorkspaceDraftPicker({ workspaceId, draftKey, busy }: {
  workspaceId: string; draftKey: string; busy: boolean;
}) {
  const scope = useRemoteHelperScope();
  const { client, organizationId, enabled } = useCloudChatAccess(scope);
  const computers = useDesktopFeature("computers");
  const choice = usePendingComputerStore(state => state.choices[draftKey]);
  if (!enabled || !computers || !scope || !client || !organizationId || workspaceId !== cloudEngineScope(organizationId)) return null;
  const saved = typeof choice === "object" && choice.scope === scope ? choice : undefined;
  return <CloudRunComputerPicker client={client} org={organizationId} scope={scope} busy={busy} workspace
    selected={saved?.computerId ? { id: saved.computerId, label: saved.label } : saved ? null : undefined}
    onSelect={computer => usePendingComputerStore.getState().choose(draftKey, {
      scope, computerId: computer?.id ?? null, label: computer?.label ?? t("session.no_computer"),
    })} />;
}

export function CloudRunComputerPicker({ client, org, scope, selected, busy, onSelect, workspace }: {
  client: CloudDirectoryClient;
  org: string; scope: string; selected: CloudRunComputerChoice | null | undefined; busy: boolean;
  workspace?: boolean;
  onSelect: (computer: CloudRunComputerChoice | null) => void;
}) {
  const directory = useQuery(cloudComputerDirectory(client, org, scope));
  const computers = directory.isError ? [] : directory.data?.computers ?? [];
  const fallback = selected === undefined ? newChatComputer(computers, scope) : undefined;
  const current = fallback ?? computers.find(computer => computer.id === selected?.id);
  const status = selected?.registered ? t("session.remote_session") : selected && (directory.isError || (!directory.isFetching && !current)) ? t("composer.computer_picker_status_unavailable")
    : current?.online === false ? t("composer.computer_picker_status_offline") : null;
  return <CloudComputerControl client={client} org={org} scope={scope} computers={computers}
    selectedId={selected?.registered ? `registered:${selected.id}` : selected?.id ?? fallback?.id ?? null} label={selected?.label ?? fallback?.label ?? t("session.no_computer")} status={status}
    onRegistered={workspace ? undefined : target => { if (!busy) onSelect(target); }}
    loading={directory.isPending} pending={false} lockedReason={busy ? t("session.wait_for_this_message_to_send_before") : null}
    error={directory.isError ? t("session.couldnt_verify_the_available_computers") : null}
    refresh={() => { if (!directory.isFetching) void directory.refetch(); }}
    clear={() => { if (!busy) onSelect(null); }}
    onSelect={id => {
      const computer = computers.find(entry => entry.id === id && entry.online);
      if (computer && !busy) onSelect({ id: computer.id, label: computer.label });
    }} />;
}
