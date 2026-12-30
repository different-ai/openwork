import { z } from "zod";
import { catalogReasoning, reasoningEfforts } from "./model-variants.js";
export { catalogReasoning, catalogEffortVariants } from "./model-variants.js";

export const CLOUD_MODEL_CONFIG_VERSION = 5;
export const CATALOG_FAST_VARIANT = "__openwork_catalog_fast_v1";
export const FAST_VARIANT_PREFIX = "__openwork_fast_v1/";
export const FAST_DEFAULT_VARIANT = `${FAST_VARIANT_PREFIX}default`;

const fastMode = z.object({
  provider: z.object({ body: z.object({ service_tier: z.literal("priority") }).strict() }).strict(),
  cost: z.record(z.string(), z.unknown()).optional(),
}).strict();
const reasoningEffort = z.enum(reasoningEfforts);
const fastMetadata = z.object({
  disabled: z.literal(true), openworkNativeFast: z.literal(1), reasoningEfforts: z.array(reasoningEffort).optional(),
}).strict();
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function fastVariantId(effort: string | null): string {
  return effort === null ? FAST_DEFAULT_VARIANT : `${FAST_VARIANT_PREFIX}variant/${encodeURIComponent(effort)}`;
}

/** Keep stored/imported metadata disabled. Only verified engine materializers
 * expand it; older servers cannot accidentally advertise a broken Fast option. */
export function catalogFastVariants(config: Record<string, unknown>, providerNpm: unknown): Record<string, unknown> | undefined {
  const variants = isRecord(config.variants) ? config.variants : {};
  const experimental = isRecord(config.experimental) ? config.experimental : {};
  const modes = isRecord(experimental.modes) ? experimental.modes : {};
  const modelProvider = isRecord(config.provider) ? config.provider : {};
  if (providerNpm !== "@ai-sdk/openai"
    || (modelProvider.npm !== undefined && modelProvider.npm !== providerNpm)
    || !fastMode.safeParse(modes.fast).success
    || Object.keys(variants).some((id) => id === CATALOG_FAST_VARIANT || id.startsWith(FAST_VARIANT_PREFIX))) return undefined;
  const { efforts } = catalogReasoning(config);
  return { ...variants, [CATALOG_FAST_VARIANT]: {
    disabled: true, openworkNativeFast: 1,
    ...(efforts.length > 0 ? { reasoningEfforts: efforts } : {}),
  } };
}

/** Translate catalog capabilities into explicit engine variants. Gateway model
 * IDs can be opaque, so engine name-based defaults cannot recover these choices. */
export function catalogModelVariants(config: Record<string, unknown>, providerNpm: unknown): Record<string, unknown> | undefined {
  const fast = catalogFastVariants(config, providerNpm);
  if (fast) return fast;
  const modelProvider = isRecord(config.provider) ? config.provider : {};
  if (modelProvider.npm !== undefined && modelProvider.npm !== providerNpm) return undefined;
  const { efforts, declared } = catalogReasoning(config);
  if (!efforts.length && !(declared && providerNpm === "@ai-sdk/openai")) return undefined;
  const variants = isRecord(config.variants) ? { ...config.variants } : {};
  if (providerNpm === "@ai-sdk/openai") {
    for (const effort of efforts) {
      if (!Object.hasOwn(variants, effort)) variants[effort] = { reasoningEffort: effort };
    }
    return variants;
  }
  if (providerNpm === "@ai-sdk/google" || providerNpm === "@ai-sdk/google-vertex") {
    for (const effort of reasoningEffort.options) {
      if (!Object.hasOwn(variants, effort)) variants[effort] = efforts.includes(effort)
        ? { thinkingConfig: { includeThoughts: true, thinkingLevel: effort } }
        : { disabled: true };
    }
    return variants;
  }
  if (providerNpm !== "@ai-sdk/anthropic") return undefined;
  const supported = efforts.filter(effort => effort !== "none" && effort !== "minimal");
  if (!supported.length) return undefined;
  for (const effort of supported) {
    if (!Object.hasOwn(variants, effort)) variants[effort] = { effort };
  }
  return variants;
}

export function nativeModelVariants(raw: unknown, providerPackage: string | undefined) {
  const variants = isRecord(raw) ? raw : {};
  const enabled = Object.entries(variants).flatMap(([id, value]) => {
    if (!isRecord(value) || value.disabled === true) return [];
    const { disabled, ...options } = value;
    return [{ id, settings: options }];
  });
  const metadata = fastMetadata.safeParse(variants[CATALOG_FAST_VARIANT]);
  if (providerPackage !== "@opencode/ai/providers/openai"
    || !metadata.success
    || Object.keys(variants).some((id) => id.startsWith(FAST_VARIANT_PREFIX))) return enabled;
  for (const effort of metadata.data.reasoningEfforts ?? []) {
    if (!Object.hasOwn(variants, effort)) enabled.push({ id: effort, settings: { reasoningEffort: effort } });
  }
  return [
    ...enabled,
    { id: FAST_DEFAULT_VARIANT, settings: { serviceTier: "priority" } },
    ...enabled.map((variant) => ({
      id: fastVariantId(variant.id),
      settings: { ...variant.settings, serviceTier: "priority" },
    })),
  ];
}

/** Emit v1 provider config for the pinned managed engine (1.18.30 or newer).
 * Do not use this for arbitrary external engines or mutate the stored config. */
export function materializeLegacyFastProviders(providers: Record<string, Record<string, unknown>>) {
  const result = { ...providers };
  for (const [id, provider] of Object.entries(providers)) {
    if (provider.npm !== "@ai-sdk/openai" || !isRecord(provider.models)) continue;
    const models = { ...provider.models };
    for (const [modelId, model] of Object.entries(models)) {
      if (!isRecord(model) || !isRecord(model.variants)) continue;
      const metadata = fastMetadata.safeParse(model.variants[CATALOG_FAST_VARIANT]);
      if (!metadata.success
        || (isRecord(model.provider) && model.provider.npm !== undefined && model.provider.npm !== provider.npm)
        || Object.keys(model.variants).some((key) => key.startsWith(FAST_VARIANT_PREFIX))) continue;
      const { [CATALOG_FAST_VARIANT]: _metadata, ...variants } = model.variants;
      const efforts = metadata.data.reasoningEfforts;
      if (efforts?.length) {
        for (const effort of reasoningEffort.options) {
          if (!efforts.includes(effort) && !Object.hasOwn(variants, effort)) variants[effort] = { disabled: true };
        }
      }
      for (const variant of nativeModelVariants(model.variants, "@opencode/ai/providers/openai")) {
        if (!Object.hasOwn(variants, variant.id)) variants[variant.id] = variant.settings;
      }
      models[modelId] = { ...model, variants };
    }
    result[id] = { ...provider, models };
  }
  return result;
}
