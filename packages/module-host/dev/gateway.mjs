import { timingSafeEqual } from "node:crypto"
import { once } from "node:events"
import { createServer } from "node:http"
import { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"
import { z } from "zod"
import { readJson } from "../http.mjs"
import { check, Fault, issueSecret, parse } from "../protocol.mjs"

const paths = {
  "@ai-sdk/openai": "/responses",
  "@ai-sdk/openai-compatible": "/chat/completions",
  "@ai-sdk/anthropic": "/messages",
}
const google = "@ai-sdk/google"
const modelId = z.string().regex(/^gwm_[a-z0-9_]{1,160}$/)
const modelSchema = z.object({
  provider: z.string().regex(/^ipr_[a-z0-9]{1,128}$/), model: modelId,
  name: z.string().min(1), providerName: z.string().min(1), npm: z.enum([...Object.keys(paths), google]),
  context: z.int().positive().optional(), output: z.int().positive().optional(),
})
const chat = z.object({ model: modelId, stream: z.boolean().optional() })
const googleBody = z.object({ model: z.never().optional(), contents: z.array(z.unknown()) })
const openaiRoute = /^\/providers\/(ipr_[a-z0-9]{1,128})(\/responses|\/chat\/completions)$/
const anthropicRoute = /^\/providers\/(ipr_[a-z0-9]{1,128})(?:\/v1)?(\/messages)(?:\?beta=true)?$/
const googleRoute = /^\/providers\/(ipr_[a-z0-9]{1,128})(\/models\/(gwm_[a-z0-9_]{1,160}):(?:generateContent|streamGenerateContent\?alt=sse))$/
const requestLimit = 64 * 1024 * 1024

function failure(status) {
  if (status === 401) return new Fault(401, "sign_in", "Sign in to OpenWork again.")
  if (status === 403) return new Fault(403, "access_changed", "Check your organization and model access.")
  if (status === 429) return new Fault(429, "request_limited", "Request limited. Check your usage or retry later.")
  if ([400, 404, 408, 409, 413, 422, 500, 503, 504].includes(status)) {
    return new Fault(status, "gateway_refused", "OpenWork Gateway could not complete this request.")
  }
  return new Fault(502, "gateway_unavailable", "OpenWork Gateway did not return a usable response.")
}

// The CLI account rechecks the grant and supplies the real credentials on each
// request. Neither raw Den errors nor Gateway error bodies belong in the UI.
async function send(account, target, suffix, body, signal) {
  signal.throwIfAborted()
  let response
  try { response = await account.request(target, suffix, JSON.stringify(body), signal) }
  catch (error) {
    signal.throwIfAborted()
    throw failure(error?.status)
  }
  if (signal.aborted || !response.ok || !response.body) {
    void response.body?.cancel().catch(() => {})
    signal.throwIfAborted()
    throw failure(response.status)
  }
  return response
}

function completion({ npm, model, output }, prompt) {
  if (npm === google) {
    return { contents: [{ role: "user", parts: [{ text: prompt }] }] }
  }
  if (npm === "@ai-sdk/openai") return { model, input: prompt, stream: false, store: false }
  const messages = [{ role: "user", content: prompt }]
  if (npm === "@ai-sdk/anthropic") return { model, messages, max_tokens: Math.min(output ?? 4096, 4096), stream: false }
  return { model, messages, stream: false }
}

function extract(npm, data) {
  if (data.error || data.status === "failed") throw failure()
  const parts = npm === google ? data.candidates[0].content.parts.filter(part => !part.thought && part.text !== undefined)
    : npm === "@ai-sdk/anthropic" ? data.content.filter(part => part.type === "text")
    : npm === "@ai-sdk/openai" ? data.output.filter(item => !item.type || item.type === "message")
      .flatMap(item => item.content ?? []).filter(part => part.type === "output_text")
    : [{ text: data.choices[0].message.content }]
  if (!parts.every(part => typeof part.text === "string")) throw failure()
  const text = parts.map(part => part.text).join("\n").trim()
  if (!text || text.length > 32_768) throw failure()
  return text
}

async function readCompletion(npm, response, signal) {
  const chunks = []
  let size = 0
  try {
    for await (const chunk of Readable.fromWeb(response.body, { signal })) {
      size += chunk.length
      if (size > 1_048_576) throw failure()
      chunks.push(chunk)
    }
    signal.throwIfAborted()
    return extract(npm, JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))))
  } catch {
    signal.throwIfAborted()
    throw failure()
  }
}

