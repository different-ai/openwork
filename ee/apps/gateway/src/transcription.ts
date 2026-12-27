import { isDenTypeId } from "@openwork-ee/utils/typeid"
import { createExtensionBindings } from "@openwork/types/extension-points"
import { z } from "zod"
import { isJsonContentType, readBoundedBody, responseTransformationError } from "./relay.js"

export const transcriptionRoute = "extensions/v1/audio/transcriptions"
export const transcriptionPath = "audio/transcriptions"
const header = 44
const rate = 16_000
const audioLimit = rate * 2 * 30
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
  wavBase64: z.string().max(4 * Math.ceil((header + audioLimit) / 3)),
})

export async function transcriptionForm(selection: GatewayTranscription, input: unknown) {
  const parsed = envelope.safeParse(input)
  if (!parsed.success || parsed.data.model !== selection.modelId) return null
  const { model, language, wavBase64 } = parsed.data
  const bytes = Buffer.from(wavBase64, "base64")
  const size = bytes.length - header
  if (size < 2 || size > audioLimit || size % 2 || bytes.toString("base64") !== wavBase64) return null
  if (bytes.toString("latin1", 0, 4) !== "RIFF" || bytes.readUInt32LE(4) !== bytes.length - 8
    || bytes.toString("latin1", 8, 16) !== "WAVEfmt " || bytes.readUInt32LE(16) !== 16
    || bytes.readUInt16LE(20) !== 1 || bytes.readUInt16LE(22) !== 1 || bytes.readUInt32LE(24) !== rate
    || bytes.readUInt32LE(28) !== rate * 2 || bytes.readUInt16LE(32) !== 2 || bytes.readUInt16LE(34) !== 16
    || bytes.toString("latin1", 36, 40) !== "data" || bytes.readUInt32LE(40) !== size) return null
  const form = new FormData()
  form.set("model", model)
  if (language) form.set("language", language)
  form.set("file", new Blob([new Uint8Array(bytes)], { type: "audio/wav" }), "clip.wav")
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
