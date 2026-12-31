import type { Glyph } from "../contract"

export type Parts = {
  /** @preserve */
  "session.header": { mobile: boolean; split: boolean; panelOpen: boolean }
  /** @preserve */
  "session.header.heading": { project: boolean }
  /** @preserve */
  "session.header.workspace": { interactive: boolean }
  /** @preserve */
  "session.header.breadcrumb": { label: string }
  /** @preserve */
  "session.header.origin": { Icon: Glyph; local: boolean; connected: boolean }
  /** @preserve */
  "session.header.parent": { label: string; Icon: Glyph }
  /** @preserve */
  "session.header.menu": { label: string; Icon: Glyph }
  /** @preserve */
  "session.header.menu.find": { label: string; Icon: Glyph; invoke: () => void; main: boolean }
  "session.header.find": { label: string; Icon: Glyph; invoke: () => void }
  /** @preserve */
  "session.header.startSideChat": { label: string; Icon: Glyph; disabled: boolean }
  /** @preserve */
  "session.header.maximize": { label: string; Icon: Glyph; disabled: boolean }
  /** @preserve */
  "session.header.archive": { label: string; Icon: Glyph; archived: boolean }
  "session.selection.addToChat": { label: string }
  "session.selection.askInSideChat": { label: string }
  "session.header.panel": { label: string; Icon: Glyph; pressed: boolean; invoke: () => void }
  /** @preserve */
  "session.header.closeSettings": { label: string; Icon: Glyph }
  /** @preserve */
  "session.navigation.sidebar": { label: string; expanded: boolean }
  /** @preserve */
  "session.navigation.more": { label: string; Icon: Glyph }
  /** @preserve */
  "session.navigation.actions": { label: string; Icon: Glyph }
  /** @preserve */
  "session.navigation.actions.parent": { label: string; Icon: Glyph }
  /** @preserve */
  "session.navigation.actions.find": { label: string; Icon: Glyph; invoke: () => void }
  /** @preserve */
  "session.navigation.actions.files": { label: string; Icon: Glyph; count: number; invoke: () => void }
  /** @preserve */
  "session.navigation.actions.startSideChat": { label: string; Icon: Glyph; disabled: boolean }
  /** @preserve */
  "session.navigation.actions.archive": { label: string; Icon: Glyph; archived: boolean }
  /** @preserve */
  "session.pane.heading": { pane: "primary" | "secondary"; focused: boolean }
  /** @preserve */
  "session.pane.menu": { Icon: Glyph; focused: boolean }
  /** @preserve */
  "session.pane.archive": { label: string; Icon: Glyph }
  /** @preserve */
  "session.pane.expand": { label: string; Icon: Glyph; disabled: boolean }
  /** @preserve */
  "session.pane.close": { label: string; Icon: Glyph; disabled: boolean }
  /** @preserve */
  "session.pane.unavailable": {}
  /** @preserve */
  "session.pane.unavailable.retry": { label: string }
  /** @preserve */
  "session.pane.unavailable.close": { label: string }
  "session.fallback.startup": {}
  "session.fallback.loading": { label: string; delayed: boolean }
  /** @preserve */
  "session.fallback.notFound": { label: string }
  /** @preserve */
  "session.fallback.workspaceError": {}
}
