"use client"

import { Tool } from "@/components/ui/tool"
import type { TodoWriteToolPart } from "@/lib/build-in-tools"
import { t } from "@/i18n"

interface TodoWriteToolProps {
  part: TodoWriteToolPart
}

function getTodoWriteToolTitle(part: TodoWriteToolPart): string | null {
  const count = part.input?.todos?.length ?? 0

  if (part.state === "output-error") {
    return t("chat.update_todo_list_attempted")
  }

  if (part.state !== "output-available") {
    return null
  }

  return count > 0 ? t("chat.update_todo_list", { total: count }) : t("chat.update_todo_list_2")
}

export function TodoWriteTool({ part }: TodoWriteToolProps) {
  return (
    <Tool toolPart={part} title={getTodoWriteToolTitle(part) ?? undefined} />
  )
}
