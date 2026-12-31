import { useMemo } from "react"
import { CLOUD_CHAT_MANAGED_COMPUTER_ID, cloudChatSandboxIdSchema, isWebChatComputer } from "@openwork/types/den/remote-sessions"
import { arrayBufferToBase64 } from "@/app/lib/openwork-server"
import { DenApiError, type DenClient } from "@/app/lib/den"
import type { ArtifactFileService } from "../artifacts/artifact-file-service"
import { isTextContent } from "../artifacts/artifact-panel"
import { classifyOpenTarget } from "../artifacts/open-target"
import { useCloudChatComputerSelection } from "./cloud-chat-computer-picker"

export type CloudFileSource = {
  target: { client: Pick<DenClient, "readCloudChatFile" | "readCloudChatFileBytes"> & Partial<Pick<DenClient, "cloudWorkspaceFile">>; org: string; sessionId: string } | null
  binding: { data?: Selected | null }
  workspaceRevision?: string | null
  refreshBinding?: () => Promise<{ data?: Selected | null }>
}

type Selected = { computerId: string | null; revision: string | null }

const noComputer = "Choose a computer for this chat to open its files."
const unreadable = "Couldn’t open this file from the computer. Try again."
const unsupported = "This file type can’t be opened from this computer yet."
const notText = "This file isn’t text, so it can’t be shown here. Download it instead."
const tooLong = "This file is too large to show here. Download it instead."
const viewOnly = "Files on a computer can’t be changed from here yet."
const maxShownText = 1024 * 1024

function opensAsText(path: string) {
  const preview = classifyOpenTarget(path, "file")
  return preview === "external" || isTextContent({ preview, value: path })
}

function decoded(data: ArrayBuffer) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(data)
  } catch {
    return null
  }
}

function explain(error: unknown): never {
  throw new Error(error instanceof DenApiError && error.message && error.message !== error.code && error.code !== "request_failed" ? error.message : unreadable)
}

export function useCloudFileService(sessionId: string | null, organizationId: string) {
  return useSelectedComputerFiles(useCloudChatComputerSelection(sessionId, organizationId))
}

export function useSelectedComputerFiles({ target, binding, workspaceRevision, refreshBinding }: CloudFileSource) {
  const { client, org, sessionId } = target ?? {}
  const computerId = binding.data?.computerId ?? null
  const revision = binding.data?.revision ?? null
  return useMemo(() => client && org && sessionId ? cloudFileService({
    target: { client, org, sessionId }, binding: { data: { computerId, revision } }, workspaceRevision, refreshBinding,
  }) : null, [client, org, sessionId, computerId, revision, workspaceRevision, refreshBinding])
}

export function cloudFileService({ target, binding, workspaceRevision, refreshBinding }: CloudFileSource): ArtifactFileService {
  const revision = binding.data?.computerId ? binding.data.revision : null
  const filename = (path: string) => path.split(/[/\\]/).pop() ?? null
  const selected = async () => {
    const data = revision ? binding.data : (await refreshBinding?.())?.data
    if (!target || !data?.computerId || !data.revision) throw new Error(noComputer)
    const sandbox = data.computerId === CLOUD_CHAT_MANAGED_COMPUTER_ID || cloudChatSandboxIdSchema.safeParse(data.computerId).success
    return { ...target, revision: data.revision, sandbox, desktop: data.computerId.startsWith("rdv_") }
  }
  const bytes = async ({ client, org, sessionId, revision }: Awaited<ReturnType<typeof selected>>, path: string) =>
    client.readCloudChatFileBytes(org, sessionId, { path, revision }).catch(explain)
  const text = async ({ client, org, sessionId, revision }: Awaited<ReturnType<typeof selected>>, path: string) => {
    if (!opensAsText(path)) throw new Error(unsupported)
    const file = await client.readCloudChatFile(org, sessionId, { path, revision }).catch(explain)
    return { path: file.path, content: file.content, data: new TextEncoder().encode(file.content) }
  }
  const workspace = target?.client.cloudWorkspaceFile
  const editable = workspace && target && revision && workspaceRevision === revision && isWebChatComputer(binding.data?.computerId)
  async function read(path: string) {
    if (!workspace || !target || !revision) throw new Error(noComputer)
    const result = await workspace(target.org, target.sessionId, { action: "read", revision, path }).catch(explain)
    if (result.action !== "read") throw new Error(unreadable)
    const data = Uint8Array.from(atob(result.dataBase64), char => char.charCodeAt(0))
    return { data, updatedAt: result.updatedAt }
  }
  async function save(path: string, data: ArrayBuffer, baseUpdatedAt?: number | null, scope?: string) {
    if (scope === "conversation") throw new Error(viewOnly)
    if (!editable) throw new Error(viewOnly)
    if (baseUpdatedAt == null) throw new Error("Reopen this file before saving changes.")
    if (data.byteLength > 5_000_000) throw new Error("This file is too large to save.")
    const result = await workspace(target.org, target.sessionId, { action: "save", revision, path, baseUpdatedAt,
      dataBase64: arrayBufferToBase64(data) }).catch(explain)
    if (result.action !== "save") throw new Error("Couldn’t confirm the saved file.")
    return result
  }
  return {
    revision,
    ...(editable ? {
      editable: true,
      listWorkspaceFiles: async () => {
        const result = await workspace(target.org, target.sessionId, { action: "list", revision }).catch(explain)
        if (result.action !== "list") throw new Error(unreadable)
        return result
      },
    } : {}),
    retry: false,
    plainErrors: true,
    readWorkspaceFile: async (_workspaceId, path) => {
      if (editable) {
        const { data, updatedAt } = await read(path)
        const content = decoded(data.buffer)
        if (content === null || content.includes("\0")) throw new Error(notText)
        return { path, content, bytes: data.byteLength, updatedAt }
      }
      const chat = await selected()
      if (!chat.sandbox) {
        const file = await text(chat, path)
        return { path: file.path, content: file.content, bytes: file.data.byteLength, updatedAt: Date.now() }
      }
      const { data } = await bytes(chat, path)
      if (data.byteLength > maxShownText) throw new Error(tooLong)
      const content = decoded(data)
      if (content === null) throw new Error(notText)
      return { path, content, bytes: data.byteLength, updatedAt: Date.now() }
    },
    downloadWorkspaceFile: async (_workspaceId, path) => {
      if (editable) {
        const { data, updatedAt } = await read(path)
        return { data: data.buffer, contentType: "application/octet-stream", filename: filename(path), updatedAt }
      }
      const chat = await selected()
      if (chat.sandbox || chat.desktop) return { ...await bytes(chat, path), filename: filename(path) }
      const file = await text(chat, path)
      return { data: file.data.buffer, contentType: "text/plain;charset=utf-8", filename: filename(file.path) }
    },
    writeWorkspaceFile: async (_id, input) => save(input.path, new TextEncoder().encode(input.content).buffer, input.baseUpdatedAt, input.fileScope),
    writeWorkspaceBinaryFile: async (_id, input) => save(input.path, input.data, input.baseUpdatedAt, input.fileScope),
  }
}
