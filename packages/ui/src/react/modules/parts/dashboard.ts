import type { Glyph } from "../contract"

export type Parts = {
  /** @preserve */
  "dashboard.navigation": {}
  "dashboard.navigation.heading": { label: string }
  /** @preserve */
  "dashboard.navigation.item": { selected: boolean; locked: boolean; expanded: boolean; attention: boolean }
  "dashboard.navigation.item.name": { label: string; selected: boolean; locked: boolean }
  "dashboard.navigation.item.glyph": { Icon: Glyph; selected: boolean; locked: boolean }
  /** @preserve */
  "dashboard.navigation.item.lock": {}
  /** @preserve */
  "dashboard.navigation.item.attention": {}
  /** @preserve */
  "dashboard.navigation.item.count": {}
  "dashboard.navigation.child": { label: string; selected: boolean }
  /** @preserve */
  "dashboard.navigation.expand": { Icon: Glyph; label: string }
  /** @preserve */
  "dashboard.navigation.collapse": { Icon: Glyph; label: string }
  /** @preserve */
  "dashboard.search": {}
  "dashboard.feedback": { label: string; Icon: Glyph }
  "dashboard.docs": { label: string; Icon: Glyph }
  "dashboard.pageHeading": {}
  /** @preserve */
  "dashboard.download": {}
  /** @preserve */
  "dashboard.body": {}
}
