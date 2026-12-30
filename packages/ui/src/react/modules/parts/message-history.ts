import type { Glyph } from "../contract"
import type { EditableField } from "../part-contract"

type Role = "assistant" | "user"

export type Parts = {
  /** @preserve */
  "chat.reply.prose": { bubbles: EditableField<boolean> }
  /** @preserve */
  "chat.message.actions": { readOnly: boolean }
  /** @preserve */
  "chat.message.error.usage": { label: string }
  /** @preserve */
  "chat.message.inline.reference": { archived: boolean }
  /** @preserve */
  "chat.message.inline.link": { source: "plain" | "paste"; showFavicon: EditableField<boolean> }
  /** @preserve */
  "chat.message.inline.token": { kind: "pill" | "agent" | "pasted" | "file" }

  /** @preserve */
  "chat.message.attachment": { role: Role; kind: "image" | "file" | "workspace" | "cloud" }
  "chat.message.attachment.symbol": { Icon: Glyph }
  /** @preserve */
  "chat.message.attachment.menu": { label: string; Icon: Glyph; role: Role }
  /** @preserve */
  "chat.message.attachment.download": { label: string; Icon: Glyph; role: Role }
  /** @preserve */
  "chat.message.attachment.reveal": { label: string; Icon: Glyph; role: Role }
  /** @preserve */
  "chat.message.attachment.actions": { role: Role; surface: "inline" | "preview" }

  /** @preserve */
  "chat.timeline.loading": { label: string; starting: boolean }
  /** @preserve */
  "chat.timeline.reconnecting": { label: string; Icon: Glyph; lastUpdate: boolean }
  /** @preserve */
  "chat.timeline.stopped": { label: string }
  /** @preserve */
  "chat.timeline.background.status": { count: number; reconnecting: boolean }
  /** @preserve */
  "chat.timeline.background.stop": { label: string; count: number; disabled: boolean }
  /** @preserve */
  "chat.timeline.steps": { label: string; expanded: boolean; live: boolean; condensed: boolean }
  /** @preserve */
  "chat.timeline.steps.stats": { live: boolean; includesDuration: boolean }
  /** @preserve */
  "chat.timeline.steps.images": { count: number }
  /** @preserve */
  "chat.timeline.steps.group": { count: number }
  /** @preserve */
  "chat.timeline.updates": { tasks: number; agents: number }
  /** @preserve */
  "chat.timeline.reasoning": { streaming: boolean; folded: boolean }
}
