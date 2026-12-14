import { lookup } from "node:dns/promises"
import type { LookupAddress } from "node:dns"
import { isIP, type LookupFunction } from "node:net"
import { request as httpRequest } from "node:http"
import { request as httpsRequest } from "node:https"
import { pipeline, Readable } from "node:stream"
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib"

const toWeb: (stream: Readable, options: { strategy: QueuingStrategy<Uint8Array> }) => ReturnType<typeof Readable.toWeb> = Readable.toWeb

export function hasNoTransformCacheControl(header: string | null): boolean {
  if (!header) return false
  const directive = /^[\t ]*no-transform[\t ]*(?:=|$)/i
  let start = 0
  let quoted = false
  for (let index = 0; index < header.length; index += 1) {
    const char = header[index]
    if (quoted && char === "\\") index += 1
    else if (char === '"') quoted = !quoted
    else if (!quoted && char === ",") {
      if (directive.test(header.slice(start, index))) return true
      start = index + 1
    }
  }
  return directive.test(header.slice(start))
}

export class InferenceEgressError extends Error {
  constructor() { super("Inference egress destination is not permitted."); this.name = "InferenceEgressError" }
}

export function isPublicInferenceAddress(address: string): boolean {
  if (isIP(address) === 4) {
    const [a, b, c] = address.split(".").map(Number)
    return !(a === 0 || a === 10 || a === 127 || a >= 224
      || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
      || (a === 192 && b === 0) || (a === 192 && b === 88 && c === 99)
      || (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100)))
      || (a === 203 && b === 0 && c === 113))
  }
  if (isIP(address) !== 6 || address.includes("%")) return false
  const canonical = new URL(`http://[${address}]/`).hostname.slice(1, -1)
  const [first, second] = canonical.split(":").map((word) => parseInt(word || "0", 16))
  return (first & 0xe000) === 0x2000 && first !== 0x2002
    && !(first === 0x2001 && (second < 0x200 || second === 0xdb8))
    && !(first === 0x3fff && second < 0x1000)
}

/** Operator-owned CSV; GATEWAY_* replaces the deprecated INFERENCE_* alias, never unions it. */
export function inferenceEgressAllowedOrigins(value = process.env.GATEWAY_EGRESS_ALLOWED_ORIGINS ?? process.env.INFERENCE_EGRESS_ALLOWED_ORIGINS ?? ""): ReadonlySet<string> {
  const origins = new Set<string>()
  for (const item of value.split(",").map((entry) => entry.trim()).filter(Boolean)) {
    const url = new URL(item)
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.hostname.includes("*")
      || url.href.includes("?") || url.href.includes("#") || url.pathname !== "/" || item.replace(/\/$/, "") !== url.origin) throw new InferenceEgressError()
    origins.add(url.origin)
  }
  return origins
}

export function vertexHost(location: string) {
  if (location === "eu" || location === "us") return `aiplatform.${location}.rep.googleapis.com`
  return location === "global" ? "aiplatform.googleapis.com" : `${location}-aiplatform.googleapis.com`
}

/** True only for hosts vertexHost can produce: global, regional and eu/us multi-region. */
export function isVertexHost(hostname: string): boolean {
  return hostname === "aiplatform.googleapis.com"
    || /^aiplatform\.(?:eu|us)\.rep\.googleapis\.com$/.test(hostname)
    || /^[a-z]+(?:-[a-z]+)*[0-9]+-aiplatform\.googleapis\.com$/.test(hostname)
}

export function vertexPublisherBase(settings: Record<string, unknown>, publisher: "google" | "anthropic") {
  const project = settings.project
  const location = settings.location
  if (typeof project !== "string" || !/^(?:[a-z][a-z0-9-]{4,61}[a-z0-9]|[0-9]{6,20})$/.test(project)
    || typeof location !== "string" || !/^(?:global|eu|us|[a-z]+(?:-[a-z]+)*[0-9]+)$/.test(location)) return null
  return `https://${vertexHost(location)}/v1/projects/${project}/locations/${location}/publishers/${publisher}`
}

/** AWS region codes such as us-east-1, eu-central-2 or us-gov-west-1; never a hostname fragment. */
export function isAwsRegion(value: unknown): value is string {
  return typeof value === "string" && value.length <= 32 && /^[a-z]{2}(?:-[a-z]+)+-\d{1,2}$/.test(value)
}

/** The only upstream host a Bedrock provider may reach; derived from a validated region. */
export function bedrockRuntimeHost(region: string): string {
  if (!isAwsRegion(region)) throw new InferenceEgressError()
  return `bedrock-runtime.${region}.amazonaws.com`
}

/** The only upstream host a Bedrock Mantle (OpenAI-compatible) provider may reach. */
export function bedrockMantleHost(region: string): string {
  if (!isAwsRegion(region)) throw new InferenceEgressError()
  return `bedrock-mantle.${region}.api.aws`
}

/** Structural check only. DNS safety requires createInferenceEgressFetch. */
export function validateInferenceUrl(input: string | URL, options: { base?: boolean; allowedOrigins?: ReadonlySet<string> } = {}): URL {
  let url: URL
  try { url = new URL(input) } catch { throw new InferenceEgressError() }
  const trusted = (options.allowedOrigins ?? inferenceEgressAllowedOrigins()).has(url.origin)
  if (url.username || url.password || url.href.includes("#") || (options.base && url.href.includes("?"))
    || (url.protocol !== "https:" && !(trusted && url.protocol === "http:"))) throw new InferenceEgressError()
  const host = url.hostname.replace(/^\[|\]$/g, "")
  if (!trusted && (host === "localhost" || host.endsWith(".localhost") || (isIP(host) && !isPublicInferenceAddress(host)))) throw new InferenceEgressError()
  return url
}

