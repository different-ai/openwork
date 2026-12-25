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
import { currentLocale, t } from "@/i18n";

export function ModelSourceIcon({ model }: { model: ModelRef & { source?: ModelOption["source"] } }) {
  const source = modelSource(model);
  const Icon = source === "gateway" ? Cloud : source === "organization" ? Building : Laptop;
  return <Icon role="img" aria-label={MODEL_SOURCE_LABELS[source]} className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.5} />;
}

function ProviderMark({ model, description, retained = false }: { model: ModelRef & { title?: string }; description?: string; retained?: boolean }) {
  const maker = retained ? null : modelMakerId(model);
  return <div data-slot="model-provider-mark" className="flex size-4 shrink-0 items-center justify-center">
    {isAutoRouterModel(model) ? <Sparkles aria-hidden="true" strokeWidth={1.5} className="size-4 text-dls-accent dark:text-foreground" />
      : <ProviderIcon providerId={maker ?? (retained ? undefined : model.providerID)} providerName={maker ? undefined : description} size={16} />}
  </div>;
}

const SEARCH_GROUP = "Search results";
const groupHeading = (value: string) => value === "Pinned" ? t("models.group_pinned") : value === "Recent" ? t("composer.plus_recent") : value;
const UNLABELED_GROUPS = new Set([SEARCH_GROUP, AUTO_ROUTER_GROUP]);
const MIXED_GROUPS = new Set(["Pinned", "Recent", "OpenWork Models", SEARCH_GROUP]);

