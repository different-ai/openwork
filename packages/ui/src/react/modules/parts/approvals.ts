import type { Glyph } from "../contract"

export type Parts = {
  "session.question.fallbackHeading": { label: string }
  "session.question.progress": { current: number; total: number }
  "session.question.customAnswerHelp": { label: string }
  /** @preserve */
  "session.question.back": { label: string; Icon: Glyph; disabled: boolean }
  /** @preserve */
  "session.question.disclosure": { Icon: Glyph; expanded: boolean }
  /** @preserve */
  "automations.detail.approval.openRun": { label: string }
}
