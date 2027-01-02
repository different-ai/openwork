type Entry = Record<string, unknown>;

const isEntry = (value: unknown): value is Entry => value !== null && typeof value === "object" && !Array.isArray(value);

const AI_SDK_PACKAGES: Readonly<Record<string, string>> = {
  anthropic: "@ai-sdk/anthropic",
  "azure/responses": "@ai-sdk/azure",
  openai: "@ai-sdk/openai",
  "openai-compatible": "@ai-sdk/openai-compatible",
  openrouter: "@openrouter/ai-sdk-provider",
};

function aiSdkPackage(value: string): string {
  if (value.startsWith("aisdk:")) return value.slice("aisdk:".length);
  const engineProvider = /^@opencode(?:-ai)?\/ai\/providers\/(.+)$/.exec(value)?.[1];
  return (engineProvider && AI_SDK_PACKAGES[engineProvider]) ?? value;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

function variantSettings(value: unknown): Entry | undefined {
  if (!Array.isArray(value)) return isEntry(value) ? value : undefined;
  return Object.fromEntries(value.flatMap((variant) => isEntry(variant) && typeof variant.id === "string"
    ? [[variant.id, isEntry(variant.settings) ? variant.settings : {}]] : []));
}

function modelDefinition(model: unknown): Entry {
  if (!isEntry(model)) return {};
  const { modelID, capabilities, settings, variants, disabled, ...rest } = model;
  const supported = isEntry(capabilities) ? capabilities : {};
  const input = strings(supported.input);
  const output = strings(supported.output);
  const modelVariants = variantSettings(variants);
  return {
    ...rest,
    ...(typeof modelID === "string" ? { id: modelID } : {}),
    ...(typeof supported.tools === "boolean" ? { tool_call: supported.tools } : {}),
    ...(input.length || output.length ? { modalities: { input: input.length ? input : ["text"], output: output.length ? output : ["text"] } } : {}),
    ...(isEntry(settings) ? { options: settings } : {}),
    ...(modelVariants ? { variants: modelVariants } : {}),
    ...(disabled === true ? { status: "deprecated" } : {}),
  };
}

export function definitionFromNativeProvider(provider: Entry): Entry {
  const { package: engineClient, settings, headers, models, ...rest } = provider;
  const options = { ...(isEntry(settings) ? settings : {}), ...(isEntry(headers) ? { headers } : {}) };
  return {
    ...rest,
    ...(typeof engineClient === "string" ? { npm: aiSdkPackage(engineClient) } : {}),
    ...(Object.keys(options).length ? { options } : {}),
    ...(isEntry(models) ? { models: Object.fromEntries(Object.entries(models).map(([id, model]) => [id, modelDefinition(model)])) } : {}),
  };
}
