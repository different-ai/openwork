import type { DenDesktopConfig, DenOrgUsableGatewayProvider } from "@/app/lib/den";
import type { ModelOption, ModelRef } from "@/app/types";
import type { WorkspaceDefaultModel } from "@/react-app/kernel/model-config";
import { displayProviderId, modelTitle, providerProblemLabel } from "./model-display";
import { AUTO_MODEL_ID, AUTO_PROVIDER_ID, isFreeAutoModel as isAutoModel } from "./model-routing";

export type ChatDefaults = NonNullable<DenDesktopConfig["chatModelDefaults"]>;
export type StartSource = "project" | "workspace" | "personal" | "team" | "organization" | "deployment" | "fallback";
export type ChatStart = {
  model: ModelRef | null;
  variant: string | null;
  source?: StartSource;
  skipped?: StartSource;
  locked?: boolean;
  unavailable?: boolean;
};

export function personalChoice(option: ModelRef & Pick<ModelOption, "providerInstanceId">) {
  if (isAutoModel(option)) return { providerId: "openwork", modelId: "openwork-free-auto" };
  const providerId = displayProviderId(option);
  if (providerId === "openwork" && option.modelID.startsWith("gwm_")) return null;
  if (!/^(?:ipr_|lpr_)/.test(providerId) && providerId !== "openwork") return null;
  return { providerId, modelId: option.modelID };
}

export function sameChatModel(option: ModelOption, ref: ModelRef) {
  if (isAutoModel(option) && ref.providerID === "openwork" && ref.modelID === "openwork-free-auto") return true;
  if (isAutoModel(ref) && option.providerID === "openwork" && option.modelID === "openwork-free-auto") return true;
  return option.modelID === ref.modelID && (option.providerID === ref.providerID
    || displayProviderId(option) === ref.providerID
    || (ref.modelID.startsWith("gwm_") && ref.providerID === "openwork" && option.providerID.startsWith("ipr_")));
}

export function markChatStart<T extends ModelOption>(options: T[], start?: ChatStart) {
  if (!start) return options;
  return options.map(option => {
    const startsNewChats = Boolean(!start.unavailable && start.model && sameChatModel(option, start.model));
    return startsNewChats || option.startsNewChats ? { ...option, startsNewChats } : option;
  });
}

export function applyGatewayWarnings<T extends ModelOption>(options: T[], providers?: readonly DenOrgUsableGatewayProvider[] | null) {
  if (!providers?.length) return options;
  const models = new Map(providers.flatMap(provider => provider.models.map(model => [`${provider.id}/${model.id}`, model] as const)));
  return options.map(option => {
    const model = models.get(`${displayProviderId(option)}/${option.modelID}`);
    return model ? { ...option, problem: providerProblemLabel(model.problem), credentialOwner: model.credentialOwner } : option;
  });
}

export function resolveChatStart(input: {
  explicit?: WorkspaceDefaultModel | null;
  project?: WorkspaceDefaultModel | null;
  workspace?: WorkspaceDefaultModel | null;
  device?: WorkspaceDefaultModel | null;
  settings?: ChatDefaults;
  configured?: DenDesktopConfig["defaultModel"];
  deployment: { model: ModelRef | null; variant: string | null };
  options: readonly ModelOption[];
  cloud: boolean;
  ready: boolean;
}): ChatStart {
  if (input.explicit) return { model: input.explicit.model, variant: input.explicit.variant };
  const start = input.cloud ? input.options.find(option => option.start) : undefined;
  const defaults = input.cloud ? start?.start ?? input.settings : input.settings;
  const locked = defaults?.locked;
  const serverModel = input.cloud ? start : input.configured;
  const serverSource = input.cloud ? start?.start?.source : input.configured?.source;
  const options = input.options.filter(option => !option.disabled && !option.gatewayAuthorization);
  const matching = (ref: ModelRef) => options.find(option => sameChatModel(option, ref));
  let skipped: StartSource | undefined;
  const tryModel = (ref: ModelRef, variant: string | null, source: StartSource): ChatStart | null => {
    const option = matching(ref);
    if ((!option && input.ready) || (option?.problem && !locked)) {
      skipped ??= source;
      return null;
    }
    const model = option ? { providerID: option.providerID, modelID: option.modelID }
      : !input.cloud && ref.providerID === "openwork" && ref.modelID === "openwork-free-auto"
        ? { providerID: AUTO_PROVIDER_ID, modelID: AUTO_MODEL_ID } : { providerID: ref.providerID, modelID: ref.modelID };
    return { model, variant, source, skipped, locked };
  };
  if (!locked) {
    for (const [source, saved] of [["project", input.project], ["workspace", input.workspace], ["personal", input.device]] as const) {
      if (!saved) continue;
      const match = tryModel(saved.model, saved.variant, source);
      if (match) return match;
    }
  }
  skipped ??= defaults?.skipped;
  if (defaults?.unavailable) return { model: null, variant: null, locked, unavailable: true, skipped };
  if (serverModel) {
    const match = tryModel(serverModel, null, serverSource ?? "organization");
    if (match) return match;
  }
  if (locked) return { model: null, variant: null, locked, unavailable: true, skipped };
  if (input.deployment.model) {
    const match = tryModel(input.deployment.model, input.deployment.variant, "deployment");
    if (match) return match;
  }
  const fallback = options.filter(option => !option.problem).sort((a, b) =>
    Number(!isAutoModel(a)) - Number(!isAutoModel(b)) || (`${a.providerID}/${a.modelID}` < `${b.providerID}/${b.modelID}` ? -1 : 1))[0];
  return { model: fallback ? { providerID: fallback.providerID, modelID: fallback.modelID } : null,
    variant: null, source: "fallback", skipped, unavailable: !fallback && input.ready };
}

export function chatStartMessage(start: ChatStart | undefined, current?: ModelOption) {
  if (start?.unavailable) return start.locked ? "The locked default is unavailable. Change model for this chat." : "The default is unavailable. Change model for this chat.";
  if (current?.problem) return `${current.problem}. ${start?.locked ? "Everyone’s starting model is locked. " : ""}You can change model for this chat.`;
  if (!start?.skipped || !current) return null;
  const scope = { project: "Your project default", workspace: "Your workspace default", personal: "Your default",
    team: "Your team’s default", organization: "Everyone’s default", deployment: "The usual starting model", fallback: "The starting model" };
  return `${scope[start.skipped]} is unavailable. Using ${modelTitle(current)} for this chat.`;
}
