import { createHash } from "node:crypto"
import type { DatabaseSync } from "node:sqlite"
import { cloudChatFileSchema, cloudChatFilesSchema, cloudChatStoredFileInfoSchema, cloudChatStoredFileName } from "@openwork/types/den/remote-sessions"
import { fail, object } from "./error.js"

type Fields = Record<string, unknown>

function media(db: DatabaseSync, uri: unknown) {
  if (typeof uri !== "string" || !/^media:[a-f0-9]{64}$/.test(uri)) fail("missing_attachment")
  const hash = uri.slice(6)
  const bytes = db.prepare("SELECT data FROM blob WHERE hash = ?").get(hash)?.data
  if (!(bytes instanceof Uint8Array) || createHash("sha256").update(bytes).digest("hex") !== hash) {
    fail("corrupt_attachment")
  }
  return Buffer.from(bytes).toString("base64")
}

function downloadInfo(file: Fields, index: number, originals: Record<string, string>) {
  const name = file.name ?? `attachment-${index + 1}`
  const mime = file.mime
  const info = cloudChatStoredFileInfoSchema.safeParse({ name, mime })
  if (info.success) return info.data
  if (typeof name !== "string") fail("invalid_attachment")
  const leaf = name.replaceAll("\\", "/").split("/").at(-1) ?? ""
  const suffix = /\.[A-Za-z0-9]{1,16}$/.exec(leaf)?.[0] ?? ""
  const safe = leaf.replace(/[^A-Za-z0-9._-]/g, "_")
  const fallback = safe && safe.length <= 230 && ![".", ".."].includes(safe) ? safe : `attachment-${index + 1}${suffix}`
  originals[index] = name
  return cloudChatStoredFileInfoSchema.parse({ name: fallback, mime })
}

function keepNames(record: Fields, originals: Record<string, string>) {
  if (Object.keys(originals).length) {
    record.metadata = { ...object(record.metadata ?? {}), openworkHistoryFileNames: originals }
  }
}

function userFiles(db: DatabaseSync, message: Fields) {
  const files = message.files
  if (!Array.isArray(files)) fail("invalid_attachment")
  const originals: Record<string, string> = {}
  const contents = files.map((entry, i) => {
    const file = object(entry)
    const info = downloadInfo(file, i, originals)
    const data = file.uri !== undefined ? media(db, file.uri) : file.data
    return { ...info, data }
  })
  message.files = cloudChatFilesSchema.parse(contents).map((file, i) => {
    const { description, mention } = object(files[i])
    return { data: file.data, mime: file.mime, name: cloudChatStoredFileName(file), description, mention, source: { type: "inline" } }
  })
  keepNames(message, originals)
  return files.length
}

function toolFiles(db: DatabaseSync, part: Fields) {
  const state = object(part.state)
  if (state.status !== "completed" && state.status !== "error") fail("busy")
  let count = 0
  const originals: Record<string, string> = {}
  for (const raw of Array.isArray(state.content) ? state.content : []) {
    const file = object(raw)
    if (file.type !== "file") continue
    const prefix = `data:${file.mime};base64,`
    const data = typeof file.uri === "string" && file.uri.startsWith(prefix)
      ? file.uri.slice(prefix.length)
      : media(db, file.uri)
    const info = downloadInfo(file, count, originals)
    if (file.name !== undefined) file.name = cloudChatStoredFileName(info)
    cloudChatFileSchema.parse({ ...info, data })
    file.uri = prefix + data
    count++
  }
  keepNames(state, originals)
  return count
}

export function materialize(db: DatabaseSync, messages: Fields[]) {
  let attachments = 0
  for (const message of messages) {
    if (message.metadata) {
      const metadata = object(message.metadata)
      if (metadata.openworkStoredFiles) fail("missing_attachment")
      delete metadata.openworkHistoryFileNames
      delete metadata.openworkPromptContext
      delete metadata.openworkServerContext
      if (!Object.keys(metadata).length) delete message.metadata
    }
    if (message.type === "user" && message.files !== undefined) attachments += userFiles(db, message)
    if (message.type !== "assistant") continue
    if (!Array.isArray(message.content)) fail("invalid_record")
    for (const raw of message.content) {
      const part = object(raw)
      if (part.type === "tool") attachments += toolFiles(db, part)
    }
  }
  return attachments
}
