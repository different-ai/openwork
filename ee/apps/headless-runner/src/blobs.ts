import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises"
import { dirname, join, resolve, sep } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { AwsClient } from "aws4fetch"

export type BlobStore = {
  kind: "disk" | "s3"
  put(key: string, bytes: Uint8Array<ArrayBuffer>, contentType: string, name?: string): Promise<void>
  get(key: string): Promise<Uint8Array<ArrayBuffer> | null>
  delete(key: string): Promise<void>
  list?(prefix: string): Promise<Array<{ key: string; lastModified: number }>>
  link?(method: "GET" | "PUT", key: string, expiresSeconds: number): Promise<string>
  size?(key: string): Promise<number | null>
  copy?(from: string, to: string, contentType: string): Promise<void>
}

function safeKey(key: string) {
  if (!/^[A-Za-z0-9._/-]+$/.test(key) || key.split("/").some((part) => part === ".." || part === "")) throw new Error("invalid_blob_key")
  return key
}

export function diskBlobStore(directory: string): BlobStore {
  const root = resolve(directory)
  const pathOf = (key: string) => {
    const path = resolve(join(root, safeKey(key)))
    if (!path.startsWith(root + sep)) throw new Error("invalid_blob_key")
    return path
  }
  return {
    kind: "disk",
    async put(key, bytes) {
      const path = pathOf(key)
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, bytes)
    },
    async get(key) {
      try {
        return new Uint8Array(await readFile(pathOf(key)))
      } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "ENOENT") return null
        throw error
      }
    },
    async delete(key) {
      await rm(pathOf(key), { force: true })
    },
    async list(prefix) {
      const folder = prefix.endsWith("/") ? prefix.slice(0, -1) : dirname(prefix)
      const found: Array<{ key: string; lastModified: number }> = []
      let entries: string[]
      try {
        entries = await readdir(pathOf(folder), { recursive: true })
      } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "ENOENT") return []
        throw error
      }
      for (const entry of entries) {
        const key = `${folder}/${entry.split(sep).join("/")}`
        if (!key.startsWith(prefix)) continue
        const info = await stat(pathOf(key)).catch(() => null)
        if (info?.isFile()) found.push({ key, lastModified: info.mtimeMs })
      }
      return found
    },
  }
}

export type S3Options = {
  endpoint: string
  region: string
  bucket: string
  accessKeyId: string
  secretAccessKey: string
  forcePathStyle: boolean
  createOnly?: boolean
  fetch?: typeof fetch
}

const S3_TIMEOUT_MS = 120_000
const S3_GET_ATTEMPTS = 3
const RETRYABLE_GET_STATUS = new Set([408, 429, 500, 502, 503, 504])

