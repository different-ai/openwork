import { randomUUID } from "node:crypto"
import { transcriptionDurationMs } from "@openwork/types/den/media-capabilities"
import { extensionResult, type extensionRun } from "@openwork/types/extension-manifest"
import { z } from "zod"
import { parsePngDimensions } from "../brand-icon-validation.js"
import { boundedJson } from "../utils/bounded-json.js"
import { cloudChatGatewayAccess } from "../workbot/gateway-model.js"
import { decideAttachment } from "./attachments.js"
import { step } from "./endpoint.js"
import { activeMember, runtimeEnabled, snapshot, type Actor } from "./registry.js"

const text = z.string().trim().min(1).max(32000)
const completion = z.object({ choices: z.tuple([z.object({ message: z.object({ content: text }) })]) })
const response = z.object({ output: z.array(z.object({
  type: z.string(), content: z.array(z.object({ type: z.string(), text: text.optional() })).optional(),
})) })
const image = z.object({ data: z.tuple([z.object({ b64_json: z.string().max(8_000_000) })]) })
type Run = z.infer<typeof extensionRun>

function prepare(operation: string, protocol: string, model: string, prompt: string, wav?: string) {
  if (operation === "image") {
    return { path: "images/generations", body: { model, prompt, n: 1, size: "1024x1024", output_format: "png" } }
  }
  if (protocol === "openai-responses" && !wav) {
    const content = [{ type: "input_text", text: prompt }]
    return { path: "responses", body: { model, store: false, max_output_tokens: 2048, input: [{ role: "user", content }] } }
  }
  const content = wav ? [{ type: "input_audio", input_audio: { data: wav, format: "wav" } }, { type: "text", text: prompt }] : prompt
  return { path: "chat/completions", body: { model, max_tokens: 2048, messages: [{ role: "user", content }] } }
}

function output(path: string, payload: unknown): z.infer<typeof extensionResult>["output"] {
  if (path === "images/generations") {
    const base64 = image.parse(payload).data[0].b64_json
    const bytes = Buffer.from(base64, "base64")
    const size = parsePngDimensions(bytes)
    if (!size || size.width > 4096 || size.height > 4096 || bytes.toString("base64") !== base64
      || bytes.readUInt32BE(8) !== 13 || bytes.subarray(-12).toString("hex") !== "0000000049454e44ae426082") {
      throw new Error("Invalid PNG")
    }
    return { type: "image", mimeType: "image/png", contentBase64: base64 }
  }
  const answer = path === "responses" ? response.parse(payload).output
    .filter(entry => entry.type === "message").flatMap(entry => entry.content ?? [])
    .filter(part => part.type === "output_text").map(part => part.text).join("\n")
    : completion.parse(payload).choices[0].message.content
  return { type: "text", text: text.parse(answer) }
}

export async function runTool(actor: Actor, input: Run, signal: AbortSignal, imageOnly = false) {
  const { revision, extensions } = await snapshot(actor.organizationId)
  const item = extensions.find(entry => entry.tools?.some(tool => tool.name === input.tool))
  const tool = item?.tools?.find(entry => entry.name === input.tool)
  if (!item || !tool || revision !== input.revision || (imageOnly && (tool.operation !== "image" || tool.backend))) return null
  if (tool.operation === "audio") {
    if (!input.wavBase64) return null
    const bytes = Buffer.from(input.wavBase64, "base64")
    if (bytes.toString("base64") !== input.wavBase64 || !transcriptionDurationMs(bytes)
      || (await decideAttachment(actor, signal)).decision !== "pass") return null
  } else if (input.wavBase64 !== undefined) return null
  const fresh = async () => {
    const [enabled, current, member] = await Promise.all([
      runtimeEnabled(actor.organizationId), snapshot(actor.organizationId), activeMember(actor),
    ])
    if (!enabled || !member || current.revision !== revision) {
      throw new Error("Extension changed")
    }
    signal.throwIfAborted()
  }
  await fresh()
  const access = await cloudChatGatewayAccess(actor, tool.model)
  if (access.protocol !== "openai" && access.protocol !== "openai-responses") return null
  const base = new URL(access.baseUrl)
  if (base.username || base.password || base.search || base.hash || (base.protocol !== "https:" &&
    !(base.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname)))) return null
  const invocation = randomUUID()
  await fresh()
  const prompt = tool.backend ? await step(actor, item, revision, {
    point: "models.prepare", invocation, tool: input.tool, prompt: input.prompt,
  }, signal) : input.prompt
  const { path, body } = prepare(tool.operation, access.protocol, access.model ?? tool.model, prompt, input.wavBase64)
  await fresh()
  const result = await fetch(`${access.baseUrl}/${path}`, {
    method: "POST", body: JSON.stringify(body), redirect: "error", signal,
    headers: { authorization: `Bearer ${access.apiKey}`, "content-type": "application/json", accept: "application/json" },
  })
  if (!result.ok) {
    await result.body?.cancel()
    throw new Error("Gateway refused")
  }
  const answer = output(path, await boundedJson(result, tool.operation === "image" ? 8_100_000 : 512_000))
  await fresh()
  if (answer.type === "text" && answer.text.includes(access.apiKey)) throw new Error("Invalid model response")
  if (tool.backend && tool.operation === "text" && answer.type === "text") {
    answer.text = await step(actor, item, revision, { point: "models.complete", invocation, tool: input.tool, text: answer.text }, signal)
    await fresh()
  }
  return extensionResult.parse({ extension: item.id, revision, tool: input.tool, requestId: result.headers.get("x-openwork-request-id"), output: answer })
}
