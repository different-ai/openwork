import { useQuery } from "@tanstack/react-query";
import { ChevronDown, Cloud, Monitor } from "lucide-react";
import type { DenClient } from "@/app/lib/den";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { COMPACT_MENU_CONTENT_CLASS } from "../sidebar/compact-menu-style";
import type { ComposerSessionState } from "../surface/composer-state-store";
import { COMPOSER_PILL_TOKEN_GLOBAL_RE } from "../surface/composer/composer-pills";
import { decodeComposerMentionValue } from "../surface/composer/mention-encoding";
import { parseSlashCommandInvocation } from "../surface/composer/slash-command";

export type CloudRunComputerChoice = { id: string; label: string };

export function cloudRunDraftError(submitted: Pick<ComposerSessionState, "draft" | "attachments" | "mentions">, prompt: string) {
  if (submitted.attachments.length || /\[attachment [^\]]+\]/.test(submitted.draft)) {
    return "Remove attachments before running in the cloud.";
  }
  if (parseSlashCommandInvocation(prompt)) return "Remove the slash command before running in the cloud.";
  const hasMention = [...submitted.draft.matchAll(/@([^\s@]+)/g)].some(([token, value]) => (
    Object.hasOwn(submitted.mentions, decodeComposerMentionValue(value)) || /^@(cloud|desktop)\b/.test(token)
  ));
  if (hasMention || [...submitted.draft.matchAll(COMPOSER_PILL_TOKEN_GLOBAL_RE)].length) {
    return "Remove mentions and references before running in the cloud.";
  }
  if (/\bfile:\/\//i.test(prompt) || /(?:^|[\s(\["'`])(?:[A-Za-z]:[\\/]|\\\\|~\/|\.\.?\/|\/(?!shared(?:\/|[\s"'`),\]]|$))(?=[\w.]))/.test(prompt) || /\/shared\/(?:[^\s/]+\/)*\.\.(?:\/|\s|$)/.test(prompt)) {
    return "Remove local file paths before running in the cloud.";
  }
  return null;
}

export function CloudRunControl({ cloud, available, busy, onChange }: {
  cloud: boolean; available: boolean; busy: boolean; onChange: (cloud: boolean) => void;
}) {
  const label = cloud ? "Run in Cloud" : "This device";
  const Icon = cloud ? Cloud : Monitor;
  if (!available && !cloud) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="ghost" size="xs" aria-label="Run in" aria-description={label} disabled={busy} className="text-muted-foreground" />}>
        <Icon aria-hidden="true" />{label}<ChevronDown aria-hidden="true" />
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
  client: Pick<DenClient, "listCloudChatComputers">;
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
  const computers = directory.data?.computers ?? [];
  const current = computers.find(computer => computer.id === selected?.id);
  const label = selected?.label ?? "No computer";
  const status = selected && (directory.isError || (!directory.isFetching && !current)) ? "Unavailable"
    : current?.online === false ? "Offline" : null;
  return (
    <DropdownMenu onOpenChange={open => { if (open && !directory.isFetching) void directory.refetch(); }}>
      <DropdownMenuTrigger render={<Button variant="ghost" size="xs" aria-label="Choose computer" aria-description={status ? `${label}. ${status}` : label} disabled={busy} className="min-w-0 text-muted-foreground" />}>
        <Monitor aria-hidden="true" /><span className="max-w-32 truncate">{label}</span>
        {status ? <span className="shrink-0 text-xs">{status}</span> : null}<ChevronDown aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" className={COMPACT_MENU_CONTENT_CLASS}>
        <DropdownMenuRadioGroup value={selected?.id ?? ""} onValueChange={id => {
          if (busy) return;
          if (!id) { onSelect(null); return; }
          const computer = computers.find(entry => entry.id === id && entry.online);
          if (computer && !directory.isError && !directory.isFetching) onSelect({ id: computer.id, label: computer.label });
        }}>
          <DropdownMenuRadioItem value="" closeOnClick>No computer</DropdownMenuRadioItem>
          {!directory.isError ? computers.map(computer => (
            <DropdownMenuRadioItem key={computer.id} value={computer.id} closeOnClick disabled={!computer.online || directory.isFetching}>
              <span className="min-w-0 flex-1 truncate" title={computer.label}>{computer.label}</span>
              {computer.online ? null : <span className="text-xs text-muted-foreground">Offline</span>}
            </DropdownMenuRadioItem>
          )) : null}
        </DropdownMenuRadioGroup>
        {directory.isPending ? <div role="status" className="px-2 py-2"><span className="sr-only">Loading computers</span><Skeleton className="h-2.5 w-24" /></div> : null}
        {directory.isError ? <>
          <p role="alert" className="px-2 py-1.5 text-xs text-muted-foreground">Couldn’t verify the available computers.</p>
          <DropdownMenuItem closeOnClick={false} disabled={directory.isFetching} onClick={() => void directory.refetch()}>Refresh computers</DropdownMenuItem>
        </> : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
