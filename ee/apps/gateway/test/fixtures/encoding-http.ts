import assert from "node:assert/strict"
import { createServer, type RequestListener } from "node:http"
import type { AddressInfo } from "node:net"
import { gzipSync } from "node:zlib"
import { createInferenceEgressFetch } from "@openwork-ee/gateway-upstreams"

export const representationHeaders = {
  "content-length": "999",
  "content-encoding": "Identity, identity",
  etag: '"stale"',
  "content-md5": "old-md5",
  "content-digest": "old-digest",
  "repr-digest": "old-repr-digest",
}

export function assertRewrittenHeaders(response: Response) {
  for (const name of Object.keys(representationHeaders)) assert.equal(response.headers.get(name), null, name)
}

export function opaqueResponse(contentType: string, status = 200) {
  const bytes = new Uint8Array([0, 255, 31, 139])
  let cancelled = false
  const response = new Response(new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(bytes) },
    cancel() { cancelled = true },
  }), { status, headers: { ...representationHeaders, "content-type": contentType, "content-encoding": "x-custom" } })
  return { bytes, response, cancelled: () => cancelled }
}

export function noTransformResponse(body: string, contentType: string, status = 200) {
  const bytes = new TextEncoder().encode(body)
  let cancelled = false
  const response = new Response(new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(bytes) },
    cancel() { cancelled = true },
  }), { status, headers: { ...representationHeaders, "content-type": contentType, "cache-control": "private, No-Transform" } })
  return { response, cancelled: () => cancelled }
}

export function invalidGzipBodies(json: string): [string, Buffer][] {
  return [["corrupt gzip", Buffer.from("not gzip")], ["truncated gzip", gzipSync(json).subarray(0, -4)]]
}

export async function withEncodingUpstream(handler: RequestListener, run: (origin: string, fetch: typeof globalThis.fetch) => Promise<void>) {
  const server = createServer(handler)
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const previous = process.env.GATEWAY_EGRESS_ALLOWED_ORIGINS
  process.env.GATEWAY_EGRESS_ALLOWED_ORIGINS = origin
  try {
    await run(origin, createInferenceEgressFetch({ allowedOrigins: new Set([origin]) }))
  } finally {
    if (previous === undefined) delete process.env.GATEWAY_EGRESS_ALLOWED_ORIGINS
    else process.env.GATEWAY_EGRESS_ALLOWED_ORIGINS = previous
    const closed = new Promise<void>((resolve) => server.close(() => resolve()))
    server.closeAllConnections()
    await closed
  }
}
