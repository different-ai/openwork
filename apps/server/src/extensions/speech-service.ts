import { createExtensionBindings } from "@openwork/types/extension-points";
import { transcriptionDurationMs, transcriptionWavLimit } from "@openwork/types/den/media-capabilities";
import { z } from "zod";
import type { CloudProviderDenSession } from "../cloud-provider-sync.js";
import { ApiError } from "../errors.js";
import { readBoundedBody } from "../free-auto/http.js";
import { gatewayBase } from "../gateway-quota.js";
import { providerProxyBaseAllowed, type ProviderProxyFetch } from "../opencode-v2-inference-proxy.js";

const origin = z.string().refine(value => providerProxyBaseAllowed(value) && new URL(value).origin === value);
const binding = z.strictObject({
  version: z.literal(1),
  organizationId: z.string().regex(/^org_[a-z0-9]{1,128}$/),
  inferenceProviderId: z.string().regex(/^ipr_[a-z0-9]{1,128}$/),
  modelId: z.string().regex(/^[\w][\w./:-]{0,254}$/),
  denOrigin: origin, gatewayOrigin: origin,
  upstreamOrigin: origin.refine(value => value.startsWith("https://")),
  revision: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/),
  priceMicroUsd: z.number().int().positive().max(1_000_000_000),
});
export type TranscriptionTarget = Readonly<z.infer<typeof binding>>;
export type TranscriptionApproval = (
  clip: Readonly<TranscriptionTarget & { durationMs: number; language?: string }>, signal: AbortSignal,
) => Promise<boolean>;
const connection = z.object({ inferenceProvider: z.object({
  id: z.string(), credentialStatus: z.literal("ready"), status: z.literal("active"),
  providerConfig: z.object({ api: z.string().optional(), options: z.object({ baseURL: z.string().optional() }).optional() }),
  models: z.array(z.object({ upstreamModelId: z.string().nullish() })),
  apiKey: z.string().regex(/^ow_gw_[A-Za-z0-9_-]+$/),
}) });
const invalid = () => new ApiError(400, "invalid_clip", "Send a mono 16 kHz PCM16 WAV recording of up to 30 seconds.");
const denied = () => new ApiError(403, "transcription_denied", "This recording was not approved for transcription.");
const unavailable = () => new ApiError(503, "transcription_unavailable", "Check the signed-in account and transcription provider.");
const uncertain = (requestId?: string) => new ApiError(502, "transcription_unconfirmed",
  "Could not confirm transcription. Check model usage before trying again.", requestId ? { requestId } : undefined);

async function readClip(request: Request, signal: AbortSignal) {
  const url = new URL(request.url);
  const language = request.headers.get("x-openwork-language") ?? undefined;
  if (url.search || request.headers.get("content-type") !== "audio/wav" || request.headers.has("content-encoding")
    || (language !== undefined && !/^[a-z]{2}$/.test(language))) throw invalid();
  const bytes = await readBoundedBody(request.body, transcriptionWavLimit, signal).catch(() => { throw invalid(); });
  const durationMs = transcriptionDurationMs(bytes);
  if (!durationMs) throw invalid();
  return { wav: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), language, durationMs };
}

async function json(response: Response, limit: number, signal: AbortSignal): Promise<unknown> {
  if (response.status !== 200 || response.redirected || response.headers.get("content-type")?.split(";")[0].trim() !== "application/json") {
    await response.body?.cancel().catch(() => {});
    throw unavailable();
  }
  const bytes = await readBoundedBody(response.body, limit, signal);
  return JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(bytes));
}

