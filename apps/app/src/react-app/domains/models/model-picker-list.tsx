import { useContext, useEffect, useMemo, useRef, useState, type ReactNode, type Ref } from "react";
import { Building, Check, Cloud, Headphones, Laptop, Lock, Pin, PinOff, Sparkles, Video } from "lucide-react";
import type { ModelOption, ModelRef } from "@/app/types";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ActionContextMenu } from "@/components/ui/action-context-menu";
import { ProviderIcon } from "@/react-app/design-system/provider-icon";
import { AutoPickerRecovery, useObservedAutoAccessSnapshot } from "@/react-app/domains/cloud/auto-access-ui";
import { freeAutoSwitchedOff } from "@/app/lib/inference-access";
import { isHostedPhone } from "@/app/lib/gateway-runtime";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { MenuAction } from "@/components/ui/action-menu-model";
import { Command, CommandCollection, CommandGroup, CommandGroupLabel, CommandHeader, CommandInput, CommandItem, CommandList, CommandPanel } from "@/components/ui/command";
import { AUTO_ROUTER_GROUP, fixedModelTitle, immutableModelPin, isAutoModel, isAutoRouterModel, isPinModelShortcut, markExplicitModelChoice, modelGroups, modelMakerId, modelSource, modelStateLabel, modelSubtitle, modelTitle, orderedModelPins, retainedModelCopy, withAutoDefaultPin, MODEL_SOURCE_LABELS, type ModelGroup, type ModelPickerCatalogState, type RetainedModelSelection } from "./model-catalog";
import { modelRefKey, useModelCollectionsStore } from "@/react-app/domains/session/models/model-collections-store";
import { PickerNotice } from "./picker-notice";
import { resolveSearchIntent, searchIntentSummary, searchIntentTag, searchModels } from "./model-search";
import { useModelShortcutsStore } from "@/react-app/domains/shortcuts/model-shortcuts-store";
import { formatChord, resolveShortcutOs } from "@/react-app/domains/shortcuts/shortcut-keys";
import { ModelPickerMediaContext } from "@/react-app/kernel/model-picker-media";
import { useWorkspaceMaybe } from "@/react-app/shell/workspace-provider";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { DEFAULT_MODEL_GROUP, displayProviderId } from "./model-catalog";
import { useChatModelSettings } from "@/react-app/kernel/chat-model-context";
import { personalChoice } from "@/react-app/kernel/chat-defaults";
import { isDesktopRuntime } from "@/app/lib/runtime-env";

export function ModelSourceIcon({ model }: { model: ModelRef & { source?: ModelOption["source"] } }) {
  const source = modelSource(model);
  const Icon = source === "gateway" ? Cloud : source === "organization" ? Building : Laptop;
  return <Icon role="img" aria-label={MODEL_SOURCE_LABELS[source]} className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.5} />;
}

function ProviderMark({ model, description, retained = false }: { model: ModelRef & { title?: string }; description?: string; retained?: boolean }) {
  const maker = retained || (displayProviderId(model) === "openwork" && isHostedPhone()) ? null : modelMakerId(model);
  return <div data-slot="model-provider-mark" className="flex size-4 shrink-0 items-center justify-center">
    {isAutoRouterModel(model) ? <Sparkles aria-hidden="true" strokeWidth={1.5} className="size-4 text-dls-accent dark:text-foreground" />
      : <ProviderIcon providerId={maker ?? (retained ? undefined : model.providerID)} providerName={maker ? undefined : description} size={16} />}
  </div>;
}

const SEARCH_GROUP = "Search results";
const UNLABELED_GROUPS = new Set([SEARCH_GROUP, AUTO_ROUTER_GROUP]);
const MIXED_GROUPS = new Set([DEFAULT_MODEL_GROUP, "Pinned", "Recent", "OpenWork Models", SEARCH_GROUP]);