export type InferenceAddressResolver = (hostname: string) => Promise<LookupAddress[]>

/** The returned, validated DNS answers are the addresses net.connect consumes. */
export function createInferenceLookup(resolver: InferenceAddressResolver = (host) => lookup(host, { all: true, verbatim: true }), trusted = false): LookupFunction {
  return (hostname, options, callback) => {
    void resolver(hostname).then((addresses) => {
      if (!addresses.length || (!trusted && addresses.some(({ address }) => !isPublicInferenceAddress(address)))) {
        callback(new InferenceEgressError(), [])
      } else if (options.all) callback(null, addresses)
      else callback(null, addresses[0].address, addresses[0].family)
    }, () => callback(new InferenceEgressError(), []))
  }
}

const decoderFactories = { gzip: createGunzip, deflate: createInflate, br: createBrotliDecompress }
type SupportedCoding = keyof typeof decoderFactories

function responseDecodingPlan(encoding: string | null): SupportedCoding[] | null {
  const plan: SupportedCoding[] = []
  for (const item of encoding?.split(",") ?? []) {
    const token = item.replace(/^[\t ]+|[\t ]+$/g, "").toLowerCase()
    if (!token || token === "identity") continue
    const coding = token === "x-gzip" ? "gzip" : token
    if (coding !== "gzip" && coding !== "br" && coding !== "deflate") return null
    plan.push(coding)
    if (plan.length > 4) return null
  }
  return plan.reverse()
}

/**
 * Node transport, not resolve/check followed by global fetch. Each connection
 * uses guarded DNS; literal IPs are checked before connecting. HTTPS retains
 * normal certificate/hostname verification. No redirects, including same-origin.
 * Agent pooling is disabled so an exception cannot leak into a later request.
 */
export function createInferenceEgressFetch(options: { allowedOrigins?: ReadonlySet<string>; resolver?: InferenceAddressResolver } = {}): typeof fetch {
  const allowedOrigins = options.allowedOrigins ?? inferenceEgressAllowedOrigins()
  return async (input, init) => {
    const request = new Request(input, init)
    const url = validateInferenceUrl(request.url, { allowedOrigins })
    request.signal.throwIfAborted()
    const headers = new Headers(request.headers)
    for (const name of ["host", "connection", "transfer-encoding", "content-length"]) headers.delete(name)
    headers.set("accept-encoding", "identity")
    const needsLength = isVertexHost(url.hostname) || !["POST", "PUT", "PATCH"].includes(request.method)
    const fixedBody = needsLength && request.body && init?.body != null && !(init.body instanceof ReadableStream)
      ? new Uint8Array(await request.arrayBuffer()) : null
    if (fixedBody) headers.set("content-length", String(fixedBody.byteLength))
    return new Promise<Response>((resolve, reject) => {
      const outgoing = (url.protocol === "https:" ? httpsRequest : httpRequest)(url, {
        method: request.method,
        headers: Object.fromEntries(headers),
        signal: request.signal,
        agent: false,
        lookup: createInferenceLookup(options.resolver, allowedOrigins.has(url.origin)),
      }, (incoming) => {
        const status = incoming.statusCode ?? 502
        if ([301, 302, 303, 307, 308].includes(status)) {
          incoming.destroy()
          reject(new InferenceEgressError())
          return
        }
        const responseHeaders = new Headers()
        for (const [name, value] of Object.entries(incoming.headers)) {
          if (Array.isArray(value)) value.forEach((entry) => responseHeaders.append(name, entry))
          else if (value !== undefined) responseHeaders.set(name, value)
        }
        if (request.method === "HEAD" || [204, 205, 304].includes(status)) {
          incoming.destroy()
          resolve(new Response(null, { status, headers: responseHeaders }))
          return
        }
        const plan = hasNoTransformCacheControl(responseHeaders.get("cache-control"))
          ? null : responseDecodingPlan(responseHeaders.get("content-encoding"))
        let source: Readable = incoming
        if (plan?.length) {
          const decoders = plan.map((coding) => decoderFactories[coding]())
          for (const name of ["content-length", "content-encoding", "etag", "content-md5", "content-digest", "repr-digest"]) responseHeaders.delete(name)
          pipeline([incoming, ...decoders], () => {})
          source = decoders[decoders.length - 1]
        }
        const web = toWeb(source, {
          strategy: { highWaterMark: 64 * 1024, size: (chunk: Uint8Array) => chunk.byteLength },
        })
        const reader = web.getReader()
        const body = new ReadableStream<Uint8Array>({
          async pull(controller) {
            const next = await reader.read()
            if (next.done) {
              controller.close()
              return
            }
            controller.enqueue(next.value instanceof Uint8Array ? next.value : new Uint8Array(next.value))
          },
          cancel(reason) {
            return reader.cancel(reason)
          },
        })
        resolve(new Response(body, { status, headers: responseHeaders }))
      })
      outgoing.on("error", () => reject(new Error("Inference upstream transport failed")))
      if (fixedBody) outgoing.end(fixedBody)
      else if (!request.body) outgoing.end()
      else {
        const reader = request.body.getReader()
        outgoing.on("close", () => { void reader.cancel().catch(() => {}) })
        void (async () => {
          try {
            while (true) {
              const chunk = await reader.read()
              if (chunk.done) break
              if (!outgoing.write(chunk.value)) await new Promise<void>((resolveDrain, rejectDrain) => {
                const close = () => { outgoing.off("drain", drain); rejectDrain(new Error("Transport closed")) }
                const drain = () => { outgoing.off("close", close); resolveDrain() }
                outgoing.once("drain", drain)
                outgoing.once("close", close)
              })
            }
            outgoing.end()
          } catch { outgoing.destroy(new Error("Inference request body failed")) }
        })()
      }
    })
  }
}
