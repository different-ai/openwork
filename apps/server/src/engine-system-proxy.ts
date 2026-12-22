import type { ServerConfig } from "./types.js";

export function createEngineSystemProxy(config: Pick<ServerConfig, "engineSystemProxyEnv">) {
  const available = typeof config.engineSystemProxyEnv === "function";
  return {
    available,
    wanted: () => available,
    async env(): Promise<Record<string, string>> {
      if (!available) return {};
      try {
        return await config.engineSystemProxyEnv?.() ?? {};
      } catch (error) {
        console.warn(`[openwork:system-proxy] relay unavailable; the engine connects directly: ${error instanceof Error ? error.message : String(error)}`);
        return {};
      }
    },
  };
}
