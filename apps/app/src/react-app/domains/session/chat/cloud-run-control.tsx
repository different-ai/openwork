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

export type CloudRunComputerChoice = { id: string; label: string; registered?: true };

export function CloudRunControl({ cloud, available, busy, onChange }: {
  cloud: boolean; available: boolean; busy: boolean; onChange: (cloud: boolean) => void;
}) {
  const label = cloud ? "Run in Cloud" : "This device";
  const Icon = cloud ? Cloud : Monitor;
  if (!available && !cloud) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="ghost" size="xs" aria-label="Run in" aria-description={label} disabled={busy} className="text-muted-foreground" />}>
        <Icon aria-hidden="true" />{label}
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" className={COMPACT_MENU_CONTENT_CLASS}>
        <DropdownMenuRadioGroup value={cloud ? "cloud" : "device"} onValueChange={value => onChange(value === "cloud")}>
          <DropdownMenuRadioItem value="device" closeOnClick>This device</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="cloud" closeOnClick disabled={!available}>Run in Cloud</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function CloudRunComputerPicker({ client, org, scope, selected, busy, onSelect }: {
  client: CloudDirectoryClient;
  org: string; scope: string; selected: CloudRunComputerChoice | null; busy: boolean;
  onSelect: (computer: CloudRunComputerChoice | null) => void;
}) {
  const directory = useQuery({
    queryKey: ["den", "cloud-chat-computers", org, scope],
    queryFn: ({ signal }) => client.listCloudChatComputers(org, signal),
    retry: false,
    networkMode: "always",
    gcTime: 0,
  });
  const computers = directory.isError ? [] : directory.data?.computers ?? [];
  const current = computers.find(computer => computer.id === selected?.id);
  const status = selected?.registered ? "Remote session" : selected && (directory.isError || (!directory.isFetching && !current)) ? "Unavailable"
    : current?.online === false ? "Offline" : null;
  return <CloudComputerControl client={client} org={org} scope={scope} computers={computers}
    selectedId={selected?.registered ? `registered:${selected.id}` : selected?.id ?? null} label={selected?.label ?? "No computer"} status={status}
    onRegistered={target => { if (!busy) onSelect(target); }}
    loading={directory.isPending} pending={busy} lockedReason={busy ? "Wait for this message to send before changing computers." : null}
    error={directory.isError ? "Couldn’t verify the available computers." : null}
    refresh={() => { if (!directory.isFetching) void directory.refetch(); }}
    clear={() => { if (!busy) onSelect(null); }}
    onSelect={id => {
      const computer = computers.find(entry => entry.id === id && entry.online);
      if (computer && !busy) onSelect({ id: computer.id, label: computer.label });
    }} />;
}
