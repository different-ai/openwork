"use client"

import { Tool } from "@/components/ui/tool"
import type { LspInput, LspToolPart } from "@/lib/build-in-tools"
import { parseFilename, toolDisplayTitle } from "@/components/tools/path"
import { t } from "@/i18n"

interface LspToolProps {
  part: LspToolPart
}

const LSP_OPERATION_LABELS: Record<LspInput["operation"], string> = {
  get goToDefinition() { return t("chat.go_to_definition"); },
  get findReferences() { return t("chat.find_references"); },
  get hover() { return t("chat.hover"); },
  get documentSymbol() { return t("chat.document_symbols"); },
  get workspaceSymbol() { return t("chat.workspace_symbols"); },
  get goToImplementation() { return t("chat.go_to_implementation"); },
  get prepareCallHierarchy() { return t("chat.prepare_call_hierarchy"); },
  get incomingCalls() { return t("chat.incoming_calls"); },
  get outgoingCalls() { return t("chat.outgoing_calls"); },
}

function getLspToolTitle(part: LspToolPart): string | null {
  const filename = parseFilename(part.input.filePath)
  const operation = LSP_OPERATION_LABELS[part.input.operation]

  if (part.state === "output-error") {
    return t("chat.attempted_in", { operation, filename })
  }

  if (part.state !== "output-available") {
    return null
  }

  return t("chat.in_3", { operation, filename })
}

function getLspToolDetail(part: LspToolPart): string | undefined {
  const line = part.input.line
  const character = part.input.character
  const query = part.input.query?.trim()

  const location = `L${line}:${character}`
  if (query) {
    return `${location} · ${query}`
  }

  return location
}

export function LspTool({ part }: LspToolProps) {
  return (
    <Tool
      toolPart={part}
      title={toolDisplayTitle(getLspToolTitle(part), getLspToolDetail(part))}
    />
  )
}
