import { z } from "zod";
import { ApiError } from "./errors.js";
import { readBoundedBody } from "./free-auto/http.js";
import { loopbackFetch } from "./server-fetch.js";

const bindingSchema = z.strictObject({
  name: z.string().regex(/^[a-z][a-z0-9-]{0,47}$/),
  port: z.number().int().min(1024).max(65535),
  token: z.string().regex(/^[A-Za-z0-9_-]{32,256}$/),
});
const resultSchema = z.strictObject({ text: z.string().trim().min(1).max(16_384) });
const unavailable = () => new ApiError(403, "speech_unavailable", "This device has no approved service for this recording.");

export function createSpeechBroker(settings: string | undefined, authorize: () => Promise<() => void>) {
  function bindingFor(name: string) {
    let parsed;
    try { parsed = z.array(bindingSchema).max(16).parse(JSON.parse(settings ?? "[]")); }
    catch { throw unavailable(); }
    const matches = parsed.filter(binding => binding.name === name);
    if (matches.length !== 1) throw unavailable();
    return matches[0];
  }
  return {
    async check(name: string) {
      bindingFor(name);
      const current = await authorize();
      current();
      return { available: true };
    },
    async transcribe(name: string, request: Request) {
      const binding = bindingFor(name);
      if (request.headers.get("content-type") !== "audio/webm") {
        throw new ApiError(415, "unsupported_recording", "Use a WebM recording.");
      }
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(25_000)]);
      const audio = await readBoundedBody(request.body, 2 * 1024 * 1024, signal);
      try {
        if (!audio.length) throw new ApiError(400, "empty_recording", "Record some speech first.");
        const current = await authorize();
        current();
        signal.throwIfAborted();
        try {
          const response = await loopbackFetch(`http://127.0.0.1:${binding.port}/v1/transcribe`, {
            method: "POST", signal, redirect: "error", body: audio,
            headers: { "Content-Type": "audio/webm", Authorization: `Bearer ${binding.token}` },
          });
          if (!response.ok) { await response.body?.cancel(); throw new Error(); }
          const bytes = await readBoundedBody(response.body, 65_536, signal);
          const result = resultSchema.parse(JSON.parse(new TextDecoder().decode(bytes)));
          if (result.text.includes(binding.token)) throw new Error();
          signal.throwIfAborted();
          current();
          return result;
        } catch {
          throw new ApiError(502, "transcription_failed", "Local transcription failed. Try again.");
        }
      } finally { audio.fill(0); }
    },
  };
}
