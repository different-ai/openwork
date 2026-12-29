"use client"

import { PublicPart } from "@openwork/ui/modules"
import { Tool } from "@/components/ui/tool"
import type { TodoWriteToolPart } from "@/lib/build-in-tools"
import { isToolPartInFlight } from "@/lib/tool-activity"

interface TodoWriteToolProps {
  part: TodoWriteToolPart
}

function getTodoWriteToolTitle(part: TodoWriteToolPart): string | null {
  const count = part.input?.todos?.length ?? 0

  if (part.state === "output-error") {
    return "Update todo list attempted"
  }

  if (part.state !== "output-available") {
    return null
  }

  return count > 0 ? `Update todo list (${count})` : "Update todo list"
}

export function TodoWriteTool({ part }: TodoWriteToolProps) {
  return (
    <PublicPart path="tools.todoWrite.result" value={{ failed: part.state === "output-error", running: isToolPartInFlight(part) }}>
      <Tool toolPart={part} title={getTodoWriteToolTitle(part) ?? undefined} />
    </PublicPart>
  )
}
