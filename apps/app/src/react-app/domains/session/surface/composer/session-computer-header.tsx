import { LOCAL_SANDBOX_ID, THIS_COMPUTER_ID } from "@openwork/types/computer-picker";
import { LoaderCircle } from "lucide-react";
import { createContext, useCallback, useContext, useMemo, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useLocation, useNavigate } from "react-router";
import { create } from "zustand";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { toast } from "@/components/ui/sonner";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { useAllowComputerAccess } from "@/react-app/kernel/computer-access";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { settingsNavigationFromPathname, workspaceSettingsRoute } from "@/react-app/shell/workspace-routes";
import { ComputerPicker } from "./computer-picker";
import { computerPickerRows } from "./computer-picker-model";
import { ComputerSetupDialog } from "./computer-setup-dialog";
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

export function SessionHeaderComputerContent({ children }: { children: ReactNode }): ReactNode {
  const header = useContext(ComputerHeaderContext);
  const slot = header?.slot;
  const node = useComputerHeaderStore(state => slot ? state.nodes.get(slot) : undefined);
  const register = useCallback((element: HTMLSpanElement | null) => {
    if (element && slot) return registerHeaderElement("filled", slot, element);
  }, [slot]);
  if (!node || !children) return null;
  return createPortal(<span className="titlebar-no-drag inline-flex min-w-0" ref={register}>{children}</span>, node);
}

export function SessionHeaderComputerPicker(props: { target: SessionComputerTarget }): ReactNode {
  const header = useContext(ComputerHeaderContext);
  const node = useComputerHeaderStore((state) => header ? state.nodes.get(header.slot) : undefined);
  if (!header || !node || !props.target.visible) return null;
  return createPortal(<PortaledComputerPicker header={header} target={props.target} />, node);
}

type DialogComputer = { id: string; name: string };

function sandboxOffBody({ id, name }: DialogComputer) {
  if (id === THIS_COMPUTER_ID) return t("composer.computer_picker_sandbox_off_body_this");
  if (id === LOCAL_SANDBOX_ID) return t("composer.computer_picker_sandbox_off_body_local");
  return t("composer.computer_picker_sandbox_off_body", { computer: name });
}

