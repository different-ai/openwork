import type { Glyph } from "../contract"

type Mode = "root" | "split-sessions" | "accessible-items" | "agents" | "groups" | "models"
type Group = "recent" | "actions" | "settings" | "sessions"
type ResultKind = "recent" | "title"

export type Parts = {
  /** @preserve */
  "palette.heading": { label: string; mode: Mode }
  /** @preserve */
  "palette.input": { placeholder: string; Icon: Glyph; mode: Mode }
  /** @preserve */
  "palette.back": { label: string; Icon: Glyph; mode: Mode }
  "palette.empty": { label: string; mode: Mode }
  "palette.group.heading": { label: string; group: Group; count: number }
  /** @preserve */
  "palette.item.name": { mode: Mode; group: Group; disabled: boolean }
  /** @preserve */
  "palette.item.detail": { mode: Mode; breadcrumb: boolean; disabled: boolean }
  /** @preserve */
  "palette.item.hint": { mode: Mode; shortcut: boolean; disabled: boolean }
  "palette.footer.navigate": { label: string; mode: Mode }
  "palette.footer.run": { label: string; mode: Mode }

  /** @preserve */
  "search.heading": { label: string }
  /** @preserve */
  "search.input": { placeholder: string; Icon: Glyph }
  "search.empty": { label: string; searching: boolean; loading: boolean; hasMore: boolean }
  "search.group.heading": { label: string; searching: boolean }
  "search.group.count": { count: number; searching: boolean }
  "search.result.symbol": { Icon: Glyph; kind: ResultKind }
  /** @preserve */
  "search.result.name": { kind: ResultKind }
  /** @preserve */
  "search.result.workspace": { kind: ResultKind }
  /** @preserve */
  "search.result.updated": { kind: ResultKind }
  /** @preserve */
  "search.footer.more": { label: string; disabled: boolean }
  "search.footer.status": { label: string; searching: boolean; count: number }
  "search.footer.hint": { label: string }
}
