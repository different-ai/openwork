import { createContext, useCallback, useContext, useMemo, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useLocation, useNavigate } from "react-router";
import { create } from "zustand";
import { cn } from "@/lib/utils";
import { settingsNavigationFromPathname, workspaceSettingsRoute } from "@/react-app/shell/workspace-routes";
import { ComputerPicker } from "./computer-picker";
import type { SessionComputerTarget } from "./use-session-computer";

type ComputerHeader = { slot: string; connection?: "connected" | "disconnected"; workspaceId?: string };
const ComputerHeaderContext = createContext<ComputerHeader | null>(null);

const useComputerHeaderStore = create<{
  nodes: ReadonlyMap<string, HTMLSpanElement>;
  filled: ReadonlyMap<string, HTMLSpanElement>;
}>(() => ({ nodes: new Map(), filled: new Map() }));

function registerHeaderElement(field: "nodes" | "filled", slot: string, node: HTMLSpanElement) {
  useComputerHeaderStore.setState((state) => {
    if (state[field].get(slot) === node) return state;
    return { [field]: new Map(state[field]).set(slot, node) };
  });
  return () => useComputerHeaderStore.setState((state) => {
    if (state[field].get(slot) !== node) return state;
    const elements = new Map(state[field]);
    elements.delete(slot);
    return { [field]: elements };
  });
}

export function ComputerHeaderProvider(props: { slot: string; connection?: "connected" | "disconnected"; workspaceId?: string; children: ReactNode }): ReactNode {
  const { slot, connection, workspaceId, children } = props;
  const value = useMemo(() => ({ slot, connection, workspaceId }), [slot, connection, workspaceId]);
  return <ComputerHeaderContext.Provider value={value}>{children}</ComputerHeaderContext.Provider>;
}

export function SessionHeaderComputerSlot(props: { slot: string; className?: string }): ReactNode {
  const { slot, className } = props;
  const registerSlot = useCallback((node: HTMLSpanElement | null) => {
    if (node) return registerHeaderElement("nodes", slot, node);
  }, [slot]);
  return <span ref={registerSlot} className={cn("inline-flex shrink-0 empty:hidden", className)} data-session-header-computer-slot={slot} />;
}

export function useComputerHeaderFilled(slot: string): boolean {
  return useComputerHeaderStore((state) => state.filled.has(slot));
}

export function SessionHeaderComputerPicker(props: { target: SessionComputerTarget }): ReactNode {
  const header = useContext(ComputerHeaderContext);
  const node = useComputerHeaderStore((state) => header ? state.nodes.get(header.slot) : undefined);
  if (!header || !node || !props.target.visible) return null;
  return createPortal(<PortaledComputerPicker header={header} target={props.target} />, node);
}

function PortaledComputerPicker({ header, target }: { header: ComputerHeader; target: SessionComputerTarget }) {
  const { slot, connection, workspaceId } = header;
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const markFilled = useCallback((node: HTMLSpanElement | null) => {
    if (node) return registerHeaderElement("filled", slot, node);
  }, [slot]);
  const openSettings = (tab: "permissions" | "devices") => {
    const { to, state } = settingsNavigationFromPathname(pathname, tab);
    void navigate(workspaceId ? workspaceSettingsRoute(workspaceId, tab) : to, { state });
  };
  return (
    <span ref={markFilled} className="inline-flex">
      <ComputerPicker
        computers={target.computers}
        selectedId={target.selectedId}
        onSelect={target.select}
        loading={target.loading}
        error={target.error}
        onRetry={target.refresh}
        pending={target.pending}
        lockedReason={target.lockedReason}
        lockedCode={target.lockedCode}
        connection={connection}
        onOpenChange={(open) => { if (open) target.refresh(); }}
        onOpenSandboxSettings={() => openSettings("permissions")}
        onOpenDevicesSettings={() => openSettings("devices")}
      />
    </span>
  );
}
