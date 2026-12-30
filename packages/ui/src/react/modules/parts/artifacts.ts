import type { Glyph } from "../contract"

type Kind = "built" | "saved" | "tracker"
type Group = "Pinned" | "Yours" | "Team"
type Preview = "browser" | "markdown" | "code" | "sheet" | "slides" | "document" | "image" | "pdf" | "html" | "text" | "external"

export type Parts = {
  /** @preserve */
  "artifacts.window.frame": { }
  /** @preserve */
  "artifacts.window.return": { Icon: Glyph; label: string }
  /** @preserve */
  "artifacts.window.focus": { label: string }
  /** @preserve */
  "artifacts.window.open": { Icon: Glyph; label: string; disabled: boolean }
  /** @preserve */
  "artifacts.gallery": { active: boolean; grid: boolean; selected: Kind | null }
  /** @preserve */
  "artifacts.gallery.create": { Icon: Glyph; label: string; disabled: boolean }
  /** @preserve */
  "artifacts.gallery.retry": { label: string }
  /** @preserve */
  "artifacts.gallery.toolbar": { grid: boolean; searching: boolean; layoutControls: boolean }
  /** @preserve */
  "artifacts.gallery.search": { placeholder: string; searching: boolean }
  "artifacts.gallery.collection": { grid: boolean; count: number; searching: boolean; loading: boolean }
  "artifacts.gallery.collection.group": { grid: boolean; group: Group; count: number; label: string }
  "artifacts.gallery.collection.row": { Icon: Glyph; grid: boolean; kind: Kind; selected: boolean; pinned: boolean }
  "artifacts.gallery.collection.empty": { label: string; filtered: boolean }
  /** @preserve */
  "artifacts.gallery.collection.create": { label: string; disabled: boolean }
  "artifacts.gallery.unselected": { label: string; missingTracker: boolean }
  /** @preserve */
  "artifacts.gallery.detail.header": { kind: Kind; pinned: boolean }
  "artifacts.gallery.detail.back": { Icon: Glyph; label: string; invoke: () => void }
  /** @preserve */
  "artifacts.gallery.detail.heading": { kind: Kind }
  /** @preserve */
  "artifacts.gallery.detail.pin": { Icon: Glyph; label: string; pinned: boolean; disabled: boolean }
  /** @preserve */
  "artifacts.gallery.detail.discuss": { Icon: Glyph; label: string; disabled: boolean }
  /** @preserve */
  "artifacts.gallery.detail.share": { Icon: Glyph; disabled: boolean }
  /** @preserve */
  "artifacts.gallery.detail.delete": { Icon: Glyph; disabled: boolean; local: boolean }
  /** @preserve */
  "artifacts.gallery.detail.refresh": { Icon: Glyph; disabled: boolean }
  "artifacts.fileIcon": { Icon: Glyph; preview: Preview }
  /** @preserve */
  "artifacts.panel": { preview: Preview; readOnly: boolean; editing: boolean; loading: boolean; failed: boolean }
  /** @preserve */
  "artifacts.panel.toolbar": { preview: Preview; readOnly: boolean; editing: boolean }
  /** @preserve */
  "artifacts.panel.heading": { preview: Preview; accessibleOnly: boolean }
  /** @preserve */
  "artifacts.panel.status": { missing: boolean; saving: boolean; saveFailed: boolean }
  "artifacts.panel.treeToggle": { Icon: Glyph; label: string; expanded: boolean; invoke: () => void }
  /** @preserve */
  "artifacts.panel.edit": { label: string; title: string; editing: boolean }
  /** @preserve */
  "artifacts.panel.view": { label: string; source: boolean }
  "artifacts.panel.view.option": { label: string; mode: "preview" | "code"; selected: boolean }
  /** @preserve */
  "artifacts.panel.reload": { Icon: Glyph; label: string; disabled: boolean }
  /** @preserve */
  "artifacts.panel.copy": { Icon: Glyph; label: string }
  /** @preserve */
  "artifacts.panel.print": { Icon: Glyph; label: string }
  /** @preserve */
  "artifacts.panel.options": { Icon: Glyph; unified: boolean; readOnly: boolean }
  /** @preserve */
  "artifacts.panel.options.download": { Icon: Glyph; label: string }
  /** @preserve */
  "artifacts.panel.options.reveal": { Icon: Glyph; label: string }
  /** @preserve */
  "artifacts.panel.options.openExternal": { Icon: Glyph; label: string }
  /** @preserve */
  "artifacts.panel.close": { Icon: Glyph; label: string }
}
