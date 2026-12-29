import type { ReactNode } from "react"
import type { Glyph } from "../contract"

type Category = "hub" | "workspace" | "global" | "cloud"
type Tab =
  | "general" | "ai" | "ollama" | "preferences" | "permissions" | "cloud-account" | "usage"
  | "connect" | "cloud-marketplaces" | "cloud-providers" | "skills" | "extensions" | "environment"
  | "advanced" | "import" | "appearance" | "shortcuts" | "computer" | "devices" | "updates" | "recovery" | "debug"

export type Parts = {
  "settings.project.navigation.entry": { category: Category; embedded: boolean; selected: boolean; label: string; Icon: Glyph; invoke: () => void }
  /** @preserve */
  "settings.project.navigation.sectionMenu": { label: string; Icon: Glyph }
  /** @preserve */
  "settings.project.body": { embedded: boolean }
  "settings.project.heading": { title: string }
  /** @preserve */
  "settings.page.modelPicker": { project: boolean }
  "settings.navigation.groups": { slots: { hub: ReactNode; workspace: ReactNode; global: ReactNode; cloud: ReactNode } }
  "settings.navigation.category": { category: Category; embedded: boolean; label: string }
  "settings.navigation.entry": { category: Category; tab: Tab; selected: boolean; embedded: boolean; label: string; Icon: Glyph; invoke: () => void }
  "settings.navigation.back": { mobile: boolean; label: string; Icon: Glyph; invoke: () => void }
  /** @preserve */
  "settings.navigation.sectionMenu": { tab: Tab; label: string; Icon: Glyph }
  /** @preserve */
  "settings.navigation.workspaceMenu": { embedded: boolean; Icon: Glyph }
  /** @preserve */
  "settings.navigation.workspaceMenu.option": { embedded: boolean; disabled: boolean }

  "settings.frame.history.back": { embedded: boolean; disabled: boolean; label: string; Icon: Glyph; invoke: () => void }
  "settings.frame.history.forward": { embedded: boolean; disabled: boolean; label: string; Icon: Glyph; invoke: () => void }
  /** @preserve */
  "settings.frame.find.button": { label: string; Icon: Glyph }
  /** @preserve */
  "settings.frame.find.field": { label: string }
  /** @preserve */
  "settings.frame.sidebarToggle": { mobile: boolean }
  /** @preserve */
  "settings.frame.workspace": {}
  /** @preserve */
  "settings.frame.status": {}
  /** @preserve */
  "settings.frame.busy": {}
  /** @preserve */
  "settings.frame.updates": {}
  /** @preserve */
  "settings.frame.notifications": {}

  /** @preserve */
  "settings.page.body": { tab: Tab; embedded: boolean }
  "settings.page.heading": { tab: Tab; title: string }
  "settings.page.description": { tab: Tab; label: string }
  /** @preserve */
  "settings.page.update.status": { spinning: boolean; Icon: Glyph }
  /** @preserve */
  "settings.page.update.button": { disabled: boolean; label: string }
  /** @preserve */
  "settings.page.update.notice": {}
}
