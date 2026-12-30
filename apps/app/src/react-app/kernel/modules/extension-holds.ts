import { useSyncExternalStore } from "react";
import type { ExtensionHold } from "@openwork/ui/modules";

export function createExtensionHolds() {
  const listeners = new Set<() => void>();
  let count = 0;
  function notify() {
    for (const listener of listeners) listener();
  }
  return {
    read: () => count > 0,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    acquire(owner: AbortSignal): ExtensionHold {
      owner.throwIfAborted();
      const controller = new AbortController();
      function release() {
        if (controller.signal.aborted) return;
        owner.removeEventListener("abort", release);
        count--;
        controller.abort();
        if (!count) notify();
      }
      owner.addEventListener("abort", release, { once: true });
      if (++count === 1) notify();
      return { signal: controller.signal, release };
    },
  };
}

const idle = () => false;
const subscribe = () => () => {};

export function useExtensionHolds(holds?: ReturnType<typeof createExtensionHolds>) {
  return useSyncExternalStore(holds?.subscribe ?? subscribe, holds?.read ?? idle, idle);
}