export function s3BlobStore(options: S3Options): BlobStore {
  const client = new AwsClient({
    accessKeyId: options.accessKeyId,
    secretAccessKey: options.secretAccessKey,
    region: options.region,
    service: "s3",
  })
  const base = new URL(options.endpoint)
  const urlOf = (key: string) => {
    const path = safeKey(key).split("/").map(encodeURIComponent).join("/")
    if (options.forcePathStyle) return `${base.origin}/${encodeURIComponent(options.bucket)}/${path}`
    return `${base.protocol}//${options.bucket}.${base.host}/${path}`
  }
  const send = async (method: string, key: string, init: { body?: Uint8Array<ArrayBuffer>; contentType?: string; headers?: Record<string, string>; signal?: AbortSignal } = {}) => {
    const request = await client.sign(urlOf(key), {
      method,
      ...(init.body ? { body: init.body } : {}),
      headers: { ...init.headers, ...(init.contentType ? { "content-type": init.contentType } : {}) },
    })
    return (options.fetch ?? fetch)(request, { signal: init.signal ?? AbortSignal.timeout(S3_TIMEOUT_MS) })
  }
  const fail = async (action: string, response: Response) => {
    const detail = (await response.text().catch(() => "")).slice(0, 300)
    return new Error(`s3_${action}_${response.status}${detail ? `: ${detail}` : ""}`)
  }
  return {
    kind: "s3",
    async put(key, bytes, contentType) {
      const response = await send("PUT", key, { body: bytes, contentType, ...(options.createOnly ? { headers: { "if-none-match": "*" } } : {}) })
      if (!response.ok) throw await fail("put", response)
      await response.body?.cancel()
    },
    async get(key) {
      const signal = AbortSignal.timeout(S3_TIMEOUT_MS)
      let response = await send("GET", key, { signal })
      for (let attempt = 1; attempt < S3_GET_ATTEMPTS && RETRYABLE_GET_STATUS.has(response.status); attempt++) {
        await response.body?.cancel()
        const backoff = 50 * 2 ** (attempt - 1)
        await delay(backoff * (1 + Math.random()), undefined, { signal })
        response = await send("GET", key, { signal })
      }
      if (response.status === 404) {
        await response.body?.cancel()
        return null
      }
      if (!response.ok) throw await fail("get", response)
      return new Uint8Array(await response.arrayBuffer())
    },
    async delete(key) {
      const response = await send("DELETE", key)
      if (!response.ok && response.status !== 404) throw await fail("delete", response)
      await response.body?.cancel()
    },
    async link(method, key, expiresSeconds) {
      const url = new URL(urlOf(key))
      url.searchParams.set("X-Amz-Expires", String(Math.max(1, Math.round(expiresSeconds))))
      return (await client.sign(url.toString(), { method, aws: { signQuery: true } })).url
    },
    async size(key) {
      const response = await send("HEAD", key)
      await response.body?.cancel()
      if (response.status === 404) return null
      const length = response.headers.get("content-length")
      if (!response.ok || length === null || !/^\d+$/.test(length)) throw new Error(`s3_head_${response.status}`)
      return Number(length)
    },
    async copy(from, to, contentType) {
      const source = `/${encodeURIComponent(options.bucket)}/${safeKey(from).split("/").map(encodeURIComponent).join("/")}`
      const response = await send("PUT", to, { contentType, headers: { "x-amz-copy-source": source, "x-amz-metadata-directive": "REPLACE" } })
      if (!response.ok) throw await fail("copy", response)
      const body = await response.text()
      if (/<Error>/.test(body)) throw new Error(`s3_copy_failed: ${body.slice(0, 300)}`)
    },
    async list(prefix) {
      safeKey(prefix.replace(/\/$/, ""))
      const bucketUrl = options.forcePathStyle ? `${base.origin}/${encodeURIComponent(options.bucket)}` : `${base.protocol}//${options.bucket}.${base.host}/`
      const found: Array<{ key: string; lastModified: number }> = []
      let token: string | null = null
      for (let page = 0; page < 1_000; page += 1) {
        const url = new URL(bucketUrl)
        url.searchParams.set("list-type", "2")
        url.searchParams.set("prefix", prefix)
        if (token) url.searchParams.set("continuation-token", token)
        const request = await client.sign(url.toString(), { method: "GET" })
        const response = await (options.fetch ?? fetch)(request, { signal: AbortSignal.timeout(S3_TIMEOUT_MS) })
        if (!response.ok) throw await fail("list", response)
        const xml = await response.text()
        for (const match of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
          const key = xmlText(/<Key>([\s\S]*?)<\/Key>/.exec(match[1] ?? "")?.[1])
          const modified = Date.parse(xmlText(/<LastModified>([\s\S]*?)<\/LastModified>/.exec(match[1] ?? "")?.[1]))
          if (key) found.push({ key, lastModified: Number.isFinite(modified) ? modified : 0 })
        }
        token = /<IsTruncated>true<\/IsTruncated>/.test(xml) ? xmlText(/<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/.exec(xml)?.[1]) || null : null
        if (!token) break
      }
      return found
    },
  }
}

function xmlText(value: string | undefined) {
  return (value ?? "").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&apos;", "'").replaceAll("&amp;", "&")
}
