import type { Glyph } from "../contract"

type Source = "local" | "organization" | "gateway"

export type Parts = {
  /** @preserve */
  "models.trigger": { Icon: Glyph; fast: boolean; disabled: boolean }
  /** @preserve */
  "models.dialog.heading": { label: string; target: "default" | "session" }
  /** @preserve */
  "models.dialog.login": { label: string; disabled: boolean }
  /** @preserve */
  "models.picker.search": { placeholder: string; searching: boolean }
  /** @preserve */
  "models.picker.providerFilter": { label: string; filtered: boolean; providerCount: number }
  /** @preserve */
  "models.picker.retained": { reason: "unavailable" | "policy" | "disabled" | "signed-out"; pinned: boolean }
  "models.picker.loading": { rows: number; still: boolean }
  /** @preserve */
  "models.picker.noResults": { label: string; scoped: boolean }
  "models.picker.noResults.clear": { label: string; invoke: () => void }
  /** @preserve */
  "models.picker.empty": { label: string; canConnect: boolean }
  /** @preserve */
  "models.picker.group": { kind: "pinned" | "recent" | "provider"; count: number }
  /** @preserve */
  "models.picker.option": { source: Source; selected: boolean; disabled: boolean; pinned: boolean; fixed: boolean }
  /** @preserve */
  "models.picker.option.media": { audio: boolean; video: boolean }
  /** @preserve */
  "models.picker.option.pin": { Icon: Glyph; pinned: boolean }
  "models.picker.option.selection": { Icon: Glyph; source: Source }
  /** @preserve */
  "models.picker.notice": { tone: "neutral" | "error"; role: "status" | "alert"; hasAction: boolean }
  "models.picker.notice.mark": { Icon: Glyph; tone: "neutral" | "error" }
  /** @preserve */
  "models.picker.notice.retry": { label: string; disabled: boolean }
  /** @preserve */
  "models.picker.notice.connect": { label: string; alternative: boolean }
  /** @preserve */
  "models.picker.footer": { canConnect: boolean; canChangeEffort: boolean; hasFast: boolean }
  /** @preserve */
  "models.picker.footer.effort": { label: string; Icon: Glyph; disabled: boolean }
  /** @preserve */
  "models.picker.footer.fast": { enabled: boolean; disabled: boolean }
  "models.picker.footer.connect": { label: string; Icon: Glyph; invoke: () => void }
  /** @preserve */
  "models.picker.effort.back": { label: string; Icon: Glyph }
  /** @preserve */
  "models.picker.effort.option": { selected: boolean; defaultOption: boolean }
}
