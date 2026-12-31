import type { ReactNode } from "react"

type Scope = "device" | "organization"

export type Parts = {
  "settings.providers.heading": { label: string }
  /** @preserve */
  "settings.providers.cloud.disclosure": { modelCount: number }
  /** @preserve */
  "settings.providers.connect": { label: string; disabled: boolean; locked: boolean }
  /** @preserve */
  "settings.providers.scope": { scope: Scope }
  /** @preserve */
  "settings.providers.scope.choice": { scope: Scope; label: string }
  /** @preserve */
  "settings.providers.section": { scope: Scope; audience: boolean }
  "settings.providers.section.heading": { scope: Scope; audience: boolean }
  /** @preserve */
  "settings.providers.section.actions": { scope: Scope; audience: boolean }
  /** @preserve */
  "settings.providers.section.sync": { busy: boolean; providerCount: number; credentialCount: number }
  /** @preserve */
  "settings.providers.list": { scope: Scope }
  "settings.providers.row": {
    providerId: string
    scope: Scope
    connectionId: string | null
    modelCount: number | null
    synthetic: boolean
    audience: boolean
    label: string
    slots: {
      tile: ReactNode
      status: ReactNode
      usage: ReactNode
      meta: ReactNode
      aside: ReactNode
      actions: ReactNode
    }
  }
  "settings.providers.row.tile": { providerId: string; scope: Scope; connectionId: string | null; synthetic: boolean; compact: boolean }
  /** @preserve */
  "settings.providers.row.status": { providerId: string; scope: Scope; connectionId: string | null; synthetic: boolean }
  "settings.providers.row.usage": {
    providerId: string
    scope: Scope
    connectionId: string | null
    synthetic: boolean
    modelCount: number | null
    quota?: ReactNode
  }
  "settings.providers.row.meta": { providerId: string; scope: Scope; connectionId: string | null; synthetic: boolean }
  "settings.providers.row.aside": { providerId: string; scope: Scope; connectionId: string | null; synthetic: boolean }
  /** @preserve */
  "settings.providers.row.actions": { providerId: string; scope: Scope; connectionId: string | null; synthetic: boolean }
}
