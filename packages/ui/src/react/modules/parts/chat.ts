import type { Glyph } from "../contract"

export type Parts = {
  "chat.message.timestamp": { role: "user" | "assistant" | "system" }
  /** @preserve */
  "chat.message.body": { role: "user" | "assistant" | "system"; readOnly: boolean }
  /** @preserve */
  "chat.message.actions.copy": { label: string; title: string; Icon: Glyph; copied: boolean }
  /** @preserve */
  "chat.message.actions.edit": { label: string; Icon: Glyph }
  /** @preserve */
  "chat.message.actions.revert": { label: string; Icon: Glyph }
  /** @preserve */
  "chat.message.actions.branch": { label: string; Icon: Glyph; busy: boolean; disabled: boolean }
  /** @preserve */
  "chat.message.error": { state: "paused" | "failed"; readOnly: boolean; canRetry: boolean }
  /** @preserve */
  "chat.message.error.remedy": { label: string }
  "chat.reply.duration": { label: string }
  /** @preserve */
  "chat.reply.model": { live: boolean; hasLogo: boolean }
  /** @preserve */
  "chat.reply.actions": { readOnly: boolean }
  /** @preserve */
  "chat.message.waiting": { label: string }
}
