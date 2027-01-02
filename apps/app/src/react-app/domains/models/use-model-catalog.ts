import { isOpencodeV2Client } from "@/app/lib/opencode-v2-adapter";
import { freeAutoSwitchedOff } from "@/app/lib/inference-access";
import { useCallback, useContext, useEffect, useMemo, useRef } from "react";
import type { CloudImportedProvider } from "@/app/cloud/import-state";
import type { Client, ModelOption, ModelRef } from "@/app/types";
import type { DenOrgUsableGatewayProvider } from "@/app/lib/den";
import { applyGatewayWarnings, markChatStart } from "@/react-app/kernel/chat-defaults";
import { useChatModelSettings } from "@/react-app/kernel/chat-model-context";
import { newProvidersEvent } from "@/app/lib/provider-events";
import { useCheckDesktopRestriction } from "@/react-app/domains/cloud/desktop-config-provider";
import { useDenAuth } from "@/react-app/domains/cloud/den-auth-provider";
import { useAutoAccess } from "@/react-app/domains/cloud/auto-access-ui";
import { useGatewayModelSelection } from "@/react-app/domains/connections/provider-auth/gateway-model-access";
import { useProviderListQuery } from "@/react-app/infra/provider-list-query";
import { modelRefKey, useModelCollectionsStore } from "../session/models/model-collections-store";
import { buildModelCatalog, resolveRetainedSelection, restoringModelOption, runtimeModelOptions, withAutoActionState, withoutBlockedSelection } from "./catalog";
import { isAutoModel, type ModelCatalogOption, type ModelPickerCatalogState, type RetainedModelSelection } from "./model-catalog";
import { canRetryCloudCatalog, CloudEngineCatalogContext } from "@/react-app/kernel/cloud-catalog-state";
import type { ModelPickerListCatalogState } from "./model-picker-list";

export type UseModelCatalogInput = {
  client: Client | null;
  baseUrl: string;
  directory?: string;
  enabled: boolean;
  refreshWhen?: boolean;
  fallbackOptions?: readonly ModelOption[];
  cloudProvidersEnabled?: boolean;
  importedProviders?: Record<string, CloudImportedProvider>;
  pendingOptions?: readonly ModelOption[];
  disabledProviders?: readonly string[];
  gatewayProviderIds?: ReadonlySet<string>;
  gatewayInventory?: readonly DenOrgUsableGatewayProvider[] | null;
  keepFreeChoice?: boolean;
  isNewProvider?: (providerId: string) => boolean;
  current?: ModelRef;
  savedSelection?: RetainedModelSelection;
  sessionScoped?: boolean;
  openWorkModelsSyncing?: boolean;
};

export type ModelCatalogView = {
  options: ModelCatalogOption[];
  knownOptions: ModelCatalogOption[];
  actionOptions: ModelCatalogOption[];
  catalogState: ModelPickerListCatalogState;
  retainedSelection?: RetainedModelSelection;
  currentOption?: ModelOption;
  restoring: boolean;
  restrictToCloud: boolean;
  autoVisible: boolean;
  error: unknown;
  refetch: () => Promise<unknown>;
};

export function providerListLoadState(input: {
  isError: boolean;
  isPending: boolean;
  isPlaceholderData: boolean;
  active: boolean;
}): ModelPickerCatalogState["state"] {
  if (input.isError) return "error";
  if (input.isPlaceholderData || (input.active && input.isPending)) return "loading";
  return "ready";
}

