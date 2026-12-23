import { rename } from "node:fs/promises";
import { setTimeout as wait } from "node:timers/promises";

const RENAME_RETRY_CODES = new Set(["EBUSY", "EPERM", "EACCES"]);

function errorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
  return typeof error.code === "string" ? error.code : undefined;
}

export async function renameWithRetry(
  from: string,
  to: string,
  options: {
    platform?: NodeJS.Platform;
    renameImpl?: (from: string, to: string) => Promise<void>;
    signal?: AbortSignal;
    delaysMs?: readonly number[];
  } = {},
): Promise<void> {
  const renameImpl = options.renameImpl ?? rename;
  const delays = (options.platform ?? process.platform) === "win32"
    ? options.delaysMs ?? [100, 250, 500, 1_000, 2_000, 4_000, 8_000]
    : [];
  for (let attempt = 0; ; attempt += 1) {
    options.signal?.throwIfAborted();
    try {
      await renameImpl(from, to);
      return;
    } catch (error) {
      const code = errorCode(error);
      const delay = delays[attempt];
      if (delay === undefined || !code || !RENAME_RETRY_CODES.has(code)) throw error;
      await wait(delay, undefined, { signal: options.signal });
    }
  }
}
