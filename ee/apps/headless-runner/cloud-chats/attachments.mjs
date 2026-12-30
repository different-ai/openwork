import {
  CLOUD_CHAT_MAX_FILES,
  CLOUD_CHAT_MAX_FILE_BYTES,
  CLOUD_CHAT_INLINE_BASE64_LIMIT,
  CLOUD_CHAT_PREVIEW_BASE64_LIMIT,
  isCloudChatImage,
  cloudChatFileSchema,
  cloudChatFilesSchema,
  cloudChatSessionIdSchema,
  cloudChatStoredFileInfoSchema,
  cloudChatStoredFileName,
} from "@openwork/types/den/remote-sessions"

const messagePattern = /^msg_[a-zA-Z0-9_-]{1,236}$/
const mediaRefPattern = /^media:([a-f0-9]{64})$/
const privateHeaders = { "cache-control": "no-store", "x-content-type-options": "nosniff" }

export function nativePromptFiles(files) {
  if (files === undefined) return undefined
  const parsed = cloudChatFilesSchema.safeParse(files)
  if (!parsed.success) {
    throw Object.assign(new Error("Invalid Cloud chat attachments."), { status: 400 })
  }
  // SDK v2 sniffs the bytes of inline data URLs. UTF-8 CSV, Markdown and TXT
  // materialize as text/plain and reach the model as native attachment text.
  return parsed.data.map(({ name, path, mime, data }) => ({
    name: cloudChatStoredFileName({ name, path }),
    uri: `data:${mime};base64,${data}`,
    source: { type: "inline" },
  }))
}

const chunkLength = 96 * 1024
export const originalsPrefix = sessionId => `cloud-file:${sessionId}:`
const chunkKey = (sessionId, messageId, index, offset) => `${originalsPrefix(sessionId)}${messageId}:${index}:${offset}`

export function prepareNativeFiles(files, imagePreviews) {
  if (!files) return {}
  const inline = nativePromptFiles(files)
  const originals = []
  const manifest = []
  if (imagePreviews !== undefined && (!Array.isArray(imagePreviews) || imagePreviews.length !== files.length ||
      imagePreviews.some((data, i) => data !== null && (!isCloudChatImage(files[i].mime) ||
        typeof data !== "string" || !data.startsWith("/9j/") || !/^[A-Za-z0-9+/]+={0,2}$/.test(data))) ||
      imagePreviews.reduce((total, data) => total + (data?.length ?? 0), 0) > CLOUD_CHAT_PREVIEW_BASE64_LIMIT)) {
    throw Object.assign(new Error("Invalid image previews."), { status: 400 })
  }
  const imageBytes = files.reduce((size, file, i) => size + (isCloudChatImage(file.mime) ? (imagePreviews?.[i] ?? file.data).length : 0), 0)
  if (imageBytes > CLOUD_CHAT_INLINE_BASE64_LIMIT) throw Object.assign(new Error("Choose smaller images."), { status: 400 })
  let remaining = CLOUD_CHAT_INLINE_BASE64_LIMIT - imageBytes
  for (const [index, file] of files.entries()) {
    const { data, mime } = file
    const name = inline[index].name
    const preview = imagePreviews?.[index]
    if (preview) {
      inline[index].uri = `data:image/jpeg;base64,${preview}`
    } else if (isCloudChatImage(mime) || data.length <= remaining) {
      if (!isCloudChatImage(mime)) remaining -= data.length
      manifest.push(null)
      continue
    } else {
      const isText = mime.startsWith("text/") || /^(?:application\/(?:json|xml|javascript))$/.test(mime)
      const notice = isText ? "Text preview, truncated. The original file is available for download."
        : "Original available for download. Use only the supplied document preview, if present."
      inline[index] = {
        name, source: { type: "inline" }, description: notice,
        uri: `data:text/plain;base64,${isText ? data.slice(0, 32 * 1024) : btoa(notice)}`,
      }
    }
    originals.push({ index, data })
    manifest.push({ name, mime, length: data.length })
  }
  return { inline, originals, manifest: originals.length ? manifest : undefined }
}

export async function writeOriginals(storage, sessionId, messageId, originals) {
  if (!originals?.length) return
  await storage.transaction(tx => putOriginals(tx, sessionId, messageId, originals))
}

export async function putOriginals(tx, sessionId, messageId, originals = []) {
  for (const { index, data } of originals) {
    for (let offset = 0; offset < data.length; offset += chunkLength) {
      await tx.put(chunkKey(sessionId, messageId, index, offset), data.slice(offset, offset + chunkLength))
    }
  }
}

export async function removeOriginals(tx, sessionId, messageId, manifest = []) {
  for (const [index, file] of manifest.entries()) {
    for (let offset = 0; file && offset < file.length; offset += chunkLength) {
      await tx.delete(chunkKey(sessionId, messageId, index, offset))
    }
  }
}