function ModelLoadingRows({ rows = 3, label = "Loading models", still = false }: { rows?: number; label?: string; still?: boolean }) {
  return <div role="status" aria-label={label} data-testid={still ? "model-catalog-unloaded" : "model-catalog-loading"} className={still ? "px-2 pb-2 [&_[data-slot=skeleton]]:animate-none [&_[data-slot=skeleton]]:bg-gray-4" : "px-2 pb-2"}>
    <PublicPart path="models.picker.loading" value={{ rows, still }}>
      {Array.from({ length: rows }, (_, index) => index).map((index) => <div key={index} className="flex h-9 items-center gap-2.5 px-2"><Skeleton className="size-4 rounded" /><Skeleton className={`h-2.5 rounded ${index % 2 ? "w-28" : "w-36"}`} /></div>)}
    </PublicPart>
  </div>;
}

function RetryModels({ label, disabled, retry }: { label: string; disabled: boolean; retry: () => Promise<void> }) {
  return <PublicPart path="models.picker.notice.retry" value={{ label, disabled }}>
    {({ label }) => <Button size="sm" variant="outline" disabled={disabled} onClick={() => void retry()}>{label}</Button>}
  </PublicPart>;
}

function ConnectModels({ alternative = false, connect }: { alternative?: boolean; connect: () => void }) {
  return <PublicPart path="models.picker.notice.connect" value={{ label: "Add a provider", alternative }}>
    {({ label }) => <Button size="sm" variant={alternative ? "outline" : undefined} onClick={connect}>{label}</Button>}
  </PublicPart>;
}

export type ModelPickerListCatalogState = ModelPickerCatalogState & {
  emptyMessage?: string;
  errorMessage?: string;
};

export type ModelPickerListProps = {
  options: readonly ModelOption[];
  current: ModelRef;
  query: string;
  onQueryChange: (value: string) => void;
  onSelect: (option: ModelOption, behavior?: { variant: string | null }) => void;
  focusAlternative?: boolean;
  footer?: ReactNode;
  leading?: ReactNode;
  searchInputRef?: Ref<HTMLInputElement>;
  autoFocusSearch?: boolean;
  catalogState?: ModelPickerListCatalogState;
  retainedSelection?: RetainedModelSelection;
  onConnectProvider?: () => void;
  onOpenProviderSettings?: () => void;
  onSetWorkspaceDefault?: (model: ModelRef, variant?: string | null) => void | boolean | Promise<void | boolean>;
  currentBehaviorValue?: string | null;
  openWorkModelsSyncing?: boolean;
  onReloadWorkspace?: () => void | Promise<unknown>;
  onRetryAuto?: () => void | Promise<unknown>;
};

export function ModelPickerList(props: ModelPickerListProps) {
  return isAutoModel(props.current) || props.options.some(isAutoModel) || props.openWorkModelsSyncing
    ? <AutoStatusModelPickerList {...props} /> : <ModelPickerRows {...props} />;
}

function AutoStatusModelPickerList(props: ModelPickerListProps) {
  const snapshot = useObservedAutoAccessSnapshot();
  const status = snapshot?.data;
  const switchedOff = freeAutoSwitchedOff(status);
  const blockedByPolicy = props.retainedSelection !== undefined && props.retainedSelection.reason !== "unavailable" && isAutoModel(props.current);
  return <ModelPickerRows {...props} retainedSelection={switchedOff && isAutoModel(props.current) ? undefined : props.retainedSelection} options={withAutoDefaultPin(switchedOff ? props.options.filter((option) => !isAutoModel(option)) : props.options, status)} openWorkModelsSyncing={!switchedOff && !blockedByPolicy && props.openWorkModelsSyncing} />;
}

function menuChord(label: string, chord: string) {
  return <><span className="min-w-0 flex-1">{label}</span><kbd className="ml-4 font-sans text-xs text-muted-foreground">{chord}</kbd></>;
}

