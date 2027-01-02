import { lazy, Suspense, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { DenClient } from "@/app/lib/den";
import type { PickerComputer } from "@openwork/types/computer-picker";
import type { CloudChatComputers } from "@openwork/types/den/remote-sessions";
import { isElectronRuntime } from "@/app/lib/runtime-env";
import { settingsNavigationFromPathname } from "@/react-app/shell/workspace-routes";
import { ComputerPicker } from "./computer-picker";
import { ComputerSetupDialog } from "./computer-setup-dialog";
import { useWebSetup } from "@/react-app/kernel/web-setup-context";

export type CloudDirectoryClient = Pick<DenClient, "listCloudChatComputers"> & Partial<Pick<DenClient, "listRemoteDevices" | "listMemberSessions">>;

const steps = "On the computer you want to use, open OpenWork → Settings → Devices. Turn on Computer sharing and allow Cloud chats. Sharing folders is optional.";
const CloudSandboxDialog = lazy(() => import("@/react-app/shell/cloud-sandbox-dialog"));

function supportsRegistration(client: CloudDirectoryClient): client is DenClient {
  return "registerRemoteDevice" in client && "setComputerAccess" in client && "listComputers" in client;
}

export function CloudComputerControl(props: {
  client: CloudDirectoryClient;
  org: string;
  scope: string;
  computers: CloudChatComputers["computers"];
  selectedId: string | null;
  label: string;
  status?: string | null;
  loading: boolean;
  error: string | null;
  lockedReason: string | null;
  pending: boolean;
  refresh: () => void;
  onSelect: (id: string) => void;
  onRegistered?: (computer: { id: string; label: string; registered: true }) => void;
  clear?: () => void;
  reselect?: boolean;
}) {
  const [setup, setSetup] = useState(false);
  const webSetup = useWebSetup();
  const [menuOpen, setMenuOpen] = useState(false);
  const devices = useQuery({
    queryKey: ["den", "cloud-computer-setup", props.org, props.scope],
    queryFn: () => props.client.listRemoteDevices?.(props.org) ?? [],
    enabled: (setup || menuOpen) && Boolean(props.client.listRemoteDevices) && !props.error,
    retry: false, gcTime: 0,
  });
  const computers = props.computers.map((computer): PickerComputer => ({
    id: computer.id, name: computer.label, kind: computer.kind === "local_sandbox" || computer.kind === "cloud_sandbox" ? "cloud_sandbox" : "desktop",
    provider: computer.kind === "local_sandbox" || computer.kind === "cloud_sandbox" ? "other" : "openwork_desktop", platform: null, host: null,
    lastActiveAt: null, lastInteractedAt: null, online: computer.online && !computer.startsWhenNeeded, selectable: computer.online,
    unavailableCode: computer.online ? null : "offline", unavailableReason: null,
  }));
  const sessions = useQuery({
    queryKey: ["den", "registered-computers", props.org, props.scope],
    queryFn: async ({ signal }) => (await props.client.listMemberSessions?.(props.org, signal))?.computers.filter(row => row.registered) ?? [],
    enabled: Boolean(props.onRegistered && props.client.listMemberSessions && (menuOpen || props.selectedId?.startsWith("registered:"))),
    retry: false, gcTime: 0,
  });
  const registered = props.onRegistered && !sessions.isError ? sessions.data ?? [] : [];
  const remoteSessions = registered.map((target): PickerComputer => ({
    id: `registered:${target.computerId}`, name: target.label, kind: "desktop", provider: "openwork_desktop",
    platform: target.platform, host: null, lastActiveAt: target.lastSeenAt, lastInteractedAt: null,
    online: target.online, selectable: target.online && target.effectiveAccess !== "off",
    unavailableCode: !target.online ? "offline" : target.effectiveAccess === "off" ? "source_not_allowed" : null,
    unavailableReason: null,
  }));
  const [register, setRegister] = useState(false);
  const seen = new Set(computers.flatMap(row => [row.id, row.id.match(/^sandbox_[a-f0-9]{64}_(rdv_[0-9a-z]{26})$/)?.[1]]));
  const inventory = devices.isError || props.error || props.loading ? [] : devices.data ?? [];
  const inventoryRows = inventory.flatMap((device): PickerComputer[] => {
    const { id } = device;
    if (device.disconnectedAt !== null || device.source === "workbot" || seen.has(id)) return [];
    seen.add(id);
    const desktop = device.kind === "desktop";
    const ownDesktop = desktop && device.access === "mine";
    return [{
      id, name: device.label, kind: desktop ? "desktop" : "cloud_sandbox",
      provider: device.provider, platform: device.platform, host: null,
      lastActiveAt: device.lastSeenAt, lastInteractedAt: null, online: device.availability === "online", selectable: false,
      unavailableCode: ownDesktop && device.availability === "offline" ? "offline" : null,
      unavailableReason: ownDesktop ? steps : desktop
        ? "This computer is shared with you, but it isn’t available to Cloud chats."
        : "This virtual computer isn’t available to Cloud chats.",
    }];
  });
  const rows = [...computers, ...inventoryRows];
  const refresh = () => {
    props.refresh();
    if (props.client.listRemoteDevices && !props.error) void devices.refetch({ cancelRefetch: false });
  };
  const openDevices = () => {
    const route = settingsNavigationFromPathname(window.location.hash.slice(1), "devices");
    setSetup(false);
    window.location.hash = route.to;
  };
  return <>
    <ComputerPicker computers={rows} remoteSessions={remoteSessions} selectedId={props.selectedId}
      onSelect={id => {
        if (props.pending || props.lockedReason) return;
        const target = registered.find(row => `registered:${row.computerId}` === id);
        if (target) {
          if (target.online && target.effectiveAccess !== "off") props.onRegistered?.({ id: target.computerId, label: target.label, registered: true });
          return;
        }
        if (computers.some(row => row.id === id && row.selectable)) props.onSelect(id);
      }}
      unbound={{ label: webSetup && props.label === "No computer" ? "Chat" : props.label, status: props.status, onClear: props.clear, reselect: props.reselect,
        empty: "No computers shared with Cloud chats. Choose Add computer for setup." }}
      onAddComputer={() => webSetup ? webSetup.open("desktop") : setSetup(true)} pending={props.pending} loading={props.loading} error={props.error}
      lockedReason={props.lockedReason} onRetry={props.refresh} onOpenChange={open => { setMenuOpen(open); if (open) props.refresh(); }} />
    <ComputerSetupDialog open={setup} onOpenChange={setSetup} setupInstructions={steps}
      onRegisterSandbox={supportsRegistration(props.client) ? () => { setSetup(false); setRegister(true); } : undefined}
      target={{ computers: rows, selectedId: props.selectedId, lockedReason: null, lockedCode: null, sandboxMode: null,
        refresh }}
      onOpenSandboxSettings={openDevices} onOpenDevicesSettings={isElectronRuntime() ? openDevices : undefined} />
    {register && supportsRegistration(props.client) ? <Suspense fallback={null}>
      <CloudSandboxDialog key={props.scope} client={props.client} org={props.org} onClose={() => { setRegister(false); refresh(); }} />
    </Suspense> : null}
  </>;
}