export function createTranscriptionService(input: {
  targets: readonly TranscriptionTarget[];
  confirm?: TranscriptionApproval;
  currentSession: () => CloudProviderDenSession | null;
  fetcher?: ProviderProxyFetch;
}) {
  const targets = createExtensionBindings<TranscriptionTarget>(
    { id: "models.transcribe", version: 1, kind: "service" },
    input.targets.map(item => {
      const result = binding.safeParse(item);
      if (!result.success) throw new Error("Invalid models.transcribe target");
      return { key: result.data.organizationId, version: result.data.version, value: Object.freeze(result.data) };
    }),
  );
  const { confirm, currentSession, fetcher = fetch } = input;
  const lifetime = new AbortController();
  let busy = false;
  async function transcribe(request: Request) {
    const active = currentSession();
    if (!confirm || !active) throw denied();
    const session = { ...active };
    const target = targets.get(session.orgId);
    if (!target || session.baseUrl !== target.denOrigin) throw denied();
    const { denOrigin, gatewayOrigin, upstreamOrigin, inferenceProviderId, modelId, revision, priceMicroUsd } = target;
    const signal = AbortSignal.any([request.signal, lifetime.signal, AbortSignal.timeout(60_000)]);
    function activeCaller() {
      const current = currentSession();
      return !signal.aborted && current?.baseUrl === denOrigin && current.orgId === session.orgId && current.token === session.token;
    }
    function check() {
      if (!activeCaller()) throw denied();
    }
    check();
    const { wav, language, durationMs } = await readClip(request, signal);
    try {
      check();
      const cancelled = new Promise<false>(resolve => {
        signal.addEventListener("abort", () => resolve(false), { once: true });
      });
      const facts = Object.freeze({ ...target, language, durationMs });
      const allowed = await Promise.race([cancelled, Promise.resolve().then(() => {
        check();
        return confirm(facts, signal);
      })]).catch(() => false);
      if (allowed !== true) throw denied();
      check();
      const provider = await (async () => {
        const response = await fetcher(`${denOrigin}/v1/inference-providers/${inferenceProviderId}/connect`, {
          signal, redirect: "error", headers: {
            authorization: `Bearer ${session.token}`, "x-openwork-org-id": session.orgId,
            "x-openwork-legacy-org-id": session.orgId, accept: "application/json",
          },
        });
        return connection.parse(await json(response, 4 * 1024 ** 2, signal)).inferenceProvider;
      })().catch(() => { throw unavailable(); });
      const config = provider.providerConfig;
      const base = gatewayBase(inferenceProviderId, config.api ?? config.options?.baseURL);
      if (provider.id !== inferenceProviderId || !base || base.href !== `${gatewayOrigin}/api/v1/providers/${inferenceProviderId}`
        || !provider.models.some(model => model.upstreamModelId === modelId)) throw unavailable();
      check();
      let requestId: string | undefined;
      try {
        const result = await fetcher(`${base.href}/extensions/v1/audio/transcriptions`, {
          signal, redirect: "error", method: "POST",
          headers: { authorization: `Bearer ${provider.apiKey}`, "content-type": "application/json" },
          body: JSON.stringify({ model: modelId, language, wavBase64: wav.toString("base64"), quote: { revision, priceMicroUsd, upstreamOrigin } }),
        });
        const id = result.headers.get("x-openwork-request-id");
        if (!result.redirected && id && /^[0-9a-f]{32}$/.test(id)
          && ![provider.apiKey, session.token].some(secret => id.includes(secret))) requestId = id;
        const reply = z.strictObject({ text: z.string() }).parse(await json(result, 64 * 1024, signal));
        if (!requestId || result.headers.get("x-openwork-transcription-settlement") !== "recorded"
          || result.headers.get("x-openwork-cost-micro-usd") !== String(priceMicroUsd)
          || result.headers.get("x-openwork-transcription-revision") !== revision
          || [provider.apiKey, session.token].some(secret => reply.text.includes(secret))) throw uncertain();
        check();
        return { text: reply.text, requestId, revision, priceMicroUsd };
      } catch {
        throw uncertain(activeCaller() ? requestId : undefined);
      }
    } finally {
      wav.fill(0);
    }
  }
  return {
    close() { lifetime.abort(); },
    async handle(request: Request) {
      if (busy) throw new ApiError(409, "transcription_busy", "Finish the current recording first.");
      busy = true;
      try {
        return Response.json(await transcribe(request), { headers: { "cache-control": "no-store" } });
      } finally { busy = false; }
    },
  };
}
