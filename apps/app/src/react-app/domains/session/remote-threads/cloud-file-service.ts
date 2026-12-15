import { useMemo } from "react"
import { DenApiError, type DenClient } from "@/app/lib/den"
import type { ArtifactFileService } from "../artifacts/artifact-file-service"
import { isTextContent } from "../artifacts/artifact-panel"
import { classifyOpenTarget } from "../artifacts/open-target"
import { useCloudChatComputerSelection } from "./cloud-chat-computer-picker"

export type CloudFileSource = {
  target: { client: Pick<DenClient, "readCloudChatFile">; org: string; sessionId: string } | null
  binding: { data?: { computerId: string | null; revision: string | null } | null }
}

const noComputer = "Choose a computer for this chat to open its files."
const unreadable = "Couldn’t open this file from the computer. Try again."
const unsupported = "This file type can’t be opened from a computer yet."
const viewOnly = "Files on a computer can’t be changed from here yet."

function opensAsText(path: string) {
  const preview = classifyOpenTarget(path, "file")
  return preview === "external" || isTextContent({ preview, value: path })
}

export function useCloudFileService(sessionId: string | null, organizationId: string) {
  const { target, binding } = useCloudChatComputerSelection(sessionId, organizationId)
  const computerId = binding.data?.computerId ?? null
  const revision = binding.data?.revision ?? null
  return useMemo(() => target ? cloudFileService({ target, binding: { data: { computerId, revision } } }) : null, [target, computerId, revision])
}

export function cloudFileService({ target, binding }: CloudFileSource): ArtifactFileService {
  const revision = binding.data?.computerId ? binding.data.revision : null
  const read = async (path: string) => {
    if (!target || !revision) throw new Error(noComputer)
    if (!opensAsText(path)) throw new Error(unsupported)
    const file = await target.client.readCloudChatFile(target.org, target.sessionId, { path, revision }).catch((error: unknown) => {
      throw new Error(error instanceof DenApiError && error.message && error.message !== error.code ? error.message : unreadable)
    })
    const data = new TextEncoder().encode(file.content)
    return { path: file.path, content: file.content, data, updatedAt: Date.now() }
  }
  return {
    revision,
    retry: false,
    readWorkspaceFile: async (_workspaceId, path) => {
      const file = await read(path)
      return { path: file.path, content: file.content, bytes: file.data.byteLength, updatedAt: file.updatedAt }
    },
    downloadWorkspaceFile: async (_workspaceId, path) => {
      const file = await read(path)
      return { data: file.data.buffer, contentType: "text/plain;charset=utf-8", filename: file.path.split(/[/\\]/).pop() ?? null }
    },
    writeWorkspaceFile: async () => { throw new Error(viewOnly) },
    writeWorkspaceBinaryFile: async () => { throw new Error(viewOnly) },
  }
}
