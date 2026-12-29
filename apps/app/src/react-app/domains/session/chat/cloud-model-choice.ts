import type { CloudChatComposer, CloudRun } from "@openwork/types/den/remote-sessions";
import type { ModelOption, ModelRef } from "@/app/types";

export const CLOUD_MODEL_PROVIDER = "openwork";
export const CLOUD_MODEL_PENDING: ModelRef = { providerID: CLOUD_MODEL_PROVIDER, modelID: "" };
const EMPTY_MODEL_OPTIONS: ModelOption[] = [];

export function cloudModelOptions(catalog?: CloudChatComposer): ModelOption[] {
  if (!catalog) return EMPTY_MODEL_OPTIONS;
  const models = catalog.models ?? [{ id: catalog.modelId, name: "OpenWork", provider: undefined, protocol: undefined, persistent: undefined, behaviors: undefined }];
  return models.map(({ id, name, provider, protocol, persistent, behaviors }) => ({
    ...(protocol === "openai-responses" && persistent ? { persistent } : {}),
    ...(protocol === "openai-responses" && behaviors?.length ? { behaviors } : {}),
    providerID: CLOUD_MODEL_PROVIDER,
    modelID: id,
    title: name,
    ...(provider ? { description: provider } : {}),
    behaviorTitle: "",
    behaviorLabel: "",
    behaviorDescription: "",
    behaviorValue: null,
    isFree: false,
    source: "cloud",
  }));
}

export function latestCloudRunModel(runs: readonly Pick<CloudRun, "createdAt" | "modelId">[]): string | null {
  let latest: (typeof runs)[number] | undefined;
  for (const run of runs) {
    if (run.modelId && (!latest || Date.parse(run.createdAt) > Date.parse(latest.createdAt))) latest = run;
  }
  return latest?.modelId ?? null;
}

export function cloudModelChoice(options: readonly ModelOption[], defaultId: string | undefined,
  explicitId: string | undefined, sessionModelId: string | null | undefined) {
  const empty = options.length === 0;
  const findOption = (id: string | undefined) => options.find((model) => model.modelID === id);
  if (sessionModelId === null) {
    const option = findOption(explicitId) ?? findOption(defaultId) ?? options[0];
    return { option, unavailable: false, empty };
  }
  const modelId = explicitId ?? sessionModelId;
  const option = findOption(modelId);
  return { option, unavailable: Boolean(modelId && !empty && !option), empty };
}
