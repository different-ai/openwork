import type { ReactNode } from "react"
import type { Glyph } from "../contract"

export type Parts = {
  "sidebar.viewSwitch": { label: string; view: "workspaces" | "feed"; slots: { workspaces: ReactNode; feed: ReactNode } }
  "sidebar.viewSwitch.workspaces": { label: string; selected: boolean; invoke: () => void }
  "sidebar.viewSwitch.feed": { label: string; selected: boolean; invoke: () => void }
  "sidebar.projects": { count: number; searching: boolean; hasHome: boolean; slots: { header: ReactNode; list: ReactNode; groups: ReactNode; recent: ReactNode } }
  "sidebar.projects.heading": { label: string; expanded: boolean; invoke: () => void }
  "sidebar.projects.connect": { label: string; Icon: Glyph; invoke: () => void }
  "sidebar.projects.create": { label: string; Icon: Glyph; disabled: boolean; invoke: () => void }
  /** @preserve */
  "sidebar.projects.search": { placeholder: string }
  "sidebar.projects.list": { count: number; filtered: boolean }
  "sidebar.projects.empty": { label: string; Icon: Glyph; invoke: () => void }
  "sidebar.projects.noMatches": { label: string }
  "sidebar.projects.item": { kind: "group" | "folder"; selected: boolean; hasDraft: boolean; chatsOnly: boolean; Icon: Glyph; invoke: () => void }
  "sidebar.projects.item.name": { kind: "group" | "folder"; selected: boolean }
  "sidebar.projects.item.chatsOnly": { label: string }
  "sidebar.projects.item.draft": { label: string }
  /** @preserve */
  "sidebar.projects.item.menu": { kind: "group" | "folder"; selected: boolean }
  "sidebar.projects.recent": { label: string }
  /** @preserve */
  "sidebar.projects.recent.options": { label: string; Icon: Glyph; sortBy: "name" | "created" | "activity"; scheduled: "shown" | "grouped" | "hidden" }
  "sidebar.projects.groups.heading": { label: string; Icon: Glyph; expanded: boolean; count: number; invoke: () => void }
  "sidebar.projects.groups.create": { label: string; Icon: Glyph; empty: boolean; invoke: () => void }
  /** @preserve */
  "sidebar.projects.groups.naming": { kind: "create" | "rename" }
  /** @preserve */
  "sidebar.projects.groups.naming.heading": { kind: "create" | "rename"; title: string }
  /** @preserve */
  "sidebar.projects.groups.naming.name": { kind: "create" | "rename"; placeholder: string }
  /** @preserve */
  "sidebar.projects.groups.naming.cancel": { kind: "create" | "rename"; label: string }
  /** @preserve */
  "sidebar.projects.groups.naming.save": { kind: "create" | "rename"; label: string; disabled: boolean }
  "sidebar.projects.groups.item": { expanded: boolean; sourceCount: number }
  "sidebar.projects.groups.item.edit": { label: string; Icon: Glyph; invoke: () => void }
  "sidebar.projects.groups.item.empty": { label: string; Icon: Glyph; invoke: () => void }
  /** @preserve */
  "sidebar.projects.groups.item.edit.save": { label: string; disabled: boolean }
  "sidebar.workspaces.create": { label: string; Icon: Glyph; invoke: () => void }
  /** @preserve */
  "sidebar.workspaces.item": { selected: boolean; expanded: boolean; loading: boolean; error: boolean; invoke: () => void }
  "sidebar.workspaces.item.name": { selected: boolean; expanded: boolean }
  /** @preserve */
  "sidebar.workspaces.item.avatar": { selected: boolean }
  "sidebar.workspaces.item.newTask": { label: string; Icon: Glyph; selected: boolean; invoke: () => void }
  "sidebar.workspaces.item.disclosure": { label: string; Icon: Glyph; expanded: boolean; invoke: () => void }
  /** @preserve */
  "sidebar.workspaces.item.menu": { selected: boolean }
  /** @preserve */
  "sidebar.workspaces.group": { count: number; expanded: boolean; ungrouped: boolean; invoke: () => void }
  "sidebar.workspaces.group.name": { count: number; expanded: boolean; ungrouped: boolean }
  "sidebar.workspaces.showMore": { label: string; invoke: () => void }
  "sidebar.feed.newTask": { label: string; Icon: Glyph; disabled: boolean; invoke: () => void }
  /** @preserve */
  "sidebar.feed.options": { label: string; Icon: Glyph; sortBy: "activity" | "created"; groupBy: "day" | "activity" | "none" }
  "sidebar.pinned.heading": { label: string; count: number }
  "sidebar.archived.heading": { label: string; Icon: Glyph; expanded: boolean; count: number }
}
