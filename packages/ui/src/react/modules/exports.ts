import type { ComponentType } from "react"
import { component } from "./part-plan"
import { partDefinitions, type UI as SurfaceTree } from "./parts.generated"
import type { Feature, NewSessionChange, Page, PageProps, SidebarItem, ViewState, MicrophoneProps, VoiceChange, Icon } from "./contract"

type Render = ComponentType<PageProps>
type TopItem = SidebarItem | Render | (
  { id?: string; order?: number; icon?: Icon; when?: (state: ViewState) => boolean } & (
    | { label: string; href: string }
    | { render: Render; label?: string }
  )
)
type Sidebar = { top?: TopItem | readonly (TopItem | false | undefined | null)[]; newSession?: NewSessionChange }
type Composer = { microphone?: VoiceChange | ComponentType<MicrophoneProps> }
type Content = Record<string, Page | Render>
type Service = string | ((...args: never[]) => Promise<unknown>)

function available(service: Service, allowed: readonly string[]) {
  if (typeof service === "string") return allowed.includes(service)
  const action: unknown = Object.getOwnPropertyDescriptor(service, Symbol.for("@openwork/module-host/action/1"))?.value
  return typeof action === "string" && allowed.includes(action)
}

export type UIState = ViewState & {
  session: { recording: boolean }
  user: { can(action: Service): boolean }
}
type Dynamic<T> = T | ((state: UIState) => T | null)
export type UI = SurfaceTree & {
  sidebar?: Sidebar
  composer?: Composer
  content?: Content
}
export type ClientExports = { [K in keyof UI]?: Dynamic<NonNullable<UI[K]>> }
const roots = new Set(Object.keys(partDefinitions).map(key => key.split(".")[0]))

function isComponent<Props>(item: object): item is ComponentType<Props> {
  return component(item)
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

type Normalized = Omit<Feature, "ui"> & { ui?: SurfaceTree }

function fromExports(source: ClientExports, state: ViewState, actions: readonly string[], enabled: boolean): Normalized {
  const context = Object.freeze({
    ...state, session: Object.freeze({ recording: state.recording }),
    user: Object.freeze({ can: (action: Service) => available(action, actions) }),
  })
  const sidebar = typeof source.sidebar === "function" ? enabled && source.sidebar(context) || null : source.sidebar
  const content = typeof source.content === "function" ? enabled && source.content(context) || null : source.content
  const composer = typeof source.composer === "function" ? enabled && source.composer(context) || null : source.composer
  const ui: Record<string, unknown> = {}
  for (const key of roots) {
    if (key === "sidebar" || key === "composer") continue
    const value = Object.getOwnPropertyDescriptor(source, key) ? Reflect.get(source, key) : undefined
    const branch = typeof value === "function" ? enabled && value(context) || null : value
    if (branch != null) ui[key] = branch
  }
  const sidebarActive = enabled && (!sidebar?.when || sidebar.when(state) === true)
  const composerActive = enabled && (!composer?.when || composer.when(state) === true)
  if (sidebar) {
    const { top, newSession, ...rest } = sidebar
    if (Object.keys(rest).length) ui.sidebar = { ...rest, when: () => sidebarActive }
  }
  if (composer) {
    const { microphone, ...rest } = composer
    if (Object.keys(rest).length) ui.composer = { ...rest, when: () => composerActive }
  }
  const voice = composer?.microphone
  const microphone = voice && isComponent<MicrophoneProps>(voice) ? { render: voice } : voice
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
    ui,
    sidebar: sidebarActive ? additions : additions.map(entry => ({ ...entry, when: () => false })),
    newSession: sidebarActive || !sidebar?.newSession ? sidebar?.newSession : { ...sidebar.newSession, when: () => false },
    content: Object.fromEntries(pages),
    microphone: composerActive || !microphone ? microphone : { ...microphone, when: () => false },
  }
}

export function normalizeFeature(input: Feature, state: ViewState, actions: readonly string[], enabled: boolean, named: boolean): Normalized {
  if (!input || typeof input !== "object" || Array.isArray(input) ||
    Object.keys(input).some(key => !["ui", "title", "when", "sidebar", "content", "microphone", "newSession"].includes(key))) {
    throw new Error("Invalid feature.")
  }
  const { ui, ...other } = input
  if (ui === undefined) return other
  if (!ui || typeof ui !== "object" || Array.isArray(ui)) throw new Error("Invalid public UI.")
  if (!named && Object.keys(ui).some(key => !roots.has(key) && key !== "content")) throw new Error("Unknown UI root.")
  const nested = fromExports(ui, state, actions, enabled)
  if (other.sidebar && Array.isArray(nested.sidebar) && nested.sidebar.length ||
    other.content && Object.keys(nested.content ?? {}).length ||
    other.microphone && nested.microphone || other.newSession && nested.newSession) {
    throw new Error("Declare a contribution only once in each feature.")
  }
  return { ...nested, ...other }
}
