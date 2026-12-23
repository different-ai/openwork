import { createHash } from "node:crypto"
import { crc32, deflateSync } from "node:zlib"

export const SLACK_UPLOAD_TEST_TOKEN = "xoxp-test-not-real"
export const SLACK_UPLOAD_TEST_CHANNEL = "C0TESTCHAN1"
export const SLACK_UPLOAD_TEST_THREAD = "1700000000.000100"

function chunk(type: string, data: Uint8Array) {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data])
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.byteLength)
  const check = Buffer.alloc(4)
  check.writeUInt32BE(crc32(body) >>> 0)
  return Buffer.concat([length, body, check])
}

function png(width: number, height: number, rgb: readonly [number, number, number]) {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([8, 2, 0, 0, 0], 8)
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: width }, () => [...rgb]).flat())])
  const pixels = Buffer.concat(Array.from({ length: height }, () => row))
  return new Uint8Array(Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(pixels)),
    chunk("IEND", new Uint8Array()),
  ]))
}

export type PngFixture = { name: string; contentType: "image/png"; bytes: Uint8Array; sha256: string }

export function sha256(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex")
}

export function pngFixtures(): PngFixture[] {
  const specs = [
    ["chart-1.png", 4, 3, [220, 40, 40]],
    ["chart-2.png", 5, 4, [40, 160, 70]],
    ["chart-3.png", 6, 5, [40, 90, 220]],
    ["chart-4.png", 7, 6, [240, 200, 40]],
  ] as const
  return specs.map(([name, width, height, rgb]) => {
    const bytes = png(width, height, rgb)
    return { name, contentType: "image/png", bytes, sha256: sha256(bytes) }
  })
}

export type FakeSlackStep = { kind: "prepare" | "bytes" | "complete"; index: number; url: string }

export type FakeSlackOptions = {
  apiBaseUrl?: string
  uploadOrigin?: string
  intercept?: (step: FakeSlackStep) => Response | void | Promise<Response | void>
}

async function fields(request: Request): Promise<Record<string, unknown>> {
  const type = request.headers.get("content-type") ?? ""
  if (type.includes("application/json")) return await request.json()
  const text = await request.text()
  const values: Record<string, unknown> = Object.fromEntries(new URLSearchParams(text))
  if (typeof values.files === "string") values.files = JSON.parse(values.files)
  return values
}

async function uploadedBytes(request: Request) {
  if ((request.headers.get("content-type") ?? "").includes("multipart/form-data")) {
    const file = (await request.formData()).get("file")
    return file instanceof File ? new Uint8Array(await file.arrayBuffer()) : new Uint8Array()
  }
  return new Uint8Array(await request.arrayBuffer())
}

export function fakeSlackUploads(options: FakeSlackOptions = {}) {
  const apiBaseUrl = options.apiBaseUrl ?? "https://slack.com/api"
  const uploadOrigin = options.uploadOrigin ?? (options.apiBaseUrl ? new URL(options.apiBaseUrl).origin : "https://files.slack.com")
  const requests: { url: string; method: string; authorization: string | null }[] = []
  const prepared: { fileId: string; filename: string; length: number; authorization: string | null }[] = []
  const uploaded: { fileId: string; bytes: Uint8Array; sha256: string; authorization: string | null }[] = []
  const completed: { authorization: string | null; body: Record<string, unknown> }[] = []
  const counts = { prepare: 0, bytes: 0, complete: 0 }

  const fetchImpl: typeof fetch = async (input, init) => {
    const request = new Request(input, init)
    const url = request.url
    const authorization = request.headers.get("authorization")
    requests.push({ url, method: request.method, authorization })
    const kind = url === `${apiBaseUrl}/files.getUploadURLExternal` ? "prepare"
      : url === `${apiBaseUrl}/files.completeUploadExternal` ? "complete"
        : url.startsWith(`${uploadOrigin}/upload/v1/`) ? "bytes" : null
    if (!kind) return Response.json({ ok: false, error: "unknown_method" }, { status: 404 })
    const index = counts[kind]++
    const intercepted = await options.intercept?.({ kind, index, url })
    if (intercepted) return intercepted
    if (kind === "prepare") {
      const body = await fields(request)
      const fileId = `F0TEST${String(prepared.length + 1).padStart(4, "0")}`
      prepared.push({ fileId, filename: String(body.filename ?? ""), length: Number(body.length), authorization })
      return Response.json({ ok: true, upload_url: `${uploadOrigin}/upload/v1/${fileId}`, file_id: fileId })
    }
    if (kind === "bytes") {
      const bytes = await uploadedBytes(request)
      uploaded.push({ fileId: url.slice(`${uploadOrigin}/upload/v1/`.length), bytes, sha256: sha256(bytes), authorization })
      return new Response(`OK - ${bytes.byteLength}`, { status: 200 })
    }
    const body = await fields(request)
    completed.push({ authorization, body })
    const files = Array.isArray(body.files) ? body.files : []
    return Response.json({
      ok: true,
      files: files.map((file: { id?: string; title?: string }) => ({
        id: file.id,
        title: file.title,
        name: prepared.find((entry) => entry.fileId === file.id)?.filename,
        permalink: `https://example.slack.com/files/U0TEST/${file.id}`,
      })),
    })
  }

  return { fetch: fetchImpl, apiBaseUrl, uploadOrigin, requests, prepared, uploaded, completed }
}
