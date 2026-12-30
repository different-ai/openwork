import type { Glyph } from "../contract"

export type Parts = {
  "dashboard.usage.analytics.heading": { label: string }
  /** @preserve */
  "dashboard.usage.analytics.navigation.adoption": { label: string; Icon: Glyph; selected: boolean }
  /** @preserve */
  "dashboard.usage.analytics.navigation.library": { label: string; Icon: Glyph; selected: boolean }
  /** @preserve */
  "dashboard.usage.analytics.navigation.workbot": { label: string; Icon: Glyph; selected: boolean }
  /** @preserve */
  "dashboard.usage.analytics.navigation.workflows": { label: string; Icon: Glyph; selected: boolean }
  /** @preserve */
  "dashboard.usage.analytics.loading": { label: string }
  /** @preserve */
  "dashboard.usage.analytics.retry": { label: string; disabled: boolean }
  /** @preserve */
  "dashboard.usage.analytics.project": { label: string; filtered: boolean }
  /** @preserve */
  "dashboard.usage.analytics.interval": { label: string; interval: "day" | "week" }
  /** @preserve */
  "dashboard.usage.analytics.users": { title: string; interval: "day" | "week" }
  /** @preserve */
  "dashboard.usage.analytics.sessions": { title: string; interval: "day" | "week" }
  /** @preserve */
  "dashboard.usage.analytics.tasks": { title: string; interval: "day" | "week" }
  "dashboard.usage.analytics.models.heading": { label: string }
  /** @preserve */
  "dashboard.usage.analytics.models.chart": { title: string; loading: boolean }
  "dashboard.usage.analytics.statHeading": { heading: string }
  /** @preserve */
  "dashboard.usage.workbot.chart": { title: string }
  "dashboard.usage.workbot.breakdownHeading": { heading: string }
  /** @preserve */
  "dashboard.usage.library.kind": { label: string; kind: "connectors" | "skills" | "plugins" }
  /** @preserve */
  "dashboard.usage.library.range": { label: string }
  /** @preserve */
  "dashboard.usage.library.search": { placeholder: string }
  /** @preserve */
  "dashboard.usage.library.filter": { label: string }
  /** @preserve */
  "dashboard.usage.library.back": { label: string; Icon: Glyph }
  /** @preserve */
  "dashboard.usage.library.loading": {}
  /** @preserve */
  "dashboard.usage.library.chartLoading": { label: string }
  /** @preserve */
  "dashboard.usage.library.chart": { title: string }
  "dashboard.usage.library.sourcesHeading": { label: string }
  "dashboard.usage.personal.heading": { label: string }
  /** @preserve */
  "dashboard.usage.personal.loading": { label: string }
  /** @preserve */
  "dashboard.usage.personal.limits.heading": { label: string }
  /** @preserve */
  "dashboard.usage.personal.limits.loading": { label: string }
  /** @preserve */
  "dashboard.usage.personal.limits.details": { label: string; Icon: Glyph }
  /** @preserve */
  "dashboard.usage.personal.activity.heading": { label: string }
  /** @preserve */
  "dashboard.usage.personal.activity.search": { placeholder: string; disabled: boolean }
  /** @preserve */
  "dashboard.usage.personal.activity.loading": { label: string }
  /** @preserve */
  "dashboard.usage.personal.activity.older": { label: string; disabled: boolean }
  /** @preserve */
  "dashboard.usage.personal.history.heading": { label: string }
  "dashboard.usage.personal.history.chartHeading": { label: string }
  /** @preserve */
  "dashboard.usage.personal.history.metric": { metric: "tokens" | "cost"; selected: boolean }
  /** @preserve */
  "dashboard.usage.personal.history.chart": { metric: "tokens" | "cost"; loading: boolean }
  /** @preserve */
  "dashboard.usage.personal.catalog.heading": { label: string }
  /** @preserve */
  "dashboard.usage.personal.catalog.loading": { label: string }
  /** @preserve */
  "dashboard.usage.gateway.heading": { label: string }
  /** @preserve */
  "dashboard.usage.gateway.loading": { label: string }
  /** @preserve */
  "dashboard.usage.gateway.tokens": { label: string; selected: boolean }
  /** @preserve */
  "dashboard.usage.gateway.cost": { label: string; selected: boolean }
  /** @preserve */
  "dashboard.usage.gateway.group": { label: string; group: "model" | "team" | "person" }
  /** @preserve */
  "dashboard.usage.gateway.filter": { label: string; Icon: Glyph; disabled: boolean }
  /** @preserve */
  "dashboard.usage.gateway.search": { placeholder: string }
  /** @preserve */
  "dashboard.usage.gateway.chartLoading": { label: string }
  /** @preserve */
  "dashboard.usage.gateway.chart": { group: "model" | "team" | "person"; metric: "tokens" | "cost" }
  /** @preserve */
  "dashboard.usage.gateway.people": { title: string }
  /** @preserve */
  "dashboard.usage.gateway.models": { title: string }
  /** @preserve */
  "dashboard.usage.gateway.limitsHeading": { label: string }
  "dashboard.usage.costGuide": { label: string }
}
