import type { ReactNode } from "react";

export type ArtifactEntry = {
  key: string;
  title: string;
  content: (close: () => void) => ReactNode;
  returnToSource: () => void;
  focusTrigger: () => void;
  failed: () => void;
};
type WindowEntry = ArtifactEntry & { slot?: HTMLElement; dispose?: () => void };

export function artifactWindowStore() {
  const windows = new Map<string, WindowEntry>();
  let snapshot: WindowEntry[] = [];
  const listeners = new Set<() => void>();
  function publish() {
    snapshot = [...windows.values()];
    for (const update of listeners) update();
  }
  function close(entry: WindowEntry) {
    if (windows.get(entry.key) !== entry) return;
    windows.delete(entry.key);
    entry.dispose?.();
    publish();
  }
  return {
    read: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    close,
    dispose() {
      const previous = [...windows.values()];
      windows.clear();
      snapshot = [];
      for (const entry of previous) entry.dispose?.();
    },
    open(entry: ArtifactEntry, launch: (ready: (slot: HTMLElement) => void, closed: () => void) => (() => void) | null) {
      if (windows.has(entry.key)) return;
      const pending: WindowEntry = { ...entry };
      windows.set(entry.key, pending);
      publish();
      const closed = () => {
        if (windows.get(entry.key) !== pending) return;
        windows.delete(entry.key);
        publish();
        if (!pending.slot) entry.failed();
        entry.focusTrigger();
      };
      try {
        const dispose = launch(slot => {
          if (windows.get(entry.key) !== pending || pending.slot) return;
          pending.slot = slot;
          publish();
        }, closed);
        if (!dispose) closed();
        else if (windows.get(entry.key) !== pending) dispose();
        else pending.dispose = dispose;
      } catch { closed(); }
    },
  };
}
