import { isToolUIPart, type DynamicToolUIPart, type FileUIPart, type ToolUIPart, type UIMessage } from "ai"

import {
  isApplyPatchToolPart,
  isBashToolPart,
  isEditToolPart,
  isGlobToolPart,
  isGrepToolPart,
  isReadToolPart,
  isWriteToolPart,
} from "./build-in-tools"
import { getToolActivityLabel, isToolPartInFlight } from "./tool-activity"
import type { CurrentToolLifecycle } from "./current-tool-lifecycle"
import { t } from "@/i18n"

export type AnyToolPart = ToolUIPart | DynamicToolUIPart

export type AggregateThought = {
  afterIndex: number
  text: string
  isStreaming: boolean
  durationMs?: number | null
}

export type ToolFamily = "command" | "edit" | "read" | "search"

export type ToolAggregateLifecycle =
  | "running"
  | "waiting"
  | "unknown"
  | "completed"
  | "failed"

export function getToolAggregateLifecycle(
  parts: AnyToolPart[],
  currentLifecycle: CurrentToolLifecycle | null,
): ToolAggregateLifecycle {
  if (parts.some(isToolPartInFlight)) {
    if (currentLifecycle === "running" || currentLifecycle === "waiting") {
      return currentLifecycle
    }
    return "unknown"
  }
  return parts.some((part) => part.state === "output-error") ? "failed" : "completed"
}

export function getToolFamily(part: AnyToolPart): ToolFamily | null {
  if (isBashToolPart(part)) return "command"
  if (isEditToolPart(part) || isWriteToolPart(part) || isApplyPatchToolPart(part)) return "edit"
  if (isReadToolPart(part)) return "read"
  if (isGrepToolPart(part) || isGlobToolPart(part)) return "search"
  return null
}