function ModelLoadingRows({ rows = 3, label = t("models.loading_models"), still = false }: { rows?: number; label?: string; still?: boolean }) {
  return <div role="status" aria-label={label} data-testid={still ? "model-catalog-unloaded" : "model-catalog-loading"} className={still ? "px-2 pb-2 [&_[data-slot=skeleton]]:animate-none [&_[data-slot=skeleton]]:bg-gray-4" : "px-2 pb-2"}>
    {Array.from({ length: rows }, (_, index) => index).map((index) => <div key={index} className="flex h-9 items-center gap-2.5 px-2"><Skeleton className="size-4 rounded" /><Skeleton className={`h-2.5 rounded ${index % 2 ? "w-28" : "w-36"}`} /></div>)}
  </div>;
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
    const listed = [...new Set(available.map((option) => option.providerID))].map((id) => {
      const models = available.filter((option) => option.providerID === id);
      return { id, name: models[0]?.description?.trim() || id, source: models[0] ? MODEL_SOURCE_LABELS[modelSource(models[0])] : "", count: models.length };
    });
    return listed.map((provider) => ({
      ...provider,
      label: provider.source && listed.some((other) => other.id !== provider.id && other.name === provider.name) ? `${provider.name} · ${provider.source}` : provider.name,
    })).sort((a, b) => a.label.localeCompare(b.label));
  }, [options]);
  const selectedProvider = providers.find((provider) => provider.id === providerId);
  const scopedOptions = useMemo(() => {
    const labels = new Map(providers.filter((provider) => provider.label !== provider.name).map((provider) => [provider.id, provider.label]));
    const scoped = selectedProvider ? options.filter((option) => option.providerID === selectedProvider.id) : options;
    return labels.size ? scoped.map((option) => labels.has(option.providerID) ? { ...option, description: labels.get(option.providerID) } : option) : scoped;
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
  const alternative = pins.find((option) => !isAutoModel(option) && modelRefKey(option) !== modelRefKey(current))
    ?? options.find((option) => !option.disabled && !isAutoModel(option) && modelRefKey(option) !== modelRefKey(current));
  const alternativeKey = alternative ? modelRefKey(alternative) : undefined;
  useEffect(() => {
    if (!focusAlternative) return;
    const frame = requestAnimationFrame(() => {
      const row = [...(root.current?.querySelectorAll<HTMLElement>("[data-model-key]") ?? [])].find((item) => item.dataset.modelKey === alternativeKey);
      const target = row ?? root.current?.querySelector<HTMLInputElement>("[data-model-search]");
      target?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [focusAlternative, alternativeKey]);
  const clearSearch = () => {
    onQueryChange("");
    root.current?.querySelector<HTMLInputElement>("[data-model-search]")?.focus({ preventScroll: true });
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
  const retainedName = retained ? (fixedModelTitle(retained.model) ?? (retained.title ? modelTitle({ ...retained.model, title: retained.title, description: retained.description }) : t("models.saved_model"))) : "";
  const retainedVisible = retained && (!selectedProvider || retained.model.providerID === selectedProvider.id) && (!query.trim() || `${retainedName} ${retained.description ?? ""}`.toLowerCase().includes(query.trim().toLowerCase()));
  const retainedState = retainedCopy?.subtitle;
  const retainedSubtitle = [retained && !isAutoModel(retained.model) ? retained.description?.trim() : null, retainedState].filter(Boolean).join(" · ");
  const retainedPinned = Boolean(retained && favorites.some((favorite) => modelRefKey(favorite) === modelRefKey(retained.model)));
  const retainedLabel = retainedPinned ? t("models.group_pinned") : t("models.saved_selection");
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
      <CommandHeader className={leading ? "flex items-center gap-0" : undefined}>{leading}<CommandInput ref={searchInputRef} autoFocus={autoFocusSearch} data-model-search="" aria-label={t("models.search_all_models")} placeholder={t("settings.search_models")} className="h-8 text-base sm:text-base md:text-base lg:text-sm" /></CommandHeader>
      {providers.length > 1 ? <div className="border-b border-border px-2 py-1">
        <Select value={selectedProvider?.id ?? ""} onValueChange={(value) => { setProviderId(value ?? ""); onQueryChange(""); }}>
          <SelectTrigger aria-label={t("models.filter_models_by_provider")} size="sm" className="w-full rounded-md border-0 bg-transparent px-2 font-normal shadow-none">
            <SelectValue>{selectedProvider?.label ?? t("common.all_providers")}</SelectValue>
          </SelectTrigger>
          <SelectContent align="start">
            <SelectItem value="">{t("common.all_providers")}</SelectItem>
            {providers.map((provider) => <SelectItem key={provider.id} value={provider.id}>
              <ProviderIcon providerId={provider.id} providerName={provider.name} size={16} />
              <span className="min-w-0 flex-1 truncate">{provider.label}</span>
              <span className="text-muted-foreground">{provider.count}</span>
            </SelectItem>)}
          </SelectContent>
        </Select>
      </div> : null}
      <CommandPanel className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain [scrollbar-width:thin] [&>[data-slot=scroll-area]]:h-auto">
        {retainedVisible ? <div data-testid="retained-selected-model" aria-disabled="true" aria-label={t("models.current_model", { retained_name: retainedName, retained_subtitle: retainedSubtitle })} className="px-2 pt-2">
          <p className="flex h-7 items-center px-2 text-xs text-muted-foreground">{retainedLabel}</p>
          <div className="flex min-h-11 items-center gap-2 rounded-md px-2 py-1 text-sm opacity-55">
            <ProviderMark model={retained.model} description={retained.description} retained />
            <span className="min-w-0 flex-1 leading-[18px]"><span className="block truncate font-medium">{retainedName}</span><span className="block text-muted-foreground">{retainedSubtitle}</span></span>
            <span className="flex size-4 shrink-0 items-center justify-center">{retained.reason === "policy" ? <Lock aria-label={t("context_panel.permission_action_deny")} strokeWidth={1.5} className="size-4" /> : <Check aria-hidden="true" className="size-4" />}</span>
          </div>
        </div> : null}
        {loading && !hasOptions ? <ModelLoadingRows /> : null}
        {search && groups.length > 0 && (providerMiss || searchIntentSummary(search.intent)) ? <p role="status" data-testid="model-search-provider-miss" className="px-4 pb-1 pt-3 text-xs text-muted-foreground">
          {[providerMiss ? (search.modelWords.length ? t("models.no_on_showing_other_providers", { model_words: search.modelWords.join(" "), label: providerMiss.label }) : t("models.has_no_models_here", { label: providerMiss.label })) : null,
            searchIntentSummary(search.intent)].filter(Boolean).join(" ")}
        </p> : null}
        {!loading && !emptyMessage && !(failed && catalogState?.errorMessage) && groups.length === 0 && query.trim() ? <div role="status" className="flex flex-col items-center gap-1 px-4 py-7 text-center text-sm">
          <p>{t("models.no_models_match", { query: query.trim() })}</p><p className="text-muted-foreground">{t("models.try_another_model_name_or_provider")}</p>
          <Button size="sm" variant="outline" className="mt-2" onClick={providerRecovery ? () => onQueryChange(providerRecovery.query) : clearSearch}>{providerRecovery ? t("models.show_all_models", { label: String(providerRecovery.label) }) : t("agents.permissions_search_clear")}</Button>
        </div> : null}
        {empty ? <div role="status" className="flex flex-col items-center gap-1 px-4 py-7 text-center text-sm" data-testid="model-catalog-empty">
          <p>{t("models.no_models_yet")}</p><p className="text-muted-foreground">{onConnectProvider ? <>{t("models.connect_a_provider_or_turn_openwork_free")} {onOpenProviderSettings ? <button type="button" className="text-foreground underline-offset-2 hover:underline focus-visible:underline focus-visible:outline-none" onClick={onOpenProviderSettings}>{t("models.ai_providers")}</button> : t("models.ai_providers")}.</> : t("models.your_organization_manages_model_access_ask")}</p>
        </div> : null}
        <CommandList>
          {(group: ModelGroup) => <CommandGroup key={group.value} items={group.items}>
            {group.value === mergedLabel || UNLABELED_GROUPS.has(group.value) ? null : <CommandGroupLabel className="flex min-h-7 items-center">{groupHeading(group.value)}</CommandGroupLabel>}
            <CommandCollection>{(option: ModelOption) => {
              const key = modelRefKey(option);
              const name = modelTitle(option);
              const fixed = immutableModelPin(option);
              const active = modelRefKey(current) === key;
              const blocked = !canSelect(option);
              const subtitle = active && failed ? (modelSubtitle(option) ? t("models.availability_not_verified", { model_subtitle: modelSubtitle(option) }) : t("models.availability_not_verified_2", { model_subtitle: modelSubtitle(option) })) : modelSubtitle(option);
              const meta = isAutoRouterModel(option) ? subtitle
                : [MIXED_GROUPS.has(group.value) ? option.description?.trim() : null, modelStateLabel(option),
                  active && failed ? t("models.availability_not_verified_3") : null].filter(Boolean).join(" · ");
              const media = blocked || option.gatewayAuthorization ? undefined : mediaCapabilities.get(key);
              const audio = Boolean(media?.audio.length);
              const video = Boolean(media?.video.length);
              const mediaLabel = audio && video ? t("models.accepts_audio_and_video") : audio ? t("models.accepts_audio") : video ? t("models.accepts_video") : undefined;
              const applies = search ? searchIntentTag(option, search.intent) : null;
              const pinLabel = pinned.has(key) ? t("common.unpin") : t("models.pin_to_top");
              const actions: MenuAction[] = [
                { type: "item", id: "pin", label: fixed ? t("models.pinned_by_your_org") : pinLabel, webContent: fixed ? undefined : menuChord(pinLabel, "⇧P"), disabled: fixed || blocked, onSelect: () => toggle(option) },
                { type: "item", id: "default", label: t("models.set_as_workspace_default"), disabled: !onSetWorkspaceDefault || blocked, onSelect: async () => { if (canSelect(option) && onSetWorkspaceDefault) { const saved = await onSetWorkspaceDefault(option, active ? currentBehaviorValue ?? null : null); if (saved !== false) markExplicitModelChoice(); } } },
                { type: "item", id: "select", label: t("models.switch_to_this_model"), webContent: menuChord(t("models.switch_to_this_model"), "⏎"), disabled: blocked, onSelect: () => select(option) },
                { type: "item", id: "copy", label: t("models.copy_model_id"), onSelect: () => navigator.clipboard.writeText(`${option.providerID}/${option.modelID}`) },
              ];
              return <ActionContextMenu key={key} actions={actions} render={<CommandItem
                value={`${group.value}:${key} ${name} ${subtitle}`} disabled={blocked}
                data-model-key={key} data-checked={active} data-testid={`model-option-${option.providerID}-${option.modelID}`}
                aria-label={(active ? t("models.current_model_2", { name, subtitle, model_source_labels: MODEL_SOURCE_LABELS[modelSource(option)] }) : `${name}, ${subtitle}, ${MODEL_SOURCE_LABELS[modelSource(option)]}`)}
                aria-description={mediaLabel}
                tabIndex={blocked ? -1 : 0} className="group/model min-h-9 gap-2.5 rounded-lg px-2 py-1.5 text-sm data-disabled:opacity-55"
                onFocus={() => setHighlighted(option)} onClick={() => select(option)}
                onKeyDown={(event) => { if (event.key === "Enter" && event.target === event.currentTarget) { event.preventDefault(); select(option); } }}
              />}>
                <ProviderMark model={option} description={option.description} />
                <span data-slot="model-label" className="min-w-0 flex-1 leading-5">
                  <span className={`block truncate${active ? " font-medium" : ""}`} title={name}>{name}</span>
                  {meta ? <span className="block truncate text-xs text-muted-foreground" title={meta}>{meta}</span> : null}
                </span>
                {mediaLabel ? <Tooltip>
                  <TooltipTrigger render={<span />} data-model-input-capabilities className="inline-flex shrink-0 items-center gap-1 text-muted-foreground opacity-0 transition-opacity duration-150 group-hover/model:opacity-70 group-focus-visible/model:opacity-70 motion-reduce:transition-none">
                    {audio ? <Headphones aria-hidden="true" className="size-4" strokeWidth={1.5} /> : null}
                    {video ? <Video aria-hidden="true" className="size-4" strokeWidth={1.5} /> : null}
                  </TooltipTrigger>
                  <TooltipContent>{mediaLabel}</TooltipContent>
                </Tooltip> : null}
                {applies ? <span data-testid="model-search-applies" className="shrink-0 text-xs text-muted-foreground">{applies}</span> : null}
                {shortcutLabels.get(key) ? <kbd data-testid="model-shortcut-key" className="shrink-0 rounded border border-border/70 bg-muted/40 px-1.5 py-0.5 font-mono text-[10px] leading-none text-muted-foreground">{shortcutLabels.get(key)}</kbd> : null}
                <span className="flex size-6 shrink-0 items-center justify-center">{!fixed && !blocked ? <Button type="button" variant="ghost" size="icon-sm" aria-label={`${pinLabel}: ${name}`} title={pinLabel}
                  className="size-6 text-muted-foreground opacity-0 transition-opacity duration-150 hover:text-foreground focus:opacity-100 group-hover/model:opacity-100 group-focus-within/model:opacity-100"
                  onPointerDown={(event) => { event.preventDefault(); event.stopPropagation(); }} onKeyDown={(event) => event.stopPropagation()}
                  onClick={(event) => { event.preventDefault(); event.stopPropagation(); toggle(option); }}>
                  {pinned.has(key) ? <PinOff aria-hidden="true" strokeWidth={1.5} className="size-3.5" /> : <Pin aria-hidden="true" strokeWidth={1.5} className="size-3.5" />}
                </Button> : null}</span>
                <span data-slot="model-selection" className="flex size-4 shrink-0 items-center justify-center">{active ? <Check aria-hidden="true" className="size-4 text-foreground" /> : null}</span>
              </ActionContextMenu>;
            }}</CommandCollection>
          </CommandGroup>}
        </CommandList>
        {loading && hasOptions ? <ModelLoadingRows /> : null}
        {failed && !verified && hasOptions && !query.trim() ? <ModelLoadingRows rows={2} label={t("models.other_models_not_loaded")} still /> : null}
      </CommandPanel>
      {failed ? <PickerNotice tone={verified ? "neutral" : "error"} role="alert" testId="model-catalog-error" action={<Button size="sm" variant="outline" disabled={!catalogState?.onRetry || retryBusy || catalogState.refreshing} onClick={() => void retry()}>{t("common.retry")}</Button>}>
        {catalogState?.errorMessage ?? (verified ? <>{t("models.showing_models_from")} <time dateTime={verified.toISOString()}>{verified.toLocaleTimeString(currentLocale(), { hour: "2-digit", minute: "2-digit" })}</time>{t("models.couldnt_refresh_just_now")}</> : hasOptions ? t("models.couldnt_load_the_rest_of_your_models") : t("models.couldnt_load_your_models_try_again"))}
      </PickerNotice> : null}
      {emptyMessage ? <PickerNotice testId="model-catalog-empty" action={catalogState?.onRetry ? <Button size="sm" variant="outline" disabled={retryBusy || catalogState.refreshing} onClick={() => void retry()}>{t("composer.computer_setup_check_again")}</Button> : null}>
        {emptyMessage}
      </PickerNotice> : null}
      {retainedCopy && !query.trim() ? <PickerNotice action={<>
        {retained?.reason === "unavailable" && catalogState?.onRetry ? <Button size="sm" variant="outline" disabled={retryBusy || catalogState.refreshing} onClick={() => void retry()}>{t("common.refresh")}</Button> : null}
        {retained?.reason === "disabled" && onOpenProviderSettings ? <Button size="sm" variant="outline" onClick={onOpenProviderSettings}>{t("models.ai_providers")}</Button> : null}
      </>}>{retainedCopy.detail}</PickerNotice> : null}
      {openWorkModelsSyncing ? <AutoPickerRecovery state="sync" onReload={onReloadWorkspace} /> : null}
      {empty ? <PickerNotice action={onConnectProvider ? <Button size="sm" onClick={onConnectProvider}>{t("models.connect_provider")}</Button> : null}>{t("models.nothing_is_connected_in_this_workspace")}</PickerNotice> : null}
      {focusAlternative && !alternativeKey && hasOptions && onConnectProvider ? <PickerNotice action={<Button size="sm" variant="outline" onClick={onConnectProvider}>{t("models.connect_provider")}</Button>}>{t("models.nothing_else_is_connected_in_this_workspace")}</PickerNotice> : null}
      {footer}
    </Command>
  </div>;
}
