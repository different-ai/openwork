import type { Glyph } from "../contract"

type Directory = "members" | "teams" | "roles"

export type Parts = {
  /** @preserve */
  "dashboard.members.teams.models.default": { disabled: boolean; team: boolean }
  /** @preserve */
  "dashboard.members.teams.models.inherit": { disabled: boolean }
  /** @preserve */
  "dashboard.members.teams.models.lock": { disabled: boolean; checked: boolean }
  /** @preserve */
  "dashboard.members.loading": { collection: Directory }
  /** @preserve */
  "dashboard.members.unavailable": { collection: Directory }
  /** @preserve */
  "dashboard.members.heading": { title: string; collection: Directory }
  /** @preserve */
  "dashboard.members.actions": { collection: Directory }
  /** @preserve */
  "dashboard.members.filter": { placeholder: string; collection: Directory; filtered: boolean }
  /** @preserve */
  "dashboard.members.pagination.previous": { label: string; disabled: boolean; invoke: () => void }
  /** @preserve */
  "dashboard.members.pagination.next": { label: string; disabled: boolean; invoke: () => void }
  "dashboard.members.joinedHeading": { label: string }
  "dashboard.members.empty": { label: string; filtered: boolean }
  /** @preserve */
  "dashboard.members.teams.create": { label: string; disabled: boolean }
  /** @preserve */
  "dashboard.members.teams.open": { label: string; Icon: Glyph }
  "dashboard.members.teams.membersHeading": { label: string }
  "dashboard.members.teams.empty": { label: string; filtered: boolean }
  /** @preserve */
  "dashboard.members.detail.back": { label: string }
  /** @preserve */
  "dashboard.members.detail.edit": { label: string; disabled: boolean }
  /** @preserve */
  "dashboard.members.detail.tabs": { selected: "role" | "overview" | "access" | "agents" | "browser" | "models" | "workbot" | "prompts" | "desktop" }
  "dashboard.members.detail.empty": { label: string }
}