function authenticated(req, address, token) {
  const headers = req.headersDistinct
  check(headers.host?.length === 1 && headers.host[0] === address && !headers.origin, "origin")
  const bearer = (headers.authorization ?? []).map(value => /^Bearer (.+)$/i.exec(value)?.[1])
  const values = [...bearer, ...(headers["x-api-key"] ?? []), ...(headers["x-goog-api-key"] ?? [])]
  const key = Buffer.from(values[0] ?? "")
  check(values.length === 1 && key.length === token.length && timingSafeEqual(key, token),
    "unauthorized", "Use the current local Gateway credential.", 401)
}

export async function serveGateway(account, chosen) {
  // Project only public model fields into the server's startup configuration.
  const models = parse(z.array(modelSchema), account.models)
  const target = models.find(item => item.provider === chosen.provider && item.model === chosen.model && item.npm === chosen.npm)
  check(target, "access_changed", "Choose an available OpenWork Gateway model.")
  const lifetime = new AbortController()
  const token = issueSecret()
  const key = Buffer.from(token)
  const server = createServer({ requestTimeout: 30_000, headersTimeout: 5000 }, async (req, res) => {
    const controller = new AbortController()
    res.once("close", () => { if (!res.writableFinished) controller.abort() })
    const signal = AbortSignal.any([controller.signal, lifetime.signal])
    res.setHeader("Cache-Control", "no-store")
    res.setHeader("X-Content-Type-Options", "nosniff")
    try {
      authenticated(req, address, key)
      const match = openaiRoute.exec(req.url) ?? anthropicRoute.exec(req.url) ?? googleRoute.exec(req.url)
      check(req.method === "POST" && match, "not_found", "Unknown Gateway endpoint.", 404)
      check(!req.headers["content-encoding"], "invalid_media", "Use an uncompressed JSON body.", 415)
      check(Number(req.headers["content-length"] ?? 0) <= requestLimit, "too_large", "The request is too large.", 413)
      const body = await readJson(req, requestLimit)
      const [, provider, suffix, googleModel] = match
      // Google puts the entire selection in the URL. A second model in the
      // body is ambiguous even when the two names currently agree.
      if (googleModel) parse(googleBody, body)
      const model = googleModel ?? parse(chat, body).model
      const selected = models.find(item => item.provider === provider && item.model === model &&
        (googleModel ? item.npm === google : paths[item.npm] === suffix))
      check(selected, "access_changed", "Choose an available OpenWork Gateway model.")
      // Never forward client headers. Reserializing the parsed body also removes
      // ambiguous duplicate model keys before the grant-checked request.
      const upstream = await send(account, selected, suffix, body, signal)
      const type = upstream.headers.get("content-type")?.split(";")[0].trim().toLowerCase()
      if (type !== "application/json" && type !== "text/event-stream") {
        void upstream.body.cancel().catch(() => {})
        throw failure()
      }
      res.setHeader("Content-Type", type)
      await pipeline(upstream.body, res, { signal })
    } catch (error) {
      if (res.destroyed || res.headersSent) return res.destroy()
      const fault = error instanceof Fault ? error : failure()
      res.writeHead(fault.status, { "Content-Type": "application/json" })
      res.end(JSON.stringify({ error: { code: fault.code, message: fault.message } }))
    }
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const address = "127.0.0.1:" + server.address().port
  let closing
  return {
    gateway: { origin: "http://" + address, token, models: structuredClone(models),
      chosen: { provider: target.provider, model: target.model } },
    async generate(prompt, signal) {
      check(typeof prompt === "string" && prompt.trim() && prompt.length <= 16_384, "invalid_prompt", "Check your prompt.", 400)
      const active = AbortSignal.any([lifetime.signal, signal])
      const suffix = target.npm === google ? "/models/" + target.model + ":generateContent" : paths[target.npm]
      const response = await send(account, target, suffix, completion(target, prompt), active)
      return readCompletion(target.npm, response, active)
    },
    close() {
      return closing ??= new Promise((resolve, reject) => {
        lifetime.abort()
        server.close(error => error ? reject(error) : resolve())
        server.closeAllConnections()
      })
    },
  }
}
