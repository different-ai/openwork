import { AUTO_ROUTER_PROVIDER_ID } from "@openwork/types/den/auto-router";
import type { ModelRef } from "@/app/types";

export const AUTO_MODEL_ID = "openai/gpt-6-luna";
export const AUTO_PROVIDER_ID = "openwork-free";
export const EXPLICIT_MODEL_CHOICE_KEY = "openwork.modelChoice.explicit";

export function markExplicitModelChoice() {
  try { window.localStorage.setItem(EXPLICIT_MODEL_CHOICE_KEY, "1"); } catch {}
}

export function isFreeAutoModel(model: ModelRef | null | undefined) {
  return model?.providerID === AUTO_PROVIDER_ID && model.modelID === AUTO_MODEL_ID;
}

export const isCloudManagedProviderKey = (providerId: string) =>
  /^(lpr|ipr)_/i.test(providerId) || providerId.trim() === "openwork" || providerId.trim() === AUTO_ROUTER_PROVIDER_ID;
