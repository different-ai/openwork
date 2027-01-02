import { rename } from "node:fs/promises"
import { setTimeout as wait } from "node:timers/promises"

const FILE_IN_USE_CODES = new Set(["EBUSY", "EPERM", "EACCES"])
const WINDOWS_RETRY_MS = 2_000

/**
 * @param {string} from
 * @param {string} to
 * @param {{ platform?: NodeJS.Platform, renameImpl?: (from: string, to: string) => Promise<void> }} [options]
 */
export async function renameWithRetry(from, to, { platform = process.platform, renameImpl = rename } = {}) {
  const deadline = performance.now() + (platform === "win32" ? WINDOWS_RETRY_MS : 0)
  for (;;) {
    try {
      return await renameImpl(from, to)
    } catch (error) {
      if (!FILE_IN_USE_CODES.has(error?.code) || performance.now() >= deadline) throw error
      await wait(10)
    }
  }
}
