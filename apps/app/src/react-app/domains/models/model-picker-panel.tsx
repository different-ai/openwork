import * as React from "react";
import { FAST_DEFAULT_VARIANT } from "@openwork/types/cloud-model-fast";
import { Check, ChevronLeft, ChevronRight, Plus } from "lucide-react";
import type { ModelOption, ModelRef, PersistentTurn } from "@/app/types";
import { FAST_PRICING_WARNING, nativeGatewayTurn, currentPersistentTurn, getModelBehaviorControls, getModelBehaviorSelection, persistentMatches, persistentOption, persistentUnavailable } from "@/app/lib/model-behavior";
import { InstalledBehavior, InstalledBehaviors } from "@/react-app/kernel/modules/installed-behavior";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { fastModeShortcutLabel } from "@/react-app/shell/fast-mode-shortcut";
import { resolveThinkingModeShortcutOs, thinkingModeShortcutLabel } from "@/react-app/shell/thinking-mode-shortcut";
import { ModelPickerList } from "./model-picker-list";
import { managesOwnBehavior, type ModelPickerCatalogState, type RetainedModelSelection } from "./model-catalog";

const chordClass = "hidden shrink-0 rounded border border-border/70 bg-muted/40 px-1.5 py-0.5 font-sans text-xs leading-none text-muted-foreground sm:inline-flex";

export function ModelPickerFooter({ effortButtonRef, effortLabel, effortShortcut, canChangeEffort, onOpenEffort, fast, onConnectProvider }: {
  effortButtonRef?: React.Ref<HTMLButtonElement>;
  effortLabel: string;
  effortShortcut: string;
  canChangeEffort: boolean;
  onOpenEffort: () => void;
  fast?: { on: boolean; shortcut: string; disabled: boolean; onToggle: () => void };
  onConnectProvider?: () => void;
}) {
  if (!canChangeEffort && !fast && !onConnectProvider) return null;
  return <PublicPart path="models.picker.footer" value={{ canConnect: Boolean(onConnectProvider), canChangeEffort, hasFast: Boolean(fast) }}>
    <div className="border-t border-border p-1.5" data-testid="model-behavior-rows">
      {canChangeEffort ? <PublicPart path="models.picker.footer.effort" value={{ label: "Effort", Icon: ChevronRight, disabled: false }}>
        {({ label, Icon, disabled }) => <button ref={effortButtonRef} type="button" data-testid="model-effort" disabled={disabled} onClick={onOpenEffort}
          className="flex h-9 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 text-left text-sm hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:hover:bg-transparent">
          <span className="min-w-0 flex-1">{label}</span>
          <span className="max-w-32 truncate text-muted-foreground">{effortLabel}</span>
          {effortShortcut && <kbd className={chordClass}>{effortShortcut}</kbd>}
          <Icon className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.5} />
        </button>}
      </PublicPart> : null}
      {fast ? <PublicPart path="models.picker.footer.fast" value={{ enabled: fast.on, disabled: fast.disabled }}>
        <div className="flex h-9 items-center gap-2.5 px-2 text-sm" title={FAST_PRICING_WARNING}>
          <span className="min-w-0 flex-1">Fast mode</span>
          <kbd className={chordClass}>{fast.shortcut}</kbd>
          <Switch aria-label="Fast mode" size="sm" checked={fast.on} disabled={fast.disabled} onCheckedChange={fast.onToggle} />
        </div>
      </PublicPart> : null}
      {onConnectProvider ? <PublicPart path="models.picker.footer.connect" value={{ label: "Add a provider", Icon: Plus, invoke: onConnectProvider }}>
        {({ label, Icon, invoke }) => <Button variant="ghost" className="h-9 w-full justify-start gap-2.5 rounded-lg px-2 text-sm font-normal" onClick={invoke}>
          <Icon aria-hidden="true" className="size-4 text-muted-foreground" strokeWidth={1.5} />{label}
        </Button>}
      </PublicPart> : null}
    </div>
  </PublicPart>;
}

