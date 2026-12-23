import { createContext } from "react";
import { resolveMediaCapabilities, type MediaCapabilities } from "@openwork/types/den/media-capabilities";
import type { DenOrgUsableGatewayProvider } from "@/app/lib/den";
import { modelRefKey } from "./model-ref-key";

export type GatewayMediaProvider = Pick<DenOrgUsableGatewayProvider, "id" | "models" | "providerNpm" | "credentialStatus">;

const noCapabilities: ReadonlyMap<string, MediaCapabilities> = new Map();
export const ModelPickerMediaContext = createContext(noCapabilities);

export function resolvePickerMediaCapabilities(
  enabled: boolean | undefined,
  providers: readonly GatewayMediaProvider[] | null | undefined,
): ReadonlyMap<string, MediaCapabilities> {
  if (!enabled || !providers?.length) return noCapabilities;
  const capabilities = new Map<string, MediaCapabilities>();
  for (const provider of providers) {
    if (provider.credentialStatus !== "ready") continue;
    for (const model of provider.models) {
      const media = resolveMediaCapabilities({
        npm: provider.providerNpm,
        upstreamModelId: model.upstreamModelId,
        modalities: model.config.modalities, modelType: model.config.type,
      });
      if (media.protocol && (media.audio.length || media.video.length)) {
        capabilities.set(modelRefKey({ providerID: provider.id, modelID: model.id }), media);
      }
    }
  }
  return capabilities;
}
