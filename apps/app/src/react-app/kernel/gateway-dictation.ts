import { desktopFetchViaMain, openworkServerInfo } from "@/app/lib/desktop";
import { readGatewayUsageScope, subscribeGatewayUsageScope } from "@/app/lib/gateway-usage-scope";
import { recordClip } from "./clip-recorder";
import type { DesktopSpeechService } from "./desktop-speech";

type Session = ReturnType<typeof readGatewayUsageScope>;
type Clip = Uint8Array<ArrayBuffer>;
type Receipt = { text: string; requestId: string; priceMicroUsd: number; revision: string };
type Host = {
  account: () => Session;
  subscribe: (listener: () => void) => () => void;
  record: typeof recordClip;
  send: (clip: Clip, language: string, signal: AbortSignal, session: Session) => Promise<Receipt | "denied" | "unavailable">;
};

async function sendClip(clip: Clip, language: string, signal: AbortSignal, session: Session): Promise<Receipt | "denied" | "unavailable"> {
  const info = await openworkServerInfo();
  if (!info.running || !info.port || !info.hostToken || info.baseUrl !== `http://127.0.0.1:${info.port}`
    || readGatewayUsageScope() !== session) return "unavailable";
  const code = language.split("-")[0]?.toLowerCase();
  signal.throwIfAborted();
  const result = await desktopFetchViaMain(`${info.baseUrl}/experimental/models/transcribe`, {
    method: "POST", redirect: "error", signal, cancellable: true, body: clip,
    headers: {
      "content-type": "audio/wav", "x-openwork-host-token": info.hostToken,
      "x-openwork-org-id": session.organizationId ?? "",
      ...(/^[a-z]{2}$/.test(code) ? { "x-openwork-language": code } : {}),
    },
  }, 62_000);
  if (result.status === 403) return "denied";
  if ([400, 401, 404, 409, 503].includes(result.status)) return "unavailable";
  if (result.status !== 200) throw new Error("Unconfirmed clip");
  const receipt: Receipt = await result.json();
  if (typeof receipt.text !== "string" || receipt.text.length > 65536 || !receipt.requestId
    || typeof receipt.requestId !== "string" || !Number.isSafeInteger(receipt.priceMicroUsd)
    || receipt.priceMicroUsd < 1 || typeof receipt.revision !== "string" || !receipt.revision) throw new Error("Missing receipt");
  return receipt;
}

export function clipDictation(host: Host): DesktopSpeechService {
  return {
    title: "Dictate up to 30 seconds. Review before sharing audio.",
    local: false, reviewClip: true,
    start({ signal, language, emit, refreshUsage }) {
      const session = host.account();
      const fail = (code: string) => { if (!signal.aborted) emit({ type: "error", code }); };
      const current = () => !signal.aborted && session === host.account();
      const unsubscribe = host.subscribe(() => { if (!current()) fail("aborted"); });
      signal.addEventListener("abort", unsubscribe, { once: true });
      let finish: Awaited<ReturnType<typeof recordClip>> | undefined;
      let stopping = false;
      async function start() {
        if (!session.token || !session.organizationId) return fail("clip-unavailable");
        finish = await host.record(signal, fail, level => { if (current()) emit({ type: "level", level }); });
        if (!current()) return fail("aborted");
        emit({ type: "ready" });
      }
      void start().catch(error => fail(error?.name === "NotAllowedError" ? "clip-microphone-denied" : "audio-capture"));
      return {
        async stop() {
          if (stopping || signal.aborted) return;
          stopping = true;
          if (!finish || !current()) return fail("aborted");
          const clip = await finish().catch(() => null);
          if (!clip) return fail("audio-capture");
          try {
            if (!current()) return fail("aborted");
            const result = await host.send(clip, language, signal, session);
            if (!current() || result === "denied") return fail("aborted");
            if (result === "unavailable") return fail("clip-unavailable");
            refreshUsage?.(session.generation, `clip:${result.requestId}`);
            if (!result.text.trim()) return fail("no-speech");
            emit({ type: "result", segments: [result.text] });
            emit({ type: "end" });
          } catch { fail("clip-uncertain"); }
          finally { clip.fill(0); }
        },
      };
    },
  };
}

export function gatewayDictation() {
  return clipDictation({
    account: readGatewayUsageScope, subscribe: subscribeGatewayUsageScope,
    record: recordClip, send: sendClip,
  });
}
