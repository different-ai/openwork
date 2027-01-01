import { nativeGatewayPinPrefix } from "@openwork/types/extensions";
import { persistentModelSchema, type CloudChatTurn, type PersistentModel } from "@openwork/types/den/remote-sessions";
import type { ModelBehaviorOption, ModelOption, ModelRef, PersistentTurn, ProviderListItem } from "../types";
import { t } from "../../i18n";
import { FAST_DEFAULT_VARIANT, FAST_VARIANT_PREFIX, fastVariantId } from "@openwork/types/cloud-model-fast";

const groqClassifiers = new Set([
  "meta-llama/llama-prompt-guard-2-22m",
  "meta-llama/llama-prompt-guard-2-86m",
  "meta-llama/llama-guard-4-12b",
  "llama-guard-3-8b",
]);

export function isGroqClassifier(providerID: string, modelID: string) {
  return providerID === "groq" && groqClassifiers.has(modelID);
}

export const persistentUnavailable = "This option is no longer available for this model. Choose another effort before sending.";
export const isPersistentEffort = (value?: string | null) => value?.startsWith("ow_persist_") === true;
const reserved = (value: string) => isPersistentEffort(value) || value.startsWith("ow_behavior_");
export const reservedEffort = (value?: string | null) => {
  const prefix = FAST_VARIANT_PREFIX + "variant/";
  return !!value && reserved(value.startsWith(prefix) ? value.slice(prefix.length) : value);
};

export function persistentCapability(model: ProviderListItem["models"][string]): PersistentModel | undefined {
  const entries = Object.entries(model.variants ?? {}).filter(([id]) => isPersistentEffort(id));
  if (entries.length !== 1) return;
  const [variant, settings] = entries[0];
  if (settings.disabled || !("openworkPersistent" in settings)) return;
  return persistentModelSchema.safeParse({ variant, pin: settings.openworkPersistent }).data;
}

export function behaviorCapabilities(model: ProviderListItem["models"][string]): PersistentModel[] {
  return Object.entries(model.variants ?? {}).flatMap(([id, settings]) => {
    if (!id.startsWith("ow_behavior_") || settings.disabled || !("openworkBehavior" in settings)) return [];
    const choice = persistentModelSchema.safeParse(settings.openworkBehavior).data;
    return choice?.variant === id && choice.behaviorId ? [choice] : [];
  });
}

export function persistentMatches(grant: PersistentModel | undefined, capability: PersistentModel | undefined) {
  return !!grant && grant.variant === capability?.variant && grant.pin === capability.pin && grant.behaviorId === capability.behaviorId;
}

export function supportsTurn(model: Pick<ModelOption, "persistent" | "behaviors"> | undefined, grant: PersistentModel) {
  if (isPersistentEffort(grant.variant)) return !grant.behaviorId && persistentMatches(grant, model?.persistent);
  const choices = model?.behaviors?.filter(item => item.variant === grant.variant);
  return grant.variant.startsWith("ow_behavior_") && !!grant.behaviorId && choices?.length === 1 && persistentMatches(grant, choices[0]);
}

export function nativeGatewayTurn(model?: ModelOption): PersistentTurn | undefined {
  const grant = model?.persistent;
  if (!model || model.disabled || !grant?.pin.startsWith(nativeGatewayPinPrefix) || !isPersistentEffort(grant.variant) ||
      !model.modelID.startsWith("gwm_") || (model.providerID !== "openwork" && !model.providerID.startsWith("ipr_"))) return;
  return { ...grant, providerID: model.providerID, modelID: model.modelID, current: () => true };
}

export function persistentOption(
  model: ModelOption | undefined, grant: (PersistentModel & { current(): boolean }) | undefined,
): PersistentTurn | undefined {
  if (!model || model.disabled || !grant || !supportsTurn(model, grant) || !grant.current()) return;
  return { ...grant, providerID: model.providerID, modelID: model.modelID };
}

export function currentPersistentTurn(turn: PersistentTurn, model: ModelRef | null | undefined) {
  return turn.current() && turn.modelID === model?.modelID && turn.providerID === model.providerID;
}

export function turnEffort(
  model: ModelRef | null | undefined, saved: string | null | undefined, turn?: PersistentTurn,
) {
  if (!turn) return reservedEffort(saved) ? null : saved;
  if (!currentPersistentTurn(turn, model)) throw new Error(persistentUnavailable);
  return turn.variant;
}

