import type { Glyph } from "../contract"

export type Parts = {
  /** @preserve */
  "dashboard.gateway.providers.heading": { label: string }
  /** @preserve */
  "dashboard.gateway.providers.search": { placeholder: string }
  /** @preserve */
  "dashboard.gateway.providers.create": { label: string; Icon: Glyph; empty: boolean }
  /** @preserve */
  "dashboard.gateway.providers.createRouter": { label: string; Icon: Glyph }
  /** @preserve */
  "dashboard.gateway.providers.retry": { label: string }
  "dashboard.gateway.providers.empty": { label: string }
  "dashboard.gateway.providers.noMatches": { label: string }
  /** @preserve */
  "dashboard.gateway.providers.loading": {}
  /** @preserve */
  "dashboard.gateway.providers.columns.provider": { label: string }
  "dashboard.gateway.providers.columns.models": { label: string }
  "dashboard.gateway.providers.columns.audience": { label: string }
  "dashboard.gateway.providers.columns.status": { label: string }
  /** @preserve */
  "dashboard.gateway.providers.columns.manage": { label: string }
  /** @preserve */
  "dashboard.gateway.providers.row": { kind: "provider" | "router" }
  /** @preserve */
  "dashboard.gateway.providers.row.mark": { kind: "provider" | "router" }
  "dashboard.gateway.providers.row.details": { kind: "provider" | "router" }
  "dashboard.gateway.providers.row.routerType": { label: string }
  /** @preserve */
  "dashboard.gateway.providers.row.models": { kind: "provider" | "router" }
  /** @preserve */
  "dashboard.gateway.providers.row.audience": { kind: "provider" | "router" }
  /** @preserve */
  "dashboard.gateway.providers.row.status": { kind: "provider" | "router" }
  /** @preserve */
  "dashboard.gateway.providers.row.manage": { kind: "provider" | "router"; label: string }
  /** @preserve */
  "dashboard.gateway.modelAccess.settings": { label: string }
  /** @preserve */
  "dashboard.gateway.modelAccess.heading": { label: string; Icon: Glyph }
  /** @preserve */
  "dashboard.gateway.modelAccess.loading": { label: string }
  /** @preserve */
  "dashboard.gateway.modelAccess.summary": {}
  /** @preserve */
  "dashboard.gateway.modelAccess.details": {}
  /** @preserve */
  "dashboard.gateway.catalog.back": { label: string; Icon: Glyph }
  "dashboard.gateway.catalog.heading": { label: string }
  /** @preserve */
  "dashboard.gateway.catalog.search": { placeholder: string; Icon: Glyph }
  /** @preserve */
  "dashboard.gateway.catalog.loading": {}
  /** @preserve */
  "dashboard.gateway.catalog.retry": { label: string }
  /** @preserve */
  "dashboard.gateway.catalog.item": { Icon: Glyph }
  /** @preserve */
  "dashboard.gateway.catalog.custom": { label: string; Icon: Glyph }
  /** @preserve */
  "dashboard.gateway.catalog.more": { label: string }
  "dashboard.gateway.catalog.empty": { label: string }
  "dashboard.gateway.catalog.noMatches": { label: string }
  /** @preserve */
  "dashboard.gateway.editor.back": { label: string }
  /** @preserve */
  "dashboard.gateway.editor.loading": { label: string }
  /** @preserve */
  "dashboard.gateway.editor.retry": { label: string }
  /** @preserve */
  "dashboard.gateway.editor.credentials.retry": { label: string }
  /** @preserve */
  "dashboard.gateway.editor.providers": { label: string }
  /** @preserve */
  "dashboard.gateway.editor.catalog": { label: string }
  /** @preserve */
  "dashboard.gateway.editor.name": {}
  /** @preserve */
  "dashboard.gateway.models.heading": { label: string }
  /** @preserve */
  "dashboard.gateway.models.retry": { label: string }
  /** @preserve */
  "dashboard.gateway.models.search": { placeholder: string; Icon: Glyph }
  /** @preserve */
  "dashboard.gateway.models.summary": {}
  "dashboard.gateway.models.noMatches": { label: string }
}