function ModelPickerRows({ options, current, query, onQueryChange, onSelect, focusAlternative = false, footer, leading, searchInputRef, autoFocusSearch = true,
  catalogState, retainedSelection, onConnectProvider, onOpenProviderSettings, onSetWorkspaceDefault, currentBehaviorValue, openWorkModelsSyncing, onReloadWorkspace,
}: ModelPickerListProps) {
  const mediaCapabilities = useContext(ModelPickerMediaContext);
  const phone = isHostedPhone();
  const inProject = Boolean(useWorkspaceMaybe()?.projectId);
  const defaults = useChatModelSettings();
  const locked = defaults.locked || options.some(item => item.start?.locked);
  const favorites = useModelCollectionsStore((state) => state.favorites);
  const recent = useModelCollectionsStore((state) => state.recent);
  const modelShortcuts = useModelShortcutsStore((state) => state.shortcuts);
  const shortcutLabels = useMemo(() => {
    const os = resolveShortcutOs(undefined, typeof navigator === "undefined" ? "" : navigator.platform);
    return new Map(modelShortcuts.map((shortcut) => [modelRefKey({ providerID: shortcut.action.providerID, modelID: shortcut.action.modelID }), formatChord(shortcut.keys, os)]));
  }, [modelShortcuts]);
  const searching = query.trim().length > 0;
  const [providerId, setProviderId] = useState("");
  const providers = useMemo(() => {
    const available = options.filter((option) => !option.disabled);
    const listed = [...new Set(available.map(displayProviderId))].sort().map((id) => {
      const models = available.filter((option) => displayProviderId(option) === id);
      return { id, name: models[0]?.description?.trim() || id, source: models[0] ? MODEL_SOURCE_LABELS[modelSource(models[0])] : "", icon: models[0]?.providerType ?? id, count: models.length };
    });
    return listed.map((provider) => {
      const sameName = listed.filter(other => other.name === provider.name);
      const sameSource = sameName.filter(other => other.source === provider.source);
      const suffix = sameSource.length > 1 ? ` ${sameSource.indexOf(provider) + 1}` : "";
      return { ...provider, label: sameName.length > 1 ? `${provider.name} · ${provider.source}${suffix}` : provider.name };
    }).sort((a, b) => a.label.localeCompare(b.label));
  }, [options]);
  const selectedProvider = providers.find((provider) => provider.id === providerId);
  const scopedOptions = useMemo(() => {
    const labels = new Map(providers.filter((provider) => provider.label !== provider.name).map((provider) => [provider.id, provider.label]));
    const scoped = selectedProvider ? options.filter((option) => displayProviderId(option) === selectedProvider.id) : options;
    return labels.size ? scoped.map((option) => labels.has(displayProviderId(option)) ? { ...option, description: labels.get(displayProviderId(option)) } : option) : scoped;
  }, [options, providers, selectedProvider]);
  const search = useMemo(() => searching ? searchModels(scopedOptions, query) : null, [searching, scopedOptions, query]);
  const groups: ModelGroup[] = search
    ? search.matches.length ? [{ value: SEARCH_GROUP, items: search.matches.map((match) => match.option) }] : []
    : modelGroups(scopedOptions, favorites, recent, query);
  const providerMiss = search?.provider && !search.provider.found ? search.provider : undefined;
  const pins = orderedModelPins(options, favorites);
  const pinned = new Set(pins.map(modelRefKey));
  const root = useRef<HTMLDivElement>(null);
  const [highlighted, setHighlighted] = useState<ModelOption | null>(null);
  const [retryBusy, setRetryBusy] = useState(false);
  const [retryFailed, setRetryFailed] = useState(false);
  const canSelect = (option: ModelOption) => !option.disabled && options.some((item) => modelRefKey(item) === modelRefKey(option) && !item.disabled);
  const select = (option: ModelOption) => {
    if (!canSelect(option)) return;
    const variant = search ? resolveSearchIntent(option, search.intent).variant : undefined;
    onSelect(options.find((item) => modelRefKey(item) === modelRefKey(option)) ?? option, variant === undefined ? undefined : { variant });
  };
  const alternative = [...pins, ...options].find((option) => !option.disabled && !option.problem && !option.gatewayAuthorization
    && !isAutoModel(option) && modelRefKey(option) !== modelRefKey(current));
  const alternativeKey = alternative ? modelRefKey(alternative) : undefined;
  useEffect(() => {
    if (!focusAlternative) return;
    const frame = requestAnimationFrame(() => {
      const row = [...(root.current?.querySelectorAll<HTMLElement>("[data-model-key]") ?? [])].find((item) => item.dataset.modelKey === alternativeKey);
      const target = row ?? root.current?.querySelector<HTMLInputElement>('[aria-label="Search all models"]');
      target?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [focusAlternative, alternativeKey]);
  const clearSearch = () => {
    onQueryChange("");
    root.current?.querySelector<HTMLInputElement>('[aria-label="Search all models"]')?.focus({ preventScroll: true });
  };
  const providerRecovery = search?.modelWords.length && (search.providerQuery || selectedProvider)
    ? { query: search.providerQuery ?? "", label: search.provider?.label ?? selectedProvider?.label } : undefined;
  const retry = async () => {
    if (!catalogState?.onRetry || retryBusy) return;
    setRetryBusy(true); setRetryFailed(false);
    try { await catalogState.onRetry(); } catch { setRetryFailed(true); } finally { setRetryBusy(false); }
  };
  const toggle = (option: ModelOption) => {
    if (!immutableModelPin(option) && canSelect(option)) useModelCollectionsStore.getState().toggleFavorite(option);
  };
  const hasOptions = options.some((option) => !option.disabled);
  const loading = catalogState?.state === "loading";
  const failed = catalogState?.state === "error" || retryFailed;
  const emptyMessage = !loading && !hasOptions && !failed ? catalogState?.emptyMessage : undefined;
  const empty = !loading && !hasOptions && !query.trim() && !failed && !emptyMessage;
  const retained = retainedSelection && modelRefKey(retainedSelection.model) === modelRefKey(current)
    && !options.some((option) => modelRefKey(option) === modelRefKey(current) && !option.disabled) ? retainedSelection : undefined;
  const retainedCopy = retained ? retainedModelCopy(retained.reason) : null;
  const retainedName = retained ? (fixedModelTitle(retained.model) ?? (retained.title ? modelTitle({ ...retained.model, title: retained.title, description: retained.description }) : "Saved model")) : "";
  const retainedVisible = retained && (!selectedProvider || retained.model.providerID === selectedProvider.id) && (!query.trim() || `${retainedName} ${retained.description ?? ""}`.toLowerCase().includes(query.trim().toLowerCase()));
  const retainedState = retainedCopy?.subtitle;
  const retainedSubtitle = [retained && !isAutoModel(retained.model) ? retained.description?.trim() : null, retainedState].filter(Boolean).join(" · ");
  const retainedPinned = Boolean(retained && favorites.some((favorite) => modelRefKey(favorite) === modelRefKey(retained.model)));
  const retainedLabel = retainedPinned ? "Pinned" : "Saved selection";
  const mergedLabel = retainedVisible && retainedPinned && groups[0]?.value === "Pinned" ? "Pinned" : null;
  const verifiedDate = catalogState?.lastVerifiedAt ? new Date(catalogState.lastVerifiedAt) : null;
  const verified = verifiedDate && Number.isFinite(verifiedDate.valueOf()) ? verifiedDate : null;
  return <div ref={root} className="flex min-h-0 flex-1 flex-col" onKeyDownCapture={(event) => {
    if (!isPinModelShortcut(event) || event.repeat) return;
    const focusedRow = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-model-key]") : null;
    const row = focusedRow ?? root.current?.querySelector<HTMLElement>("[data-model-key][data-highlighted]");
    const option = options.find((item) => modelRefKey(item) === row?.dataset.modelKey) ?? highlighted;
    if (!option) return;
    event.preventDefault(); event.stopPropagation(); toggle(option);
  }}>
    <Command items={groups} filter={null} value={query} onValueChange={onQueryChange}>
      <CommandHeader className={leading ? "flex items-center gap-0" : undefined}>
        {leading}
        <PublicPart path="models.picker.search" value={{ placeholder: "Search models…", searching }}>
          {({ placeholder }) => <CommandInput ref={searchInputRef} autoFocus={autoFocusSearch} aria-label="Search all models" placeholder={placeholder} className="h-8 text-base sm:text-base md:text-base lg:text-sm" />}
        </PublicPart>
      </CommandHeader>
      {providers.length > 1 ? <PublicPart path="models.picker.providerFilter" value={{ label: "All providers", filtered: Boolean(selectedProvider), providerCount: providers.length }}>
        {({ label }) => <div className="border-b border-border px-2 py-1">
          <Select value={selectedProvider?.id ?? ""} onValueChange={(value) => { setProviderId(value ?? ""); onQueryChange(""); }}>
            <SelectTrigger aria-label="Filter models by provider" size="sm" className="w-full rounded-md border-0 bg-transparent px-2 font-normal shadow-none">
              <SelectValue>{selectedProvider?.label ?? label}</SelectValue>
            </SelectTrigger>
            <SelectContent align="start">
              <SelectItem value="">{label}</SelectItem>
              {providers.map((provider) => <SelectItem key={provider.id} value={provider.id}>
                <ProviderIcon providerId={provider.icon} providerName={provider.name} size={16} />
                <span className="min-w-0 flex-1 truncate">{provider.label}</span>
                <span className="text-muted-foreground">{provider.count}</span>
              </SelectItem>)}
            </SelectContent>
          </Select>
        </div>}
      </PublicPart> : null}
      <CommandPanel className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain [scrollbar-width:thin] [&>[data-slot=scroll-area]]:h-auto">
        {retainedVisible ? <PublicPart path="models.picker.retained" value={{ reason: retained.reason, pinned: retainedPinned }}>
          <div data-testid="retained-selected-model" aria-disabled="true" aria-label={`${retainedName}, current model, ${retainedSubtitle}`} className="px-2 pt-2">
            <p className="flex h-7 items-center px-2 text-xs text-muted-foreground">{retainedLabel}</p>
            <div className="flex min-h-11 items-center gap-2 rounded-md px-2 py-1 text-sm opacity-55">
              <ProviderMark model={retained.model} description={retained.description} retained />
              <span className="min-w-0 flex-1 leading-[18px]"><span className="block truncate font-medium">{retainedName}</span><span className="block text-muted-foreground">{retainedSubtitle}</span></span>
              <span className="flex size-4 shrink-0 items-center justify-center">{retained.reason === "policy" ? <Lock aria-label="Blocked" strokeWidth={1.5} className="size-4" /> : <Check aria-hidden="true" className="size-4" />}</span>
            </div>
          </div>
        </PublicPart> : null}
        {loading && !hasOptions ? <ModelLoadingRows /> : null}
        {search && groups.length > 0 && (providerMiss || searchIntentSummary(search.intent)) ? <p role="status" data-testid="model-search-provider-miss" className="px-4 pb-1 pt-3 text-xs text-muted-foreground">
          {[providerMiss ? (search.modelWords.length ? `No “${search.modelWords.join(" ")}” on ${providerMiss.label}. Showing other providers.` : `${providerMiss.label} has no models here.`) : null,
            searchIntentSummary(search.intent)].filter(Boolean).join(" ")}
        </p> : null}
        {!loading && !emptyMessage && !(failed && catalogState?.errorMessage) && groups.length === 0 && query.trim() ? <div role="status" className="flex flex-col items-center gap-1 px-4 py-7 text-center text-sm">
          <p>No models match “{query.trim()}”</p>
          <PublicPart path="models.picker.noResults" value={{ label: "Try another model name or provider.", scoped: Boolean(providerRecovery) }}>
            {({ label }) => <>
              <p className="text-muted-foreground">{label}</p>
              {providerRecovery ? <Button size="sm" variant="outline" className="mt-2" onClick={() => onQueryChange(providerRecovery.query)}>{`Show all ${providerRecovery.label} models`}</Button>
                : <PublicPart path="models.picker.noResults.clear" value={{ label: "Clear search", invoke: clearSearch }}>
                  {({ label, invoke }) => <Button size="sm" variant="outline" className="mt-2" onClick={invoke}>{label}</Button>}
                </PublicPart>}
            </>}
          </PublicPart>
        </div> : null}
        {empty ? <div role="status" className="flex flex-col items-center gap-1 px-4 py-7 text-center text-sm" data-testid="model-catalog-empty">
          <PublicPart path="models.picker.empty" value={{ label: "No models yet", canConnect: Boolean(onConnectProvider) }}>
            {({ label }) => <p>{label}</p>}
          </PublicPart>
          <p className="text-muted-foreground">{onConnectProvider ? <>Add a provider, or turn OpenWork Free back on in {onOpenProviderSettings ? <button type="button" className="text-foreground underline-offset-2 hover:underline focus-visible:underline focus-visible:outline-none" onClick={onOpenProviderSettings}>AI providers</button> : "AI providers"}.</> : "Your organization manages model access. Ask your workspace owner or admin."}</p>
        </div> : null}
        <CommandList>
          {(group: ModelGroup) => <CommandGroup key={group.value} items={group.items}>
            {group.value === mergedLabel || UNLABELED_GROUPS.has(group.value) ? null : <CommandGroupLabel className="flex min-h-7 items-center">
              <PublicPart path="models.picker.group" value={{ kind: group.value === "Pinned" ? "pinned" : group.value === "Recent" ? "recent" : "provider", count: group.items.length }}>
                {group.value}
              </PublicPart>
            </CommandGroupLabel>}
            <CommandCollection>{(option: ModelOption) => {
              const key = modelRefKey(option);
              const name = modelTitle(option);
              const fixed = immutableModelPin(option);
              const active = modelRefKey(current) === key;
              const blocked = !canSelect(option);
              const subtitle = active && failed ? `${modelSubtitle(option)}${modelSubtitle(option) ? " · " : ""}availability not verified` : modelSubtitle(option);
              const description = phone && option.description === "openwork" ? null : option.description?.trim();
              const meta = isAutoRouterModel(option) ? subtitle
                : [MIXED_GROUPS.has(group.value) && description !== group.value ? description : null,
                  option.startsNewChats && group.value !== DEFAULT_MODEL_GROUP ? "Default" : null, modelStateLabel(option),
                  active && failed ? "Availability not verified" : null].filter(Boolean).join(" · ");
              const media = blocked || option.gatewayAuthorization ? undefined : mediaCapabilities.get(key);
              const audio = Boolean(media?.audio.length);
              const video = Boolean(media?.video.length);
              const mediaLabel = audio && video ? "Accepts audio and video" : audio ? "Accepts audio" : video ? "Accepts video" : undefined;
              const applies = search ? searchIntentTag(option, search.intent) : null;
              const isPinned = pinned.has(key);
              const pinLabel = isPinned ? "Unpin" : "Pin to top";
              const source = modelSource(option);
              const actions: MenuAction[] = [
                { type: "item", id: "pin", label: fixed ? "Pinned by your org" : pinLabel, webContent: fixed ? undefined : menuChord(pinLabel, "⇧P"), disabled: fixed || blocked, onSelect: () => toggle(option) },
                ...(defaults.save && (isDesktopRuntime() || personalChoice(option)) ? [{
                  type: "item" as const, id: "personal-default", label: personalChoice(option) && !defaults.localOnly ? "Make my default" : "Make my default on this device",
                  disabled: locked || defaults.pending || blocked || Boolean(option.problem || option.gatewayAuthorization),
                  onSelect: async () => { await defaults.save?.(option); },
                }] : []),
                { type: "item", id: "default", label: inProject ? "Set as project default" : "Set as workspace default", disabled: !onSetWorkspaceDefault || blocked || Boolean(option.problem || option.gatewayAuthorization) || locked, onSelect: async () => { if (canSelect(option) && onSetWorkspaceDefault) { const saved = await onSetWorkspaceDefault(option, active ? currentBehaviorValue ?? null : null); if (saved !== false) markExplicitModelChoice(); } } },
                { type: "item", id: "select", label: "Switch to this model", webContent: menuChord("Switch to this model", "⏎"), disabled: blocked, onSelect: () => select(option) },
                { type: "item", id: "copy", label: "Copy model ID", onSelect: () => navigator.clipboard.writeText(`${option.providerID}/${option.modelID}`) },
              ];
              return <ActionContextMenu key={key} actions={actions} render={<CommandItem
                value={`${group.value}:${key} ${name} ${subtitle}`} disabled={blocked}
                data-model-key={key} data-checked={active} data-testid={`model-option-${option.providerID}-${option.modelID}`}
                aria-label={`${name}, ${subtitle}, ${MODEL_SOURCE_LABELS[modelSource(option)]}${option.startsNewChats ? ", default" : ""}${option.problem ? `, ${option.problem}` : ""}${active ? ", current model" : ""}`}
                aria-description={mediaLabel}
                tabIndex={blocked ? -1 : 0} className="group/model min-h-9 gap-2.5 rounded-lg px-2 py-1.5 text-sm data-disabled:opacity-55 pointer-coarse:min-h-11 pointer-coarse:cursor-pointer pointer-coarse:touch-manipulation"
                onPointerDownCapture={(event) => {
                  if (event.pointerType === "touch") event.preventBaseUIHandler();
                }}
                onFocus={() => setHighlighted(option)} onClick={() => select(option)}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" || event.target !== event.currentTarget) return;
                  event.stopPropagation();
                  if (event.repeat || event.nativeEvent.isComposing) event.preventBaseUIHandler();
                }}
              />}>
                <PublicPart path="models.picker.option" value={{ source, selected: active, disabled: blocked, pinned: isPinned, fixed }}>
                  <ProviderMark model={option} description={option.description} />
                  <span data-slot="model-label" className="min-w-0 flex-1 leading-5">
                    <span className={`block truncate${active ? " font-medium" : ""}`} title={name}>{name}</span>
                    {meta || option.problem ? <span className="block truncate text-xs text-muted-foreground" title={[meta, option.problem].filter(Boolean).join(" · ")}>
                      {meta}{option.problem ? <>{meta ? " · " : null}<span className="text-amber-11">{option.problem}</span></> : null}
                    </span> : null}
                  </span>
                </PublicPart>
                {mediaLabel ? <PublicPart path="models.picker.option.media" value={{ audio, video }}>
                  <Tooltip>
                    <TooltipTrigger render={<span />} data-model-input-capabilities className="inline-flex shrink-0 items-center gap-1 text-muted-foreground opacity-0 transition-opacity duration-150 group-hover/model:opacity-70 group-focus-visible/model:opacity-70 motion-reduce:transition-none">
                      {audio ? <Headphones aria-hidden="true" className="size-4" strokeWidth={1.5} /> : null}
                      {video ? <Video aria-hidden="true" className="size-4" strokeWidth={1.5} /> : null}
                    </TooltipTrigger>
                    <TooltipContent>{mediaLabel}</TooltipContent>
                  </Tooltip>
                </PublicPart> : null}
                {applies ? <span data-testid="model-search-applies" className="shrink-0 text-xs text-muted-foreground">{applies}</span> : null}
                {shortcutLabels.get(key) ? <kbd data-testid="model-shortcut-key" className="shrink-0 rounded border border-border/70 bg-muted/40 px-1.5 py-0.5 font-mono text-[10px] leading-none text-muted-foreground">{shortcutLabels.get(key)}</kbd> : null}
                <span className="flex size-6 shrink-0 items-center justify-center">
                  {!fixed && !blocked ? <PublicPart path="models.picker.option.pin" value={{ Icon: isPinned ? PinOff : Pin, pinned: isPinned }}>
                    {({ Icon }) => <Button type="button" variant="ghost" size="icon-sm" aria-label={`${pinLabel}: ${name}`} title={pinLabel}
                      className="size-6 text-muted-foreground opacity-0 transition-opacity duration-150 hover:text-foreground focus:opacity-100 group-hover/model:opacity-100 group-focus-within/model:opacity-100 pointer-coarse:opacity-100"
                      onPointerDown={(event) => { event.preventDefault(); event.stopPropagation(); }} onKeyDown={(event) => event.stopPropagation()}
                      onClick={(event) => { event.preventDefault(); event.stopPropagation(); toggle(option); }}>
                      <Icon aria-hidden="true" strokeWidth={1.5} className="size-3.5" />
                    </Button>}
                  </PublicPart> : null}
                </span>
                <span data-slot="model-selection" className="flex size-4 shrink-0 items-center justify-center">{active ? <PublicPart path="models.picker.option.selection" value={{ Icon: Check, source }}>
                  {({ Icon }) => <Icon aria-hidden="true" className="size-4 text-foreground" />}
                </PublicPart> : null}</span>
              </ActionContextMenu>;
            }}</CommandCollection>
          </CommandGroup>}
        </CommandList>
        {loading && hasOptions ? <ModelLoadingRows /> : null}
        {failed && !verified && hasOptions && !query.trim() ? <ModelLoadingRows rows={2} label="Other models not loaded" still /> : null}
      </CommandPanel>
      {failed ? <PickerNotice tone={verified ? "neutral" : "error"} role="alert" testId="model-catalog-error" action={<RetryModels label="Retry" disabled={!catalogState?.onRetry || retryBusy || Boolean(catalogState.refreshing)} retry={retry} />}>
        {catalogState?.errorMessage ?? (verified ? <>Showing models from <time dateTime={verified.toISOString()}>{verified.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}</time>. Couldn’t refresh just now.</> : hasOptions ? "Couldn’t load the rest of your models. Pinned models still work." : "Couldn’t load your models. Try again.")}
      </PickerNotice> : null}
      {emptyMessage ? <PickerNotice testId="model-catalog-empty" action={catalogState?.onRetry ? <RetryModels label="Check again" disabled={retryBusy || Boolean(catalogState.refreshing)} retry={retry} /> : null}>
        {emptyMessage}
      </PickerNotice> : null}
      {retainedCopy && !query.trim() ? <PickerNotice action={<>
        {retained?.reason === "unavailable" && catalogState?.onRetry ? <RetryModels label="Refresh" disabled={retryBusy || Boolean(catalogState.refreshing)} retry={retry} /> : null}
        {retained?.reason === "disabled" && onOpenProviderSettings ? <Button size="sm" variant="outline" onClick={onOpenProviderSettings}>AI providers</Button> : null}
      </>}>{retainedCopy.detail}</PickerNotice> : null}
      {openWorkModelsSyncing ? <AutoPickerRecovery state="sync" onReload={onReloadWorkspace} /> : null}
      {empty && !footer ? <PickerNotice action={onConnectProvider ? <ConnectModels connect={onConnectProvider} /> : null}>Nothing is connected in this workspace.</PickerNotice> : null}
      {focusAlternative && !alternativeKey && hasOptions && onConnectProvider ? <PickerNotice action={<ConnectModels alternative connect={onConnectProvider} />}>Nothing else is connected in this workspace.</PickerNotice> : null}
      {footer}
    </Command>
  </div>;
}
