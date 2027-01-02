import type { CloudChatComposer, CloudRun } from "@openwork/types/den/remote-sessions";
import type { ModelOption, ModelRef } from "@/app/types";
import { providerProblemLabel } from "@/react-app/kernel/model-display";

export const CLOUD_MODEL_PROVIDER = "openwork";
export const CLOUD_MODEL_PENDING: ModelRef = { providerID: CLOUD_MODEL_PROVIDER, modelID: "" };
const EMPTY_MODEL_OPTIONS: ModelOption[] = [];

export function cloudModelOptions(catalog?: CloudChatComposer): ModelOption[] {
  if (!catalog) return EMPTY_MODEL_OPTIONS;
  const models = catalog.models ?? [{ id: catalog.modelId, name: "OpenWork", protocol: "openai" as const }];
  return models.map(({ id, name, provider, providerName, gatewayProviderId, protocol, persistent, behaviors, problem, credentialOwner }) => ({
    ...(protocol === "openai-responses" && persistent ? { persistent } : {}),
    ...(protocol === "openai-responses" && behaviors?.length ? { behaviors } : {}),
    providerID: CLOUD_MODEL_PROVIDER,
    modelID: id,
    title: name,
    ...(providerName || provider ? { description: providerName ?? provider } : {}),
    ...(catalog.start && gatewayProviderId ? { providerInstanceId: gatewayProviderId, providerType: provider } : {}),
    ...(problem ? { problem: providerProblemLabel(problem), credentialOwner } : {}),
    ...(catalog.start && id === catalog.modelId ? { startsNewChats: !catalog.start.unavailable, start: catalog.start } : {}),
    behaviorTitle: "",
    behaviorLabel: "",
    behaviorDescription: "",
    behaviorValue: null,
    isFree: id === "openwork-free-auto",
    source: catalog.start && gatewayProviderId ? "gateway" : "cloud",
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
    const option = findOption(explicitId ?? defaultId);
    const unavailable = !empty && (!option || (!explicitId && Boolean(option.start?.unavailable)));
    return { option: unavailable ? undefined : option, unavailable, empty };
  }
  const modelId = explicitId ?? sessionModelId;
  const option = findOption(modelId);
  return { option, unavailable: Boolean(modelId && !empty && !option), empty };
}