export function cloudTurnEffort(model: CloudChatTurn["model"], turn: PersistentTurn, options: readonly ModelOption[]) {
  const selected = options.find(item => item.providerID === model?.providerId && item.modelID === model.modelId);
  if (!model || selected?.disabled || !supportsTurn(selected, turn)) throw new Error(persistentUnavailable);
  const variant = turnEffort({ providerID: model.providerId, modelID: model.modelId }, null, turn);
  if (!variant) throw new Error(persistentUnavailable);
  return { ...model, variant };
}

type ProviderModel = ProviderListItem["models"][string];

const WELL_KNOWN_VARIANT_ORDER = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "persistent",
] as const;

function defaultBehaviorOption(): ModelBehaviorOption {
  return {
    value: null,
    label: t("settings.default_label"),
    description: t("settings.provider_default_desc"),
  };
}

export const normalizeModelBehaviorValue = (value: string | null) => {
  return value?.trim() && !reservedEffort(value.trim()) ? value : null;
};

const getVariantKeys = (model: ProviderModel | undefined) => Object.entries(model?.variants ?? {})
  .filter(([key, value]) => !reservedEffort(key) && value.disabled !== true).map(([key]) => key);

export const FAST_PRICING_WARNING = "Fast uses priority processing at higher pricing. Effort is unchanged.";

export function getModelBehaviorControls<T extends Pick<ModelBehaviorOption, "value">>(options: readonly T[], value: string | null) {
  const hasFast = options.some((option) => option.value === FAST_DEFAULT_VARIANT);
  const standard = options.filter((option) => !hasFast || !option.value?.startsWith(FAST_VARIANT_PREFIX));
  const fastBase = hasFast ? standard.find((option) => fastVariantId(option.value) === value) : undefined;
  const base = fastBase ?? standard.find((option) => option.value === value);
  const counterpart = base && options.find((option) => option.value === fastVariantId(base.value));
  return {
    hasFast,
    fast: fastBase !== undefined,
    toggleValue: counterpart ? (fastBase ? base?.value : counterpart.value) : undefined,
    options: fastBase ? standard.flatMap((option) => {
      const fastOption = options.find((entry) => entry.value === fastVariantId(option.value));
      return fastOption ? [{ ...option, value: fastOption.value }] : [];
    }) : standard,
  };
}

const sortVariantKeys = (keys: string[]) =>
  keys.slice().sort((a, b) => {
    const aIndex = WELL_KNOWN_VARIANT_ORDER.indexOf(a as (typeof WELL_KNOWN_VARIANT_ORDER)[number]);
    const bIndex = WELL_KNOWN_VARIANT_ORDER.indexOf(b as (typeof WELL_KNOWN_VARIANT_ORDER)[number]);
    if (aIndex !== -1 || bIndex !== -1) {
      if (aIndex === -1) return 1;
      if (bIndex === -1) return -1;
      return aIndex - bIndex;
    }
    return a.localeCompare(b);
  });

const providerFamily = (providerID: string, providerName?: string | null) => {
  const normalizedId = providerID.trim().toLowerCase();
  if (["anthropic", "openai", "google", "opencode"].includes(normalizedId)) {
    return normalizedId;
  }

  const normalizedName = providerName?.trim().toLowerCase() ?? "";
  if (normalizedName.includes("anthropic")) return "anthropic";
  if (normalizedName.includes("openai")) return "openai";
  if (normalizedName.includes("google")) return "google";
  if (normalizedName.includes("opencode")) return "opencode";
  return normalizedId;
};

const getBehaviorTitle = (
  providerID: string,
  model: ProviderModel | undefined,
  variantKeys: string[],
  providerName?: string | null,
) => {
  const family = providerFamily(providerID, providerName);
  if (variantKeys.length > 0) {
    if (family === "anthropic") return t("model_behavior.title_extended_thinking");
    if (family === "google") return t("model_behavior.title_reasoning_budget");
    if (
      family === "openai" ||
      family === "opencode" ||
      variantKeys.some((key) => ["none", "minimal", "low", "medium", "high", "xhigh"].includes(key))
    ) {
      return t("model_behavior.title_reasoning_effort");
    }
    return t("app.model_behavior_title");
  }
  if (model?.capabilities?.reasoning) return t("model_behavior.title_builtin_reasoning");
  return t("model_behavior.title_standard_generation");
};

