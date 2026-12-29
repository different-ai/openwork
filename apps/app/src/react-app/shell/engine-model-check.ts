import type { ProviderListResponse } from "@opencode-ai/sdk/v2/client";
import { isDesktopProviderBlocked, type DesktopAppRestrictionChecker } from "@/app/cloud/desktop-app-restrictions";
import { isGroqClassifier } from "@/app/lib/model-behavior";
import type { ModelRef } from "@/app/types";
import { isCloudManagedProviderKey } from "@/react-app/domains/connections/provider-auth/cloud-provider-config";
import { isAutoModel } from "@/react-app/domains/models/model-catalog";
import { isModelAvailableInConnectedProviders } from "@/react-app/infra/provider-list-query";
import { MODEL_UNAVAILABLE_CONFIRMATION_MS } from "@/react-app/domains/session/surface/model-availability";

const ENGINE_MODEL_LIST_TIMEOUT_MS = 3_000;

export function modelNotFoundError(model: ModelRef) {
  return new Error(JSON.stringify({
    name: "ProviderModelNotFoundError",
    data: { providerID: model.providerID, modelID: model.modelID, suggestions: [] },
  }));
}

export async function assertEngineHasModel(input: {
  model: ModelRef | null | undefined;
  checkRestriction: DesktopAppRestrictionChecker;
  knownModels: ProviderListResponse | undefined;
  readModels: () => Promise<ProviderListResponse>;
  assertCurrent: () => void;
  confirmMs?: number;
  timeoutMs?: number;
}): Promise<void> {
  const { model } = input;
  if (!model?.providerID || !model.modelID || isAutoModel(model) || isCloudManagedProviderKey(model.providerID)) return;
  if (isGroqClassifier(model.providerID, model.modelID)
    || isDesktopProviderBlocked({ providerId: model.providerID, checkRestriction: input.checkRestriction })) {
    throw modelNotFoundError(model);
  }

  if (!input.knownModels || isModelAvailableInConnectedProviders(input.knownModels, model)) return;

  const engineLacksModel = async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), input.timeoutMs ?? ENGINE_MODEL_LIST_TIMEOUT_MS);
    });
    try {
      const models = await Promise.race([input.readModels(), timedOut]);
      return models !== null && !isModelAvailableInConnectedProviders(models, model);
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  };

  const missing = await engineLacksModel();
  input.assertCurrent();
  if (!missing) return;
  await new Promise((resolve) => setTimeout(resolve, input.confirmMs ?? MODEL_UNAVAILABLE_CONFIRMATION_MS));
  input.assertCurrent();
  const stillMissing = await engineLacksModel();
  input.assertCurrent();
  if (stillMissing) throw modelNotFoundError(model);
}
