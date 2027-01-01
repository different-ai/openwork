import type { CloudImportedProvider } from "@/app/cloud/import-state";
import { chatModelStartSchema, cloudModelDisplaySchema } from "@openwork/types/den/remote-sessions";
import { providerProblemLabel } from "./model-catalog";
import type { ModelOption, ModelRef } from "@/app/types";
import { behaviorCapabilities, getModelBehaviorSummary, persistentCapability } from "@/app/lib/model-behavior";
import type { DesktopAppRestrictionChecker } from "@/app/cloud/desktop-app-restrictions";
import { autoNotOffered, freeAutoSwitchedOff } from "@/app/lib/inference-access";
import { getConnectedProviderItems } from "@/react-app/infra/provider-list-query";
import { filterCloudManagedModelOptions, markDisabledModelOptions, mergeModelOptions } from "../connections/provider-auth/assigned-model-options";
import { isCloudManagedProviderKey } from "../connections/provider-auth/cloud-provider-config";
import { filterEntitledModelOptions, hideBuiltInZenFallback, isProviderAllowedByDesktopPolicy } from "../connections/provider-auth/provider-policy";
import { modelRefKey } from "../session/models/model-collections-store";
import { freeAutoCoveredByOpenWorkModels, isAutoModel, isFreeAutoModel, starterModel, withAutoDefaultPin, withImportedModelMetadata, type ModelCatalogOption, type ModelPickerCatalogState, type RetainedModelSelection } from "./model-catalog";

type ProviderList = Parameters<typeof getConnectedProviderItems>[0];

function costsNothing(model: { cost?: { input?: number; output?: number } }) {
  return model.cost?.input === 0 && model.cost?.output === 0;
}

export function runtimeModelOptions(data: ProviderList, isNewProvider: (providerId: string) => boolean = () => false, liveEngine = false): ModelOption[] {
  return getConnectedProviderItems(data).flatMap((provider) => Object.entries(provider.models).map(([id, model]): ModelOption => {
    const summary = getModelBehaviorSummary(provider.id, model, null, provider.name);
    const ref = { providerID: provider.id, modelID: id };
    const persistent = liveEngine ? persistentCapability(model) : undefined;
    const behaviors = liveEngine ? behaviorCapabilities(model) : [];
    const display = liveEngine && model.options?.openworkDisplay
      ? cloudModelDisplaySchema.safeParse(model.options.openworkDisplay).data : undefined;
    const start = liveEngine && model.options?.openworkStart
      ? chatModelStartSchema.safeParse(model.options.openworkStart).data : undefined;
    return {
      ...ref, ...(persistent ? { persistent } : {}), ...(behaviors.length ? { behaviors } : {}), title: model.name || id, description: provider.name,
      behaviorTitle: summary.title, behaviorLabel: summary.label, behaviorDescription: summary.description,
      behaviorValue: summary.value, behaviorOptions: summary.options,
      isFree: isAutoModel(ref) || costsNothing(model),
      ...(provider.id === "opencode" && provider.source === "custom" && costsNothing(model) ? { zenFallback: true } : {}),
      ...(isNewProvider(provider.id) ? { isRecommended: true } : {}),
      ...(isCloudManagedProviderKey(provider.id) ? { source: "cloud" as const } : {}),
      ...(display?.gatewayProviderId ? {
        providerInstanceId: display.gatewayProviderId, providerType: display.provider,
        description: display.providerName ?? display.provider ?? provider.name, source: "gateway" as const,
      } : {}),
      ...(display?.problem ? { problem: providerProblemLabel(display.problem), credentialOwner: display.credentialOwner } : {}),
      ...(start ? { start, startsNewChats: !start.unavailable } : {}),
    };
  }));
}

export type ModelCatalogInput = {
  runtime: readonly ModelOption[] | null;
  fallback?: readonly ModelOption[];
  pending?: readonly ModelOption[];
  imports?: Record<string, CloudImportedProvider>;
  signedIn: boolean;
  restrictToCloud: boolean;
  checkRestriction: DesktopAppRestrictionChecker;
  disabledProviders?: readonly string[];
  gatewayProviderIds?: ReadonlySet<string>;
  autoStatus?: { providerID: string; modelID: string; defaultPinned?: boolean; code?: string | null };
  autoPending?: boolean;
  keepFreeChoice?: boolean;
};

export type ModelCatalog = {
  known: ModelCatalogOption[];
  options: ModelCatalogOption[];
};

export function buildModelCatalog(input: ModelCatalogInput): ModelCatalog {
  const runtime = input.runtime;
  const fallback = input.fallback ?? [];
  const merged = withImportedModelMetadata(mergeModelOptions(input.pending ?? [], mergeModelOptions(runtime ?? [], fallback)), input.imports ?? {})
    .map((option) => input.gatewayProviderIds?.has(option.providerID) ? { ...option, source: "gateway" as const } : option);
  const known = markDisabledModelOptions(filterCloudManagedModelOptions(merged, input.signedIn), input.disabledProviders ?? []);
  const entitled = filterEntitledModelOptions(known, { restrictToCloud: input.restrictToCloud, checkRestriction: input.checkRestriction });
  const autoHidden = input.autoPending === true || freeAutoSwitchedOff(input.autoStatus)
    || (input.keepFreeChoice && autoNotOffered(input.autoStatus));
  const freeAutoCovered = !input.keepFreeChoice && freeAutoCoveredByOpenWorkModels(entitled);
  const offered = entitled.filter((option) => autoHidden ? !isAutoModel(option) : !(freeAutoCovered && isFreeAutoModel(option)));
  const listed = input.restrictToCloud ? offered : hideBuiltInZenFallback(offered);
  return { known, options: withAutoDefaultPin(listed, input.autoStatus) };
}

