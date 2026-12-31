import { webHistoryChatSchema, webHistoryDigest } from "@openwork/types/den/web-history"
import { readOriginalData, writeOriginals } from "./attachments.mjs"

const conflict = () => new Response(null, { status: 409 })
const missing = () => new Response(null, { status: 404 })
const invalid = () => new Response(null, { status: 400 })
const key = sessionId => `cloud-chat:history:${sessionId}`

async function native(host, path, body) {
  const response = await host.fetch(new Request(`https://chat.invalid/api/${path}`, {
    method: body ? "POST" : "GET",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
    redirect: "manual",
  }))
  if (!response.ok) {
    await response.body?.cancel()
    if (response.status === 404 && !body) return null
    throw new Error("Could not read or write a native chat.")
  }
  const { data } = await response.json()
  if (!data) throw new Error("Missing native chat data.")
  return data
}

// Keep large originals outside the engine's per-row SQLite limit, in the
// same chunked download store as new Cloud uploads. Verify the actual chunks.
async function storeFiles(storage, id, messages) {
  for (const message of messages) {
    if (message.type !== "user" || !message.files?.length) continue
    const originals = []
    let remaining = 512 * 1024
    const manifest = message.files.map((file, index) => {
      if (file.data.length <= remaining) {
        remaining -= file.data.length
        return null
      }
      const { name, mime, data } = file
      originals.push({ index, data })
      file.mime = "text/plain"
      file.data = mime.startsWith("text/") ? data.slice(0, 32 * 1024) : btoa("Original file available for download.")
      return { name, mime, length: data.length }
    })
    if (!originals.length) continue
    await writeOriginals(storage, id, message.id, originals)
    message.metadata = { ...message.metadata, openworkStoredFiles: manifest }
  }
}

async function readBack(host, storage, sessionId) {
  const data = await native(host, `experimental/session/${sessionId}/export`)
  if (data?.info?.id !== sessionId || data.info.location?.directory !== "/" || !Array.isArray(data.messages)) return null
  const { id, parentID, title, cost, tokens, time, outcome, revert } = data.info
  // Native exports include only settled messages. A continued or currently
  // running transcript must never verify as an untouched migration.
  const count = storage.sql.exec("SELECT COUNT(*) AS total FROM session_message WHERE session_id = ?", id).one()
  if (count.total !== data.messages.length) return null
  for (const message of data.messages) {
    const manifest = message.metadata?.openworkStoredFiles
    if (!manifest) continue
    for (const [index, file] of manifest.entries()) {
      if (!file) continue
      const preview = message.files[index]
      if (file.name !== preview.name) return null
      preview.data = await readOriginalData(storage, id, message.id, index, file.length)
      preview.mime = file.mime
    }
    delete message.metadata.openworkStoredFiles
    if (!Object.keys(message.metadata).length) delete message.metadata
  }
  return webHistoryChatSchema.parse({
    id, parentID, title, cost, tokens, time, outcome, revert, messages: data.messages,
    ...(data.info.metadata?.openworkSessionLink ? { metadata: { openworkSessionLink: data.info.metadata.openworkSessionLink } } : {}),
  })
}

// Caller authenticates the service, selects this member's Durable Object and
// holds the same session lock used by native creates, prompts and deletions.
export async function transferHistory({ owner, host, conversations }, storage, { mode, sessionId, digest, chat }) {
  if (mode === "copy" && (chat.id !== sessionId || await webHistoryDigest(owner, chat) !== digest)) return invalid()
  const marker = await storage.get(key(sessionId))
  if (mode === "lookup") return Response.json({ copied: marker?.complete === true })
  if (marker && marker.digest !== digest) return conflict()
  const existing = await native(host, `session/${sessionId}`)
  if (existing && !marker) return conflict()
  if (!existing && mode === "verify") return missing()
  if (mode === "verify" && !marker.complete) return conflict()
  if (!existing) {
    if (marker?.complete || await conversations.reserved(sessionId)) return conflict()
    const { messages, ...fields } = chat
    const link = fields.metadata?.openworkSessionLink
    if (link && (fields.parentID || link.parentID === sessionId)) return invalid()
    const parent = fields.parentID ?? link?.parentID
    if (parent && !await conversations.find(parent)) return conflict()
    // The private marker precedes the native commit. After an interruption
    // only the exact same owner and content can resume an incomplete import.
    await storage.put(key(sessionId), { digest, complete: false })
    await storeFiles(storage, sessionId, messages)
    const location = { directory: "/" }
    const info = { ...fields, location, projectID: "global" }
    await native(host, "experimental/session/import", { info, messages, location })
  }
  let stored = await readBack(host, storage, sessionId)
  if (!stored) return conflict()
  if (mode === "copy" && !marker?.complete) {
    // Native import resets chronology and drops staged reverts. Restore
    // them only on an exact transcript match, keeping computer snapshots out.
    const importedAt = stored.time.updated
    const missingRevert = !stored.revert && chat.revert
    if (missingRevert) stored.revert = chat.revert
    stored.time.updated = chat.time.updated
    if (await webHistoryDigest(owner, stored) !== digest) return conflict()
    if (importedAt !== chat.time.updated || missingRevert) {
      const change = storage.sql.exec("UPDATE session_v2 SET time_updated = ?, revert = ? WHERE id = ? AND time_updated = ? RETURNING id",
        chat.time.updated, chat.revert ? JSON.stringify(chat.revert) : null, sessionId, importedAt).toArray()
      if (change.length !== 1 || change[0].id !== sessionId) return conflict()
      stored = await readBack(host, storage, sessionId)
    }
    await conversations.ensure(sessionId)
  }
  if (!stored || await webHistoryDigest(owner, stored) !== digest || !await conversations.find(sessionId)) return conflict()
  if (!marker?.complete) await storage.put(key(sessionId), { digest, complete: true })
  return Response.json({ digest, imported: !existing })
}
