import type { ReactNode } from "react"
import type { Glyph } from "../contract"

type Scope = "workspace" | "global"
type Theme = "system" | "light" | "dark"
type UpdateState = "idle" | "checking" | "available" | "blocked" | "unsupported" | "downloading" | "ready" | "error"

export type Parts = {
  /** @preserve */
  "onboarding.resources.continue": { label: string; disabled: boolean }
  /** @preserve */
  "onboarding.resources.model.choose": { label: string; selected: boolean }
  /** @preserve */
  "onboarding.resources.model.status": { locked: boolean }
  "settings.general": { slots: { workspace: ReactNode; global: ReactNode; help: ReactNode } }
  "settings.general.workspace": { label: string }
  "settings.general.global": { label: string }
  "settings.general.card": { scope: Scope; tab: string; label: string; Icon: Glyph; invoke: () => void }
  "settings.general.card.description": { scope: Scope; tab: string; label: string }
  "settings.general.help": { label: string }
  "settings.general.help.heading": { label: string; Icon: Glyph }
  "settings.general.help.feedback": { label: string; Icon: Glyph }
  "settings.general.help.reportIssue": { label: string }

  "settings.general.preferences.model.heading": { label: string }
  /** @preserve */
  "settings.general.preferences.model.default": { label: string; disabled: boolean; locked: boolean }
  /** @preserve */
  "settings.general.preferences.model.reasoning": { label: string; disabled: boolean }
  /** @preserve */
  "settings.general.preferences.model.compaction": { label: string; disabled: boolean }
  "settings.general.preferences.followUp.heading": { label: string }
  /** @preserve */
  "settings.general.preferences.followUp.enter": { label: string }
  "settings.general.preferences.notifications.heading": { label: string }
  /** @preserve */
  "settings.general.preferences.notifications.mode": { label: string; disabled: boolean }
  "settings.general.preferences.power.heading": { label: string }
  /** @preserve */
  "settings.general.preferences.power.keepAwake": { label: string; disabled: boolean }
  "settings.general.preferences.browser.heading": { label: string }
  /** @preserve */
  "settings.general.preferences.browser.links": { label: string }
  /** @preserve */
  "settings.general.preferences.privacy.heading": {}
  /** @preserve */
  "settings.general.preferences.privacy.analytics": { disabled: boolean }

  "settings.appearance.theme.heading": { label: string }
  /** @preserve */
  "settings.appearance.theme.picker": { disabled: boolean }
  "settings.appearance.theme.preview": { mode: Theme }
  "settings.appearance.theme.footnote": { label: string }
  "settings.appearance.projects.heading": { label: string }
  /** @preserve */
  "settings.appearance.projects.switchLayout": { label: string; disabled: boolean }
  /** @preserve */
  "settings.appearance.language": { label: string; disabled: boolean }
  "settings.appearance.language.description": { label: string }
  "settings.appearance.window.heading": { label: string }
  /** @preserve */
  "settings.appearance.window.hideTitlebar": { label: string; disabled: boolean }
  /** @preserve */
  "settings.appearance.window.menuBar": { label: string; disabled: boolean }

  /** @preserve */
  "settings.updates.versions": { currentKnown: boolean; latestKnown: boolean }
  /** @preserve */
  "settings.updates.policy": { pending: boolean }
  /** @preserve */
  "settings.updates.status": { state: UpdateState; checking: boolean }
  /** @preserve */
  "settings.updates.check": { label: string; disabled: boolean }
  /** @preserve */
  "settings.updates.download": { disabled: boolean }
  /** @preserve */
  "settings.updates.install": { disabled: boolean }
  /** @preserve */
  "settings.updates.progress": { percent: number }
  /** @preserve */
  "settings.updates.notice": { kind: "check" | "error" | "blocked" | "restart" | "desktop" | "unsupported" }
  /** @preserve */
  "settings.updates.channel": { disabled: boolean }
  /** @preserve */
  "settings.updates.backgroundChecks": { label: string }
  /** @preserve */
  "settings.updates.autoDownload": { label: string }
}
