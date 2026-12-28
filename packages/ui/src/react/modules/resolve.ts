import { entryName, fromExports } from "./exports"
import type { ClientApp, Decisions, Page, SidebarItem, ViewState, VoiceChange } from "./contract"

export type PublicNode = {
  id: string
  owner: string
  order: number
  visible: boolean
  props: Record<string, string>
  owners: Record<string, string>
  displaced: Record<string, string>
  children: PublicNode[]
}
export type Choice = {
  target: string
  candidates: { owner: string; value: string; visible: boolean }[]
  selected: string
  conflict: boolean
}
type Property = keyof Omit<VoiceChange, "when">
type Value = NonNullable<VoiceChange[Property]>
type Offer = { owner: string; visible: boolean; value: Value; apply(target: VoiceChange): void }
type Row<T> = { node: PublicNode; source: string; item: T }

const native = "openwork"
const validId = /^[a-z][a-z0-9-]{0,63}$/
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0
const order = <T>(a: Row<T>, b: Row<T>) => a.node.order - b.node.order || compare(a.node.id, b.node.id)
const describe = (value: Value) => typeof value === "string" ? value : "source"
export function node(id: string, owner: string, index: number, visible: boolean, props: Record<string, string>, children: PublicNode[] = []): PublicNode {
  return { id, owner, order: index, visible, props, owners: Object.fromEntries(Object.keys(props).map(key => [key, owner])), displaced: {}, children }
}
function part(value: string) {
  if (!validId.test(value)) throw new Error("Use a short lowercase name with optional digits and hyphens.")
  return value
}
function rank(value: number | undefined, fallback: number) {
  if (value === undefined) return fallback
  if (!Number.isSafeInteger(value)) throw new Error("Order must be a whole number.")
  return value
}
export function pagePath(workspaceId: string, app: ClientApp, owner: string, page: string) {
  const root = "/workspace/" + encodeURIComponent(workspaceId) + "/modules/"
  return root + [app.id, app.version, ...owner.split("/"), page].map(encodeURIComponent).join("/")
}

