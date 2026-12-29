import { DESKTOP_FREE_MODEL_ID, DESKTOP_FREE_PROVIDER_ID } from "@openwork/free-auto";
import { KEYLESS_PROVIDER_ID } from "../keyless-provider.js";

type EngineConfig = { model?: string; provider?: Record<string, unknown>; disabled_providers?: string[] };

export const OpenWorkKeylessDefault = async () => ({
  config: async (config: EngineConfig) => {
    if (config.model || !config.provider?.[KEYLESS_PROVIDER_ID]) return;
    const { [KEYLESS_PROVIDER_ID]: keyless, ...others } = config.provider;
    config.provider = { ...others, [KEYLESS_PROVIDER_ID]: keyless };
    const usable = Object.keys(others).some((id) => !config.disabled_providers?.includes(id));
    if (!usable) config.model = `${DESKTOP_FREE_PROVIDER_ID}/${DESKTOP_FREE_MODEL_ID}`;
  },
});
