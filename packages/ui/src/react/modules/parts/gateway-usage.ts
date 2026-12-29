import type { Glyph } from "../contract"

export type Parts = {
  /** @preserve */
  "settings.usage.account": { label: string }
  /** @preserve */
  "settings.usage.loading": {}
  /** @preserve */
  "settings.usage.retry": { label: string; disabled: boolean }
  /** @preserve */
  "settings.usage.external": { label: string }
  /** @preserve */
  "settings.usage.external.provider": {}
  /** @preserve */
  "settings.usage.limits": { label: string }
  /** @preserve */
  "settings.usage.limits.provider": {}
  /** @preserve */
  "settings.usage.limits.row": {}
  /** @preserve */
  "settings.usage.limits.progress": {}
  /** @preserve */
  "settings.usage.resetTime": {}
  /** @preserve */
  "settings.usage.request": { label: string }
  /** @preserve */
  "settings.usage.request.row": {}
  /** @preserve */
  "settings.usage.request.ask": { disabled: boolean }
  /** @preserve */
  "settings.usage.request.form": {}
  /** @preserve */
  "settings.usage.request.reason": { label: string; disabled: boolean }
  /** @preserve */
  "settings.usage.request.cancel": { label: string; disabled: boolean }
  /** @preserve */
  "settings.usage.request.send": { disabled: boolean }
  /** @preserve */
  "settings.usage.details": { label: string; Icon: Glyph }
  /** @preserve */
  "settings.usage.section.detail": {}
  /** @preserve */
  "settings.usage.member": { label: string }
  /** @preserve */
  "settings.usage.member.loading": {}
  /** @preserve */
  "settings.usage.member.retry": { label: string; disabled: boolean }
  /** @preserve */
  "settings.usage.member.metric": { metric: "spend" | "requests" | "tokens" | "model" }
  /** @preserve */
  "settings.usage.member.model": {}
  "settings.usage.member.empty": { label: string }
  /** @preserve */
  "settings.usage.member.openWeb": { label: string }
  /** @preserve */
  "settings.usage.catalog": { label: string }
  /** @preserve */
  "settings.usage.catalog.item": {}
  /** @preserve */
  "settings.usage.catalog.recent": { label: string }
  "settings.usage.catalog.empty": { label: string }

  "composer.usage.seeUsage": { label: string; invoke: () => void }
  /** @preserve */
  "composer.usage.raiseBudget": { label: string }
  /** @preserve */
  "composer.usage.ask": { disabled: boolean }
  /** @preserve */
  "composer.usage.request": {}
  /** @preserve */
  "composer.usage.switchModel": { label: string }
  /** @preserve */
  "composer.usage.approval.dismiss": { label: string }
  /** @preserve */
  "composer.usage.saved": { Icon: Glyph }
  /** @preserve */
  "composer.usage.retry": { label: string; title: string }
  /** @preserve */
  "composer.usage.locked": {}
  /** @preserve */
  "composer.usage.models": {}
  /** @preserve */
  "composer.usage.offer": { kind: "sign_in" | "get_models" | "add_team_provider" | "upgrade_plan" | "ask_admin" | "use_another_model" }

  /** @preserve */
  "sidebar.account.trigger": {}
  /** @preserve */
  "sidebar.account.menu": { label: string; Icon: Glyph }
  /** @preserve */
  "sidebar.account.indicator": { variant: "connected" | "loading" | "partial" | "disconnected" }
  /** @preserve */
  "sidebar.account.usage": { label: string; Icon: Glyph }
  /** @preserve */
  "sidebar.account.usage.external": {}
  /** @preserve */
  "sidebar.account.usage.limit": {}
  /** @preserve */
  "sidebar.account.diagnostics": { label: string; Icon: Glyph }
  /** @preserve */
  "sidebar.account.models": { label: string; Icon: Glyph }
  /** @preserve */
  "sidebar.account.computers": { label: string; Icon: Glyph }
  /** @preserve */
  "sidebar.account.settings": { label: string; Icon: Glyph }
  /** @preserve */
  "sidebar.account.organization": { label: string; Icon: Glyph }
  /** @preserve */
  "sidebar.account.docs": { label: string; Icon: Glyph }
  /** @preserve */
  "sidebar.account.feedback": { label: string; Icon: Glyph }
  /** @preserve */
  "sidebar.account.signOut": {}
  /** @preserve */
  "sidebar.account.signIn": {}
  /** @preserve */
  "sidebar.account.manual.toggle": { expanded: boolean }
  /** @preserve */
  "sidebar.account.manual.panel": {}
  /** @preserve */
  "sidebar.account.manual.code": {}
  /** @preserve */
  "sidebar.account.manual.submit": {}
}
