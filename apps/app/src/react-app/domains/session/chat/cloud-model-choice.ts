import type { CloudChatComposer, CloudRun } from "@openwork/types/den/remote-sessions";
import type { ModelOption, ModelRef } from "@/app/types";

export const CLOUD_MODEL_PROVIDER = "openwork";
export const CLOUD_MODEL_PENDING: ModelRef = { providerID: CLOUD_MODEL_PROVIDER, modelID: "" };
const EMPTY_MODEL_OPTIONS: ModelOption[] = [];

export function cloudModelOptions(catalog?: CloudChatComposer): ModelOption[] {
  if (!catalog) return EMPTY_MODEL_OPTIONS;
  const models = catalog.models ?? [{ id: catalog.modelId, name: "OpenWork", provider: undefined }];
  return models.map(({ id, name, provider }) => ({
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
  const modelId = explicitId ?? (sessionModelId === null ? defaultId : sessionModelId);
  const option = options.find((model) => model.modelID === modelId);
  return { option, unavailable: Boolean(modelId && options.length && !option) };
}
