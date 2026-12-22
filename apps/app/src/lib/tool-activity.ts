import type { DynamicToolUIPart, ToolUIPart } from "ai"
import {
  isApplyPatchToolPart,
  isBashToolPart,
  isEditToolPart,
  isGlobToolPart,
  isGrepToolPart,
  isLspToolPart,
  isQuestionToolPart,
  isReadToolPart,
  isSkillToolPart,
  skillDisplayName,
  isTaskToolPart,
  isTodoWriteToolPart,
  isWebFetchToolPart,
  isWebSearchToolPart,
  isWriteToolPart,
} from "./build-in-tools"
import { parseFilename, truncateText } from "../components/tools/path"
import { getCapabilityCallSentence, isOpenWorkAgentTool } from "./capability-call"

type AnyToolPart = ToolUIPart | DynamicToolUIPart

export function isToolPartInFlight(part: AnyToolPart): boolean {
  return part.state === "input-streaming" || part.state === "input-available"
}

export function sandboxRunningToolStep(part: AnyToolPart | undefined, running: boolean, step: string | null) {
  if (!running || !step || !part || !isToolPartInFlight(part)) return null;
  const name = part.type === "dynamic-tool" ? part.toolName : part.type.slice("tool-".length);
  const metadata = part.callProviderMetadata?.openwork;
  return name.startsWith("sandbox_") || metadata?.sandbox === true || metadata?.sandboxTool === true ? step : null;
}

function hostnameOf(url: string | undefined): string | undefined {
  if (!url) {
    return undefined
  }
  try {
    return new URL(url).hostname
  } catch {
    return undefined
  }
}

export function getToolActivityLabel(part: AnyToolPart): string {
  if (isBashToolPart(part)) {
    const description = part.input?.description?.trim()
    return description ? truncateText(description, 64) : "Running a command"
  }
  if (isReadToolPart(part)) {
    return `Reading ${parseFilename(part.input?.filePath)}`
  }
  if (isEditToolPart(part)) {
    return `Editing ${parseFilename(part.input?.filePath)}`
  }
  if (isWriteToolPart(part)) {
    return `Writing ${parseFilename(part.input?.filePath)}`
  }
  if (isApplyPatchToolPart(part)) {
    return "Applying changes"
  }
  if (isGrepToolPart(part) || isGlobToolPart(part)) {
    const pattern = part.input?.pattern?.trim()
    return pattern
      ? `Searching for ${truncateText(pattern, 44)}`
      : "Searching files"
  }
  if (isLspToolPart(part)) {
    return `Inspecting ${parseFilename(part.input?.filePath)}`
  }
  if (isSkillToolPart(part)) {
    const name = skillDisplayName(part.input)
    return name ? `Loading ${name} skill` : "Loading a skill"
  }
  if (isTodoWriteToolPart(part)) {
    return "Updating the plan"
  }
  if (isWebFetchToolPart(part)) {
    const host = hostnameOf(part.input?.url)
    return host ? `Reading ${host}` : "Fetching a page"
  }
  if (isWebSearchToolPart(part)) {
    const query = part.input?.query?.trim()
    return query
      ? `Searching the web for ${truncateText(query, 44)}`
      : "Searching the web"
  }
  if (isQuestionToolPart(part)) {
    return "Asking a question"
  }
  if (isTaskToolPart(part)) {
    const description = part.input?.description?.trim()
    return description
      ? `Agent: ${truncateText(description, 56)}`
      : "Running an agent"
  }
  if (part.type === "dynamic-tool") {
    if (isOpenWorkAgentTool(part.toolName)) {
      const { present, past, failure } = getCapabilityCallSentence(part)
      return isToolPartInFlight(part) ? present : part.state === "output-error" || part.state === "output-denied" ? failure ?? `${past} failed` : past
    }
    return `Running ${part.toolName.replace(/[_-]+/g, " ")}`
  }
  return "Working"
}

export function sandboxGroupTag(ranInSandbox: readonly boolean[]): { kind: "all" } | { kind: "some"; count: number } | null {
  const count = ranInSandbox.filter(Boolean).length;
  if (count === 0) return null;
  return count === ranInSandbox.length ? { kind: "all" } : { kind: "some", count };
}
