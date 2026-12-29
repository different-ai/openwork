import { check, fingerprint, operation, parse, z } from "../../../packages/module-host/index.mjs"

const origin = z.url().refine(value => {
  const url = new URL(value)
  return url.origin === value && (url.protocol === "https:" || url.protocol === "http:" && url.hostname === "127.0.0.1")
})
const scopeSchema = z.strictObject({
  denOrigin: origin, organizationId: z.string().min(1), userId: z.string().min(1),
})
const route = z.strictObject({
  gatewayOrigin: origin, providerId: z.string().regex(/^ipr_[a-z0-9]+$/),
  model: z.string().regex(/^gwm_[a-z0-9_]+$/), token: z.string().min(16).max(8192),
})
const input = z.strictObject({ media: z.string().min(32).max(900_000).base64() })
const transcript = z.object({
  choices: z.tuple([z.object({
    finish_reason: z.literal("stop"), message: z.object({ role: z.literal("assistant"), content: z.string().trim().min(1).max(16_384) }),
  })]),
})

async function read(response, limit) {
  if (!response.ok) {
    await response.body?.cancel()
    const exhausted = response.status === 429 && response.headers.get("x-openwork-error-code") === "openwork_gateway_usage_limit_exceeded"
    check(!exhausted, "budget", "Your AI Gateway usage limit has been reached.", 409)
    check(false, "gateway_rejected", "The approved Gateway route is unavailable.", response.status === 403 ? 403 : 502)
  }
  check(response.body && response.headers.get("content-type")?.split(";")[0] === "application/json", "gateway_response")
  const parts = []
  for await (const part of response.body) {
    limit -= part.byteLength
    check(limit >= 0, "gateway_response")
    parts.push(part)
  }
  return JSON.parse(Buffer.concat(parts).toString("utf8"))
}

export function denGateway(scope, settings) {
  const { denOrigin, organizationId, userId } = parse(scopeSchema, scope)
  const { gatewayOrigin, providerId, token, model } = parse(route, settings)
  const base = gatewayOrigin + "/api/v1/providers/" + providerId
  const authorize = ({ identity }) => identity.kind === "person" && identity.org === organizationId &&
    identity.actor === userId && identity.member === userId
  async function transcribe(ctx, { media }) {
    const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(20_000)])
    const den = async path => read(await fetch(denOrigin + path, {
      signal, redirect: "error", headers: { authorization: "Bearer " + token, "x-openwork-org-id": organizationId },
    }), 2_097_152)
    const current = await den("/v1/org?view=settings")
    check(current.organization?.id === organizationId && current.currentMember?.userId === userId &&
      current.features?.openworkModules === true, "wrong_member")
    const { inferenceProvider: provider } = await den("/v1/inference-providers/" + providerId + "/connect")
    const config = provider?.providerConfig
    const address = config?.api ?? config?.options?.baseURL
    const selected = provider?.models?.find(entry => entry.id === model)
    const modalities = selected?.config?.modalities
    check(provider?.id === providerId && typeof address === "string" && address.replace(/\/+$/, "") === base &&
      /^ow_gw_[a-zA-Z0-9_-]+$/.test(provider.apiKey) && Array.isArray(modalities?.input) && modalities.input.includes("audio") &&
      Array.isArray(modalities.output) && modalities.output.includes("text"),
      "gateway_route")
    const request = fingerprint([ctx.identity, ctx.action, ctx.request])
    ctx.atomic(tx => {
      check(!tx.get("submitted", request), "already_submitted", "This clip was already submitted. Check Gateway usage.", 409)
      tx.put("submitted", request, 0, { providerId, model })
    })
    const response = await fetch(base + "/chat/completions", {
      method: "POST", signal, redirect: "error",
      headers: { authorization: "Bearer " + provider.apiKey, "content-type": "application/json" },
      body: JSON.stringify({
        model, stream: false,
        messages: [{ role: "user", content: [{ type: "input_audio", input_audio: { format: "webm", data: media } }] }],
      }),
    })
    const text = parse(transcript, await read(response, 65_536)).choices[0].message.content
    check(!text.includes(token) && !text.includes(provider.apiKey), "gateway_response")
    return { result: text, operation: request }
  }
  return {
    id: "gateway",
    operations: [operation("gateway.voice@1", "Transcribe through AI Gateway", input, transcribe,
      { effect: "provider", visibility: "internal", cache: false, authorize })],
  }
}
