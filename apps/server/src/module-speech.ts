import { z } from "zod";
import { ApiError } from "./errors.js";
import { readBoundedBody } from "./free-auto/http.js";
import { externalFetch, loopbackFetch } from "./server-fetch.js";
import { randomUUID } from "node:crypto";

const bindingSchema = z.strictObject({
  name: z.string().regex(/^[a-z][a-z0-9-]{0,47}$/),
  port: z.number().int().min(1024).max(65535),
  token: z.string().regex(/^[A-Za-z0-9_-]{32,256}$/),
});
const resultSchema = z.strictObject({ text: z.string().trim().min(1).max(16_384) });
const unavailable = () => new ApiError(403, "speech_unavailable", "This device has no approved service for this recording.");

export const scopeSchema = z.union([
  z.literal("local"),
  z.strictObject({ denOrigin: z.url(), organizationId: z.string().min(1), userId: z.string().min(1) }),
]);
export type CorrectionScope = z.infer<typeof scopeSchema>;
const correctorSchema = z.strictObject({
  name: bindingSchema.shape.name, scope: scopeSchema,
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  origin: z.url().refine(value => {
    const url = new URL(value);
    return url.origin === value && (url.protocol === "https:" || url.protocol === "http:" && url.hostname === "127.0.0.1");
  }),
});

export function createSpeechBroker(settings: string | undefined, authorize: () => Promise<() => void>,
  corrections?: { settings?: string; allowed: (scope: CorrectionScope) => Promise<boolean> }) {
  async function correct(name: string, text: string, lifetime: AbortSignal, current: () => void) {
    if (!corrections?.settings) return null;
    const bindings = z.array(correctorSchema).max(16).parse(JSON.parse(corrections.settings)).filter(row => row.name === name);
    if (bindings.length !== 1) return null;
    const { origin, token, scope } = bindings[0];
    if (!await corrections.allowed(scope)) return null;
    current();
    const signal = AbortSignal.any([lifetime, AbortSignal.timeout(7_000)]);
    signal.throwIfAborted();
    const send = origin.startsWith("https:") ? externalFetch : loopbackFetch;
    const response = await send(origin + "/v1/call", {
      method: "POST", signal, redirect: "error",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
      body: JSON.stringify({ action: "gateway.correct@1", request: randomUUID(), input: { text } }),
    });
    if (!response.ok) { await response.body?.cancel(); return null; }
    const bytes = await readBoundedBody(response.body, 65_536, signal);
    const reply = z.object({ result: resultSchema.shape.text }).parse(JSON.parse(new TextDecoder().decode(bytes)));
    return reply.result.includes(token) ? null : reply.result;
  }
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
    async transcribe(name: string, request: Request, correction?: string) {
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
          const text = correction ? await correct(correction, result.text, signal, current).catch(() => null) : null;
          const verified = await authorize();
          verified();
          current();
          request.signal.throwIfAborted();
          if (!correction) return result;
          return text ? { text } : { text: result.text, fallback: true };
        } catch (error) {
          if (error instanceof ApiError) throw error;
          throw new ApiError(502, "transcription_failed", "Local transcription failed. Try again.");
        }
      } finally { audio.fill(0); }
    },
  };
}
