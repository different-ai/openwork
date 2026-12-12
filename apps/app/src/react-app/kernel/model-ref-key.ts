import type { ModelRef } from "@/app/types";

export function modelRefKey(model: ModelRef) {
  return `${model.providerID}:${model.modelID}`;
}
