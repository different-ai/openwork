import { posix } from "node:path"
import { z } from "zod"
import { COMPUTER_FILE_MAX_BYTES } from "@openwork/types/den/computers"
import { CLOUD_CHAT_MAX_FILE_BYTES, cloudChatFileInfoSchema, chatWorkspaceCatalogSchema, chatWorkspaceSavedSchema, type ChatWorkspaceFileRequest, type ChatWorkspaceFileResponse } from "@openwork/types/den/remote-sessions"
import { fetchPreviewNoRedirect, previewFetch, type FetchLike } from "../workers/preview-fetch.js"
import { readBytes } from "../drives/s3.js"

export type WorkspaceConnection = { root: string; url: string; clientToken: string; hostToken: string }
type Access = {
  attachment?: (messageId: string, index: number) => Promise<Response>
  target: WorkspaceConnection; signal: AbortSignal; check: () => Promise<void>; send?: FetchLike
}
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,160}$/)
const folders = z.object({ items: z.array(z.object({ id, path: z.string(), chatHome: z.boolean().optional() })) })
const lease = z.object({ session: z.object({ id }) })
const stat = z.object({ path: z.string(), exists: z.literal(true), kind: z.literal("file"), updatedAt: z.number(), size: z.number() })

export class WorkspaceFileError extends Error {
  constructor(readonly status: number, message: string) { super(message) }
}

function changed(): never {
  throw new WorkspaceFileError(409, "The file or working folder changed. Reopen it before saving.")
}

function attachmentName(encoded?: string) {
  try {
    return encoded && decodeURIComponent(encoded)
  } catch {
    return null
  }
}

function relative(input: string) {
  const path = input.startsWith("/shared/") ? input.slice(8) : input
  if (/[\\\u0000-\u001f]/.test(path) || path.split("/").some(part => !part || part === "." || part === "..")) {
    throw new WorkspaceFileError(400, "Choose a file in the selected working folder.")
  }
  return path
}

export async function webComputerFiles({ target, check, signal, attachment, send = previewFetch() }: Access, input: ChatWorkspaceFileRequest): Promise<ChatWorkspaceFileResponse> {
  const headers = { Authorization: "Bearer " + target.clientToken, "X-OpenWork-Host-Token": target.hostToken, "Content-Type": "application/json" }
  async function request(path: string, method = "GET", body?: object) {
    const deadline = AbortSignal.timeout(30_000)
    const bytes = body instanceof Uint8Array ? new Uint8Array(body) : null
    const response = await fetchPreviewNoRedirect(send, target.url + path, {
      headers: bytes ? { ...headers, "Content-Type": "application/octet-stream" } : headers,
      method, signal: method === "DELETE" ? deadline : AbortSignal.any([deadline, signal]),
      body: bytes ?? (body && JSON.stringify(body)),
    })
    if (!response.ok) {
      await response.body?.cancel()
      if (response.status === 404 || response.status === 409) changed()
      if (response.status === 403) throw new WorkspaceFileError(403, "This file cannot be changed with your current access.")
      if (response.status === 413) throw new WorkspaceFileError(413, "This file is too large to edit.")
      throw new WorkspaceFileError(503, "The selected computer is unavailable.")
    }
    return response
  }
  async function json(path: string, method?: string, body?: object): Promise<unknown> {
    const response = await request(path, method, body)
    return JSON.parse(new TextDecoder().decode(await readBytes(response.body, 8 * 1024 ** 2)))
  }

  const path = "path" in input ? relative(input.path) : null
  if (!posix.isAbsolute(target.root)) changed()
  const root = posix.resolve(target.root)
  const registry = folders.parse(await json("/workspaces"))
  const matches = registry.items.filter(item => !item.chatHome && item.path === root)
  if (matches.length !== 1 || !matches[0]) changed()
  const workspace = "/workspace/" + matches[0].id
  if (input.action === "copy") {
    if (!attachment) throw new WorkspaceFileError(404, "The original attachment is unavailable.")
    const original = await attachment(input.messageId, input.index)
    const encoded = original.headers.get("content-disposition")?.match(/filename\*=UTF-8''([^;]+)$/i)?.[1]
    const filename = cloudChatFileInfoSchema.shape.name.safeParse(attachmentName(encoded))
    if (original.status !== 200 || !original.body || !filename.success) {
      await original.body?.cancel()
      throw new WorkspaceFileError(404, "The original attachment is unavailable.")
    }
    const bytes = await readBytes(original.body, CLOUD_CHAT_MAX_FILE_BYTES)
    const destination = "chat-" + crypto.randomUUID() + "/" + filename.data
    await check()
    const saved = z.object({ ok: z.literal(true), path: z.string(), bytes: z.number() }).parse(
      await json(workspace + "/inbox?path=" + encodeURIComponent(destination), "POST", bytes))
    if (saved.path !== destination || saved.bytes !== bytes.byteLength) changed()
    await check().catch(() => {
      throw new WorkspaceFileError(409, "The selection changed while copying. Check the inbox on the original computer.")
    })
    return { action: "copy", path: "/shared/.opencode/openwork/inbox/" + destination, bytes: saved.bytes }
  }
  const files = workspace + "/files"
  if (input.action === "list") {
    const opened = lease.parse(await json(files + "/sessions", "POST", { write: false }))
    const session = "/files/sessions/" + opened.session.id
    try {
      const result = chatWorkspaceCatalogSchema.parse(await json(session + "/catalog/snapshot?includeDirs=true&limit=10000&excludeHeavyDirectories=true"))
      await check()
      return { action: "list", ...result }
    } finally {
      await request(session, "DELETE").then(response => response.body?.cancel()).catch(() => undefined)
    }
  }
  if (!path) changed()
  const query = "?fileScope=workspace&literal=true&path=" + encodeURIComponent(path)
  const inspect = async () => {
    const result = stat.safeParse(await json(files + "/stat" + query))
    if (!result.success || result.data.path !== path) changed()
    return result.data
  }
  const before = await inspect()
  if (input.action === "save") {
    if (before.updatedAt !== input.baseUpdatedAt) changed()
    await check()
    const result = chatWorkspaceSavedSchema.parse(await json(files + "/raw", "POST", {
      path, literal: true, dataBase64: input.dataBase64, baseUpdatedAt: before.updatedAt, fileScope: "workspace",
    }))
    await check().catch(() => {
      throw new WorkspaceFileError(409, "The computer changed while saving. Check the original file before retrying.")
    })
    if (result.path !== path) changed()
    return { action: "save", ...result }
  }
  if (before.size > COMPUTER_FILE_MAX_BYTES) throw new WorkspaceFileError(413, "This file is too large to preview.")
  const data = await readBytes((await request(files + "/raw" + query)).body, COMPUTER_FILE_MAX_BYTES)
  const after = await inspect()
  if (before.updatedAt !== after.updatedAt || before.size !== data.byteLength || before.size !== after.size) changed()
  await check()
  return { action: "read", path, updatedAt: before.updatedAt, dataBase64: Buffer.from(data).toString("base64") }
}