async function originalChunk(storage, sessionId, messageId, index, offset, length) {
  const chunk = await storage.get(chunkKey(sessionId, messageId, index, offset))
  if (typeof chunk !== "string" || chunk.length !== Math.min(chunkLength, length - offset)) throw new Error("Incomplete attachment.")
  return chunk
}

export async function readOriginalData(storage, sessionId, messageId, index, length) {
  if (!Number.isSafeInteger(length) || length < 1 || length > Math.ceil(CLOUD_CHAT_MAX_FILE_BYTES / 3) * 4) {
    throw new Error("Invalid attachment length.")
  }
  const chunks = []
  for (let offset = 0; offset < length; offset += chunkLength) {
    chunks.push(await originalChunk(storage, sessionId, messageId, index, offset, length))
  }
  return chunks.join("")
}

function originalStream(storage, sessionId, messageId, index, length) {
  let offset = 0
  return new ReadableStream({
    async pull(controller) {
      const chunk = await originalChunk(storage, sessionId, messageId, index, offset, length)
      controller.enqueue(Uint8Array.fromBase64 ? Uint8Array.fromBase64(chunk) : Uint8Array.from(atob(chunk), c => c.charCodeAt(0)))
      offset += chunk.length
      if (offset === length) controller.close()
    },
  })
}

function unavailable(status) {
  return new Response(null, { status, headers: privateHeaders })
}

function download(body, { mime, name }) {
  const ascii = name.replace(/[^\x20-\x7e]/gu, "_")
  const encoded = encodeURIComponent(name).replace(/['()*]/g, character => `%${character.charCodeAt(0).toString(16).toUpperCase()}`)
  return new Response(body, {
    headers: {
      ...privateHeaders,
      "content-type": mime,
      "content-disposition": `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`,
      "content-security-policy": "sandbox",
    },
  })
}

async function nativeGet(host, path, headers) {
  return host.fetch(new Request(`https://chat.invalid${path}`, { headers, redirect: "manual" }))
}

async function nativeFailure(response) {
  await response.body?.cancel()
  return unavailable(response.status === 404 ? 404 : 503)
}

// The caller authorizes ownership and restricts this to root sessions. The only
// blob we read is the one attached at this index on this session's user message.
export async function readNativeAttachment(host, sessionId, messageId, index, storage) {
  if (!cloudChatSessionIdSchema.safeParse(sessionId).success ||
    typeof messageId !== "string" || !messagePattern.test(messageId) ||
    !Number.isInteger(index) || index < 0 || index >= CLOUD_CHAT_MAX_FILES) return unavailable(404)

  try {
    const response = await nativeGet(host, `/api/session/${sessionId}/message/${messageId}`, {
      accept: "application/json",
      "x-opencode-capabilities": "experimental-media-uri",
    })
    if (response.status !== 200 || response.redirected) return await nativeFailure(response)
    const { data: message } = await response.json()
    if (message?.id !== messageId || message.type !== "user" || !Array.isArray(message.files)) return unavailable(404)

    const file = message.files[index]
    if (file?.source?.type !== "inline") return unavailable(404)
    const info = cloudChatStoredFileInfoSchema.safeParse(file)
    if (!info.success) return unavailable(404)

    const original = message.metadata?.openworkStoredFiles?.[index]
    if (original) {
      const valid = cloudChatStoredFileInfoSchema.safeParse(original)
      if (!storage || !valid.success || cloudChatStoredFileName(valid.data) !== cloudChatStoredFileName(info.data) || !Number.isSafeInteger(original.length) ||
          original.length < 1 || original.length > Math.ceil(CLOUD_CHAT_MAX_FILE_BYTES / 3) * 4) return unavailable(404)
      return download(originalStream(storage, sessionId, messageId, index, original.length), valid.data)
    }
    if (file.uri !== undefined) {
      const ref = typeof file.uri === "string" && mediaRefPattern.exec(file.uri)
      if (!ref || (file.bytes !== undefined && (!Number.isSafeInteger(file.bytes) ||
        file.bytes < 0 || file.bytes > CLOUD_CHAT_MAX_FILE_BYTES))) return unavailable(404)
      const media = await nativeGet(host, `/api/experimental/media/${ref[1]}`, { accept: "*/*" })
      if (media.status !== 200 || media.redirected) return await nativeFailure(media)
      return download(media.body, info.data)
    }

    // The native server also returns inline bytes when media storage is disabled.
    const inline = cloudChatFileSchema.safeParse({ ...info.data, data: file.data })
    if (!inline.success) return unavailable(404)
    const data = inline.data.data
    const bytes = typeof Uint8Array.fromBase64 === "function"
      ? Uint8Array.fromBase64(data)
      : Uint8Array.from(atob(data), character => character.charCodeAt(0))
    return download(bytes, info.data)
  } catch {
    return unavailable(503)
  }
}
