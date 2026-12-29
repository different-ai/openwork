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
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { cloudComputerDirectory, newChatComputer } from "./cloud-computer-preference";

export type CloudRunComputerChoice = { id: string; label: string; registered?: true };

export function CloudRunControl({ cloud, available, busy, onChange }: {
  cloud: boolean; available: boolean; busy: boolean; onChange: (cloud: boolean) => void;
}) {
  const location = cloud ? "Run in Cloud" : "This device";
  const Icon = cloud ? Cloud : Monitor;
  if (!available && !cloud) return null;
  return (
    <DropdownMenu>
      <PublicPart path="session.newTask.run.trigger" value={{ label: "Run in", Icon, cloud, disabled: busy }}>
        {({ label, Icon }) => (
          <DropdownMenuTrigger render={<Button variant="ghost" size="xs" aria-label={label} aria-description={location} title={location} disabled={busy} className="text-muted-foreground @max-[560px]/composer:size-6 @max-[560px]/composer:px-0" />}>
            <Icon aria-hidden="true" /><span className="@max-[560px]/composer:sr-only">{location}</span>
          </DropdownMenuTrigger>
        )}
      </PublicPart>
      <DropdownMenuContent side="top" className={COMPACT_MENU_CONTENT_CLASS}>
        <DropdownMenuRadioGroup value={cloud ? "cloud" : "device"} onValueChange={value => onChange(value === "cloud")}>
          <PublicPart path="session.newTask.run.device" value={{ label: "This device", selected: !cloud, disabled: busy }}>
            {({ label }) => <DropdownMenuRadioItem value="device" closeOnClick disabled={busy}>{label}</DropdownMenuRadioItem>}
          </PublicPart>
          <PublicPart path="session.newTask.run.cloud" value={{ label: "Run in Cloud", selected: cloud, disabled: busy || !available }}>
            {({ label }) => <DropdownMenuRadioItem value="cloud" closeOnClick disabled={busy || !available}>{label}</DropdownMenuRadioItem>}
          </PublicPart>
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
      scope, computerId: computer?.id ?? null, label: computer?.label ?? "No computer",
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
  const status = selected?.registered ? "Remote session" : selected && (directory.isError || (!directory.isFetching && !current)) ? "Unavailable"
    : current?.online === false ? "Offline" : null;
  return (
    <PublicPart path="session.newTask.cloud.computer" value={{ workspace: Boolean(workspace), loading: directory.isPending, disabled: busy }}>
      <CloudComputerControl client={client} org={org} scope={scope} computers={computers}
        selectedId={selected?.registered ? `registered:${selected.id}` : selected?.id ?? fallback?.id ?? null} label={selected?.label ?? fallback?.label ?? "No computer"} status={status}
        onRegistered={workspace ? undefined : target => { if (!busy) onSelect(target); }}
        loading={directory.isPending} pending={false} lockedReason={busy ? "Wait for this message to send before changing computers." : null}
        error={directory.isError ? "Couldn’t verify the available computers." : null}
        refresh={() => { if (!directory.isFetching) void directory.refetch(); }}
        clear={() => { if (!busy) onSelect(null); }}
        onSelect={id => {
          const computer = computers.find(entry => entry.id === id && entry.online);
          if (computer && !busy) onSelect({ id: computer.id, label: computer.label });
        }} />
    </PublicPart>
  );
}
