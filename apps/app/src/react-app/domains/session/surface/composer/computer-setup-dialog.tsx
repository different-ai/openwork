import { computerFolderSchema } from "@openwork/types/den/computers";
import { LoaderCircle, Lock } from "lucide-react";
import { useCallback, useId, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PortalContainerContext } from "@/components/ui/portal-container";
import { Separator } from "@/components/ui/separator";
import { t } from "@/i18n";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { ComputerKindIcon } from "./computer-picker";
import { computerPickerRows, type ComputerPickerRow } from "./computer-picker-model";
import type { SessionComputerTarget } from "./use-session-computer";

type ComputerSetupDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  target: Pick<SessionComputerTarget, "refresh" | "computers" | "selectedId" | "lockedReason" | "lockedCode" | "sandboxMode">;
  setupInstructions?: string;
  onRegisterSandbox?: () => void;
  onAllowAccess?: (computerId: string, folder: string) => Promise<void>;
  onTurnOffSandbox?: () => Promise<"off" | "pending" | "required" | "busy">;
  onOpenSandboxSettings: () => void;
  onOpenDevicesSettings?: () => void;
  now?: number;
};

type AccessStep = { id: string; name: string; folder: string; error: "folder" | "access" | null };

function computerName(row: ComputerPickerRow) {
  return row.differentiator ? `${row.name} (${row.differentiator})` : row.name;
}

export function ComputerSetupDialog(props: ComputerSetupDialogProps): ReactNode {
  return props.open ? <OpenComputerSetupDialog {...props} /> : null;
}

