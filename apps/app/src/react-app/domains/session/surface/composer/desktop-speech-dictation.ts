import { useSourceUI } from "@/react-app/kernel/modules/composition";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { moduleInstance, useModules } from "@/react-app/kernel/modules/runtime";
import { speechProvider } from "@/react-app/kernel/modules/manifest-ui";
import { moduleRecognizer } from "@/react-app/kernel/modules/speech";
import type { BrowserSpeechRecognition } from "@openwork/ui/react";
import { desktopBridge, type SpeechDictationEvent } from "@/app/lib/desktop";
import { isDesktopRuntime } from "@/app/lib/runtime-env";

const titles = {
  local: "Dictate message · Transcribed on this device",
  online: "Dictate message · Windows online speech recognition transcribes it",
} as const;

export function useDesktopSpeechDictation(): {
  recognition?: new () => BrowserSpeechRecognition;
  recognitionTitle?: string;
  providerKey?: string;
  local?: boolean;
  finalizationTimeoutMs?: number;
} {
  const selected = useSourceUI()?.speech;
  const reviewed = useMemo(() => selected ? moduleRecognizer("reviewed", undefined,
    () => (_name, signal, audio) => selected.transcribe(signal, audio)) : undefined, [selected?.key]);
  const runtime = useModules();
  const provider = speechProvider(runtime.modules, runtime);
  const binding = provider?.speech?.binding;
  const correction = provider?.permissions.includes("speech.correct") ? provider.speech?.correction : undefined;
  const providerKey = provider && JSON.stringify([provider.id, provider.version, binding, correction, runtime.grant, moduleInstance(runtime, provider.id)]);
  const recognition = useMemo(() => binding ? moduleRecognizer(binding, correction) : undefined, [binding, correction, providerKey]);
  const query = useQuery({
    queryKey: ["desktop", "speech-dictation"],
    queryFn: () => desktopBridge.__speechDictationMode(),
    enabled: isDesktopRuntime(),
    staleTime: Infinity,
    retry: false,
  });
  if (reviewed && selected) return {
    recognition: reviewed, providerKey: selected.key, recognitionTitle: "Dictate with " + selected.name,
    local: true, finalizationTimeoutMs: 26_000,
  };
  if (recognition && provider) return {
    recognition, providerKey, recognitionTitle: correction ? `Transcribe locally and send text to ${correction} for correction` : `Dictate message with ${provider.name} on this computer`,
    local: true, finalizationTimeoutMs: 26_000,
  };
  return query.data ? { recognition: DesktopSpeechRecognition, recognitionTitle: titles[query.data], local: query.data === "local" } : {};
}

export class DesktopSpeechRecognition implements BrowserSpeechRecognition {
  lang = "en-US";
  continuous = true;
  interimResults = true;
  onstart: BrowserSpeechRecognition["onstart"] = null;
  onend: BrowserSpeechRecognition["onend"] = null;
  onerror: BrowserSpeechRecognition["onerror"] = null;
  onresult: BrowserSpeechRecognition["onresult"] = null;
  onlevel: BrowserSpeechRecognition["onlevel"] = null;
  onstatus: BrowserSpeechRecognition["onstatus"] = null;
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
    if (event.type === "ready") this.onstart?.();
    else if (event.type === "level") this.onlevel?.(event.level);
    else if (event.type === "status") this.onstatus?.(event.status, event.progress);
    else if (event.type === "result") this.onresult?.({ results: event.segments.map(transcript => [{ transcript }]) });
    else if (event.type === "error") this.onerror?.({ error: event.code });
    else { this.close(); this.onend?.() }
  }
}
