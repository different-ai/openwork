import { LOCAL_SANDBOX_ID, THIS_COMPUTER_ID } from "@openwork/types/computer-picker";
import { computerFolderSchema } from "@openwork/types/den/computers";
import { LoaderCircle } from "lucide-react";
import { createContext, useCallback, useContext, useId, useMemo, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useLocation, useNavigate } from "react-router";
import { create } from "zustand";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PortalContainerContext } from "@/components/ui/portal-container";
import { toast } from "@/components/ui/sonner";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { useAllowComputerAccess } from "@/react-app/kernel/computer-access";
import { settingsNavigationFromPathname, workspaceSettingsRoute } from "@/react-app/shell/workspace-routes";
import { ComputerPicker } from "./computer-picker";
import { computerPickerRows } from "./computer-picker-model";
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

type DialogComputer = { id: string; name: string };
type AllowDialog = DialogComputer & { kind: "allow_access"; folder: string; error: "folder" | "access" | null };
type ComputerDialog = (DialogComputer & { kind: "sandbox_off" }) | AllowDialog;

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
  const [dialog, setDialog] = useState<ComputerDialog | null>(null);
  const [busy, setBusy] = useState(false);
  const actionRunning = useRef(false);
  const folderId = useId();
  const folderInput = useRef<HTMLInputElement>(null);
  const sandboxCancel = useRef<HTMLButtonElement>(null);
  const picker = useRef<HTMLSpanElement>(null);
  const markFilled = useCallback((node: HTMLSpanElement | null) => {
    picker.current = node;
    if (!node) return;
    const unregister = registerHeaderElement("filled", slot, node);
    return () => { picker.current = null; unregister(); };
  }, [slot]);
  const returnFocus = () => picker.current?.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]') ?? true;
  const openSettings = (tab: "permissions" | "devices") => {
    const { to, state } = settingsNavigationFromPathname(pathname, tab);
    void navigate(workspaceId ? workspaceSettingsRoute(workspaceId, tab) : to, { state });
  };
  const openDialog = (kind: ComputerDialog["kind"], id: string) => {
    if (actionRunning.current) return;
    const rows = computerPickerRows({ computers: target.computers, selectedId: target.selectedId, now: Date.now() });
    const row = rows.recent.find((computer) => computer.id === id) ?? rows.inactive.find((computer) => computer.id === id);
    const name = row?.differentiator ? `${row.name} (${row.differentiator})` : row?.name ?? t("composer.computer_picker_other_computer");
    setDialog(kind === "allow_access" ? { kind, id, name, folder: "/workspace", error: null } : { kind, id, name });
  };
  const updateAllowDialog = (update: Partial<Pick<AllowDialog, "folder" | "error">>) => {
    setDialog((current) => current?.kind === "allow_access" ? { ...current, ...update } : current);
  };
  const onDialogOpenChange: NonNullable<ComponentProps<typeof Dialog>["onOpenChange"]> = (open, details) => {
    if (open) return;
    if (actionRunning.current) details.cancel();
    else setDialog(null);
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
      setDialog(null);
    }
  }
  async function allowAccess({ id, name, folder }: AllowDialog) {
    if (actionRunning.current || !allow) return;
    const parsed = computerFolderSchema.safeParse(folder);
    if (!parsed.success) {
      updateAllowDialog({ error: "folder" });
      folderInput.current?.focus();
      return;
    }
    actionRunning.current = true;
    setBusy(true);
    updateAllowDialog({ error: null });
    try {
      await allow(id, parsed.data);
      if (!(await target.refreshAndSelect(id))) toast(t("composer.computer_picker_allow_pick_again", { computer: name }));
      setDialog(null);
    } catch {
      updateAllowDialog({ error: "access" });
    } finally {
      actionRunning.current = false;
      setBusy(false);
    }
  }
  const sandboxDialog = dialog?.kind === "sandbox_off" ? dialog : null;
  const allowDialog = dialog?.kind === "allow_access" ? dialog : null;
  const cancelLabel = t("common.cancel");
  const loadingIcon = busy ? <LoaderCircle aria-hidden="true" data-icon="inline-start" className="motion-safe:animate-spin" /> : null;
  return (
    <>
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
          onSwitchFromSandbox={(id) => openDialog("sandbox_off", id)}
          onAllowAccess={allow ? (id) => openDialog("allow_access", id) : undefined}
        />
      </span>
      <AlertDialog open={sandboxDialog !== null} onOpenChange={onDialogOpenChange}>
        <AlertDialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto" initialFocus={sandboxCancel} finalFocus={returnFocus} data-testid="composer-computer-sandbox-off-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>{t("composer.computer_picker_sandbox_off_title")}</AlertDialogTitle>
            <AlertDialogDescription className="min-w-0 [overflow-wrap:anywhere]">{sandboxDialog ? sandboxOffBody(sandboxDialog) : null}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel ref={sandboxCancel} aria-disabled={busy || undefined}>{cancelLabel}</AlertDialogCancel>
            <AlertDialogAction aria-disabled={busy || target.lockedCode !== "local_sandbox" || undefined} aria-busy={busy} onClick={() => { if (sandboxDialog) void switchFromSandbox(sandboxDialog.id); }}>
              {loadingIcon}{t("composer.computer_picker_sandbox_off_confirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <PortalContainerContext.Provider value={undefined}>
        <Dialog open={allowDialog !== null} onOpenChange={onDialogOpenChange}>
          <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto" showCloseButton={false} initialFocus={folderInput} finalFocus={returnFocus} data-testid="composer-computer-allow-dialog">
            <DialogHeader className="min-w-0 [overflow-wrap:anywhere]">
              <DialogTitle>{allowDialog ? t("composer.computer_picker_allow_title", { computer: allowDialog.name }) : null}</DialogTitle>
              <DialogDescription>{allowDialog ? t("composer.computer_picker_allow_body", { computer: allowDialog.name }) : null}</DialogDescription>
            </DialogHeader>
            <form className="grid gap-4" onSubmit={(event) => { event.preventDefault(); if (allowDialog) void allowAccess(allowDialog); }}>
              <Field className="gap-2">
                <Label htmlFor={folderId}>{t("settings.devices.folder")}</Label>
                <Input
                  id={folderId}
                  ref={folderInput}
                  data-testid="composer-computer-allow-folder"
                  value={allowDialog?.folder ?? ""}
                  onChange={(event) => updateAllowDialog({ folder: event.currentTarget.value, error: null })}
                  maxLength={1024}
                  readOnly={busy}
                  autoComplete="off"
                  aria-invalid={allowDialog?.error === "folder" || undefined}
                  aria-describedby={allowDialog?.error === "folder" ? `${folderId}-error` : undefined}
                />
                {allowDialog?.error === "folder" ? <FieldError id={`${folderId}-error`}>{t("settings.devices.folder_invalid")}</FieldError> : null}
              </Field>
              {allowDialog?.error === "access" ? <FieldError>{t("composer.computer_picker_allow_failed")}</FieldError> : null}
              <DialogFooter>
                <DialogClose aria-disabled={busy || undefined} render={<Button type="button" variant="outline" />}>{cancelLabel}</DialogClose>
                <Button type="submit" aria-disabled={busy || !allow || undefined} aria-busy={busy}>{loadingIcon}{t("composer.computer_picker_allow_access")}</Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      </PortalContainerContext.Provider>
    </>
  );
}
