import type { Glyph } from "../contract"

type Tab = "artifact" | "browser" | "app" | "mcp-app" | "remote-thread"
type Preview = "browser" | "markdown" | "code" | "sheet" | "slides" | "document" | "image" | "pdf" | "html" | "text" | "external"
type Viewport = "panel" | "desktop" | "tablet" | "phone"
type Scope = "session" | "workspace"

export type Parts = {
  /** @preserve */
  "session.panel": { selected: Tab | null; count: number }
  /** @preserve */
  "session.panel.close": { label: string; Icon: Glyph }
  /** @preserve */
  "session.panel.tabs": { count: number; detached: boolean }
  /** @preserve */
  "session.panel.tabs.item": { kind: Tab; selected: boolean }
  /** @preserve */
  "session.panel.tabs.item.close": { kind: Tab; selected: boolean }
  /** @preserve */
  "session.panel.tabs.item.browserSymbol": { loading: boolean; hasFavicon: boolean; Icon: Glyph }
  /** @preserve */
  "session.panel.tabs.newTab": { label: string; Icon: Glyph; chooser: boolean }
  /** @preserve */
  "session.panel.destinations": { count: number; condensed: boolean }
  "session.panel.destinations.heading": { title: string; label: string }
  /** @preserve */
  "session.panel.destinations.browser": { label: string; Icon: Glyph; condensed: boolean }
  "session.panel.destinations.files": { label: string; Icon: Glyph; condensed: boolean; invoke: () => void }
  "session.panel.destinations.library": { label: string; Icon: Glyph; condensed: boolean; invoke: () => void }
  /** @preserve */
  "session.panel.files": { count: number; workingFolder: boolean }
  "session.panel.files.back": { label: string; Icon: Glyph; invoke: () => void }
  "session.panel.files.heading": { title: string; label: string }
  "session.panel.files.empty": { title: string; label: string; Icon: Glyph; condensed: boolean }
  "session.panel.files.section.heading": { title: string; label: string; scope: Scope; count: number }
  /** @preserve */
  "session.panel.files.entry": { preview: Preview; scope: Scope }
  "session.panel.files.entry.symbol": { preview: Preview; Icon: Glyph }
  /** @preserve */
  "session.panel.files.entry.open": { label: string; preview: Preview }
  /** @preserve */
  "session.panel.files.entry.menu": { scope: Scope }
  /** @preserve */
  "session.panel.files.workingFolder": { title: string; label: string }
  /** @preserve */
  "session.panel.files.copyAttachment": { label: string; Icon: Glyph }
  /** @preserve */
  "session.panel.browser": { mode: "side" | "fullscreen" | "window"; available: boolean; suspended: boolean; busy: boolean }
  /** @preserve */
  "session.panel.browser.toolbar": { available: boolean }
  /** @preserve */
  "session.panel.browser.back": { label: string; title: string; Icon: Glyph; disabled: boolean }
  /** @preserve */
  "session.panel.browser.forward": { label: string; title: string; Icon: Glyph; disabled: boolean }
  /** @preserve */
  "session.panel.browser.reload": { label: string; title: string; Icon: Glyph; disabled: boolean; loading: boolean }
  /** @preserve */
  "session.panel.browser.address": { placeholder: string; Icon: Glyph; disabled: boolean; search: boolean }
  /** @preserve */
  "session.panel.browser.pageSize": { Icon: Glyph; viewport: Viewport; fixed: boolean }
  "session.panel.browser.pageSize.hint": { label: string }
  /** @preserve */
  "session.panel.browser.pageSize.option": { label: string; viewport: Viewport; selected: boolean }
  /** @preserve */
  "session.panel.browser.siteTools": { count: number }
  /** @preserve */
  "session.panel.browser.siteTools.entry": { readOnly: boolean }
  /** @preserve */
  "session.panel.browser.siteTools.activity": { count: number }
  "session.panel.browser.unavailable": { label: string }
  /** @preserve */
  "session.panel.browser.presentation": { mode: "side" | "floating" | "fullscreen" | "hidden" }
  /** @preserve */
  "session.panel.browser.presentation.window": { count: number }
  /** @preserve */
  "session.panel.browser.presentation.dialog": { needsYou: boolean }
  /** @preserve */
  "session.panel.browser.presentation.side": { label: string; Icon: Glyph }
  /** @preserve */
  "session.panel.browser.presentation.floating": { label: string; title: string; Icon: Glyph }
  /** @preserve */
  "session.panel.browser.presentation.fullscreen": { label: string; Icon: Glyph }
  /** @preserve */
  "session.panel.browser.presentation.exit": { label: string; Icon: Glyph }
  /** @preserve */
  "session.panel.browser.presentation.heading": { label: string; Icon: Glyph; needsYou: boolean }
  /** @preserve */
  "session.panel.browser.surface": { suspended: boolean; blocked: boolean; failed: boolean }
  /** @preserve */
  "session.panel.browser.blocked": {}
  /** @preserve */
  "session.panel.browser.suspended": {}
  /** @preserve */
  "session.panel.browser.failure": { kind: "command" | "page" | "tab" }
  /** @preserve */
  "session.panel.browser.failure.dismiss": { label: string }
  /** @preserve */
  "session.panel.browser.retry": { label: string; disabled: boolean; suspended: boolean }
}
