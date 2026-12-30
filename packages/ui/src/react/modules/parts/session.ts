import type { ReactNode } from "react"
import type { Glyph } from "../contract"

type Pane = "chat" | "split" | "panel"

export type Parts = {
  "session.frame": {
    narrow: boolean
    split: boolean
    panelOpen: boolean
    slots: { panels: ReactNode; extensions: ReactNode; rail: ReactNode }
  }
  /** @preserve */
  "session.frame.rail.browser": { label: string; Icon: Glyph; pressed: boolean }
  /** @preserve */
  "session.frame.rail.files": { label: string; Icon: Glyph; pressed: boolean; count: number }
  "session.layout": {
    pane: "primary" | "secondary"
    streaming: boolean
    readOnly: boolean
    slots: { transcript: ReactNode; composer: ReactNode }
  }
  /** @preserve */
  "session.navigation": { label: string; selected: Pane }
  /** @preserve */
  "session.navigation.chat": { label: string; selected: boolean }
  /** @preserve */
  "session.navigation.split": { label: string; selected: boolean }
  /** @preserve */
  "session.navigation.panel": { label: string; selected: boolean }
}
