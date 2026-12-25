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
import { t } from "@/i18n"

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
    return description ? truncateText(description, 64) : t("common.running_a_command")
  }
  if (isReadToolPart(part)) {
    return t("app.reading", { parse_filename: parseFilename(part.input?.filePath) })
  }
  if (isEditToolPart(part)) {
    return t("app.editing", { parse_filename: parseFilename(part.input?.filePath) })
  }
  if (isWriteToolPart(part)) {
    return t("app.writing", { parse_filename: parseFilename(part.input?.filePath) })
  }
  if (isApplyPatchToolPart(part)) {
    return t("app.applying_changes")
  }
  if (isGrepToolPart(part) || isGlobToolPart(part)) {
    const pattern = part.input?.pattern?.trim()
    return pattern
      ? t("app.searching_for", { truncate_text: truncateText(pattern, 44) })
      : t("common.searching_files")
  }
  if (isLspToolPart(part)) {
    return t("app.inspecting", { parse_filename: parseFilename(part.input?.filePath) })
  }
  if (isSkillToolPart(part)) {
    const name = skillDisplayName(part.input)
    return name ? t("app.loading_skill", { name }) : t("common.loading_a_skill")
  }
  if (isTodoWriteToolPart(part)) {
    return t("common.updating_the_plan")
  }
  if (isWebFetchToolPart(part)) {
    const host = hostnameOf(part.input?.url)
    return host ? t("app.reading_2", { host }) : t("app.fetching_a_page")
  }
  if (isWebSearchToolPart(part)) {
    const query = part.input?.query?.trim()
    return query
      ? t("app.searching_the_web_for", { truncate_text: truncateText(query, 44) })
      : t("app.searching_the_web")
  }
  if (isQuestionToolPart(part)) {
    return t("app.asking_a_question")
  }
  if (isTaskToolPart(part)) {
    const description = part.input?.description?.trim()
    return description
      ? t("app.agent", { truncate_text: truncateText(description, 56) })
      : t("app.running_an_agent")
  }
  if (part.type === "dynamic-tool") {
    if (isOpenWorkAgentTool(part.toolName)) {
      const { present, past, failure } = getCapabilityCallSentence(part)
      return isToolPartInFlight(part) ? present : part.state === "output-error" || part.state === "output-denied" ? failure ?? t("common.failed_2", { past }) : past
    }
    return t("app.running", { tool_name: part.toolName.replace(/[_-]+/g, " ") })
  }
  return t("session.subagent_tracker_working_prefix")
}

export function sandboxGroupTag(ranInSandbox: readonly boolean[]): { kind: "all" } | { kind: "some"; count: number } | null {
  const count = ranInSandbox.filter(Boolean).length;
  if (count === 0) return null;
  return count === ranInSandbox.length ? { kind: "all" } : { kind: "some", count };
}
