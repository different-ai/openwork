const DEFAULT_START_MS = 60_000;
const MAX_CONFIGURED_START_MS = 300_000;

/** Server process setting only. Never shorten the normal startup window. */
export function engineSpawnTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.OPENWORK_ENGINE_SPAWN_TIMEOUT_MS?.trim();
  if (!raw || !/^\d+$/.test(raw)) return DEFAULT_START_MS;
  const ms = Number(raw);
  if (!Number.isSafeInteger(ms)) return DEFAULT_START_MS;
  return Math.min(MAX_CONFIGURED_START_MS, Math.max(DEFAULT_START_MS, ms));
}
