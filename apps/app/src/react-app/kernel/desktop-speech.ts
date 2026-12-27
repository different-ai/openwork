import type { SpeechDictationEvent } from "@/app/lib/desktop";

type WithoutId<T> = T extends SpeechDictationEvent ? Omit<T, "id"> : never;
export type SpeechEvent = WithoutId<SpeechDictationEvent>;

export type DesktopSpeechService = Readonly<{
  title: string;
  local: boolean;
  start: (request: Readonly<{
    language: string;
    signal: AbortSignal;
    emit: (event: SpeechEvent) => void;
  }>) => { stop(): void | Promise<void> };
}>;