export function personalDefaultOptions(
  options: readonly ModelOption[],
  assigned: readonly ModelOption[],
  disabledProviders: readonly string[],
): readonly ModelOption[] {
  const disabled = new Set(disabledProviders);
  return [
    ...options.filter(option => !/^ipr_/i.test(option.providerID) && !(option.providerID === "openwork" && option.modelID.startsWith("gwm_"))),
    ...assigned.filter(option => !disabled.has(option.providerID)),
  ];
}

export function resolveNewChatModel(input: {
  configured: { model: ModelRef | null; variant: string | null };
  options: readonly Pick<ModelOption, "providerID" | "modelID" | "isFree" | "disabled" | "gatewayAuthorization" | "problem">[];
  recent?: { model: ModelRef; variant: string | null } | null;
  signedOut: boolean;
  autoReady: boolean;
  connected: (model: ModelRef) => boolean;
}) {
  const usable = input.options.filter((option) => option.providerID && option.modelID && !option.disabled
    && !option.problem && !option.gatewayAuthorization && (!isAutoModel(option) || input.autoReady) && input.connected(option));
  const eligible = (model: ModelRef) => usable.some((option) => modelRefKey(option) === modelRefKey(model));
  if (input.recent && eligible(input.recent.model)) return input.recent;
  if (!input.signedOut || (input.configured.model && eligible(input.configured.model))) return input.configured;
  const next = starterModel(usable) ?? usable.find((option) => option.isFree) ?? usable[0];
  return { model: next ? { providerID: next.providerID, modelID: next.modelID } : null, variant: null };
}

export function withAutoActionState(options: readonly ModelCatalogOption[], auto: { blocked: boolean }): ModelCatalogOption[] {
  return auto.blocked ? options.map((option) => isAutoModel(option) ? { ...option, disabled: true } : option) : [...options];
}

export type RetainedSelectionInput = {
  current: ModelRef;
  catalog: ModelCatalog;
  remembered?: ModelOption;
  saved?: RetainedModelSelection;
  signedIn: boolean;
  restrictToCloud: boolean;
  checkRestriction: DesktopAppRestrictionChecker;
  catalogState: ModelPickerCatalogState["state"];
  sessionScoped: boolean;
};

export function resolveRetainedSelection(input: RetainedSelectionInput): RetainedModelSelection | undefined {
  const { current } = input;
  if (!current.providerID || !current.modelID) return undefined;
  const key = modelRefKey(current);
  const saved = input.saved && modelRefKey(input.saved.model) === key ? input.saved : undefined;
  const blockedBySaved = saved && (saved.reason === "policy" || saved.reason === "disabled");
  if (!blockedBySaved && input.catalog.options.some((option) => modelRefKey(option) === key && !option.disabled)) return undefined;
  const known = input.catalog.known.find((option) => modelRefKey(option) === key)
    ?? (input.remembered && modelRefKey(input.remembered) === key ? input.remembered : undefined);
  const policyBlocked = !isProviderAllowedByDesktopPolicy({ providerId: current.providerID, restrictToCloud: input.restrictToCloud, checkRestriction: input.checkRestriction });
  const signedOut = !input.signedIn && isCloudManagedProviderKey(current.providerID);
  const implicitStarter = !input.sessionScoped && !known && !saved && current.providerID === "opencode" && current.modelID === "big-pickle";
  const hiddenZenFallback = Boolean(known && !known.disabled && known.zenFallback === true);
  const hiddenFreeAuto = Boolean(known && !known.disabled && isFreeAutoModel(known) && freeAutoCoveredByOpenWorkModels(input.catalog.options));
  if (implicitStarter || ((hiddenZenFallback || hiddenFreeAuto) && !policyBlocked && !blockedBySaved)
    || (input.catalogState === "loading" && !policyBlocked && !signedOut)) return undefined;
  return {
    model: current,
    title: signedOut ? undefined : known?.title ?? saved?.title,
    description: signedOut ? undefined : known?.description ?? saved?.description,
    reason: policyBlocked ? "policy" : signedOut ? "signed-out" : saved?.reason ?? (known?.disabled ? "disabled" : "unavailable"),
  };
}

export function restoringModelOption(input: {
  current: ModelRef | undefined;
  restoring: boolean;
  runtime: readonly ModelOption[] | null;
  fallback?: readonly ModelOption[];
}): ModelOption | undefined {
  const { current } = input;
  if (!input.restoring || !current || !isCloudManagedProviderKey(current.providerID)) return undefined;
  const key = modelRefKey(current);
  return [...(input.runtime ?? []), ...(input.fallback ?? [])].find((option) => modelRefKey(option) === key);
}

export function withoutBlockedSelection(options: readonly ModelCatalogOption[], retained: RetainedModelSelection | undefined): ModelCatalogOption[] {
  if (!retained || (retained.reason !== "policy" && retained.reason !== "disabled")) return [...options];
  return options.filter((option) => modelRefKey(option) !== modelRefKey(retained.model));
}
