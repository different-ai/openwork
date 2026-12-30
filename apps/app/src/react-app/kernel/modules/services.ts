import { z } from "zod";
import { createOpenworkServerClient, readOpenworkServerSettings } from "@/app/lib/openwork-server";

const catalog = z.strictObject({
  provider: z.strictObject({ source: z.string(), name: z.string(), action: z.string() }).nullable(),
  services: z.record(z.string(), z.array(z.string())),
});
function client() {
  const { urlOverride, hostToken } = readOpenworkServerSettings();
  if (!urlOverride || !hostToken) throw new Error("This app needs its OpenWork service connection.");
  return createOpenworkServerClient({ baseUrl: urlOverride, hostToken });
}
export async function availableServices(digest: string, signal: AbortSignal) {
  return catalog.parse(await client().moduleServices(digest, signal));
}
export function bindServices(
  digest: string,
  current: () => boolean,
  session: () => AbortSignal,
  discover = (signal: AbortSignal) => availableServices(digest, signal),
  invoke?: (source: string, operation: string, input: unknown, signal: AbortSignal, requestId: string) => Promise<unknown>,
) {
  function check() {
    if (!current() || session().aborted) throw new Error("This app is no longer active.");
  }
  async function call(source: string, operation: string, input: unknown = {}, signal?: AbortSignal, requestId: string = crypto.randomUUID()) {
    check();
    const lifetime = signal ? AbortSignal.any([session(), signal]) : session();
    lifetime.throwIfAborted();
    const result = invoke
      ? await invoke(source, operation, input, lifetime, requestId)
      : await client().moduleServices(digest, lifetime, { source, operation, input, requestId });
    lifetime.throwIfAborted();
    check();
    return result;
  }
  async function transcribe(source: string, signal: AbortSignal, audio?: Blob) {
    check();
    const { provider } = await discover(AbortSignal.any([session(), signal]));
    check();
    if (!provider || provider.source !== source) throw new Error("The selected transcription service is unavailable.");
    if (!audio) return { text: "" };
    if (audio.size > 650_000 || !audio.size) throw new Error("Record a shorter clip.");
    const bytes = new Uint8Array(await audio.arrayBuffer());
    let binary = "";
    for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return z.object({ text: z.string().trim().min(1).max(16_384) }).parse(
      await call(source, provider.action, { clip: btoa(binary) }, signal));
  }
  return { call, transcribe };
}