export type ModelPickerPanelProps = {
  options: readonly ModelOption[];
  current: ModelRef;
  behaviorValue: string | null;
  persistent?: PersistentTurn;
  onPersistentChange?: (selection?: PersistentTurn) => void;
  fallbackBehaviorOptions?: readonly { value: string | null; label: string }[];
  onSelect: (option: ModelOption, behavior?: { variant: string | null }) => void;
  onBehaviorChange?: (value: string | null) => void;
  catalogState: ModelPickerCatalogState;
  retainedSelection?: RetainedModelSelection;
  focusAlternative?: boolean;
  searchInputRef?: React.Ref<HTMLInputElement>;
  onConnectProvider?: () => void;
  onOpenProviderSettings?: () => void;
  onSetWorkspaceDefault?: (model: ModelRef, variant?: string | null) => void | boolean | Promise<void | boolean>;
  openWorkModelsSyncing?: boolean;
  autoVisible: boolean;
  onReloadWorkspace?: () => void | Promise<unknown>;
  footerExtra?: React.ReactNode;
};

export function ModelPickerPanel(props: ModelPickerPanelProps) {
  const { options, current, behaviorValue, onBehaviorChange } = props;
  const [query, setQuery] = React.useState("");
  const [effort, setEffort] = React.useState(false);
  const effortButtonRef = React.useRef<HTMLButtonElement>(null);
  const backButtonRef = React.useRef<HTMLButtonElement>(null);
  const previousEffort = React.useRef(effort);
  React.useLayoutEffect(() => {
    const previous = previousEffort.current;
    previousEffort.current = effort;
    if (previous === effort) return;
    (effort ? backButtonRef.current : effortButtonRef.current)?.focus({ preventScroll: true });
  }, [effort]);
  const selected = options.find((option) => option.providerID === current.providerID && option.modelID === current.modelID && !option.disabled);
  const installed = React.useContext(InstalledBehavior);
  const behaviorOptions = selected?.behaviorOptions ?? props.fallbackBehaviorOptions ?? [];
  const native = nativeGatewayTurn(selected);
  const approval = native ?? (behaviorOptions.some(option => option.value === "persistent") ? undefined : installed);
  const approvals = React.useContext(InstalledBehaviors);
  const available = props.onPersistentChange && props.catalogState.state === "ready" && !props.retainedSelection
    ? [approval, ...approvals].flatMap(grant => persistentOption(selected, grant) ?? []) : [];
  const chosen = props.persistent && currentPersistentTurn(props.persistent, selected)
    ? available.find(turn => persistentMatches(turn, props.persistent)) : undefined;
  const selectedBehavior = getModelBehaviorSelection([...behaviorOptions], behaviorValue);
  const controls = getModelBehaviorControls(selectedBehavior.options, props.persistent ? null : selectedBehavior.value);
  const standardEffort = behaviorValue !== null || behaviorOptions.some((option) => option.value !== null);
  const hasEffort = available.length > 0 || !!props.persistent || standardEffort;
  const shortcutOs = resolveThinkingModeShortcutOs(undefined, typeof navigator === "undefined" ? "" : navigator.platform);
  const autoSelected = managesOwnBehavior(current);
  const canChangeEffort = Boolean(selected && (onBehaviorChange || available.length || props.persistent) && !autoSelected && hasEffort);
  const effortValueLabel = props.persistent ? (chosen ? chosen.label ?? "Persistent" : "Unavailable")
    : hasEffort ? controls.options.find((option) => option.value === behaviorValue)?.label ?? selectedBehavior.label : "";

  if (effort && selected) {
    return <div data-slot="model-thinking-submenu" className="overflow-y-auto p-2">
      <PublicPart path="models.picker.effort.back" value={{ label: "Back to models", Icon: ChevronLeft }}>
        {({ label, Icon }) => <button ref={backButtonRef} type="button" aria-label={label} className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring" onClick={() => setEffort(false)}>
          <Icon className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0"><span className="block truncate text-sm font-medium">Effort</span><span className="block truncate text-xs text-muted-foreground">{selected.title}</span></span>
        </button>}
      </PublicPart>
      <p role="status" className="px-2 py-2 text-xs text-muted-foreground">{props.persistent ? (chosen ? chosen.variant === native?.variant ? "Persistent stays on in this chat until you choose another effort." : (chosen.label ?? "Persistent") + " applies to this message only." : persistentUnavailable)
        : getModelBehaviorSelection(selectedBehavior.options, controls.fast ? controls.toggleValue ?? null : behaviorValue).description}</p>
      {controls.options.map((option) => <PublicPart key={option.value ?? "default"} path="models.picker.effort.option"
        value={{ selected: !props.persistent && option.value === behaviorValue, defaultOption: option.value === null || option.value === FAST_DEFAULT_VARIANT }}>
        <Button variant="ghost" className="h-11 w-full justify-between" aria-pressed={!props.persistent && option.value === behaviorValue} onClick={() => {
          props.onPersistentChange?.();
          onBehaviorChange?.(option.value);
          setEffort(false);
        }}>
          {option.value === "persistent" ? <span className="min-w-0 text-left">
            {option.label}
            <span className="block text-xs font-normal text-muted-foreground">24-hour budget · May use more tokens</span>
          </span> : option.label}{!props.persistent && option.value === behaviorValue ? <Check className="size-4" /> : null}
        </Button>
      </PublicPart>)}
      {available.map(turn => <PublicPart key={turn.variant} path="models.picker.effort.option" value={{ selected: turn === chosen, defaultOption: false }}>
        <Button variant="ghost" className="h-auto min-h-11 w-full justify-between py-2 text-left hover:bg-accent" aria-pressed={turn === chosen}
          onClick={() => {
            if (!turn.current()) return;
            props.onPersistentChange?.(turn);
            setEffort(false);
          }}>
          <span className="min-w-0 whitespace-normal break-words">{turn.label ?? "Persistent"}
            <span className="block text-xs font-normal text-muted-foreground">
              {turn.behaviorId ? [turn.pin.split(":")[0], turn.description].filter(Boolean).join(" · ")
                : turn.variant === native?.variant ? "Up to 24 hours per message in this chat. May increase costs."
                : "Up to 24 hours for this message. Model and tool usage may cost more than a standard turn."}
            </span>
          </span>
          {turn === chosen ? <Check className="size-4" /> : null}
        </Button>
      </PublicPart>)}
    </div>;
  }

  return <ModelPickerList searchInputRef={props.searchInputRef} autoFocusSearch={false} options={options} current={current} query={query} onQueryChange={setQuery} onSelect={props.onSelect}
    focusAlternative={props.focusAlternative} catalogState={props.catalogState} retainedSelection={props.retainedSelection} onConnectProvider={props.onConnectProvider}
    onOpenProviderSettings={props.onOpenProviderSettings} onSetWorkspaceDefault={props.onSetWorkspaceDefault} currentBehaviorValue={behaviorValue}
    openWorkModelsSyncing={props.autoVisible && props.openWorkModelsSyncing} onReloadWorkspace={props.onReloadWorkspace} onRetryAuto={props.catalogState.onRetry} footer={<>
      <ModelPickerFooter effortButtonRef={effortButtonRef} effortLabel={effortValueLabel} effortShortcut={(!available.length && !props.persistent) || standardEffort ? thinkingModeShortcutLabel(shortcutOs) : ""} canChangeEffort={canChangeEffort} onOpenEffort={() => setEffort(true)}
        fast={!props.persistent && selected && onBehaviorChange && !autoSelected && controls.hasFast ? { on: controls.fast, shortcut: fastModeShortcutLabel(shortcutOs), disabled: controls.toggleValue === undefined,
          onToggle: () => { if (controls.toggleValue !== undefined) onBehaviorChange(controls.toggleValue); } } : undefined}
        onConnectProvider={props.onConnectProvider} />
      {props.footerExtra}
    </>} />;
}
