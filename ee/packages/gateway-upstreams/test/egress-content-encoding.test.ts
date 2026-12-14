import assert from "node:assert/strict"
import { once } from "node:events"
import { createServer, type RequestListener } from "node:http"
import type { AddressInfo, Socket } from "node:net"
import { test } from "node:test"
import { brotliCompressSync, createBrotliCompress, createGzip, deflateSync, gzipSync } from "node:zlib"
import { createInferenceEgressFetch } from "../src/egress.js"

const payload = Buffer.from('{"text":"decoded café"}')
const representation = {
  etag: '"compressed"',
  "content-md5": "old-md5",
  "content-digest": "old-digest",
  "repr-digest": "old-repr-digest",
}

async function withUpstream(run: (fetch: typeof globalThis.fetch, origin: string) => Promise<void>, handler: RequestListener) {
  const server = createServer(handler)
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  try {
    await run(createInferenceEgressFetch({ allowedOrigins: new Set([origin]) }), origin)
  } finally {
    const closed = new Promise<void>((resolve) => server.close(() => resolve()))
    server.closeAllConnections()
    await closed
  }
}

const cacheControls: [string, boolean][] = [
  ["no-transform", true],
  ["private, No-Transform", true],
  ['ext="quoted \\" value, no-transform", private', false],
  ['ext="quoted \\" value", NO-TRANSFORM', true],
  ["private, x-no-transform", false],
  ['ext="no-transform"', false],
]

for (const [cacheControl, preserved] of cacheControls) {
  test(`egress handles gzip with Cache-Control: ${cacheControl}`, async () => {
    const wire = gzipSync(payload)
    await withUpstream(async (fetch, origin) => {
      const response = await fetch(origin)
      assert.equal(response.headers.get("cache-control"), cacheControl)
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), preserved ? wire : payload)
      const headers = { ...representation, "content-length": String(wire.length), "content-encoding": "gzip" }
      for (const [name, value] of Object.entries(headers)) assert.equal(response.headers.get(name), preserved ? value : null, name)
    }, (_req, res) => res.writeHead(200, { ...representation, "cache-control": cacheControl, "content-encoding": "gzip", "content-length": wire.length }).end(wire))
  })
}

const supported: [string | string[], Buffer][] = [
  ...["gzip", "GZip", "GZIP", "x-gzip", "X-GZip"].map((coding): [string, Buffer] => [coding, gzipSync(payload)]),
  ["br", brotliCompressSync(payload)],
  ["BR", brotliCompressSync(payload)],
  ["deflate", deflateSync(payload)],
  ["Deflate", deflateSync(payload)],
  ["gzip, br", brotliCompressSync(gzipSync(payload))],
  ["BR, GZip", gzipSync(brotliCompressSync(payload))],
  ["gzip, gzip", gzipSync(gzipSync(payload))],
  ["identity, gzip", gzipSync(payload)],
  [",\t gzip, , Identity,", gzipSync(payload)],
  [["gzip", "br"], brotliCompressSync(gzipSync(payload))],
  ["gzip, br, deflate, gzip", gzipSync(deflateSync(brotliCompressSync(gzipSync(payload))))],
]

const preserved: [string | null, Buffer][] = [
  [null, payload],
  ["identity", payload],
  ["Identity, identity", payload],
  ["x-custom", Buffer.from([0, 255, 10])],
  ["gzip, x-custom", gzipSync(payload)],
  ["x-custom, gzip", gzipSync(payload)],
  ["gzip; invalid=yes, gzip", gzipSync(payload)],
  ["gzip, gzip, gzip, gzip, gzip", [1, 2, 3, 4, 5].reduce((body) => gzipSync(body), payload)],
]

for (const [decode, cases] of [[true, supported], [false, preserved]] as const) {
  for (const [encoding, wire] of cases) {
    test(`egress ${decode ? "decodes" : "preserves"} ${JSON.stringify(encoding)}`, async () => {
      let acceptEncoding: string | undefined
      await withUpstream(async (fetch, origin) => {
        const response = await fetch(origin, { headers: { "accept-encoding": "gzip, br" } })
        assert.equal(acceptEncoding, "identity")
        assert.deepEqual(Buffer.from(await response.arrayBuffer()), decode ? payload : wire)
        assert.equal(response.headers.get("content-encoding"), decode ? null : encoding)
        assert.equal(response.headers.get("content-length"), decode ? null : String(wire.length))
        for (const [key, value] of Object.entries(representation)) assert.equal(response.headers.get(key), decode ? null : value)
        assert.equal(response.headers.get("x-request-id"), "upstream-fixture")
      }, (req, res) => {
        acceptEncoding = req.headers["accept-encoding"]
        res.writeHead(200, { ...representation, "content-length": wire.length, "x-request-id": "upstream-fixture", ...(encoding ? { "content-encoding": encoding } : {}) })
        res.end(wire)
      })
    })
  }
}

