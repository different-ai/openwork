import { createContext, use, useCallback, useId, useRef, useState, type ComponentType, type ReactNode } from "react";
import type { ModuleAction, ModuleTarget, ModuleView } from "@openwork/types/modules";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";

import { actionId, placementId } from "./manifest-ui";
import { performAction } from "./actions";
import { moduleInstance, useModules } from "./runtime";

type ModuleControlsProps = {
  surface: "composer" | "library" | "artifacts";
  only?: string;
  buttons?: string[];
  sectionTitle?: string;
  section?: string;
  draft?: string;
  insert?: (text: string) => void;
  send?: (text: string) => Promise<void>;
  disabled?: boolean;
  scope?: string;
};

export type ModuleCommand = {
  id: string;
  provider: { id: string; kind: "extension" };
  confirmsInApp: boolean;
  label: string;
  description: string;
  kind: "command";
  sideEffect: "mutation" | "external";
  effects: { data: "write" | "none"; ui: "none" | "layout"; external: boolean };
  requiresArgs: boolean;
  args: { name: string; type: "string"; required: boolean; description: string }[];
  disabled: boolean;
  targetRef: { current: HTMLButtonElement | null };
  execute: (args: unknown) => Promise<{ text: string }>;
};

export const ModuleCommandSlot = createContext<ComponentType<{ command: ModuleCommand }> | null>(null);

type ModuleButtonProps = Pick<ModuleControlsProps, "draft" | "insert" | "send" | "disabled" | "sectionTitle"> &
  Pick<ReturnType<typeof useModules>, "run" | "setLayout"> & {
    module: ModuleView;
    action: ModuleAction;
    slot: string;
    publicId: string;
  };

type Confirmation = {
  message: string;
  resolve: (allowed: boolean) => void;
};

const unavailable = "This module action is no longer available here.";
const maxTextLength = 16_384;
const paneSelector = "[data-workbench-pane]";
const paneFocusAttribute = "data-workbench-pane-focused";

function actionsFor(module: ModuleView, { surface, buttons }: ModuleControlsProps) {
  if (surface === "artifacts") {
    return module.actions.filter((action) => action.kind === "layout" && !module.placements?.some(p => p.action === action.id));
  }
  const ids = (surface === "library" ? buttons : module.surfaces?.composer?.buttons) ?? [];
  return ids.flatMap((id) => module.actions.filter((action) => action.id === id));
}

function needsText(action: ModuleAction) {
  return action.input === "text" || ((action.kind === "insert" || action.kind === "send") &&
    action.input === undefined && action.text === undefined);
}

function blockedReason({ action, draft, insert, send, disabled }: ModuleButtonProps) {
  if (disabled) return "Module actions are paused here.";
  if (action.input === "draft" && draft === undefined) return "There is no composer draft here.";
  if ((action.kind === "insert" || action.result === "insert") && !insert) return "Text cannot be inserted here.";
  if (action.kind === "send" && !send) return "Messages cannot be sent from here.";
  return null;
}

function argumentText(args: unknown, required: boolean) {
  if (!required && args == null) return undefined;
  if (args && typeof args === "object" && !Array.isArray(args)) {
    const keys = Object.keys(args);
    if (!required && keys.length === 0) return undefined;
    if (required && keys.length === 1 && keys[0] === "text" && "text" in args &&
      typeof args.text === "string" && args.text.trim() && args.text.length <= maxTextLength) return args.text;
  }
  throw new Error(required ? "Enter text for this action (up to 16,384 characters)." : "This action takes no text argument.");
}