const getVariantLabel = (key: string) => key.charAt(0).toUpperCase() + key.slice(1);

export const nextModelBehaviorValue = (
  options: readonly Pick<ModelBehaviorOption, "value">[],
  current: string | null,
) => {
  const values = getModelBehaviorControls(options, current).options.map((option) => option.value);
  if (values.length < 2) return null;
  const currentIndex = values.indexOf(current);
  return values[(currentIndex + 1) % values.length] ?? null;
};

export const previousModelBehaviorValue = (
  options: readonly Pick<ModelBehaviorOption, "value">[],
  current: string | null,
) => {
  const values = getModelBehaviorControls(options, current).options.map((option) => option.value);
  if (values.length < 2) return null;
  const currentIndex = values.indexOf(current);
  if (currentIndex === -1) return values[values.length - 1] ?? null;
  return values[(currentIndex - 1 + values.length) % values.length] ?? null;
};

const getVariantDescription = (
  providerID: string,
  key: string,
  label: string,
  providerName?: string | null,
) => {
  const family = providerFamily(providerID, providerName);
  if (key === "persistent") return "OpenCode starts each turn with a renewable budget of 24 hours. Model and tool usage may increase. Choose another effort to turn it off.";
  if (key === "none") return t("model_behavior.desc_none");
  if (key === "minimal") return t("model_behavior.desc_minimal");
  if (key === "low") return family === "google"
    ? t("model_behavior.desc_low_google")
    : t("model_behavior.desc_low");
  if (key === "medium") return t("model_behavior.desc_medium");
  if (key === "high") return family === "anthropic"
    ? t("model_behavior.desc_high_anthropic")
    : t("model_behavior.desc_high");
  if (key === "xhigh" || key === "max") return family === "anthropic"
    ? t("model_behavior.desc_max_anthropic")
    : t("model_behavior.desc_max");
  return t("model_behavior.desc_generic", { label: label.toLowerCase() });
};

export const getModelBehaviorOptions = (
  providerID: string,
  model: ProviderModel | undefined,
  providerName?: string | null,
): ModelBehaviorOption[] => {
  const variantKeys = sortVariantKeys(getVariantKeys(model));
  const hasFast = variantKeys.includes(FAST_DEFAULT_VARIANT);
  return [defaultBehaviorOption(), ...variantKeys.map((key) => {
    const baseKey = hasFast ? [null, ...variantKeys.filter((entry) => !entry.startsWith(FAST_VARIANT_PREFIX))]
      .find((entry) => fastVariantId(entry) === key) : undefined;
    if (baseKey !== undefined) {
      const label = baseKey === null ? defaultBehaviorOption().label : getVariantLabel(baseKey);
      return { value: key, label: `${label} + Fast`, description: FAST_PRICING_WARNING };
    }
    const label = getVariantLabel(key);
    return {
      value: key,
      label,
      description: getVariantDescription(providerID, key, label, providerName),
    };
  })];
};

export const sanitizeModelBehaviorValue = (
  providerID: string,
  model: ProviderModel,
  value: string | null,
  providerName?: string | null,
) => {
  return getModelBehaviorOptions(providerID, model, providerName).some((option) => option.value === value)
    ? value
    : null;
};

export const getModelBehaviorSelection = (
  suppliedOptions: readonly { value: string | null; label: string; description?: string }[],
  value: string | null,
) => {
  const options = [defaultBehaviorOption(), ...suppliedOptions.filter((option) => option.value !== null)
    .map((option) => ({ ...option, description: option.description ?? "" }))];
  const selected = options.find((option) => option.value === value);
  return {
    value,
    label: selected?.label ?? `${JSON.stringify(value)} (not in current catalog)`,
    description: selected?.description ?? "This saved setting is not listed in the current model configuration. It is kept unchanged; choose Default or a listed setting to replace it.",
    options,
  };
};

export const getModelBehaviorSummary = (
  providerID: string,
  model: ProviderModel | undefined,
  value: string | null,
  providerName?: string | null,
) => {
  const options = getModelBehaviorOptions(providerID, model, providerName);
  const title = getBehaviorTitle(providerID, model, getVariantKeys(model), providerName);
  return { title, ...getModelBehaviorSelection(options, value) };
};
