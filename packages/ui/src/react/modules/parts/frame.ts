import type { ReactNode } from "react"
import type { Glyph } from "../contract"

export type Parts = {
  /** @preserve */
  "app.session": {}
  /** @preserve */
  "app.extensionUpdate": { name: string; label: string; inPage: boolean; disabled: boolean; invoke: () => void }
  "app.layout": {
    section: "workspace" | "settings"
    mobile: boolean
    navigationOpen: boolean
    slots: { navigation: ReactNode; main: ReactNode }
  }
  "app.layout.navigation": {
    section: "workspace" | "settings"
    mobile: boolean
    navigationOpen: boolean
    slots: { content: ReactNode }
  }
  "settings.frame.heading": { title: string }
  "settings.frame.find": { embedded: boolean; invoke: () => void }
  "settings.frame.close": { embedded: boolean; label: string; Icon: Glyph; invoke: () => void }
}
