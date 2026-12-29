import { entryName, normalizeFeature } from "./exports"
import type { ClientApp, Decisions, Page, SidebarItem, ViewState, VoiceChange } from "./contract"

import { node, type PublicNode, type Choice, type ItemDecision } from "./public-node"
import { collectParts, resolveParts, attachParts, defaultProperty, isBranch, validPartValue, type PartOffer } from "./part-plan"
export { node, type PublicNode, type Choice, type ItemDecision } from "./public-node"
type Property = keyof Omit<VoiceChange, "when">
type Value = NonNullable<VoiceChange[Property]>
type Offer = { owner: string; visible: boolean; value: Value; apply(target: VoiceChange): void }
type Row<T> = { node: PublicNode; source: string; item: T }

const native = "openwork"
const validId = /^[a-z][a-z0-9-]{0,63}$/
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0
const order = <T>(a: Row<T>, b: Row<T>) => a.node.order - b.node.order || compare(a.node.id, b.node.id)
const describe = (value: Value) => typeof value === "string" ? value : "source"
function part(value: string) {
  if (!validId.test(value)) throw new Error("Use a short lowercase name with optional digits and hyphens.")
  return value
}
function publicLink(raw: string) {
  if (raw.length > 2048 || /[\u0000-\u001f\u007f\\]/.test(raw)) throw new Error("Invalid link.")
  if (raw.startsWith("https://")) {
    const target = new URL(raw)
    if (target.username || target.password) throw new Error("Invalid link.")
    return target.origin
  }
  if (raw.startsWith("/") && !raw.startsWith("//")) return raw.split(/[?#]/, 1)[0]
  return null
}
function sidebarId(item: SidebarItem) {
  if (item.id !== undefined) return part(item.id)
  const source = item.link ? "link:" + item.link : (item.action ? "action:" : "view:") + item.label
  let value = 0
  for (let i = 0; i < source.length; i++) value = (Math.imul(value, 31) + source.charCodeAt(i)) | 0
  return "~" + (value >>> 0).toString(36)
}
function rank(value: number | undefined, fallback: number) {
  if (value === undefined) return fallback
  if (!Number.isSafeInteger(value)) throw new Error("Order must be a whole number.")
  return value
}
export function pagePath(workspaceId: string, app: ClientApp, owner: string, page: string) {
  const root = workspaceId ? "/workspace/" + encodeURIComponent(workspaceId) + "/modules/" : "/session?openwork-module="
  return root + [app.id, app.version, ...owner.split("/"), page].map(encodeURIComponent).join("/")
}

function snapshot(input: ViewState): ViewState {
  const { app, workspaceId, recording, newSessionLabel, activePage, services } = input
  const grants = services && Object.fromEntries(Object.entries(services).map(([key, values]) => {
    const entries = [...values]
    Object.freeze(entries)
    return [key, entries]
  }))
  return Object.freeze({
    app: Object.freeze({ id: app.id, version: app.version, name: app.name }), workspaceId, recording,
    ...(newSessionLabel !== undefined && { newSessionLabel }), ...(activePage !== undefined && { activePage }),
    ...(grants && { services: Object.freeze(grants) }),
  })
}

export function compose(app: ClientApp, input: ViewState, changes: Partial<Decisions> = app.defaults ?? {}) {
  const state = snapshot(input)
  const sidebar: Row<SidebarItem>[] = []
  const pages: Row<Page>[] = []
  const offers = new Map<string, Offer[]>()
  const choices: Choice[] = []
  const partOffers: PartOffer[] = []
  const decisions: ItemDecision[] = []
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
      const index = groups.findIndex(([name]) => name === "main")
      if (index >= 0) {
        groups.splice(index, 1)
        const id = source.id + "/main"
        features.push({ id, enabled: !changes.disabled?.includes(id), error: "Named exports and a main feature use the same name. Rename the feature." })
      } else groups.push(["main", { ui: source.exports }])
    }
    const grants = state.services?.[source.id] ?? []
    const scoped = state.services ? Object.freeze({ ...state, services: Object.freeze({ [source.id]: grants }) }) : state
    for (const [key, group] of groups.sort(([a], [b]) => compare(a, b))) {
      const owner = source.id + "/" + key
      const enabled = !changes.disabled?.includes(owner)
      try {
        part(key)
        const eligible = enabled && (!group.when || group.when(scoped) === true)
        const feature = normalizeFeature(group, scoped, grants, eligible, !!source.exports && key === "main" && group.ui === source.exports)
        const visible = (entry: { when?: (state: ViewState) => boolean }) => eligible && (!entry.when || entry.when(scoped) === true)
        if (feature.title !== undefined && !validPartValue("title", feature.title)) throw new Error("Invalid feature title.")
        const content = Object.entries(feature.content ?? {}).map(([name, item]) => {
          if (!validPartValue("label", item.label) || !validPartValue("render", item.render)) throw new Error("Invalid page.")
          const path = pagePath(state.workspaceId, app, owner, part(name))
          const id = "content/" + owner + "/" + name
          return {
            source: source.id, item,
            node: node(id, owner, rank(item.order, 0), visible(item) && !changes.disabled?.includes(id), { label: item.label, path, render: entryName(item.render) }),
          }
        })
        const items: readonly SidebarItem[] = !feature.sidebar ? [] : Array.isArray(feature.sidebar) ? feature.sidebar : [feature.sidebar]
        const ids = new Set<string>()
        const additions = items.map((item, index) => {
          if (!validPartValue("label", item.label) || (item.icon !== undefined && !validPartValue("icon", item.icon)) ||
            [item.render, item.action, item.link].filter(value => value !== undefined).length !== 1 ||
            (item.render !== undefined && !validPartValue("render", item.render)) ||
            (item.action !== undefined && !validPartValue("action", item.action))) throw new Error("Invalid sidebar item.")
          const name = sidebarId(item)
          if (ids.has(name)) throw new Error("Duplicate sidebar item.")
          ids.add(name)
          const props: Record<string, string> = { label: item.label }
          let shown = visible(item) && !changes.disabled?.includes("sidebar.top/" + owner + "/" + name)
          if (item.icon) props.icon = describe(item.icon)
          if (item.render) props.render = entryName(item.render)
          else if (item.action) props.action = "source"
          else if (typeof item.link === "string") {
            const target = publicLink(item.link)
            if (target) props.link = target
            else {
              const path = pagePath(state.workspaceId, app, owner, part(item.link))
              const page = content.find(row => row.node.props.path === path)
              if (!page && shown) throw new Error("Unknown page in this feature.")
              props.link = path
              shown = shown && !!page?.node.visible
            }
          } else throw new Error("Give the sidebar item a link, action or component.")
          return { source: source.id, item, node: node("sidebar.top/" + owner + "/" + name, owner, rank(item.order, index), shown, props) }
        })
        const patches: [string, Offer][] = []
        function patch(target: PublicNode, entry?: VoiceChange) {
          if (entry === undefined) return
          if (!entry || typeof entry !== "object" || Array.isArray(entry) ||
            Object.keys(entry).some(key => key !== "when" && !Object.hasOwn(target.props, key))) throw new Error("Invalid override.")
          const shown = visible(entry)
          function offer<K extends Property>(prop: K, value: VoiceChange[K]) {
            if (value === undefined || !(prop in target.props)) return
            if (!validPartValue(prop, value)) throw new Error("Invalid property.")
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
        const nested = collectParts(feature.ui, owner, eligible, scoped)
        const title = feature.title ?? (key === "main" ? source.name : undefined)
        partOffers.push(...nested)
        for (const { node } of [...additions, ...content]) {
          decisions.push({ id: node.id, owner, target: node.id.split("/")[0], label: node.props.label, enabled: !changes.disabled?.includes(node.id) })
        }
        for (const [target, offer] of patches) offers.set(target, [...(offers.get(target) ?? []), offer])
        sidebar.push(...additions)
        pages.push(...content)
        features.push({ id: owner, enabled, ...(title && { title }) })
      } catch {
        features.push({ id: owner, enabled, error: "Review this feature’s public paths, conditions, and item IDs." })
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
  const parts = resolveParts(partOffers, changes, choices, decisions)
  attachParts(tree, parts)
  const report = {
    tree, features, choices, state, items: decisions,
    sources: sources.map(({ id, name, version, digest, files, entry, permissions }) => ({ id, name, version, digest, files, entry, permissions })),
  }
  return { microphone, newSession, sidebar, pages, parts, report }
}
export type Composition = ReturnType<typeof compose>

export function diff(before: PublicNode, after: PublicNode) {
  function rows(root: PublicNode) {
    const result = new Map<string, string>()
    function visit({ id, props, visible, owner, order, children, owners }: PublicNode) {
      if (!isBranch(id)) result.set(id, JSON.stringify({ visible, order, owner }))
      for (const [prop, value] of Object.entries(props)) result.set(id + "." + prop, owners[prop] + " / " + value)
      children.forEach(visit)
    }
    visit(root)
    return result
  }
  const a = rows(before), b = rows(after)
  return [...new Set([...a.keys(), ...b.keys()])].sort(compare).flatMap(target => {
    const previous = a.get(target) ?? defaultProperty(target)
    const next = b.get(target) ?? defaultProperty(target)
    return previous === next ? [] : [{ target, before: previous, after: next }]
  })
}