function OpenComputerSetupDialog({ target, setupInstructions, onRegisterSandbox, onOpenChange, onAllowAccess, onTurnOffSandbox, onOpenSandboxSettings, onOpenDevicesSettings, now = Date.now() }: ComputerSetupDialogProps) {
  const [step, setStep] = useState<AccessStep | null>(null);
  const [copied, setCopied] = useState<{ id: string; name: string } | null>(null);
  const [copyFailedId, setCopyFailedId] = useState<string | null>(null);
  const [busy, setBusy] = useState<"access" | "sandbox" | null>(null);
  const [sandboxOutcome, setSandboxOutcome] = useState<"pending" | "busy" | "failed" | null>(null);
  const refreshed = useRef(false);
  const running = useRef(false);
  const returnToRow = useRef<string | null>(null);
  const folderId = useId();
  const folderInput = useRef<HTMLInputElement | null>(null);
  const { refresh } = target;
  const onOpen = useCallback((node: HTMLDivElement | null) => {
    if (!node || refreshed.current) return;
    refreshed.current = true;
    refresh();
  }, [refresh]);
  const focusFolder = useCallback((node: HTMLInputElement | null) => {
    folderInput.current = node;
    node?.focus();
  }, []);

  const rows = computerPickerRows({
    computers: target.computers,
    selectedId: target.selectedId,
    now,
    lockedReason: target.lockedReason,
    lockedCode: target.lockedCode,
  }).sections.setup;
  const canTurnOffSandbox = target.lockedCode === "local_sandbox";
  const sandboxRequired = target.lockedCode === "local_sandbox_required";
  const allowAccess = t("composer.computer_picker_allow_access");
  const openSettings = t("composer.computer_picker_open_settings");
  const checkAgain = t("composer.computer_setup_check_again");
  const askAdmin = t("composer.computer_setup_ask_admin");
  const copySteps = t("composer.computer_setup_copy_steps");
  const copiedLabel = t("composer.computer_setup_copied");

  const updateStep = (update: Partial<Pick<AccessStep, "folder" | "error">>) => {
    setStep(current => current ? { ...current, ...update } : current);
  };

  async function submitAccess(current: AccessStep) {
    if (running.current || !onAllowAccess) return;
    const folder = computerFolderSchema.safeParse(current.folder);
    if (!folder.success) {
      updateStep({ error: "folder" });
      folderInput.current?.focus();
      return;
    }
    running.current = true;
    setBusy("access");
    updateStep({ error: null });
    try {
      await onAllowAccess(current.id, folder.data);
      onOpenChange(false);
    } catch {
      updateStep({ error: "access" });
    } finally {
      running.current = false;
      setBusy(null);
    }
  }

  async function turnOffSandbox() {
    if (running.current || !onTurnOffSandbox || !canTurnOffSandbox) return;
    running.current = true;
    setBusy("sandbox");
    setSandboxOutcome(null);
    try {
      const outcome = await onTurnOffSandbox();
      if (outcome === "pending" || outcome === "busy") setSandboxOutcome(outcome);
    } catch {
      setSandboxOutcome("failed");
    } finally {
      running.current = false;
      setBusy(null);
    }
  }

  function rowAction(row: ComputerPickerRow) {
    const name = computerName(row);
    if (row.action === "allow_access" && onAllowAccess) {
      return { label: allowAccess, run: () => setStep({ id: row.id, name, folder: "/workspace", error: null }) };
    }
    if (row.action && onOpenDevicesSettings) return { label: openSettings, run: onOpenDevicesSettings };
    if (row.code === "connecting") return { label: checkAgain, run: refresh };
    const instruction = row.code === "organization_off"
      ? t("composer.computer_setup_admin_request", { computer: name })
      : row.reason;
    if (!instruction) return null;
    return {
      label: copied?.id === row.id ? copiedLabel : copySteps,
      run: async () => {
        const success = await navigator.clipboard?.writeText(instruction).then(() => true, () => false);
        if (success) {
          setCopied({ id: row.id, name });
          setCopyFailedId(null);
        } else {
          setCopied(current => current?.id === row.id ? null : current);
          setCopyFailedId(row.id);
        }
      },
    };
  }

  const sandboxReason = sandboxRequired ? target.lockedReason
    : target.sandboxMode === "only" ? t("composer.computer_setup_sandbox_only") : t("composer.computer_setup_sandbox_tools");
  const sandboxMessage = sandboxOutcome === "pending" ? t("composer.computer_picker_sandbox_off_pending")
    : sandboxOutcome === "busy" ? t("composer.computer_picker_busy") : null;
  const loadingIcon = busy ? <LoaderCircle aria-hidden size={16} strokeWidth={1.5} data-icon="inline-start" className="motion-safe:animate-spin" /> : null;

  return (
    <PortalContainerContext.Provider value={undefined}>
      <Dialog open onOpenChange={(open, details) => {
        if (running.current) details.cancel();
        else onOpenChange(open);
      }}>
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto max-lg:max-h-[calc(100dvh-2rem)]" showCloseButton={!step} data-testid="composer-computer-setup-dialog">
          <DialogHeader ref={onOpen} className="min-w-0 [overflow-wrap:anywhere]">
            <DialogTitle className={step ? undefined : "pe-8"}>{step ? t("composer.computer_picker_allow_title", { computer: step.name }) : t("composer.computer_setup_title")}</DialogTitle>
            <DialogDescription className={step ? undefined : "pe-8"}>{step ? t("composer.computer_picker_allow_body", { computer: step.name }) : t("composer.computer_setup_description")}</DialogDescription>
          </DialogHeader>
          {step ? (
            <PublicPart path="computers.setup.access" value={{ disabled: busy === "access" || !onAllowAccess }}>
            <form className="grid gap-4" onSubmit={event => { event.preventDefault(); void submitAccess(step); }}>
              <Field className="gap-2">
                <Label htmlFor={folderId}>{t("settings.devices.folder")}</Label>
                <Input
                  id={folderId}
                  ref={focusFolder}
                  data-testid="composer-computer-allow-folder"
                  value={step.folder}
                  onChange={event => updateStep({ folder: event.currentTarget.value, error: null })}
                  maxLength={1024}
                  readOnly={busy === "access"}
                  autoComplete="off"
                  aria-invalid={step.error === "folder" || undefined}
                  aria-describedby={step.error === "folder" ? `${folderId}-error` : undefined}
                />
                {step.error === "folder" ? <FieldError id={`${folderId}-error`}>{t("settings.devices.folder_invalid")}</FieldError> : null}
              </Field>
              {step.error === "access" ? <FieldError>{t("composer.computer_picker_allow_failed")}</FieldError> : null}
              <DialogFooter>
                <Button type="button" variant="outline" size="sm" aria-disabled={busy === "access" || undefined} onClick={() => {
                  if (running.current) return;
                  returnToRow.current = step.id;
                  setStep(null);
                }}>{t("composer.computer_setup_back")}</Button>
                <Button type="submit" size="sm" aria-label={`${allowAccess}: ${step.name}`} aria-disabled={busy === "access" || !onAllowAccess || undefined} aria-busy={busy === "access"}>{loadingIcon}{allowAccess}</Button>
              </DialogFooter>
            </form>
            </PublicPart>
          ) : (
            <>
              {canTurnOffSandbox || sandboxRequired ? (
                <PublicPart path="computers.sandbox.policy" value={{ required: sandboxRequired }}>
                <div className="flex items-start gap-2.5 text-sm text-muted-foreground" data-testid="composer-computer-setup-sandbox">
                  <Lock aria-hidden size={16} strokeWidth={1.5} className="mt-0.5 shrink-0" />
                  <div className="min-w-0 space-y-2">
                    <p>{sandboxReason}</p>
                    {sandboxRequired ? <p className="font-medium">{askAdmin}</p> : (
                      <>
                        <div className="flex flex-wrap items-center gap-2">
                          {onTurnOffSandbox ? <PublicPart path="computers.sandbox.turnOff" value={{ disabled: busy === "sandbox" }}>
                            <Button type="button" size="sm" aria-disabled={busy === "sandbox" || undefined} aria-busy={busy === "sandbox"} onClick={() => void turnOffSandbox()}>{loadingIcon}{t("composer.computer_setup_turn_off_sandbox")}</Button>
                          </PublicPart> : null}
                          <PublicPart path="computers.sandbox.settings" value={{ label: t("composer.computer_picker_sandbox_settings"), disabled: busy === "sandbox" }}>
                            {({ label }) => <Button type="button" variant="ghost" size="sm" aria-disabled={busy === "sandbox" || undefined} onClick={() => { if (!running.current) onOpenSandboxSettings(); }}>{label}</Button>}
                          </PublicPart>
                        </div>
                        {sandboxMessage ? <p role="status">{sandboxMessage}</p> : null}
                        {sandboxOutcome === "failed" ? <FieldError>{t("composer.computer_picker_sandbox_off_failed")}</FieldError> : null}
                      </>
                    )}
                  </div>
                </div>
                </PublicPart>
              ) : null}
              <div>
                {rows.length ? (
                  <ul className="divide-y divide-border">
                    {rows.map(row => {
                      const action = rowAction(row);
                      const reason = row.action === "allow_access" && !onAllowAccess
                        ? t("composer.computer_picker_hint_vm_not_allowed", { setting: t("settings.devices.run_work") })
                        : row.reason;
                      return (
                        <li key={row.id} className="space-y-1.5 py-3 first:pt-0 last:pb-0" data-testid="composer-computer-setup-row" data-computer-id={row.id} data-computer-code={row.code ?? ""}>
                          <PublicPart path="computers.setup.row" value={{ kind: row.kind }}>
                          <div className="flex items-center gap-2.5">
                            <ComputerKindIcon kind={row.kind} className="shrink-0 text-muted-foreground" />
                            <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                              <p className="text-sm font-medium">{row.name}{row.differentiatorKey ? <span className="ms-1.5 font-normal text-muted-foreground">{row.differentiatorKey}</span> : null}</p>
                              <p className="flex items-center gap-1.5 text-xs text-muted-foreground"><span aria-hidden className="size-1.5 shrink-0 rounded-full bg-current" />{row.status}</p>
                            </div>
                            {action ? <PublicPart path="computers.setup.row.control" value={{ disabled: busy !== null }}>
                              <Button type="button" variant="outline" size="sm" aria-label={`${action.label}: ${computerName(row)}`} aria-disabled={busy !== null || undefined} ref={node => {
                                if (node && returnToRow.current === row.id) {
                                  returnToRow.current = null;
                                  node.focus();
                                }
                              }} onClick={() => { if (!running.current) void action.run(); }}>{action.label}</Button>
                            </PublicPart> : null}
                          </div>
                          {reason ? <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">{reason}</p> : null}
                          {row.code === "organization_off" ? <p className="text-sm font-medium text-muted-foreground">{askAdmin}</p> : null}
                          {copyFailedId === row.id ? <FieldError>{t("composer.computer_setup_copy_failed")}</FieldError> : null}
                          </PublicPart>
                        </li>
                      );
                    })}
                  </ul>
                ) : <PublicPart path="computers.setup.empty" value={{ label: t("composer.computer_setup_empty") }}>
                  {({ label }) => <p className="text-sm text-muted-foreground">{label}</p>}
                </PublicPart>}
                <p className="sr-only" aria-live="polite">{copied ? `${copiedLabel}: ${copied.name}` : null}</p>
              </div>
              <div className="space-y-3">
                <Separator />
                <PublicPart path="computers.setup.instructions" value={{}}>
                  <div className="space-y-1.5">
                    <PublicPart path="computers.setup.instructions.heading" value={{ label: t("composer.computer_setup_add_heading") }}>
                      {({ label }) => <h3 className="text-sm font-medium">{label}</h3>}
                    </PublicPart>
                    <p className="text-sm text-muted-foreground">{setupInstructions ?? t("composer.computer_setup_add_body")}</p>
                  </div>
                </PublicPart>
                <div className="flex flex-wrap items-center gap-2">
                  {onRegisterSandbox ? <PublicPart path="computers.setup.register" value={{ disabled: busy !== null }}>
                    <Button type="button" variant="outline" size="sm" disabled={busy !== null} onClick={onRegisterSandbox}>Register sandbox</Button>
                  </PublicPart> : null}
                  {onOpenDevicesSettings ? <PublicPart path="computers.setup.devices" value={{ label: t("composer.computer_setup_open_devices"), disabled: busy !== null }}>
                    {({ label }) => <Button type="button" variant="outline" size="sm" aria-disabled={busy !== null || undefined} onClick={() => { if (!running.current) onOpenDevicesSettings(); }}>{label}</Button>}
                  </PublicPart> : null}
                  <PublicPart path="computers.setup.refresh" value={{ label: checkAgain, disabled: busy !== null }}>
                    {({ label }) => <Button type="button" variant="ghost" size="sm" aria-disabled={busy !== null || undefined} onClick={() => { if (!running.current) refresh(); }}>{label}</Button>}
                  </PublicPart>
                </div>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </PortalContainerContext.Provider>
  );
}
