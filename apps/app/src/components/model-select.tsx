"use client";

import * as React from "react";
import { PublicPart } from "@openwork/ui/modules";
import { ChevronDown } from "lucide-react";
import { useIsMobile } from "@/hooks/use-mobile";
import type { ModelOption, ModelRef, PersistentTurn } from "@/app/types";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { currentPersistentTurn, supportsTurn } from "@/app/lib/model-behavior";
import { ModelPickerPanel } from "@/react-app/domains/models/model-picker-panel";
import { useModelCatalog, useModelChoice } from "@/react-app/domains/models/use-model-catalog";
import { useWorkspace } from "@/react-app/shell/workspace-provider";
import { useSetWorkspaceDefaultModel } from "@/react-app/kernel/use-workspace-model-default";
import { useCheckDesktopRestriction } from "@/react-app/domains/cloud/desktop-config-provider";
import { openAutoProviderSettings } from "@/react-app/domains/cloud/auto-access-ui";
import { openProviderAuthEvent } from "@/react-app/shell/new-providers-listener";
import { openComposerModelPickerEvent } from "@/app/lib/inference-access";
import { fixedModelTitle, managesOwnBehavior, modelTitle, modelTriggerSettings, type RetainedModelSelection } from "@/react-app/domains/models/model-catalog";
import { useModelPickerCatalogStore } from "@/react-app/domains/session/models/model-collections-store";

export { ModelPickerFooter } from "@/react-app/domains/models/model-picker-panel";

interface ModelSelectProps {
  open: boolean;
  value: ModelRef;
  hideValue?: boolean;
  onOpenChange: (open: boolean) => void;
  onChange: (model: ModelRef, variant?: string | null) => void;
  disabled?: boolean;
  sessionId?: string;
  openWorkModelsEntitled?: boolean;
  openWorkModelsSyncing?: boolean;
  fallbackOptions?: readonly ModelOption[];
  cloudCatalog?: boolean;
  cloudCatalogState?: "loading" | "ready" | "empty" | "error";
  cloudCatalogMessage?: string | null;
  onRetryCloudCatalog?: () => void;
  persistent?: PersistentTurn;
  onPersistentChange?: (selection?: PersistentTurn) => void;
  behaviorValue?: string | null;
  behaviorLabel?: string;
  behaviorOptions?: { value: string | null; label: string }[];
  onBehaviorChange?: (value: string | null) => void;
  onSetWorkspaceDefault?: (model: ModelRef, variant?: string | null) => void | boolean | Promise<void | boolean>;
  onReloadWorkspace?: () => void | Promise<unknown>;
  retainedSelection?: RetainedModelSelection;
}

export function ModelSelect(props: ModelSelectProps) {
  return props.cloudCatalog ? <CloudModelSelect {...props} /> : <WorkspaceModelSelect {...props} />;
}

function ModelSelectTrigger({ label, ariaLabel = "Change model", fast, disabled }: { label: string; ariaLabel?: string; fast?: boolean; disabled?: boolean }) {
  return (
    <PublicPart path="models.trigger" value={{ Icon: ChevronDown, fast: Boolean(fast), disabled: Boolean(disabled) }}>
      {({ Icon }) => <PopoverTrigger type="button" disabled={disabled} aria-label={ariaLabel} title={fast ? `${label} · Fast` : label}
        className="inline-flex h-9 min-w-0 items-center gap-1 px-1.5 text-sm text-muted-foreground hover:text-foreground focus-visible:rounded focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50">
        <span className="max-w-56 truncate">
          {label}{fast ? <span data-testid="model-fast-indicator" className="text-xs font-medium"> · Fast</span> : null}
        </span>
        <Icon className="size-3 shrink-0" />
      </PopoverTrigger>}
    </PublicPart>
  );
}

function persistentLabel(turn: PersistentTurn, selected: ModelOption | undefined) {
  return currentPersistentTurn(turn, selected) && supportsTurn(selected, turn) ? turn.label ?? "Persistent" : "Choose effort";
}

