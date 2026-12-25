import { cpus, freemem, totalmem } from "node:os";
import { setTimeout as wait } from "node:timers/promises";

const MEMORY_PER_SLOT = 1.5 * 1024 ** 3;

/** macOS reports memory it can reclaim as used, so there the total is the better measure. */
function usableMemory() {
  return process.platform === "darwin" ? totalmem() : freemem();
}

/** How many heavy tasks this computer can take on now: one per core, as long as each has 1.5 GB. */
export function parallelSlots({ cores = cpus().length, memory = usableMemory() } = {}) {
  return Math.max(1, Math.min(cores, Math.floor(memory / MEMORY_PER_SLOT)));
}

/**
 * Starts the items in order, at most `slots` at a time, and returns the results in the same order.
 * While something is running, the next item waits until there is memory for it.
 */
export async function runInSlots(items, work, { slots = parallelSlots(), memory = usableMemory, pollMs = 250 } = {}) {
  const results = new Array(items.length);
  let next = 0;
  let running = 0;
  await Promise.all(Array.from({ length: slots }, async () => {
    while (next < items.length) {
      if (running > 0 && memory() < MEMORY_PER_SLOT) {
        await wait(pollMs);
        continue;
      }
      const index = next++;
      running += 1;
      try {
        results[index] = await work(items[index]);
      } finally {
        running -= 1;
      }
    }
  }));
  return results;
}
