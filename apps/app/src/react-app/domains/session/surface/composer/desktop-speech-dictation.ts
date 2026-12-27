import { createExtensionBindings, type ExtensionBinding } from "@openwork/types/extension-points";
import type { BrowserSpeechRecognition } from "@openwork/ui/react";
import { useQuery } from "@tanstack/react-query";
import { createContext, createElement, useContext, useMemo, type ReactNode } from "react";
import { desktopBridge, type SpeechDictationEvent } from "@/app/lib/desktop";
import { isDesktopRuntime } from "@/app/lib/runtime-env";

const titles = {
  local: "Dictate message · Transcribed on this device",
  online: "Dictate message · Windows online speech recognition transcribes it",
} as const;

type WithoutId<T> = T extends SpeechDictationEvent ? Omit<T, "id"> : never;
type SpeechEvent = WithoutId<SpeechDictationEvent>;

/**
 * One take per start. Emit ready, then full transcript snapshots (not deltas).
 * Stop requests final results followed by end. Release resources on signal
 * abort, including after normal completion or an error.
 */
export type DesktopSpeechService = Readonly<{
  title: string;
  local: boolean;
  start: (request: Readonly<{
    language: string;
    signal: AbortSignal;
    emit: (event: SpeechEvent) => void;
  }>) => { stop(): void | Promise<void> };
}>;

const Selection = createContext<{
  recognition?: new () => BrowserSpeechRecognition;
  recognitionTitle: string;
  local: boolean;
} | null>(null);
const unavailable = { recognitionTitle: "Selected dictation service is unavailable", local: false } as const;

/** Trusted source bindings scoped to this tree. Omit selected for system defaults. */
export function DesktopSpeechProvider({ bindings, selected, children }: {
  bindings: readonly ExtensionBinding<DesktopSpeechService>[];
  selected?: string;
  children: ReactNode;
}) {
  const services = useMemo(() => createExtensionBindings<DesktopSpeechService>(
    { id: "desktop.dictation", kind: "service", version: 1 }, bindings,
  ), [bindings]);
  const service = selected === undefined ? undefined : services.get(selected);
  const value = useMemo(() => {
    if (selected === undefined) return null;
    if (!service) return unavailable;
    return { recognition: serviceRecognition(service), recognitionTitle: service.title, local: service.local };
  }, [selected, service]);
  return createElement(Selection.Provider, { value }, children);
}

export function useDesktopSpeechDictation() {
  const selection = useContext(Selection);
  const desktop = isDesktopRuntime();
  const query = useQuery({
    queryKey: ["desktop", "speech-dictation"],
    queryFn: () => desktopBridge.__speechDictationMode(),
    enabled: desktop && !selection,
    staleTime: Infinity,
    retry: false,
  });
  if (selection) return { ...(desktop ? selection : unavailable), recognitionOnly: true };
  return query.data ? { recognition: DesktopSpeechRecognition, recognitionTitle: titles[query.data], local: query.data === "local" } : {};
}

class SpeechCallbacks {
  lang = "en-US";
  continuous = true;
  interimResults = true;
  onstart: BrowserSpeechRecognition["onstart"] = null;
  onend: BrowserSpeechRecognition["onend"] = null;
  onerror: BrowserSpeechRecognition["onerror"] = null;
  onresult: BrowserSpeechRecognition["onresult"] = null;
  onlevel: BrowserSpeechRecognition["onlevel"] = null;
  onstatus: BrowserSpeechRecognition["onstatus"] = null;

  protected publish(event: SpeechEvent) {
    if (event.type === "ready") this.onstart?.();
    else if (event.type === "level") this.onlevel?.(event.level);
    else if (event.type === "status") this.onstatus?.(event.status, event.progress);
    else if (event.type === "result") this.onresult?.({ results: event.segments.map(transcript => [{ transcript }]) });
    else if (event.type === "error") this.onerror?.({ error: event.code });
    else if (event.type === "end") this.onend?.();
  }
}

function serviceRecognition(service: DesktopSpeechService) {
  return class extends SpeechCallbacks implements BrowserSpeechRecognition {
    private readonly controller = new AbortController();
    private take?: ReturnType<DesktopSpeechService["start"]>;

    start() {
      try {
        this.take = service.start({
          language: this.lang,
          signal: this.controller.signal,
          emit: event => this.receive(event),
        });
      } catch (error) {
        this.abort();
        throw error;
      }
    }

    async stop() {
      if (this.controller.signal.aborted) return;
      try { await this.take?.stop(); }
      catch { this.receive({ type: "error", code: "network" }); }
    }

    abort() { this.controller.abort(); }

    private receive(event: SpeechEvent) {
      if (this.controller.signal.aborted) return;
      if (event.type === "error" || event.type === "end") this.abort();
      this.publish(event);
    }
  };
}

export class DesktopSpeechRecognition extends SpeechCallbacks implements BrowserSpeechRecognition {
  private readonly id = crypto.randomUUID();
  private unsubscribe: (() => void) | null = null;

  start() {
    const subscribe = window.__OPENWORK_ELECTRON__?.dictation?.onEvent;
    if (!subscribe) throw new Error("Desktop speech dictation is unavailable");
    this.unsubscribe = subscribe(event => this.receive(event));
    void desktopBridge.__startSpeechDictation(this.id, this.lang)
      .then(result => result.ok ? undefined : this.fail())
      .catch(() => this.fail());
  }

  stop() { void desktopBridge.__stopSpeechDictation(this.id).catch(() => {}) }

  abort() {
    void desktopBridge.__abortSpeechDictation(this.id).catch(() => {});
    this.close();
  }

  private fail() {
    this.receive({ id: this.id, type: "error", code: "network" });
    this.receive({ id: this.id, type: "end" });
  }

  private close() {
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  private receive(event: SpeechDictationEvent) {
    if (event.id !== this.id || !this.unsubscribe) return;
    if (event.type === "end") this.close();
    this.publish(event);
  }
}
