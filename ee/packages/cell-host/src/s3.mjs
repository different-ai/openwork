import { createHash, createHmac } from "node:crypto"
import { namespaceHash } from "./identity.mjs"

const sha = data => createHash("sha256").update(data).digest("hex")
const hmac = (key, value) => createHmac("sha256", key).update(value).digest()
const encode = s => encodeURIComponent(s).replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)

/** @param {string} value */
export function parseBucket(value) {
  const match = /^s3:\/\/([a-z0-9][a-z0-9.-]*)(?:\/([^?#\\]*))?$/.exec(value)
  if (!match || match[2]?.split("/").some(x => x === "." || x === "..")) throw new Error("expected s3://bucket[/prefix]")
  const prefix = (match[2] ?? "").replace(/\/+$/, "")
  return { name: match[1], prefix: prefix ? prefix + "/" : "" }
}

function xmlFields(xml, tag) {
  return Array.from(xml.matchAll(new RegExp(`<${tag}>([^<]*)</${tag}>`, "g")), m =>
    m[1].replace(/&(amp|lt|gt|quot|apos|#\d+|#x[\da-fA-F]+);/g, (_, e) =>
      ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" })[e] ?? String.fromCodePoint(Number(e.slice(1).replace(/^x/, "0x"))))
  )
}

/** Path-style S3 requests. The inspector reads explicit environment credentials, not AWS profiles. */
export function createBucketClient({ bucket, endpoint, region, env = process.env, request = fetch }) {
  const { name, prefix } = parseBucket(bucket)
  region ??= env.AWS_REGION || "us-east-1"
  if (!/^[a-zA-Z0-9-]+$/.test(region)) throw new Error("invalid S3 region")
  const base = new URL(endpoint || env.AWS_ENDPOINT_URL || `https://s3.${region}.amazonaws.com`)
  if (!["http:", "https:"].includes(base.protocol) || base.search || base.hash || base.username || base.password) throw new Error("expected an HTTP(S) S3 endpoint without credentials, query or fragment")
  const access = env.AWS_ACCESS_KEY_ID
  const secret = env.AWS_SECRET_ACCESS_KEY
  if (!access || !secret) throw new Error("set AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY for the bucket inspector")

  async function send(method, key, params = {}, body) {
    const url = new URL(base)
    const path = [name, ...(key ? key.split("/") : [])].map(encode).join("/")
    url.pathname = base.pathname.replace(/\/$/, "") + "/" + path
    const query = Object.entries(params).map(([k, v]) => `${encode(k)}=${encode(v)}`).sort().join("&")
    url.search = query
    const time = new Date().toISOString().replace(/[:-]|\.\d{3}/g, "")
    const day = time.slice(0, 8)
    const digest = sha(body ?? "")
    const headers = { host: url.host, "x-amz-content-sha256": digest, "x-amz-date": time }
    if (body !== undefined) headers["if-none-match"] = "*"
    if (env.AWS_SESSION_TOKEN) headers["x-amz-security-token"] = env.AWS_SESSION_TOKEN
    const names = Object.keys(headers).sort()
    const signed = names.join(";")
    const canonical = [method, url.pathname, query, names.map(k => `${k}:${headers[k]}\n`).join(""), signed, digest].join("\n")
    const scope = `${day}/${region}/s3/aws4_request`
    const keyBytes = [day, region, "s3", "aws4_request"].reduce(hmac, `AWS4${secret}`)
    const signature = hmac(keyBytes, `AWS4-HMAC-SHA256\n${time}\n${scope}\n${sha(canonical)}`).toString("hex")
    headers.authorization = `AWS4-HMAC-SHA256 Credential=${access}/${scope}, SignedHeaders=${signed}, Signature=${signature}`
    const response = await request(url, { method, headers, body, redirect: "error", signal: AbortSignal.timeout(10_000) })
    if (!response.ok) {
      await response.body?.cancel()
      throw Object.assign(new Error(`S3 ${method} failed (HTTP ${response.status})`), { status: response.status })
    }
    return response
  }

  async function list(directory, folders, recursive = false) {
    const root = prefix + directory
    const results = []
    const params = { "list-type": "2", prefix: root, "encoding-type": "url" }
    if (!recursive) params.delimiter = "/"
    do {
      const xml = await (await send("GET", "", params)).text()
      if (!/<ListBucketResult[ >]/.test(xml)) throw new Error("invalid S3 list response")
      const elements = folders ? Array.from(xml.matchAll(/<CommonPrefixes>([\s\S]*?)<\/CommonPrefixes>/g), m => m[1]) : [xml]
      for (const element of elements) {
        for (const field of xmlFields(element, folders ? "Prefix" : "Key")) {
          const key = decodeURIComponent(field)
          if (key.startsWith(root)) results.push(key.slice(root.length))
        }
      }
      if (xmlFields(xml, "IsTruncated")[0] !== "true") break
      const token = xmlFields(xml, "NextContinuationToken")[0]
      if (!token || token === params["continuation-token"]) throw new Error("invalid S3 continuation token")
      params["continuation-token"] = token
    } while (true)
    return results
  }
  const getJson = async key => (await send("GET", prefix + key)).json()
  return {
    getJson,
    keys: async directory => (await list(directory, false, true)).map(key => directory + key),
    bytes: async key => Buffer.from(await (await send("GET", prefix + key)).arrayBuffer()),
    create: async (key, body) => {
      if (!Buffer.isBuffer(body) || !/^v1\/do\/[A-Za-z0-9_-]{22}\/[a-f0-9]{64}\/[a-z0-9_/-]+(?:\.json)?$/.test(key)) throw new Error("invalid object import")
      await (await send("PUT", prefix + key, {}, body)).body?.cancel()
    },
    createBucket: async () => (await send("PUT", "")).body?.cancel(),
    async cells(namespaceKey) {
      const folders = await list(`v1/do/${namespaceHash(namespaceKey)}/`, true)
      return folders.filter(id => /^[a-f0-9]{64}\/$/.test(id)).map(id => id.slice(0, -1)).sort()
    },
    async nodes() {
      const leases = []
      for (const key of (await list("v1/nodes/", false)).sort()) {
        if (!/^[a-f0-9]{32}\.json$/.test(key)) continue
        let record
        try { record = await getJson("v1/nodes/" + key) }
        catch (error) { if (error.status === 404) continue; throw error }
        if (key !== record?.node + ".json" || !Number.isSafeInteger(record.expires_ms) || typeof record.address !== "string" || typeof (record.draining ?? false) !== "boolean") throw new Error("invalid node lease")
        leases.push({ id: record.node, address: record.address, expires: record.expires_ms, draining: record.draining ?? false })
      }
      const now = Date.now()
      return leases.map(lease => ({ ...lease, fresh: lease.expires > now }))
    },
  }
}