export function compose(app: ClientApp, state: ViewState, changes: Partial<Decisions> = app.defaults ?? {}) {
  const sidebar: Row<SidebarItem>[] = []
  const pages: Row<Page>[] = []
  const offers = new Map<string, Offer[]>()
  const choices: Choice[] = []
  const features: { id: string; enabled: boolean; title?: string; error?: string }[] = []
  const mic = node("composer.button.voice", native, 0, true, {
    icon: "mic", label: "Dictate message", action: "dictation.toggle", render: "Microphone",
  })
  const session = node("sidebar.newSession", native, 0, true, { label: state.newSessionLabel ?? "New task", icon: "SquarePen" })
  const sources = [...app.sources].sort((a, b) => compare(a.id, b.id))
  for (const source of sources) {
    if (source.failed) {
      features.push({ id: source.id + "/main", enabled: false, error: "This source failed to load. Ask your administrator to review it." })
      continue
    }
    const groups = Object.entries(source.features)
    if (source.exports) {
      try {
        if ("main" in source.features) throw new Error("Choose a unique feature name beside the named exports.")
        groups.push(["main", fromExports(source.exports, state, state.services?.[source.id] ?? [])])
      } catch {
        features.push({ id: source.id + "/main", enabled: !changes.disabled?.includes(source.id + "/main"), error: "The named exports failed to resolve." })
      }
    }
    for (const [key, feature] of groups.sort(([a], [b]) => compare(a, b))) {
      const owner = source.id + "/" + key
      const enabled = !changes.disabled?.includes(owner)
      try {
        part(key)
        const visible = (entry: { when?: (state: ViewState) => boolean }) => enabled && (!entry.when || entry.when(state) === true)
        const content = Object.entries(feature.content ?? {}).map(([name, item]) => {
          const path = pagePath(state.workspaceId, app, owner, part(name))
          return {
            source: source.id, item,
            node: node("content/" + owner + "/" + name, owner, rank(item.order, 0), visible(item), { label: item.label, path, render: entryName(item.render) }),
          }
        })
        const items: readonly SidebarItem[] = !feature.sidebar ? [] : Array.isArray(feature.sidebar) ? feature.sidebar : [feature.sidebar]
        const ids = new Set<string>()
        const additions = items.map((item, index) => {
          const name = item.id ? part(item.id) : String(index)
          if (ids.has(name)) throw new Error("Duplicate sidebar item.")
          ids.add(name)
          const props: Record<string, string> = { label: item.label }
          let shown = visible(item)
          if (item.icon) props.icon = describe(item.icon)
          if (item.render) props.render = entryName(item.render)
          else if (item.action) props.action = "source"
          else if (typeof item.link === "string") {
            if (/^https:\/\//.test(item.link) || /^\/(?![\/\\])/.test(item.link)) props.link = item.link
            else {
              const page = content.find(row => row.node.props.path === pagePath(state.workspaceId, app, owner, item.link))
              if (!page) throw new Error("Unknown page in this feature.")
              props.link = page.node.props.path
              shown = shown && page.node.visible
            }
          } else throw new Error("Give the sidebar item a link, action or component.")
          return { source: source.id, item, node: node("sidebar.top/" + owner + "/" + name, owner, rank(item.order, index), shown, props) }
        })
        const patches: [string, Offer][] = []
        function patch(target: PublicNode, entry?: VoiceChange) {
          if (!entry) return
          const shown = visible(entry)
          function offer<K extends Property>(prop: K, value: VoiceChange[K]) {
            if (value === undefined || !(prop in target.props)) return
            patches.push([target.id + "." + prop, {
              owner, visible: shown, value,
              apply(result) { result[prop] = value },
            }])
          }
          offer("icon", entry.icon)
          offer("label", entry.label)
          offer("action", entry.action)
          offer("render", entry.render)
        }
        patch(mic, feature.microphone)
        patch(session, feature.newSession)
        for (const [target, offer] of patches) offers.set(target, [...(offers.get(target) ?? []), offer])
        sidebar.push(...additions)
        pages.push(...content)
        const title = feature.title ?? (key === "main" ? source.name : undefined)
        features.push({ id: owner, enabled, ...(title && { title }) })
      } catch (error) {
        features.push({ id: owner, enabled, error: error instanceof Error ? error.message : "Invalid feature." })
      }
    }
  }
  function merge(target: PublicNode) {
    const overrides: VoiceChange = {}
    for (const prop of Object.keys(target.props)) {
      const key = target.id + "." + prop
      const options = offers.get(key)
      if (!options) continue
      const active = options.filter(item => item.visible)
      const requested = changes.choose?.[key]
      const chosen = requested ? active.find(item => item.owner === requested) : active.length === 1 ? active[0] : undefined
      choices.push({
        target: key, candidates: options.map(({ owner, visible, value }) => ({ owner, visible, value: describe(value) })),
        selected: chosen?.owner ?? native, conflict: active.length > 1 && !chosen && requested !== native,
      })
      if (!chosen) continue
      target.displaced[prop] = target.props[prop]
      target.props[prop] = prop === "render" ? entryName(chosen.value) : describe(chosen.value)
      target.owners[prop] = chosen.owner
      if (prop === "render") target.owner = chosen.owner
      chosen.apply(overrides)
    }
    return overrides
  }
  const microphone = merge(mic)
  const newSession = merge(session)
  const tree = node("app", native, 0, true, { id: app.id, version: app.version, name: app.name }, [
    node("sidebar", native, 0, true, {}, [session, node("sidebar.top", native, 1, true, {}, sidebar.sort(order).map(row => row.node))]),
    node("content", native, 1, true, {}, pages.sort(order).map(row => row.node)),
    node("composer", native, 2, true, {}, [mic]),
  ])
  const report = {
    tree, features, choices, state,
    sources: sources.map(({ id, name, version, digest, files, entry, permissions }) => ({ id, name, version, digest, files, entry, permissions })),
  }
  return { microphone, newSession, sidebar, pages, report }
}
export type Composition = ReturnType<typeof compose>

export function diff(before: PublicNode, after: PublicNode) {
  function rows(root: PublicNode) {
    const result = new Map<string, string>()
    function visit({ id, props, visible, owner, order, children, owners }: PublicNode) {
      result.set(id, JSON.stringify({ visible, order, owner }))
      for (const [prop, value] of Object.entries(props)) result.set(id + "." + prop, owners[prop] + " / " + value)
      children.forEach(visit)
    }
    visit(root)
    return result
  }
  const a = rows(before), b = rows(after)
  return [...new Set([...a.keys(), ...b.keys()])].sort(compare).flatMap(target => a.get(target) === b.get(target)
    ? [] : [{ target, before: a.get(target) ?? null, after: b.get(target) ?? null }])
}