function ModuleButton(props: ModuleButtonProps) {
  const { module, action, slot } = props;
  const Register = use(ModuleCommandSlot);
  const { current: granted } = useModules();
  const instance = useId();
  const id = `module.${module.id}.${action.id}.${slot}.${instance.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
  const button = useRef<HTMLButtonElement>(null);
  const latest = useRef(props);
  const pending = useRef<Confirmation | null>(null);
  const inFlight = useRef(false);
  const focusEpoch = useRef(0);
  const [focused, setFocused] = useState(true);
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState("");
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [outcome, setOutcome] = useState<{ text: string; error: boolean } | null>(null);
  const input = needsText(action);
  const blocked = blockedReason(props);
  const external = action.kind === "send" || action.kind === "run";
  const reviewsText = action.kind === "send" || action.input === "draft";
  const location = slot === "toolbar" ? "Composer toolbar" : slot === "composer" ? "Composer" :
    slot === "library" ? `Library · ${props.sectionTitle}` : "Artifacts";

  latest.current = props;

  function settle(allowed: boolean) {
    const request = pending.current;
    pending.current = null;
    setConfirmation(null);
    request?.resolve(allowed);
  }

  const attach = useCallback((node: HTMLButtonElement | null) => {
    button.current = node;
    if (!node) return;
    const pane = node.closest(paneSelector);
    const update = () => setFocused(!pane || pane.getAttribute(paneFocusAttribute) === "true");
    const observer = new MutationObserver(() => {
      focusEpoch.current += 1;
      update();
    });
    if (pane) observer.observe(pane, { attributes: true, attributeFilter: [paneFocusAttribute] });
    update();
    return () => {
      observer.disconnect();
      button.current = null;
      pending.current?.resolve(false);
      pending.current = null;
    };
  }, []);

  const targetCurrent = (agent: boolean) => {
    const target = button.current;
    if (!granted() || !target?.isConnected || target.closest("[hidden], [inert]")) return false;
    const pane = target.closest(paneSelector);
    return !agent || !pane || pane.getAttribute(paneFocusAttribute) === "true";
  };

  async function execute(args: unknown, agent: boolean) {
    const start = latest.current;
    if (!targetCurrent(true) || start.module !== module) throw new Error(unavailable);
    const reason = blockedReason(start);
    if (reason) throw new Error(reason);
    if (inFlight.current) throw new Error("This module action is already running.");
    const supplied = argumentText(args, needsText(start.action));
    if (agent && supplied !== undefined) setText(supplied);
    inFlight.current = true;
    setBusy(true);
    setOutcome(null);
    let sent = false;
    const startedFocus = focusEpoch.current;
    const current = () => latest.current.module === start.module && (
      sent ? targetCurrent(false) : targetCurrent(true) && focusEpoch.current === startedFocus && !blockedReason(latest.current)
    );
    try {
      const result = await performAction(start.module, start.action, {
        draft: start.draft,
        insert: start.insert ? (value) => latest.current.insert?.(value) : undefined,
        send: start.send ? async (value) => {
          const send = latest.current.send;
          if (!send) throw new Error(unavailable);
          sent = true;
          await send(value);
        } : undefined,
        run: (moduleId, actionId, value) => latest.current.run(moduleId, actionId, value),
        setLayout: (layout) => latest.current.setLayout(layout),
        confirm: (message) => new Promise<boolean>((resolve) => {
          if (!current()) { resolve(false); return; }
          const request = { message, resolve };
          pending.current = request;
          setConfirmation(request);
        }),
        current,
      }, supplied);
      if (targetCurrent(false) && latest.current.module === start.module) {
        setOutcome({ text: start.action.result === "insert" && result ? "Inserted text into the composer." : result || "Finished.", error: false });
      }
      return { text: result };
    } catch (error) {
      if (targetCurrent(false) && latest.current.module === start.module) {
        setOutcome({ text: error instanceof Error ? error.message : "This action failed. Try again.", error: true });
      }
      throw error;
    } finally {
      inFlight.current = false;
      if (button.current) setBusy(false);
    }
  }

  const command: ModuleCommand = {
    id,
    provider: { id: module.id, kind: "extension" },
    confirmsInApp: reviewsText,
    label: action.title,
    description: [
      `${location} · ${module.name}.`,
      action.description,
      !focused && "Focus this chat pane to make the action available.",
      blocked,
      reviewsText && "OpenWork asks the user to review the exact text before the action runs.",
    ].filter(Boolean).join(" "),
    kind: "command",
    sideEffect: external ? "external" : "mutation",
    effects: { data: action.kind === "layout" ? "none" : "write", ui: action.kind === "layout" ? "layout" : "none", external },
    requiresArgs: input,
    args: input ? [{ name: "text", type: "string", required: true, description: "Text to use for this action." }] : [],
    disabled: !!blocked || busy || !focused,
    targetRef: button,
    execute: (args) => execute(args, true),
  };

  return (
    <span className="inline-flex min-w-0 max-w-full flex-wrap items-center gap-1.5 align-middle">
      {Register && <Register command={command} />}
      {input && <Textarea
        aria-label={`Text for ${action.title}`}
        placeholder="Enter text"
        maxLength={maxTextLength}
        value={text}
        disabled={!!blocked || busy}
        onChange={(event) => setText(event.target.value)}
        className="min-h-8 w-40 max-w-full py-1.5"
      />}
      <Button
        ref={attach}
        data-module-action={id}
        data-public-ui={props.publicId}
        type="button"
        size="sm"
        variant="ghost"
        className="max-w-full"
        disabled={!!blocked || busy || (input && !text.trim())}
        aria-busy={busy}
        title={blocked ?? action.description}
        onClick={() => void execute(input ? { text } : undefined, false).catch(() => undefined)}
      >
        <bdi className="truncate">{action.title}</bdi>
      </Button>
      {blocked && <span className="text-xs text-muted-foreground">{blocked}</span>}
      {outcome && <span
        role={outcome.error ? "alert" : "status"}
        className={!outcome.error && (action.kind === "layout" || action.kind === "insert" || action.result === "insert")
          ? "sr-only" : `w-full max-h-40 overflow-auto whitespace-pre-wrap wrap-anywhere text-xs ${outcome.error ? "text-destructive" : "text-muted-foreground"}`}
      >{outcome.text}</span>}
      {confirmation && <AlertDialog open onOpenChange={(open) => { if (!open) settle(false); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{action.title}</AlertDialogTitle>
            <AlertDialogDescription className="max-h-[50dvh] overflow-y-auto whitespace-pre-wrap wrap-anywhere">
              {confirmation.message}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel type="button" size="sm">Cancel</AlertDialogCancel>
            <AlertDialogAction type="button" size="sm" onClick={() => settle(!blocked)}>
              {action.kind === "send" ? "Send message" : action.kind === "local" ? "Use draft" : "Share draft"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>}
    </span>
  );
}

export function ModuleControls(props: ModuleControlsProps) {
  const runtime = useModules();
  const { modules, run, setLayout } = runtime;
  const { surface: slot, only, scope } = props;
  const buttons = modules.flatMap((module) => only && module.id !== only ? [] :
    actionsFor(module, props).map((action) => <ModuleButton
      key={JSON.stringify([moduleInstance(runtime, module.id), scope, slot, module.id, action.id])}
      {...props}
      slot={slot}
      publicId={actionId(module, action.id, props.section ?? slot)}
      module={module}
      action={action}
      run={run}
      setLayout={setLayout}
    />));
  return buttons.length ? <>{buttons}</> : null;
}

export function ModuleSlot({ target, active, children, ...props }: ModuleControlsProps & {
  target: ModuleTarget; active: boolean; children: ReactNode;
}) {
  const runtime = useModules();
  const { modules, run, setLayout } = runtime;
  if (!active || !modules.length) return children;
  const before: ReactNode[] = [];
  const after: ReactNode[] = [];
  let replacement: ReactNode;
  for (const module of modules) {
    for (const [index, item] of (module.placements ?? []).entries()) {
      if (item.target !== target) continue;
      const action = module.actions.find(entry => entry.id === item.action);
      if (!action) continue;
      const button = <span key={JSON.stringify([moduleInstance(runtime, module.id), props.scope, module.id, index])} data-composer-module-controls className="contents">
        <ModuleButton {...props} publicId={placementId(module, index)} module={module} action={action} run={run} setLayout={setLayout}
          slot={props.surface === "composer" ? "toolbar" : props.surface} />
      </span>;
      if (item.position === "before") before.push(button);
      else if (item.position === "after") after.push(button);
      else replacement ??= button;
    }
  }
  if (!before.length && !after.length && !replacement) return children;
  return <>{before}{replacement ?? children}{after}</>;
}
