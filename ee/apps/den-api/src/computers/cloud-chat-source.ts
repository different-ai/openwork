import { normalizeDenTypeId, type DenTypeId } from "@openwork-ee/utils/typeid"
import { CLOUD_CHAT_SOURCE_ID, type ComputerGrantScope, type ComputerOwnerChoice } from "@openwork/types/den/computers"
import type { VerifiedComputerSource } from "./service.js"

export const cloudChatSourceId = normalizeDenTypeId("remoteDevice", CLOUD_CHAT_SOURCE_ID)

export function cloudChatSource(memberId: string): VerifiedComputerSource {
  const id = cloudChatSourceId
  return { id, computer: { id, kind: "cloud_sandbox", provider: "other", label: "Cloud chats", ownerMemberId: memberId, availability: "online" } }
}

export function isCloudChatSource(source: VerifiedComputerSource, memberId: string) {
  return source.id === CLOUD_CHAT_SOURCE_ID && source.computer.id === source.id &&
    source.computer.kind === "cloud_sandbox" && source.computer.provider === "other" && source.computer.ownerMemberId === memberId
}

export type ComputerCommandSource = { kind: "cloudChats" } | { kind: "desktop"; id: DenTypeId<"remoteDevice"> } | { kind: "workbot" }

export function computerCommandSource(source: VerifiedComputerSource | null, memberId: string): ComputerCommandSource | null {
  if (source?.id === CLOUD_CHAT_SOURCE_ID) return isCloudChatSource(source, memberId) ? { kind: "cloudChats" } : null
  return source?.computer.kind === "member_machine" ? { kind: "desktop", id: source.id } : { kind: "workbot" }
}

type Folders = { folders: string[]; writableFolders?: string[] | null }

function withinCloudChatFolders(next: Folders, previous: Folders) {
  return next.folders.every((path) => previous.folders.includes(path)) &&
    (next.writableFolders ?? []).every((path) => previous.writableFolders?.includes(path))
}

export function widensCloudChatGrant(next: Folders, previous: Folders | undefined, nextChoice: ComputerOwnerChoice | null, previousChoice: ComputerOwnerChoice | null) {
  return !previous || !withinCloudChatFolders(next, previous) || (nextChoice === "allow" && previousChoice !== "allow")
}

function samePaths(left: string[], right: string[]) {
  return left.length === right.length && left.every((path, index) => path === right[index])
}

export function sameCloudChatScope(expected: ComputerGrantScope | undefined, current: ComputerGrantScope) {
  return expected?.surface === "sandbox" && current.surface === "sandbox" && samePaths(expected.folders, current.folders) &&
    samePaths(expected.writableFolders ?? [], current.writableFolders ?? [])
}
