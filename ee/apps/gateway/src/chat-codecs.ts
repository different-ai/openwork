import { isDenTypeId } from "@openwork-ee/utils/typeid"
import { createExtensionBindings } from "@openwork/types/extension-points"
import { z } from "zod"
import { isJsonContentType, readBoundedBody, responseTransformationError } from "./relay.js"

const tokens = z.number().int().min(0).max(2 ** 31 - 1)
const chat = z.strictObject({
  model: z.string(),
  messages: z.array(z.strictObject({
    role: z.enum(["user", "system", "assistant", "developer"]),
    content: z.string(),
  })).min(1),
  stream: z.literal(false).optional(),
  max_tokens: tokens.positive().optional(),
  max_completion_tokens: tokens.positive().optional(),
  temperature: z.number().min(0).max(2).optional(),
}).refine(value => value.max_tokens === undefined || value.max_completion_tokens === undefined)

const completion = z.strictObject({
  text: z.string().max(1_048_576),
  inputTokens: tokens,
  outputTokens: tokens,
  finish: z.enum(["stop", "length"]),
  costUsd: z.number().nonnegative().max(Number.MAX_SAFE_INTEGER / 1_000_000).optional(),
}).refine(value => value.inputTokens + value.outputTokens <= 2 ** 31 - 1)

type Scope = { organizationId: string; inferenceProviderId: string; modelId: string }
export type GatewayChatCodec = Readonly<Scope & {
  version: 1
  revision: string
  encode: (input: z.infer<typeof chat>) => Record<string, unknown>
  decode: (body: unknown) => z.infer<typeof completion>
}>

function key({ organizationId, inferenceProviderId, modelId }: Scope) {
  return JSON.stringify([organizationId, inferenceProviderId, modelId])
}

export function createChatCodecs(codecs: readonly GatewayChatCodec[]) {
  const bindings = createExtensionBindings<GatewayChatCodec>(
    { id: "gateway.chatCodec", kind: "provider", version: 1 },
    codecs.map(({ version, organizationId, inferenceProviderId, modelId, revision, encode, decode }) => {
      if (!isDenTypeId("organization", organizationId) || !isDenTypeId("inferenceProvider", inferenceProviderId)
        || typeof modelId !== "string" || !modelId.length || modelId.trim() !== modelId || modelId.length > 255
        || typeof revision !== "string" || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(revision)
        || typeof encode !== "function" || typeof decode !== "function") throw new Error("Invalid gateway.chatCodec binding")
      const value = Object.freeze({ version, organizationId, inferenceProviderId, modelId, revision, encode, decode })
      return { version, key: key(value), value }
    }),
  )
  return (scope: Scope) => bindings.get(key(scope))
}

export function encodeChat(codec: GatewayChatCodec, data: unknown) {
  const result = chat.safeParse(data)
  if (!result.success || result.data.model !== codec.modelId) return null
  try {
    const encoded = codec.encode(result.data)
    if (!encoded || typeof encoded !== "object" || Array.isArray(encoded) || Object.getPrototypeOf(encoded) !== Object.prototype
      || Object.hasOwn(encoded, "model") || Object.hasOwn(encoded, "toJSON") || !Object.keys(encoded).length) return null
    const body = JSON.stringify({ ...encoded, model: codec.modelId, stream: false })
    if (Buffer.byteLength(body) > 32 * 1024 ** 2) return null
    return body
  } catch {
    return null
  }
}

export async function decodeChat(codec: GatewayChatCodec, response: Response, signal: AbortSignal, requestId: string) {
  if (response.status !== 200 || responseTransformationError(response.headers) || !isJsonContentType(response.headers.get("content-type"))) {
    throw new Error("Unsupported chat response")
  }
  const bytes = await readBoundedBody({ body: response.body, signal }, 4 * 1024 ** 2)
  signal.throwIfAborted()
  const raw: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes))
  const result = completion.parse(codec.decode(raw))
  const { inputTokens, outputTokens, costUsd } = result
  return {
    result,
    response: Response.json({
      id: `chatcmpl-${requestId}`, object: "chat.completion", model: codec.modelId, created: Math.floor(Date.now() / 1000),
      choices: [{ index: 0, message: { role: "assistant", content: result.text }, finish_reason: result.finish }],
      usage: { prompt_tokens: inputTokens, completion_tokens: outputTokens, total_tokens: inputTokens + outputTokens, cost: costUsd },
    }, { headers: { "x-openwork-request-id": requestId, "cache-control": "no-store" } }),
    responseBytes: bytes.length,
  }
}