function useModelPickerRecovery(sessionId: string | undefined, onOpenChange: ModelSelectProps["onOpenChange"]) {
  const [focusAlternative, setFocusAlternative] = React.useState(false);
  React.useEffect(() => {
    const recover = (event: Event) => {
      if (!(event instanceof CustomEvent) || (event.detail?.sessionId || undefined) !== (sessionId || undefined)) return;
      setFocusAlternative(event.detail?.focusAlternative !== false);
      onOpenChange(true);
    };
    window.addEventListener(openComposerModelPickerEvent, recover);
    return () => window.removeEventListener(openComposerModelPickerEvent, recover);
  }, [sessionId, onOpenChange]);
  return { focusAlternative, setFocusAlternative };
}

function CloudModelSelect({ open, value, onOpenChange, onChange, disabled, sessionId, fallbackOptions: options = [], behaviorValue = null, persistent, onPersistentChange,
  cloudCatalogState = options.length ? "ready" : "loading", cloudCatalogMessage, onRetryCloudCatalog }: ModelSelectProps) {
  const { focusAlternative, setFocusAlternative } = useModelPickerRecovery(sessionId, onOpenChange);
  const isMobile = useIsMobile();
  const popup = React.useRef<HTMLDivElement>(null);
  const search = React.useRef<HTMLInputElement>(null);
  const unavailableLabel = cloudCatalogState === "error" ? "Models unavailable" : cloudCatalogState === "empty" ? "No models available" : undefined;
  const selected = options.find(option => option.providerID === value.providerID && option.modelID === value.modelID);
  const title = selected ? modelTitle(selected) : "Select model";
  const label = unavailableLabel ?? (persistent ? `${persistentLabel(persistent, selected)} · ${title}` : title);
  const catalogState: ReturnType<typeof useModelCatalog>["catalogState"] = cloudCatalogState === "error" ? {
    state: "error", errorMessage: cloudCatalogMessage || "Couldn’t load models. Try again.", onRetry: onRetryCloudCatalog,
  } : cloudCatalogState === "empty" ? {
    state: "ready", emptyMessage: cloudCatalogMessage || "No models are available to you for Cloud chats. Ask an admin for model access.", onRetry: onRetryCloudCatalog,
  } : { state: cloudCatalogState };
  return <Popover open={open} onOpenChange={next => { setFocusAlternative(false); onOpenChange(next); }}>
    <ModelSelectTrigger label={label} ariaLabel={unavailableLabel} disabled={disabled || (!unavailableLabel && !options.length)} />
    <PopoverContent ref={popup} tabIndex={-1} align="start" collisionAvoidance={{ fallbackAxisSide: "none" }} initialFocus={() => isMobile || focusAlternative ? popup.current : search.current} data-testid="composer-model-picker" className="flex max-h-[min(var(--available-height),36rem)] w-90 max-w-[calc(100vw-2rem)] flex-col overflow-hidden rounded-2xl p-0">
      <ModelPickerPanel searchInputRef={search} options={unavailableLabel ? [] : options} current={value} behaviorValue={behaviorValue}
        persistent={persistent} onPersistentChange={onPersistentChange}
        autoVisible={false} focusAlternative={focusAlternative} catalogState={catalogState} onSelect={option => {
          onChange({ providerID: option.providerID, modelID: option.modelID });
          onOpenChange(false);
        }} />
    </PopoverContent>
  </Popover>;
}

