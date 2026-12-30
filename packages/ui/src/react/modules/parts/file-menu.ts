import type { Glyph } from "../contract"

export type Parts = {
  /** @preserve */
  "chat.message.documents": { count: number }
  /** @preserve */
  "chat.message.documents.card": { Icon: Glyph; hasExcerpt: boolean }
  /** @preserve */
  "chat.message.documents.card.open": { label: string }
}
