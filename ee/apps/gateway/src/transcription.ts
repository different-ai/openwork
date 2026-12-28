import { isDenTypeId } from "@openwork-ee/utils/typeid"
import { createExtensionBindings } from "@openwork/types/extension-points"
import { transcriptionDurationMs, transcriptionWavLimit } from "@openwork/types/den/media-capabilities"
import { z } from "zod"
import { isJsonContentType, readBoundedBody, responseTransformationError } from "./relay.js"

export const transcriptionRoute = "extensions/v1/audio/transcriptions"
export const transcriptionPath = "audio/transcriptions"
const binding = z.strictObject({
  version: z.literal(1),
  organizationId: z.string().refine(id => isDenTypeId("organization", id)),
  inferenceProviderId: z.string().refine(id => isDenTypeId("inferenceProvider", id)),
  modelId: z.string().regex(/^[\w][\w./:-]{0,254}$/),
  revision: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/),
  priceMicroUsd: z.number().int().positive().max(1_000_000_000),
})
export type GatewayTranscription = Readonly<z.infer<typeof binding>>
type Scope = Pick<GatewayTranscription, "organizationId" | "inferenceProviderId" | "modelId">

function key({ organizationId, inferenceProviderId, modelId }: Scope) {
  return JSON.stringify([organizationId, inferenceProviderId, modelId])
}

export function createTranscriptions(items: readonly GatewayTranscription[]) {
  const entries = createExtensionBindings<GatewayTranscription>(
    { id: "gateway.transcription", version: 1, kind: "provider" },
    items.map(item => {
      const parsed = binding.safeParse(item)
      if (!parsed.success) throw new Error("Invalid gateway.transcription binding")
      return { version: parsed.data.version, key: key(parsed.data), value: Object.freeze(parsed.data) }
    }),
  )
  return (scope: Scope) => entries.get(key(scope))
}

const envelope = z.strictObject({
  model: z.string(), language: z.string().regex(/^[a-z]{2}$/).optional(),
  wavBase64: z.string().max(4 * Math.ceil(transcriptionWavLimit / 3)),
  quote: binding.pick({ revision: true, priceMicroUsd: true }).extend({ upstreamOrigin: z.string() }).optional(),
})

export async function transcriptionForm(selection: GatewayTranscription, input: unknown, url: URL) {
  const parsed = envelope.safeParse(input)
  if (!parsed.success || parsed.data.model !== selection.modelId) return null
  const { model, language, wavBase64, quote } = parsed.data
  if (quote && (quote.revision !== selection.revision || quote.priceMicroUsd !== selection.priceMicroUsd || quote.upstreamOrigin !== url.origin)) return null
  const bytes = Buffer.from(wavBase64, "base64")
  const samples = new Uint8Array(bytes)
  if (!transcriptionDurationMs(samples) || bytes.toString("base64") !== wavBase64) return null
  const form = new FormData()
  form.set("model", model)
  if (language) form.set("language", language)
  form.set("file", new Blob([samples], { type: "audio/wav" }), "clip.wav")
  const encoded = new Response(form)
  const contentType = encoded.headers.get("content-type")
  if (!contentType?.startsWith("multipart/form-data; boundary=")) return null
  return { contentType, body: new Uint8Array(await encoded.arrayBuffer()) }
}

export async function transcript(upstream: Response, signal: AbortSignal, secret: string) {
  if (upstream.status !== 200 || responseTransformationError(upstream.headers) || !isJsonContentType(upstream.headers.get("content-type"))) {
    throw new Error("Unexpected transcription response")
  }
  const bytes = await readBoundedBody({ body: upstream.body, signal }, 64 * 1024)
  signal.throwIfAborted()
  const body: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes))
  const { text } = z.object({ text: z.string() }).parse(body)
  if (/[\uD800-\uDFFF]/u.test(text) || text.includes(secret)) throw new Error("Invalid transcript")
  return { text, responseBytes: bytes.byteLength }
}
