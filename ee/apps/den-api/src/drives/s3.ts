import { randomUUID } from "node:crypto"
import { lookup } from "node:dns"
import { isIP } from "node:net"
import { setTimeout as delay } from "node:timers/promises"
import { AwsClient } from "aws4fetch"
import { Agent } from "undici"
import { isPrivateAddress } from "../capability-sources/url-guard.js"
import { DriveError, hash } from "./model.js"

export type StorageTarget = {
  endpoint: string; region: string; bucket: string; prefix: string; pathStyle: boolean
  accessKeyId: string; secretAccessKey: string
}

const RETRYABLE_GET_STATUS = new Set([408, 429, 500, 502, 503, 504])
const GET_ATTEMPTS = 3
const unavailable = () => new DriveError(503, "Drive couldn't reach storage. Check the connection and try again.")

const publicOnly = new Agent({
  connect: {
    lookup(host, options, done) {
      lookup(host, { ...options, all: true }, (error, addresses) => {
        if (error || !addresses.length || addresses.some(entry => isPrivateAddress(entry.address))) {
          return done(error ?? new Error("Private storage host"), "", 0)
        }
        if (options.all) return done(null, addresses)
        done(null, addresses[0].address, addresses[0].family)
      })
    },
  },
})

export function storageOrigin(target: StorageTarget, privateNetwork: boolean) {
  let url: URL
  try { url = new URL(target.endpoint) } catch { throw new DriveError(400, "Enter the S3 endpoint as a URL.") }
  const host = url.hostname.replace(/^\[|\]$/g, "")
  if (url.username || url.password || url.search || url.hash || url.pathname !== "/" ||
    (url.protocol !== "https:" && !(privateNetwork && url.protocol === "http:")) ||
    (!privateNetwork && isIP(host) && isPrivateAddress(host)) ||
    (!target.pathStyle && isIP(host))) {
    throw new DriveError(400, "Use an HTTPS storage origin without a path or credentials. Use path style for IP addresses.")
  }
  return target.pathStyle ? url.origin + "/" + target.bucket : url.protocol + "//" + target.bucket + "." + url.host
}

const segment = (part: string) => encodeURIComponent(part).replace(/[!'()*]/g, char => "%" + char.charCodeAt(0).toString(16).toUpperCase())
const encodeKey = (key: string) => key.split("/").map(segment).join("/")

export async function readBytes(body: ReadableStream<Uint8Array> | null, limit: number) {
  if (!body) return new Uint8Array(0)
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let length = 0
  try {
    while (true) {
      const next = await reader.read()
      if (next.done) break
      length += next.value.byteLength
      if (length > limit) throw new DriveError(413, "This file is larger than the allowed size.")
      chunks.push(next.value)
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
  return new Uint8Array(Buffer.concat(chunks))
}

export function storage(target: StorageTarget, privateNetwork: boolean) {
  const base = storageOrigin(target, privateNetwork)
  const client = new AwsClient({
    service: "s3", region: target.region, accessKeyId: target.accessKeyId,
    secretAccessKey: target.secretAccessKey, retries: 0,
  })
  const urlOf = (key: string) => base + "/" + encodeKey(key)
  async function request(method: string, key: string, headers?: Record<string, string>, body?: Uint8Array<ArrayBuffer>) {
    try {
      const options = { redirect: "error" as const, signal: AbortSignal.timeout(60_000), ...(!privateNetwork && { dispatcher: publicOnly }) }
      for (let attempt = 1; ; attempt++) {
        const signed = await client.sign(urlOf(key), { method, headers, body })
        const response = await fetch(signed, options)
        if (response.ok || (method === "DELETE" && response.status === 404)) return response
        await response.body?.cancel()
        if (method !== "GET" || attempt >= GET_ATTEMPTS || !RETRYABLE_GET_STATUS.has(response.status)) throw unavailable()
        await delay(50 * 2 ** (attempt - 1) * (1 + Math.random()), undefined, { signal: options.signal })
      }
    } catch {
      throw unavailable()
    }
  }
  return {
    async put(key: string, bytes: Uint8Array<ArrayBuffer>) {
      const response = await request("PUT", key, { "content-type": "application/octet-stream" }, bytes)
      await response.body?.cancel()
    },
    async get(key: string) { return request("GET", key) },
    async remove(key: string) { await (await request("DELETE", key)).body?.cancel() },
    async signUpload(key: string, size: number) {
      const url = new URL(urlOf(key))
      url.searchParams.set("X-Amz-Expires", "600")
      const request = await client.sign(url, {
        method: "PUT", headers: { "content-length": String(size) },
        aws: { signQuery: true, allHeaders: true },
      })
      return request.url
    },
    async promote(staged: string, destination: string, size: number) {
      const head = await request("HEAD", staged)
      const etag = head.headers.get("etag")
      if (!etag || head.headers.get("content-length") !== String(size)) throw new DriveError(409, "The upload size changed. Upload the file again.")
      const copy = await request("PUT", destination, {
        "x-amz-copy-source": "/" + target.bucket + "/" + encodeKey(staged),
        "x-amz-copy-source-if-match": etag,
        "x-amz-metadata-directive": "REPLACE",
        "content-type": "application/octet-stream",
      })
      const xml = new TextDecoder().decode(await readBytes(copy.body, 64 * 1024))
      if (!xml.includes("CopyObjectResult") || xml.includes("<Error")) throw unavailable()
      const saved = await request("HEAD", destination)
      if (saved.headers.get("content-length") !== String(size)) throw unavailable()
    },
    async probe(root: string, direct: boolean) {
      const key = root + "/.probe/" + randomUUID()
      const probe = new TextEncoder().encode(randomUUID())
      try {
        await this.put(key, probe)
        const actual = await readBytes((await this.get(key)).body, probe.byteLength)
        if (hash(actual) !== hash(probe)) throw unavailable()
        if (direct) await this.promote(key, key + ".copy", probe.byteLength)
      } finally {
        await Promise.all([this.remove(key), ...(direct ? [this.remove(key + ".copy")] : [])])
      }
    },
  }
}
