import type { EditableField } from "../part-contract"
import type { Glyph } from "../contract"

type StepStatus = "running" | "waiting" | "unknown" | "failed" | "done"
type Family = "command" | "edit" | "read" | "search" | null

export type Parts = {
  /** @preserve */
  "tools.group": {
    results: EditableField<"all" | "hideSuccessfulReads">
  }
  /** @preserve */
  "tools.view.retry": { label: string; invoke: () => void }
  /** @preserve */
  "tools.group.summary": { status: "running" | "waiting" | "unknown" | "completed" | "failed"; count: number; expanded: boolean }
  /** @preserve */
  "tools.group.failures": { count: number }
  "tools.group.indicator": { expanded: boolean }
  /** @preserve */
  "tools.group.showMore": { label: string; count: number }
  /** @preserve */
  "tools.step.summary": { family: Family; status: StepStatus; expandable: boolean; expanded: boolean }
  "tools.step.repeat": { count: number }
  "tools.step.indicator": { expanded: boolean }
  /** @preserve */
  "tools.step.command": { status: StepStatus }
  /** @preserve */
  "tools.step.diff": { status: StepStatus }
  /** @preserve */
  "tools.step.error": { family: Family }
  /** @preserve */
  "tools.read.summary": { label: string }
  /** @preserve */
  "tools.read.directory": { label: string }
  /** @preserve */
  "tools.read.range": {}
  /** @preserve */
  "tools.read.error": {}
  /** @preserve */
  "tools.write.summary": { label: string }
  /** @preserve */
  "tools.write.error": {}
  "tools.bash.indicator": { Icon: Glyph }
  /** @preserve */
  "tools.bash.details": { failed: boolean }
  "tools.webFetch.summary": { label: string; Icon: Glyph }
  /** @preserve */
  "tools.webFetch.source": {}
  "tools.webSearch.indicator": { Icon: Glyph }
  "tools.webSearch.empty": { label: string }
  /** @preserve */
  "tools.webSearch.sources": { count: number }
  /** @preserve */
  "tools.skill.result": { failed: boolean; running: boolean }
  /** @preserve */
  "tools.todoWrite.result": { failed: boolean; running: boolean }
  /** @preserve */
  "tools.lsp.result": { failed: boolean; running: boolean }
}
