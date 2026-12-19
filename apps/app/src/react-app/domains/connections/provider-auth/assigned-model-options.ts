import type { DenOrgLlmProvider, DenOrgUsableGatewayProvider } from "@/app/lib/den";
import type { ModelOption } from "@/app/types";
import { t } from "@/i18n";
import {
  getCloudManagedProviderId,
  getCloudProviderEnv,
  isCloudManagedProviderKey,
} from "./cloud-provider-config";

export function filterCloudManagedModelOptions<T extends Pick<ModelOption, "providerID">>(
  options: readonly T[],
  cloudProvidersEnabled: boolean,
): T[] {
  return cloudProvidersEnabled
    ? [...options]
    : options.filter((option) => !isCloudManagedProviderKey(option.providerID));
}

export function hasUsableCloudProviderCredential(
  provider: Pick<DenOrgLlmProvider, "providerConfig" | "hasApiKey" | "hasMyCredential">,
): boolean {
  return (
    provider.hasApiKey ||
    provider.hasMyCredential === true ||
    getCloudProviderEnv(provider.providerConfig).length === 0
  );
}

export function assignedModelOptions(
  providers: readonly DenOrgLlmProvider[],
): ModelOption[] {
  return providers.flatMap((provider) => {
    if (!hasUsableCloudProviderCredential(provider)) return [];
    const providerID = getCloudManagedProviderId(provider);
    if (!providerID) return [];

    return provider.models.flatMap((model) => {
      const modelID = model.id.trim();
      if (!modelID) return [];

      const option: ModelOption = {
        providerID,
        modelID,
        title: model.name.trim() || modelID,
        description: provider.name.trim() || provider.providerId.trim() || providerID,
        behaviorTitle: t("model_behavior.title_reasoning"),
        behaviorLabel: t("settings.default_label"),
        behaviorDescription: "",
        behaviorValue: null,
        isFree: false,
        source: providerID.startsWith("ipr_") ? "gateway" : "cloud",
        organizationPinOrder: provider.pinnedModelIds?.includes(modelID) ? provider.pinnedModelIds.indexOf(modelID) : undefined,
      };
      return [option];
    });
  });
}

export function assignedGatewayModelOptions(
  providers: readonly DenOrgUsableGatewayProvider[],
): ModelOption[] {
  return providers.flatMap((provider) => provider.models.map((model) => ({
    providerID: provider.id,
    modelID: model.id,
    title: model.name,
    description: provider.name,
    behaviorTitle: t("model_behavior.title_reasoning"),
    behaviorLabel: t("settings.default_label"),
    behaviorDescription: "",
    behaviorValue: null,
    isFree: false,
    source: "gateway",
  })));
}

export function markDisabledModelOptions(options: readonly ModelOption[], disabledProviderIds: readonly string[]): ModelOption[] {
  const disabled = new Set(disabledProviderIds);
  return options.map((option) => disabled.has(option.providerID) ? { ...option, disabled: true } : option);
}

export function mergeModelOptions(
  primary: readonly ModelOption[],
  fallback: readonly ModelOption[],
): ModelOption[] {
  const merged = new Map<string, ModelOption>();
  for (const option of fallback) {
    merged.set(`${option.providerID}:${option.modelID}`, option);
  }
  for (const option of primary) {
    const key = `${option.providerID}:${option.modelID}`;
    const assigned = merged.get(key);
    merged.set(key, { ...assigned, ...option,
      source: option.source ?? assigned?.source,
      organizationPinOrder: assigned?.organizationPinOrder ?? option.organizationPinOrder,
    });
  }
  return [...merged.values()];
}
