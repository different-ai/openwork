import type { ComponentType } from "react"
import type { Feature, Page, PageProps, SidebarItem, ViewState, MicrophoneProps, VoiceChange, Icon } from "./contract"

type Render = ComponentType<PageProps>
type TopItem = SidebarItem | Render | (
  { id?: string; order?: number; icon?: Icon; when?: (state: ViewState) => boolean } & (
    | { label: string; href: string }
    | { render: Render; label?: string }
  )
)
type Sidebar = { top?: TopItem | readonly (TopItem | false | undefined | null)[]; newSession?: Feature["newSession"] }
type Composer = { microphone?: VoiceChange | ComponentType<MicrophoneProps> }
type Content = Record<string, Page | Render>
export type UIState = ViewState & {
  session: { recording: boolean }
  user: { can(action: string): boolean }
}
type Dynamic<T> = T | ((state: UIState) => T | null)
export type ClientExports = {
  sidebar?: Dynamic<Sidebar>
  composer?: Dynamic<Composer>
  content?: Dynamic<Content>
}

function isComponent<Props>(item: object): item is ComponentType<Props> {
  return typeof item === "function" || "$$typeof" in item
}
function item(entry: TopItem): SidebarItem {
  if (isComponent<PageProps>(entry)) return { render: entry, label: entryName(entry) }
  if ("href" in entry) return { ...entry, link: entry.href.startsWith("@") ? entry.href.slice(1) : entry.href }
  if (entry.render) return { ...entry, render: entry.render, label: entry.label ?? entryName(entry.render) }
  return entry
}
export function entryName(value: unknown) {
  if (value && (typeof value === "function" || typeof value === "object")) {
    if ("displayName" in value && typeof value.displayName === "string") return value.displayName
    if ("name" in value && typeof value.name === "string" && value.name) return value.name
  }
  return "Component"
}

export function fromExports(source: ClientExports, state: ViewState, actions: readonly string[]): Feature {
  const context = { ...state, session: { recording: state.recording }, user: { can: (action: string) => actions.includes(action) } }
  const sidebar = typeof source.sidebar === "function" ? source.sidebar(context) : source.sidebar
  const content = typeof source.content === "function" ? source.content(context) : source.content
  const composer = typeof source.composer === "function" ? source.composer(context) : source.composer
  const microphone = composer?.microphone
  const top = sidebar?.top
  const items: readonly (TopItem | false | null | undefined)[] = Array.isArray(top) ? top : top ? [top] : []
  const additions = items.flatMap(entry => entry ? [item(entry)] : [])
  const pages = Object.entries(content ?? {}).map(([key, value]) => {
    const name = key.startsWith("@") ? key.slice(1) : key
    const label = additions.find(entry => entry.link === name)?.label ?? name
    return [name, isComponent<PageProps>(value) ? { label, render: value } : value] as const
  })
  if (new Set(pages.map(([name]) => name)).size !== pages.length) throw new Error("Duplicate page name.")
  return {
    sidebar: additions,
    newSession: sidebar?.newSession,
    content: Object.fromEntries(pages),
    microphone: microphone && isComponent<MicrophoneProps>(microphone) ? { render: microphone } : microphone,
  }
}
