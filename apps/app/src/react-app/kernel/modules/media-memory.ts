import type { MediaSourceKind } from "@openwork/types/extensions";

const storageKey = "openwork.extension-media-consent";
export type MediaMemory = { has(source: MediaSourceKind): boolean; add(source: MediaSourceKind): void };

export function sessionConsent(): MediaMemory {
  return new Set<MediaSourceKind>();
}

function read(): string[] {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(storageKey) ?? "[]");
    return Array.isArray(value) ? value.filter(item => typeof item === "string") : [];
  } catch { return []; }
}

export function savedConsent(...release: string[]): MediaMemory {
  const session = sessionConsent();
  const id = (source: MediaSourceKind) => JSON.stringify([...release, source]);
  return {
    has: source => session.has(source) || read().includes(id(source)),
    add(source) {
      session.add(source);
      try { window.localStorage.setItem(storageKey, JSON.stringify([...new Set([...read(), id(source)])].slice(-200))); } catch { return; }
    },
  };
}
