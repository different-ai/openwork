import type { Glyph } from "../contract"

type OfficeFormat = "docx" | "pptx"
type FormatCommand =
  | "heading-1" | "heading-2" | "heading-3" | "paragraph"
  | "bold" | "italic" | "strikethrough" | "inline-code"
  | "bullet-list" | "numbered-list" | "quote"

export type Parts = {
  /** @preserve */
  "artifacts.editor.spreadsheet": { readOnly: boolean; dirty: boolean; saving: boolean }
  "artifacts.editor.spreadsheet.loading": { Icon: Glyph }
  /** @preserve */
  "artifacts.editor.spreadsheet.error": {}
  /** @preserve */
  "artifacts.editor.spreadsheet.toolbar": { dirty: boolean; saving: boolean; editsLocked: boolean }
  "artifacts.editor.spreadsheet.toolbar.addRow": { Icon: Glyph; label: string; disabled: boolean; invoke: () => void }
  "artifacts.editor.spreadsheet.toolbar.addColumn": { Icon: Glyph; label: string; disabled: boolean; invoke: () => void }
  /** @preserve */
  "artifacts.editor.spreadsheet.toolbar.discard": { label: string; disabled: boolean }
  /** @preserve */
  "artifacts.editor.spreadsheet.toolbar.save": { label: string; disabled: boolean; saving: boolean }
  /** @preserve */
  "artifacts.editor.spreadsheet.saveFailed": {}
  /** @preserve */
  "artifacts.editor.spreadsheet.grid": { readOnly: boolean; editsLocked: boolean; rows: number; columns: number }
  /** @preserve */
  "artifacts.editor.text": { language: "markdown" | "text" }
  "artifacts.editor.text.formatMenu.item": { command: FormatCommand; name: string }
  /** @preserve */
  "artifacts.editor.code": { readOnly: boolean }
  /** @preserve */
  "artifacts.editor.office": { format: OfficeFormat }
  /** @preserve */
  "artifacts.editor.office.loading": { label: string; visual: boolean }
  "artifacts.editor.office.empty": { label: string; format: OfficeFormat }
  "artifacts.editor.office.pageNumber": { number: number; count: number }
  "artifacts.editor.office.slideNumber": { number: number; count: number; hidden: boolean }
  "artifacts.editor.office.hiddenSlide": { label: string; number: number }
  /** @preserve */
  "artifacts.editor.office.speakerNotes": { Icon: Glyph; label: string; number: number }
  "artifacts.editor.preview.loading": { Icon: Glyph }
  "artifacts.editor.preview.unavailable": { label: string }
  /** @preserve */
  "artifacts.editor.preview.error": {}
  /** @preserve */
  "artifacts.editor.preview.plainText": {}
  /** @preserve */
  "artifacts.editor.preview.markdown": { diagram: boolean; report: boolean }
  /** @preserve */
  "artifacts.editor.preview.html": { kind: "binary" | "text" }
  /** @preserve */
  "artifacts.editor.preview.pdf": {}
  /** @preserve */
  "artifacts.editor.preview.image": {}
}
