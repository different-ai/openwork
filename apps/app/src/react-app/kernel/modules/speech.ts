import type { BrowserSpeechRecognition } from "@openwork/ui/react";
import { toast } from "@/components/ui/sonner";
import { createOpenworkServerClient, readOpenworkServerSettings } from "@/app/lib/openwork-server";

type Transcribe = (binding: string, signal: AbortSignal, audio?: Blob, correction?: string) => Promise<{ text: string; fallback?: boolean }>;

function localConnection(): Transcribe {
  const { urlOverride, hostToken } = readOpenworkServerSettings();
  if (!urlOverride || !hostToken) throw new Error("A local connection is required.");
  return createOpenworkServerClient({ baseUrl: urlOverride, hostToken }).moduleSpeech;
}

export function moduleRecognizer(binding: string, correction?: string, connect = localConnection) {
  return class ModuleRecognizer implements BrowserSpeechRecognition {
    lang = "";
    continuous = false;
    interimResults = false;
    onstart: BrowserSpeechRecognition["onstart"] = null;
    onend: BrowserSpeechRecognition["onend"] = null;
    onerror: BrowserSpeechRecognition["onerror"] = null;
    onresult: BrowserSpeechRecognition["onresult"] = null;
    readonly lifetime = new AbortController();
    recorder?: MediaRecorder;
    timer?: ReturnType<typeof setTimeout>;

    start() {
      void this.record().catch(error => {
        if (!this.lifetime.signal.aborted) this.fail(error?.name === "NotAllowedError" ? "not-allowed" : "provider-unavailable");
      });
    }

    async record() {
      const { signal } = this.lifetime;
      const transcribe = connect();
      await transcribe(binding, AbortSignal.any([signal, AbortSignal.timeout(5_000)]));
      signal.throwIfAborted();
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const release = () => stream.getTracks().forEach(track => track.stop());
      if (signal.aborted) { release(); return; }
      signal.addEventListener("abort", release, { once: true });
      const recorder = this.recorder = new MediaRecorder(stream, { mimeType: "audio/webm", audioBitsPerSecond: 64_000 });
      const parts: Blob[] = [];
      recorder.ondataavailable = ({ data }) => { if (!signal.aborted && data.size) parts.push(data); };
      recorder.onerror = () => this.fail("audio-capture");
      recorder.onstart = () => { if (!signal.aborted) this.onstart?.(); };
      recorder.onstop = async () => {
        release();
        clearTimeout(this.timer);
        if (signal.aborted) return;
        try {
          const clip = new Blob(parts, { type: "audio/webm" });
          if (!clip.size || clip.size > 2 * 1024 * 1024) throw new Error();
          const { text, fallback } = await transcribe(binding, AbortSignal.any([signal, AbortSignal.timeout(26_000)]), clip, correction);
          if (signal.aborted) return;
          if (fallback) toast.info("Correction was unavailable. Kept the local transcript.");
          this.onresult?.({ results: [[{ transcript: text }]] });
          this.onend?.();
        } catch { if (!signal.aborted) this.fail("provider-unavailable"); }
      };
      recorder.start();
      this.timer = setTimeout(() => this.stop(), 30_000);
    }

    stop() {
      clearTimeout(this.timer);
      const recorder = this.recorder;
      if (!recorder) { this.abort(); return; }
      try { if (recorder.state !== "inactive") recorder.stop(); }
      finally { recorder.stream.getTracks().forEach(track => track.stop()); }
    }
    abort() {
      this.lifetime.abort();
      clearTimeout(this.timer);
      if (this.recorder?.state === "recording") this.recorder.stop();
    }
    fail(error: string) {
      this.abort();
      this.onerror?.({ error });
    }
  };
}