export function useModelCatalog(input: UseModelCatalogInput): ModelCatalogView {
  const settings = useChatModelSettings();
  const inventory = input.gatewayInventory === undefined ? settings.providers : input.gatewayInventory;
  const keepFreeChoice = input.keepFreeChoice ?? Boolean(settings.save);
  const auth = useDenAuth();
  const signedIn = input.cloudProvidersEnabled ?? auth.isSignedIn;
  const checkRestriction = useCheckDesktopRestriction();
  const providers = useProviderListQuery({ client: input.client, baseUrl: input.baseUrl, directory: input.directory || undefined, enabled: input.enabled && Boolean(input.client), showSavedWhileLoading: true });
  const refetch = providers.refetch;
  const cloudEngineCatalog = useContext(CloudEngineCatalogContext);
  const refreshOnOpen = input.refreshWhen && input.client && !cloudEngineCatalog;
  useEffect(() => {
    if (refreshOnOpen) void refetch();
  }, [refreshOnOpen, refetch]);
  const refreshOnProviderChange = Boolean(input.client) && (!cloudEngineCatalog || canRetryCloudCatalog(providers.error));
  useEffect(() => {
    if (!refreshOnProviderChange) return;
    const refresh = () => { void refetch(); };
    window.addEventListener(newProvidersEvent, refresh);
    return () => window.removeEventListener(newProvidersEvent, refresh);
  }, [refreshOnProviderChange, refetch]);

  const liveEngine = Boolean(input.client && isOpencodeV2Client(input.client) && providers.isSuccess && !providers.isPlaceholderData && !providers.isPaused);
  const runtime = useMemo(() => providers.data?.all ? runtimeModelOptions(providers.data, input.isNewProvider, liveEngine) : null, [providers.data, input.isNewProvider, liveEngine]);
  const restrictToCloud = checkRestriction({ restriction: "allowCustomProviders" });
  const autoPresent = Boolean(runtime?.some(isAutoModel) || input.fallbackOptions?.some(isAutoModel) || (input.current && isAutoModel(input.current)));
  const { query: autoQuery } = useAutoAccess(autoPresent);
  const autoStatus = autoQuery.data;
  const autoPending = autoPresent && autoQuery.isPending && autoQuery.fetchStatus !== "idle";
  const raw = useMemo(() => buildModelCatalog({
    runtime, fallback: input.fallbackOptions, pending: input.pendingOptions, imports: input.importedProviders,
    signedIn, restrictToCloud, checkRestriction, disabledProviders: input.disabledProviders,
    gatewayProviderIds: input.gatewayProviderIds, autoStatus, autoPending, keepFreeChoice,
  }), [runtime, input.fallbackOptions, input.pendingOptions, input.importedProviders, signedIn, restrictToCloud, checkRestriction,
    input.disabledProviders, input.gatewayProviderIds, autoStatus, autoPending, keepFreeChoice]);
  const catalog = useMemo(() => ({
    known: applyGatewayWarnings(raw.known, inventory),
    options: markChatStart(applyGatewayWarnings(raw.options, inventory), settings.start),
  }), [raw, inventory, settings.start]);

  const cloudState = cloudEngineCatalog?.cloudCatalogState;
  const cloudUnavailable = cloudState === "error" || cloudState === "empty";
  const cloudMessage = cloudEngineCatalog?.cloudCatalogMessage ?? undefined;
  const catalogState: ModelPickerListCatalogState = {
    state: cloudState === "empty" ? "ready" : cloudState ?? providerListLoadState({ ...providers, active: Boolean(input.client) && input.enabled }),
    lastVerifiedAt: cloudUnavailable ? undefined : providers.dataUpdatedAt || undefined,
    refreshing: providers.isFetching,
    onRetry: cloudEngineCatalog ? cloudEngineCatalog.onRetryCloudCatalog : input.client ? () => refetch() : undefined,
    ...(cloudState === "error" ? { errorMessage: cloudMessage } : cloudState === "empty" ? { emptyMessage: cloudMessage } : {}),
  };

  const identityScope = JSON.stringify([input.baseUrl, auth.status, auth.verifiedIdentity]);
  const remembered = useRef<{ scope: string; option: ModelOption } | null>(null);
  const current = input.current;
  const selectable = current ? catalog.options.find((option) => modelRefKey(option) === modelRefKey(current) && !option.disabled) : undefined;
  useEffect(() => { if (selectable) remembered.current = { scope: identityScope, option: selectable }; }, [selectable, identityScope]);
  const rememberedOption = remembered.current?.scope === identityScope ? remembered.current.option : undefined;
  const retainedSelection = current && !cloudUnavailable ? resolveRetainedSelection({
    current, catalog, remembered: rememberedOption, saved: input.savedSelection, signedIn,
    restrictToCloud, checkRestriction, sessionScoped: input.sessionScoped ?? false,
    catalogState: autoPending && isAutoModel(current) ? "loading" : catalogState.state,
  }) : undefined;
  const options = useMemo(() => cloudUnavailable ? [] : withoutBlockedSelection(catalog.options, retainedSelection), [cloudUnavailable, catalog.options, retainedSelection?.model.providerID, retainedSelection?.model.modelID, retainedSelection?.reason]);
  const auto = options.find(isAutoModel);
  const autoBlocked = Boolean(input.openWorkModelsSyncing);
  const actionOptions = useMemo(() => withAutoActionState(options, { blocked: autoBlocked }), [options, autoBlocked]);
  const hiddenByChoice = retainedSelection?.reason === "policy" || retainedSelection?.reason === "disabled";
  const restoring = auth.status === "checking" && !signedIn;
  const restoringOption = restoringModelOption({ current, restoring, runtime, fallback: input.fallbackOptions });

  return {
    options, knownOptions: catalog.known, actionOptions, catalogState, retainedSelection, restrictToCloud,
    currentOption: selectable ?? (current ? catalog.known.find((option) => modelRefKey(option) === modelRefKey(current)) ?? (rememberedOption && modelRefKey(rememberedOption) === modelRefKey(current) ? rememberedOption : undefined) : undefined) ?? restoringOption,
    restoring,
    autoVisible: !cloudUnavailable && !freeAutoSwitchedOff(autoStatus) && !hiddenByChoice && (Boolean(auto) || Boolean(current && isAutoModel(current))),
    error: providers.error,
    refetch,
  };
}

export function useModelChoice(contextKey: string) {
  const gateway = useGatewayModelSelection(contextKey);
  const select = gateway.select;
  const choose = useCallback((option: ModelOption, commit: () => void) => {
    if (option.disabled) return;
    select(option, () => {
      useModelCollectionsStore.getState().recordRecent(option);
      commit();
    });
  }, [select]);
  return { choose, loginOpen: gateway.loginOpen, pendingOptions: gateway.options, disabledProviders: gateway.disabledProviders };
}
