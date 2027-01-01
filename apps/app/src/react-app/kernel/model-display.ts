import { AUTO_ROUTER_PROVIDER_ID, autoRouterIdFromModel } from "@openwork/types/den/auto-router";
import type { ModelOption, ModelRef } from "@/app/types";
import { isFreeAutoModel } from "./model-routing";

export const FREE_MODEL_ENGINE_TITLE = "GPT-6 Luna";
export const SMART_MODEL_FALLBACK_NAME = "Smart";

export function displayProviderId(model: Pick<ModelOption, "providerID" | "providerInstanceId">) {
  return model.providerInstanceId ?? model.providerID;
}

export function providerProblemLabel(problem: string | undefined) {
  if (problem === "key_rejected") return "Key rejected";
  if (problem === "out_of_credit") return "Out of credit";
  if (problem === "sign_in_required") return "Sign in again";
  return undefined;
}

export function isAutoRouterModel(model: ModelRef | null | undefined) {
  return model?.providerID === AUTO_ROUTER_PROVIDER_ID;
}

export function fixedModelTitle(model: ModelRef & { title?: string }): string | undefined {
  if (isFreeAutoModel(model)) return model.title?.trim() && model.title.trim() !== model.modelID ? undefined : FREE_MODEL_ENGINE_TITLE;
  if (isAutoRouterModel(model)) {
    const title = model.title?.trim();
    return title && title !== model.modelID && autoRouterIdFromModel(title) === null ? title : undefined;
  }
  return undefined;
}

function isOpaqueModelId(value: string) {
  return /^(gwm|ipr)_/.test(value);
}

export function modelTitle(model: ModelRef & { title?: string; description?: string }) {
  const fixed = fixedModelTitle(model);
  if (fixed) return fixed;
  if (isAutoRouterModel(model)) return SMART_MODEL_FALLBACK_NAME;
  const name = model.title?.trim() || model.modelID;
  if (!isOpaqueModelId(name)) return name;
  const provider = model.description?.trim();
  return provider ? `${provider} model` : "Model";
}

export function publicModelTitle(model: ModelRef & { title?: string }): string | undefined {
  const fixed = fixedModelTitle(model);
  if (fixed) return fixed;
  if (isAutoRouterModel(model)) return SMART_MODEL_FALLBACK_NAME;
  const title = model.title?.trim();
  if (!title || title === model.modelID || isOpaqueModelId(title)) return undefined;
  return title;
}
