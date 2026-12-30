import type { Glyph } from "../contract"

export type Parts = {
  /** @preserve */
  "composer.submit": { label: string; Icon: Glyph; disabled: boolean; mode: "send" | "stop" | "stopping" | "preparing" }
  /** @preserve */
  "composer.toolbar": { surface: "session" | "text"; disabled: boolean; busy: boolean; recording: boolean }
  /** @preserve */
  "composer.toolbar.runMode": {}
  /** @preserve */
  "composer.toolbar.agent": { Icon: Glyph; open: boolean }
  /** @preserve */
  "composer.toolbar.model": { open: boolean; disabled: boolean }
  /** @preserve */
  "composer.toolbar.context": {}
  /** @preserve */
  "composer.toolbar.sandbox": {}
  /** @preserve */
  "composer.toolbar.refresh": { label: string; Icon: Glyph; disabled: boolean }
  /** @preserve */
  "composer.freeModel.note.change": { label: string }
  /** @preserve */
  "composer.freeModel.note.dismiss": { label: string; Icon: Glyph }
  /** @preserve */
  "composer.freeModel.question.model": { label: string }
  /** @preserve */
  "composer.freeModel.question.later": { label: string }
  /** @preserve */
  "composer.freeModel.question.accept": { label: string }
  /** @preserve */
  "composer.attachments": { label: string; Icon: Glyph; open: boolean; disabled: boolean }
  /** @preserve */
  "composer.attachments.direct": { label: string; Icon: Glyph; disabled: boolean }
  /** @preserve */
  "composer.attachments.search": { placeholder: string; view: "root" | "section" | "plugin" }
  /** @preserve */
  "composer.attachments.back": { label: string; Icon: Glyph }
  /** @preserve */
  "composer.attachments.file": { label: string; Icon: Glyph; disabled: boolean }
  /** @preserve */
  "composer.attachments.folder": { label: string; Icon: Glyph; disabled: boolean }
  "composer.attachments.group": { label: string; group: string }
  "composer.attachments.empty": { label: string; loading: boolean }
}