function WorkspaceModelSelect({ open, value, hideValue = false, onOpenChange, onChange, disabled = false, sessionId,
  persistent, onPersistentChange, openWorkModelsSyncing = false, fallbackOptions = [], behaviorValue = null, behaviorOptions = [], onBehaviorChange, onSetWorkspaceDefault, onReloadWorkspace, retainedSelection: savedSelection }: ModelSelectProps) {
  const { focusAlternative, setFocusAlternative } = useModelPickerRecovery(sessionId, onOpenChange);
  const isMobile = useIsMobile();
  const popupRef = React.useRef<HTMLDivElement>(null);
  const searchInputRef = React.useRef<HTMLInputElement>(null);
  const workspace = useWorkspace();
  const setWorkspaceDefault = useSetWorkspaceDefaultModel();
  const checkRestriction = useCheckDesktopRestriction();
  const choice = useModelChoice(JSON.stringify([sessionId, value, behaviorValue, disabled]));
  const catalog = useModelCatalog({ client: workspace.client, baseUrl: workspace.opencodeBaseUrl, directory: workspace.selectedWorkspaceRoot,
    enabled: true, refreshWhen: open, fallbackOptions, pendingOptions: choice.pendingOptions, disabledProviders: choice.disabledProviders,
    current: value, savedSelection, sessionScoped: Boolean(sessionId), openWorkModelsSyncing });
  const { options, catalogState, retainedSelection, restrictToCloud, autoVisible } = catalog;
  const catalogOwner = React.useRef(Symbol());
  React.useLayoutEffect(() => {
    if (sessionId) useModelPickerCatalogStore.getState().publish(sessionId, catalogOwner.current, catalog.actionOptions);
  }, [sessionId, catalog.actionOptions]);
  React.useEffect(() => {
    const owner = catalogOwner.current;
    return () => { if (sessionId) useModelPickerCatalogStore.getState().release(sessionId, owner); };
  }, [sessionId]);
  const selected = options.find((option) => option.providerID === value.providerID && option.modelID === value.modelID);
  const name = hideValue ? undefined : fixedModelTitle(value) ?? (catalog.currentOption ? modelTitle(catalog.currentOption) : undefined);
  const { summary, fast: fastOn } = modelTriggerSettings({ model: value, named: name !== undefined,
    verified: catalogState.state === "ready" && !catalog.restoring,
    options: selected?.behaviorOptions ?? catalog.currentOption?.behaviorOptions ?? behaviorOptions, value: behaviorValue });
  const unavailableLabel = catalogState.errorMessage ? "Models unavailable" : catalogState.emptyMessage ? "No models available" : undefined;
  const label = persistent ? `${persistentLabel(persistent, selected)} · ${name ?? "Select model"}`
    : `${name ?? "Select model"}${summary ? ` · ${summary}` : ""}`;
  const select = (option: ModelOption, behavior?: { variant: string | null }) => choice.choose(option, () => {
    onChange({ providerID: option.providerID, modelID: option.modelID }, behavior?.variant);
    if (behavior && !managesOwnBehavior(option)) onBehaviorChange?.(behavior.variant);
    onOpenChange(false);
  });
  const openProvider = () => {
    onOpenChange(false);
    window.dispatchEvent(new CustomEvent(openProviderAuthEvent, { detail: { sessionId } }));
  };
  const openSettings = () => { onOpenChange(false); openAutoProviderSettings(); };
  return <Popover open={open} onOpenChange={(next) => {
    if (!next && choice.loginOpen) return;
    setFocusAlternative(false); onOpenChange(next);
  }}>
    <ModelSelectTrigger label={unavailableLabel ?? label} ariaLabel={unavailableLabel} fast={!unavailableLabel && !persistent && fastOn} disabled={disabled} />
    <PopoverContent ref={popupRef} tabIndex={-1} align="start" collisionAvoidance={{ fallbackAxisSide: "none" }} initialFocus={() => isMobile || focusAlternative ? popupRef.current : searchInputRef.current} data-testid="composer-model-picker" className="flex max-h-[min(var(--available-height),36rem)] w-90 max-w-[calc(100vw-2rem)] flex-col overflow-hidden rounded-2xl p-0">
      <ModelPickerPanel searchInputRef={searchInputRef} options={options} current={value} behaviorValue={behaviorValue} fallbackBehaviorOptions={behaviorOptions}
        persistent={persistent} onPersistentChange={onPersistentChange}
        onSelect={select} onBehaviorChange={onBehaviorChange} focusAlternative={focusAlternative} catalogState={catalogState} retainedSelection={retainedSelection}
        onConnectProvider={!restrictToCloud ? openProvider : undefined} onOpenProviderSettings={!checkRestriction({ restriction: "allowControlSettings" }) ? openSettings : undefined}
        onSetWorkspaceDefault={onSetWorkspaceDefault ?? setWorkspaceDefault} openWorkModelsSyncing={openWorkModelsSyncing} autoVisible={autoVisible} onReloadWorkspace={onReloadWorkspace} />
    </PopoverContent>
  </Popover>;
}
