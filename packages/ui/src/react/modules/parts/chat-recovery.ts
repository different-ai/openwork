import type { Glyph } from "../contract"
import type { EditableField } from "../part-contract"

type RecoveryState = "failed" | "paused" | "retrying"

export type Parts = {
  "chat.recovery.continue": { label: string }
  "chat.recovery.check": { disabled: boolean }
  "chat.recovery.provider": { canChange: boolean }
  "chat.recovery.provider.test": { label: string }
  "chat.recovery.provider.change": { label: string }
  "chat.message.timestamp.display": {
    role: "user" | "assistant" | "system"
    format: EditableField<"adaptive" | "time" | "full">
  }

  /** @preserve */
  "chat.message.error.access": { readOnly: boolean; canRetry: boolean }
  /** @preserve */
  "chat.message.error.limit": { readOnly: boolean; canRetry: boolean }

  /** @preserve */
  "chat.recovery": { state: RecoveryState; condensed: boolean }
  /** @preserve */
  "chat.recovery.indicator": { Icon: Glyph }
  /** @preserve */
  "chat.recovery.retry": { label: string; state: RecoveryState; disabled: boolean }
  /** @preserve */
  "chat.recovery.details": { label: string; Icon: Glyph; expanded: boolean }
  /** @preserve */
  "chat.recovery.details.copy": { label: string; copied: boolean }

  /** @preserve */
  "chat.timeline.retry": { mode: "reconnecting" | "freeModel" | "provider" | "retrying"; attempt: number; waiting: boolean }
  /** @preserve */
  "chat.timeline.retry.guidance": { label: string }
  /** @preserve */
  "chat.timeline.retry.progress": { attempt: number; seconds: number }
  /** @preserve */
  "chat.timeline.retry.connect": { label: string }
  /** @preserve */
  "chat.timeline.retry.link": {}

  /** @preserve */
  "chat.timeline.steps.history": { count: number; running: number; notices: number }
  /** @preserve */
  "chat.timeline.steps.live": { count: number }
}