export function isAggregatableToolPart(part: AnyToolPart): boolean {
  return getToolFamily(part) !== null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export type ReadImage = { key: string; name: string; url: string }

const foldedMessages = new WeakMap<UIMessage, UIMessage>()

function readImage(part: FileUIPart, key: string): ReadImage {
  const name = part.filename?.split(/[\\/]/).pop()
  return { key, name: name || "Image", url: part.url }
}

export function foldReadImages(message: UIMessage): UIMessage {
  if (message.role !== "assistant" || !message.parts.some((part) => part.type === "file")) return message
  const known = foldedMessages.get(message)
  if (known) return known
  const reads = new Set(message.parts.flatMap((part) => isToolUIPart(part) && isReadToolPart(part) ? [part.toolCallId] : []))
  const images = new Map<string, ReadImage[]>()
  const rest = message.parts.filter((part) => {
    const owner = part.type === "file" ? part.providerMetadata?.openwork?.toolCallId : undefined
    if (part.type !== "file" || !part.url || !part.mediaType.startsWith("image/") || typeof owner !== "string" || !reads.has(owner)) return true
    const own = images.get(owner) ?? []
    own.push(readImage(part, `${owner}:${own.length}`))
    images.set(owner, own)
    return false
  })
  const folded = images.size === 0 ? message : {
    ...message,
    parts: rest.map((part) => {
      const own = isToolUIPart(part) ? images.get(part.toolCallId) : undefined
      if (!own || !isToolUIPart(part) || part.state !== "output-available") return part
      return { ...part, callProviderMetadata: { ...part.callProviderMetadata, openwork: { ...part.callProviderMetadata?.openwork, readImages: own } } }
    }),
  }
  foldedMessages.set(message, folded)
  return folded
}

export function readImagesOf(part: AnyToolPart): ReadImage[] {
  const images = part.callProviderMetadata?.openwork?.readImages
  return Array.isArray(images) ? images.flatMap((image) => isRecord(image) && typeof image.key === "string" && typeof image.name === "string" && typeof image.url === "string"
    ? [{ key: image.key, name: image.name, url: image.url }] : []) : []
}

export function getWorkspacePathResolutions(part: AnyToolPart): { requested: string; resolved: string }[] {
  const paths = part.callProviderMetadata?.openwork?.workspacePaths
  if (Array.isArray(paths)) return paths.flatMap(path => isRecord(path) && typeof path.requested === "string" && typeof path.resolved === "string"
    ? [{ requested: path.requested, resolved: path.resolved }] : [])
  const destination = part.callProviderMetadata?.openwork?.fileDestination
  const requested = isRecord(part.input) ? part.input.filePath : undefined
  return typeof destination === "string" && typeof requested === "string" && requested !== destination && !/^(?:[\\/]|[a-z]:)/i.test(requested)
    ? [{ requested, resolved: destination }] : []
}

function filePathOf(part: AnyToolPart): string | null {
  const destination = part.callProviderMetadata?.openwork?.fileDestination
  if (typeof destination === "string" && destination) return destination
  if (!isRecord(part.input)) return null
  const value = part.input.filePath
  return typeof value === "string" && value ? value : null
}

export function getAggregateCountSummary(parts: AnyToolPart[]): string {
  const commands = parts.filter((part) => getToolFamily(part) === "command").length
  const editPaths = new Set<string>()
  let editCalls = 0
  const readPaths = new Set<string>()
  let readCalls = 0
  let searches = 0

  for (const part of parts) {
    const family = getToolFamily(part)
    if (family === "edit") {
      editCalls += 1
      const path = filePathOf(part)
      if (path) editPaths.add(path)
    } else if (family === "read") {
      readCalls += 1
      const path = filePathOf(part)
      if (path) readPaths.add(path)
    } else if (family === "search") {
      searches += 1
    }
  }

  const pieces: string[] = []
  if (editCalls > 0) pieces.push(t("app.file_edit_count", { count: editPaths.size > 0 ? editPaths.size : editCalls }))
  if (commands > 0) pieces.push(t("app.command_count", { count: commands }))
  if (readCalls > 0) pieces.push(t("app.file_read_count", { count: readPaths.size > 0 ? readPaths.size : readCalls }))
  if (searches > 0) pieces.push(t("app.search_count", { count: searches }))
  return pieces.join(", ")
}

export function getAggregateSummary(parts: AnyToolPart[], tense: "present" | "past"): string {
  const commands = parts.filter((part) => getToolFamily(part) === "command").length
  const editPaths = new Set<string>()
  let editCalls = 0
  const readPaths = new Set<string>()
  let readCalls = 0
  let searches = 0

  for (const part of parts) {
    const family = getToolFamily(part)
    if (family === "edit") {
      editCalls += 1
      const path = filePathOf(part)
      if (path) editPaths.add(path)
    } else if (family === "read") {
      readCalls += 1
      const path = filePathOf(part)
      if (path) readPaths.add(path)
    } else if (family === "search") {
      searches += 1
    }
  }

  const pieces: string[] = []
  if (editCalls > 0) {
    const count = editPaths.size > 0 ? editPaths.size : editCalls
    pieces.push((tense === "past" ? t("app.edited", { plural: t("app.file_count", { count }) }) : t("app.editing_2", { plural: t("app.file_count", { count }) })))
  }
  if (commands > 0) {
    pieces.push(commands === 1
      ? (tense === "past" ? t("app.ran_command") : t("app.running_command"))
      : (tense === "past" ? t("app.ran_commands", { commands }) : t("app.running_commands", { commands })))
  }
  if (readCalls > 0) {
    const count = readPaths.size > 0 ? readPaths.size : readCalls
    pieces.push((tense === "past" ? t("app.read_2", { plural: t("app.file_count", { count }) }) : t("app.reading_3", { plural: t("app.file_count", { count }) })))
  }
  if (searches > 0) {
    pieces.push((tense === "past" ? t("app.ran", { plural: t("app.search_count", { count: searches }) }) : t("app.running_2", { plural: t("app.search_count", { count: searches }) })))
  }

  const joined = pieces.join(", ")
  return joined.charAt(0).toUpperCase() + joined.slice(1)
}

export function fileName(path: string): string {
  const segments = path.split(/[/\\]/)
  return segments[segments.length - 1] || path
}

export function getAggregateRowFile(part: AnyToolPart): { verb: string; path: string } | null {
  const running = isToolPartInFlight(part)
  const path = filePathOf(part)
  if (!path) return null
  if (isEditToolPart(part)) return { verb: running ? t("app.row_editing") : t("app.row_edited"), path }
  if (isWriteToolPart(part)) {
    const failed = part.state === "output-error" || part.state === "output-denied"
    return { verb: failed ? t("app.row_write_failed") : running ? t("app.row_writing") : t("app.row_wrote"), path }
  }
  if (isReadToolPart(part)) return { verb: running ? t("app.row_reading") : t("app.row_read"), path }
  return null
}

export function getAggregateRowSearch(
  part: AnyToolPart,
): { verb: string; pattern: string; scope: string | null } | null {
  const grep = isGrepToolPart(part)
  if (!grep && !isGlobToolPart(part)) return null
  if (!isRecord(part.input)) return null
  const pattern = typeof part.input.pattern === "string" ? part.input.pattern.trim() : ""
  if (!pattern) return null
  const running = isToolPartInFlight(part)
  const path = typeof part.input.path === "string" ? part.input.path.trim() : ""
  const include = grep && typeof part.input.include === "string" ? part.input.include.trim() : ""
  const scope = [path, include].filter(Boolean).join(" · ")
  return {
    verb: grep
      ? (running ? t("app.row_searching_code") : t("app.row_searched_code"))
      : (running ? t("app.row_searching_files") : t("app.row_searched_files")),
    pattern,
    scope: scope || null,
  }
}

export function getAggregateRowLabel(part: AnyToolPart): string {
  if (isBashToolPart(part)) {
    const command = part.input?.command?.trim()
    if (command) return command.length > 96 ? `${command.slice(0, 95)}…` : command
  }
  return getToolActivityLabel(part)
}

export function getAggregateNowPart(parts: AnyToolPart[]): AnyToolPart | null {
  for (let index = parts.length - 1; index >= 0; index -= 1) {
    const part = parts[index]
    if (part && isToolPartInFlight(part)) return part
  }
  return null
}