function PortaledComputerPicker({ header, target }: { header: ComputerHeader; target: SessionComputerTarget }) {
  const { slot, connection, workspaceId } = header;
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const allow = useAllowComputerAccess();
  const [sandboxDialog, setSandboxDialog] = useState<DialogComputer | null>(null);
  const [setupOpen, setSetupOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const actionRunning = useRef(false);
  const sandboxCancel = useRef<HTMLButtonElement>(null);
  const picker = useRef<HTMLSpanElement>(null);
  const markFilled = useCallback((node: HTMLSpanElement | null) => {
    picker.current = node;
    if (!node) return;
    const unregister = registerHeaderElement("filled", slot, node);
    return () => { picker.current = null; unregister(); };
  }, [slot]);
  const pickerTrigger = () => picker.current?.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]');
  const returnFocus = () => pickerTrigger() ?? true;
  const onSetupOpenChange = (open: boolean) => {
    setSetupOpen(open);
    if (!open) requestAnimationFrame(() => pickerTrigger()?.focus({ preventScroll: true }));
  };
  const openSettings = (tab: "permissions" | "devices") => {
    const { to, state } = settingsNavigationFromPathname(pathname, tab);
    void navigate(workspaceId ? workspaceSettingsRoute(workspaceId, tab) : to, { state });
  };
  const openSetupSettings = (tab: "permissions" | "devices") => {
    setSetupOpen(false);
    openSettings(tab);
  };
  const computerName = (id: string) => {
    const rows = computerPickerRows({ computers: target.computers, selectedId: target.selectedId, now: Date.now() });
    const row = rows.recent.find((computer) => computer.id === id) ?? rows.inactive.find((computer) => computer.id === id);
    return row?.differentiator ? `${row.name} (${row.differentiator})` : row?.name ?? t("composer.computer_picker_other_computer");
  };
  const onDialogOpenChange: NonNullable<ComponentProps<typeof AlertDialog>["onOpenChange"]> = (open, details) => {
    if (open) return;
    if (actionRunning.current) details.cancel();
    else setSandboxDialog(null);
  };
  async function switchFromSandbox(id: string) {
    if (actionRunning.current || target.lockedCode !== "local_sandbox") return;
    actionRunning.current = true;
    setBusy(true);
    try {
      const outcome = await target.switchFromSandbox(id);
      switch (outcome) {
        case "busy": toast(t("composer.computer_picker_busy")); break;
        case "required": toast(t("composer.computer_picker_lock_sandbox_required_detail")); break;
        case "pending": toast(t("composer.computer_picker_sandbox_off_pending")); break;
        case "off": toast(t("composer.computer_picker_sandbox_off_pick_again")); break;
        case "switched": break;
      }
    } catch {
      toast.error(t("composer.computer_picker_sandbox_off_failed"));
    } finally {
      actionRunning.current = false;
      setBusy(false);
      setSandboxDialog(null);
    }
  }
  const allowAccess = allow ? async (id: string, folder: string) => {
    await allow(id, folder);
    if (!(await target.refreshAndSelect(id))) {
      toast(t("composer.computer_picker_allow_pick_again", { computer: computerName(id) }));
    }
  } : undefined;
  const cancelLabel = t("common.cancel");
  const exitDisabled = busy || target.lockedCode !== "local_sandbox";
  const loadingIcon = busy ? <LoaderCircle aria-hidden="true" data-icon="inline-start" className="motion-safe:animate-spin" /> : null;
  return (
    <>
      <span ref={markFilled} className="inline-flex">
        <ComputerPicker
          computers={target.computers}
          selectedId={target.selectedId}
          onSelect={target.select}
          onAccess={target.setAccess}
          loading={target.loading}
          error={target.error}
          onRetry={target.refresh}
          pending={target.pending}
          lockedReason={target.lockedReason}
          lockedCode={target.lockedCode}
          connection={connection}
          onOpenChange={(open) => { if (open) target.refresh(); }}
          onOpenSandboxSettings={() => openSettings("permissions")}
          onSwitchFromSandbox={(id) => { if (!actionRunning.current) setSandboxDialog({ id, name: computerName(id) }); }}
          onAddComputer={() => setSetupOpen(true)}
        />
      </span>
      <AlertDialog open={sandboxDialog !== null} onOpenChange={onDialogOpenChange}>
        <AlertDialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto" initialFocus={sandboxCancel} finalFocus={returnFocus} data-testid="composer-computer-sandbox-off-dialog">
          <PublicPart path="computers.sandbox.exit" value={{ disabled: exitDisabled }}>
            <AlertDialogHeader>
              <AlertDialogTitle>{t("composer.computer_picker_sandbox_off_title")}</AlertDialogTitle>
              <AlertDialogDescription className="min-w-0 [overflow-wrap:anywhere]">{sandboxDialog ? sandboxOffBody(sandboxDialog) : null}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel ref={sandboxCancel} aria-disabled={busy || undefined}>{cancelLabel}</AlertDialogCancel>
              <AlertDialogAction aria-disabled={exitDisabled || undefined} aria-busy={busy} onClick={() => { if (sandboxDialog) void switchFromSandbox(sandboxDialog.id); }}>
                {loadingIcon}{t("composer.computer_picker_sandbox_off_confirm")}
              </AlertDialogAction>
            </AlertDialogFooter>
          </PublicPart>
        </AlertDialogContent>
      </AlertDialog>
      <ComputerSetupDialog
        open={setupOpen}
        onOpenChange={onSetupOpenChange}
        target={target}
        onAllowAccess={allowAccess}
        onTurnOffSandbox={target.turnOffSandbox}
        onOpenSandboxSettings={() => openSetupSettings("permissions")}
        onOpenDevicesSettings={() => openSetupSettings("devices")}
      />
    </>
  );
}
