import { useMemo } from "react"
import { CLOUD_CHAT_MANAGED_COMPUTER_ID, cloudChatSandboxIdSchema } from "@openwork/types/den/remote-sessions"
import { DenApiError, type DenClient } from "@/app/lib/den"
import type { ArtifactFileService } from "../artifacts/artifact-file-service"
import { isTextContent } from "../artifacts/artifact-panel"
import { classifyOpenTarget } from "../artifacts/open-target"
import { useCloudChatComputerSelection } from "./cloud-chat-computer-picker"

export type CloudFileSource = {
  target: { client: Pick<DenClient, "readCloudChatFile" | "readCloudChatFileBytes">; org: string; sessionId: string } | null
  binding: { data?: Selected | null }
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
  const { target, binding, refreshBinding } = useCloudChatComputerSelection(sessionId, organizationId)
  const computerId = binding.data?.computerId ?? null
  const revision = binding.data?.revision ?? null
  return useMemo(() => target ? cloudFileService({ target, binding: { data: { computerId, revision } }, refreshBinding }) : null, [target, computerId, revision, refreshBinding])
}

export function cloudFileService({ target, binding, refreshBinding }: CloudFileSource): ArtifactFileService {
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
  return {
    revision,
    retry: false,
    plainErrors: true,
    readWorkspaceFile: async (_workspaceId, path) => {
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
      const chat = await selected()
      if (chat.sandbox || chat.desktop) return { ...await bytes(chat, path), filename: filename(path) }
      const file = await text(chat, path)
      return { data: file.data.buffer, contentType: "text/plain;charset=utf-8", filename: filename(file.path) }
    },
    writeWorkspaceFile: async () => { throw new Error(viewOnly) },
    writeWorkspaceBinaryFile: async () => { throw new Error(viewOnly) },
  }
}