for (const [label, body] of [["corrupt", Buffer.from("not gzip")], ["truncated", gzipSync(payload).subarray(0, -4)]] as const) {
  test(`egress rejects ${label} gzip without falling back to wire bytes`, async () => {
    await withUpstream(async (fetch, origin) => {
      const response = await fetch(origin)
      assert.equal(response.headers.get("content-encoding"), null)
      await assert.rejects(response.arrayBuffer())
    }, (_req, res) => res.writeHead(200, { "content-encoding": "gzip" }).end(body))
  })
}

for (const [failure, wire] of [
  ["a corrupt outer Brotli layer", Buffer.from([0xff, 0xff, 0xff])],
  ["a truncated inner gzip layer", brotliCompressSync(gzipSync(payload).subarray(0, -4))],
] as const) {
  test(`layered egress rejects ${failure} and closes the upstream socket`, { timeout: 5_000 }, async ({ signal }) => {
    const closed = Promise.withResolvers<void>()
    await withUpstream(async (fetch, origin) => {
      const response = await fetch(origin, { signal })
      assert.equal(response.headers.get("content-encoding"), null)
      await assert.rejects(response.arrayBuffer())
      await closed.promise
    }, (req, res) => {
      req.socket.once("close", () => closed.resolve())
      res.writeHead(200, { "content-encoding": "gzip, br" }).end(wire)
    })
  })
}

test("layered egress rejects a socket interruption after emitting decoded bytes", { timeout: 5_000 }, async ({ signal }) => {
  const upstreamSocket = Promise.withResolvers<Socket>()
  const wire = brotliCompressSync(gzipSync(payload))
  await withUpstream(async (fetch, origin) => {
    const response = await fetch(origin, { signal })
    assert.equal(response.headers.get("content-encoding"), null)
    const reader = response.body!.getReader()
    assert.deepEqual(Buffer.from((await reader.read()).value!), payload)

    const socket = await upstreamSocket.promise
    const closed = once(socket, "close")
    socket.destroy()
    await assert.rejects(async () => {
      let chunk = await reader.read()
      while (!chunk.done) chunk = await reader.read()
    })
    await closed
  }, (req, res) => {
    upstreamSocket.resolve(req.socket)
    // A complete coding stack was sent, but the advertised HTTP body is still incomplete.
    res.writeHead(200, { "content-encoding": "gzip, br", "content-length": wire.length + 1 })
    res.write(wire)
  })
})

test("cancelling a layered decode closes the upstream HTTP response before EOF", { timeout: 5_000 }, async () => {
  const wireClosed = Promise.withResolvers<void>()
  await withUpstream(async (fetch, origin) => {
    const response = await fetch(origin)
    const reader = response.body!.getReader()
    assert.deepEqual(Buffer.from((await reader.read()).value!), payload)
    await reader.cancel()
    await wireClosed.promise
  }, (_req, res) => {
    res.writeHead(200, { "content-encoding": "gzip, br" })
    const gzip = createGzip()
    const br = createBrotliCompress()
    gzip.pipe(br).pipe(res)
    res.on("close", () => {
      gzip.destroy()
      br.destroy()
      wireClosed.resolve()
    })
    gzip.write(payload)
    gzip.flush(undefined, () => br.flush())
  })
})

for (const [method, status] of [["HEAD", 200], ["GET", 204], ["GET", 205], ["GET", 304]] as const) {
  test(`${method} ${status} remains bodyless even with an encoding header`, async () => {
    await withUpstream(async (fetch, origin) => {
      const response = await fetch(origin, { method })
      assert.equal(response.status, status)
      assert.equal(response.body, null)
      assert.equal(response.headers.get("content-encoding"), "gzip")
      assert.equal(response.headers.get("etag"), representation.etag)
    }, (_req, res) => res.writeHead(status, { ...representation, "content-encoding": "gzip", "content-length": 0 }).end())
  })
}

for (const status of [400, 422]) {
  test(`egress decodes an HTTP ${status} error body`, async () => {
    await withUpstream(async (fetch, origin) => {
      const response = await fetch(origin)
      assert.equal(response.status, status)
      assert.equal(response.headers.get("content-encoding"), null)
      assert.deepEqual(await response.json(), { text: "decoded café" })
    }, (_req, res) => res.writeHead(status, { "content-encoding": "GZip" }).end(gzipSync(payload)))
  })
}
