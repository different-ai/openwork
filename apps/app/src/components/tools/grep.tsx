"use client"

import { Tool } from "@/components/ui/tool"
import type { GrepToolPart } from "@/lib/build-in-tools"
import { parseFilename, toolDisplayTitle, truncateText } from "@/components/tools/path"
import { t } from "@/i18n"

interface GrepToolProps {
  part: GrepToolPart
}

function getGrepToolTitle(part: GrepToolPart): string | null {
  const pattern = part.input?.pattern?.trim() ?? ""

  if (part.state === "output-error") {
    return pattern
      ? t("chat.search_attempted", { truncate_text: truncateText(pattern, 44) })
      : t("chat.search_attempted_2")
  }

  if (part.state !== "output-available") {
    return null
  }

  return pattern ? t("chat.searched", { truncate_text: truncateText(pattern, 44) }) : t("app.row_searched_code")
}

function getGrepToolDetail(part: GrepToolPart): string | undefined {
  const root = part.input?.path?.trim()
  if (!root) {
    return undefined
  }

  return t("chat.in_2", { parse_filename: parseFilename(root) })
}

export function GrepTool({ part }: GrepToolProps) {
  return (
    <Tool
      toolPart={part}
      title={toolDisplayTitle(getGrepToolTitle(part), getGrepToolDetail(part))}
    />
  )
}
