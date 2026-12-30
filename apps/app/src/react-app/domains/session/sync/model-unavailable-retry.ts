import type { ProviderListResponse } from "@opencode-ai/sdk/v2/client";
import type { ModelRef } from "../../../../app/types";
import { isCloudManagedProviderKey } from "../../connections/provider-auth/cloud-provider-config";
import { isAutoModel } from "../../models/model-catalog";
import { isModelAvailableInConnectedProviders } from "../../../infra/provider-list-query";
import { isPromptAdmissionUnknown } from "../../../../app/lib/opencode";

const modelUnavailableNames = new Set([
  "ModelUnavailable",
  "ModelUnavailableError",
  "ProviderModelNotFound",
  "ProviderModelNotFoundError",
]);

export function isModelUnavailableRejection(error: unknown): boolean {
  if (isPromptAdmissionUnknown(error)) return false;
  if (typeof error === "string") {
    try {
      return isModelUnavailableRejection(JSON.parse(error));
    } catch {
      return false;
    }
  }
  if (typeof error !== "object" || error === null) return false;
  const name = Reflect.get(error, "name") ?? Reflect.get(error, "_tag");
  if (typeof name === "string" && modelUnavailableNames.has(name)) return true;
  return error instanceof Error && isModelUnavailableRejection(error.message);
}

export async function sendWithModelUnavailableRetry<Request extends { sessionID: string; model?: ModelRef }, Result extends { error?: unknown }>(input: {
  request: Request;
  send: (request: Request) => Promise<Result>;
  refreshModels: () => Promise<ProviderListResponse | void>;
  assertCurrent?: () => void;
}): Promise<Result> {
  input.assertCurrent?.();
  let rejection: unknown;
  let rejectedResult: Result | undefined;
  try {
    const result = await input.send(input.request);
    if (!isModelUnavailableRejection(result.error)) return result;
    rejection = result.error;
    rejectedResult = result;
  } catch (error) {
    if (!isModelUnavailableRejection(error)) throw error;
    rejection = error;
  }

  input.assertCurrent?.();
  const originalFailure = () => {
    if (rejectedResult) return rejectedResult;
    throw rejection;
  };
  let refreshed: ProviderListResponse | void;
  try {
    refreshed = await input.refreshModels();
  } catch {
    input.assertCurrent?.();
    return originalFailure();
  }
  input.assertCurrent?.();
  const model = input.request.model;
  // Only direct providers are authoritative in this catalog. Keep server-routed selections intact.
  if (refreshed && model && !isAutoModel(model) && !isCloudManagedProviderKey(model.providerID)
    && !isModelAvailableInConnectedProviders(refreshed, model)) return originalFailure();
  return input.send(input.request);
}
