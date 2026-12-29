import type { ComponentType } from "react"
import type { Decisions, Icon, ViewState } from "./contract"
import { partDefinitions } from "./parts.generated"
import { node, type Choice, type ItemDecision, type PublicNode } from "./public-node"
import type { PartAction } from "./part-contract"

type Definition = {
  fields: readonly string[]
  preserve: boolean
  options?: Readonly<Record<string, readonly (string | boolean)[]>>
}
const definitions: Readonly<Record<string, Definition>> = partDefinitions
const paths = Object.keys(definitions)
const branches = new Set(paths.flatMap(path => {
  const keys = path.split(".")
  return keys.map((_, index) => keys.slice(0, index + 1).join("."))
}))
const roleOrder = new Map([...branches].map((path, index) => [path, index]))
const builtins = new Set(["sidebar", "content", "composer", "artifacts", "library"])
const native = "openwork"
const names = new Set(["map", "notebook", "mic", "waveform", "add"])
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value)
const componentSymbols = new Set(["react.forward_ref", "react.memo", "react.lazy"].map(key => Symbol.for(key)))
export const component = (value: unknown): value is ComponentType<object> =>
  typeof value === "function" || (record(value) && typeof value.$$typeof === "symbol" && componentSymbols.has(value.$$typeof))
const ordering = (n: unknown, fallback = 0) => {
  if (n === undefined) return fallback
  if (typeof n !== "number" || !Number.isSafeInteger(n)) throw new Error("Invalid contribution order.")
  return n
}

export type PartOffer = {
  path: string
  field: string
  owner: string
  id: string
  active: boolean
  value: unknown
  order: number
}
export type PartElement = { id: string; owner: string; render: ComponentType<object> }
export type ResolvedPart = {
  props: Record<string, string | boolean>
  render?: PartElement
  icon?: Icon
  action?: PartAction
  before: PartElement[]
  after: PartElement[]
  wrap: PartElement[]
  node: PublicNode
}
export type PartPlan = ReadonlyMap<string, ResolvedPart>

const isAction = (value: unknown): value is PartAction => typeof value === "function"
const isIcon = (value: unknown): value is Icon => component(value) || typeof value === "string" && names.has(value)
export function validPartValue(field: string, value: unknown) {
  if (field === "render" || field === "wrap") return component(value)
  if (field === "action") return isAction(value)
  if (field === "icon") return isIcon(value)
  if (field === "compact" || field === "visible") return typeof value === "boolean"
  return typeof value === "string" && value.length <= 256 && value.trim().length > 0
}

export function collectParts(ui: unknown, owner: string, enabled: boolean, state: ViewState): PartOffer[] {
  const offers: PartOffer[] = []
  if (ui === undefined) return offers
  const condition = (value: unknown, active: boolean) => {
    if (value === undefined) return active
    if (typeof value !== "function") throw new Error("Invalid condition.")
    return active && value(state) === true
  }
  function visit(path: string, branch: unknown, active: boolean) {
    if (!record(branch) || (path && !branches.has(path))) throw new Error("Unknown public path.")
    const visible = condition(branch.when, active)
    const order = ordering(branch.order)
    const def = Object.hasOwn(definitions, path) ? definitions[path] : undefined
    for (const [field, value] of Object.entries(branch)) {
      if (value === undefined || field === "when" || field === "order") continue
      const full = path ? path + "." + field : field
      if (branches.has(full)) {
        visit(full, value, visible)
        continue
      }
      if (!def) throw new Error("Unknown public part.")
      const prefix = path + "/" + owner + "/" + field
      if (field === "before" || field === "after") {
        if (!Array.isArray(value) || value.length > 64) throw new Error("Expected an array of additions.")
        const seen = new Set<string>()
        value.forEach((item, index) => {
          if (item === false || item == null) return
          if (!record(item) || typeof item.id !== "string" || !/^[a-z][a-z0-9-]{0,63}$/.test(item.id)
            || seen.has(item.id) || !component(item.render)
            || Object.keys(item).some(key => !["id", "render", "when", "order"].includes(key))) throw new Error("Invalid addition.")
          seen.add(item.id)
          offers.push({ path, field, owner, id: prefix + "/" + item.id, active: condition(item.when, visible),
            value: item.render, order: ordering(item.order, index) })
        })
      } else {
        const supports = def.fields.includes(field) || !def.preserve && (field === "render" || field === "wrap")
        const options = def.options?.[field]
        const valid = options ? options.some(option => value === option) : validPartValue(field, value)
        if (!supports || !valid) throw new Error("Unsupported property.")
        offers.push({ path, field, owner, id: prefix, active: visible, order, value })
      }
    }
  }
  visit("", ui, enabled)
  return offers
}

function describe(value: unknown) {
  return typeof value === "string" || typeof value === "boolean" ? String(value) : "source"
}

export function isBranch(path: string) {
  return branches.has(path) && path !== "app" && path !== "sidebar" && path !== "composer"
}

export function defaultProperty(target: string) {
  const index = target.lastIndexOf(".")
  const path = target.slice(0, index), name = target.slice(index + 1)
  if (index < 0 || !Object.hasOwn(definitions, path)) return null
  return name === "render" || definitions[path].fields.includes(name) ? native + " / native" : null
}

export function nativeDisplay(path: string, value: object) {
  const def = definitions[path]
  const compact = def?.fields.includes("compact") && "compact" in value ? value.compact : undefined
  if (!def?.options && typeof compact !== "boolean") return
  const display: Record<string, string | boolean> = {}
  if (typeof compact === "boolean") display.compact = compact
  for (const [name, options] of Object.entries(def.options ?? {})) {
    const current: unknown = Reflect.get(value, name)
    const selected = options.find(item => item === current)
    if (selected !== undefined) display[name] = selected
  }
  return Object.freeze(display)
}

function baseNode(path: string, index: number) {
  const def = definitions[path]
  const fields = def ? [...def.fields, "render"] : []
  return node(path, native, index, true, Object.fromEntries(fields.map(field => [field, "native"])))
}

export function resolveParts(offers: PartOffer[], changes: Partial<Decisions>, choices: Choice[], items: ItemDecision[]): PartPlan {
  const groups = new Map<string, PartOffer[]>()
  for (const offer of offers) {
    const group = groups.get(offer.path) ?? []
    group.push(offer)
    groups.set(offer.path, group)
  }
  const plan = new Map<string, ResolvedPart>()
  for (const path of [...groups.keys()].sort()) {
    const all = groups.get(path) ?? []
    const identity = baseNode(path, 0)
    const part: ResolvedPart = { node: identity, props: {}, before: [], after: [], wrap: [] }
    const positions = ["before", "wrap", "after"]
    const fields = [...new Set(all.map(item => item.field))].sort((a, b) =>
      positions.indexOf(a) - positions.indexOf(b) || compare(a, b))
    for (const field of fields) {
      const candidates = all.filter(o => o.field === field).sort((a, b) => a.order - b.order || compare(a.id, b.id))
      if (field === "before" || field === "after" || field === "wrap") {
        for (const { id, owner, value, active, order } of candidates) {
          const enabled = !changes.disabled?.includes(id)
          const visible = active && enabled
          items.push({ id, owner, enabled, target: path, label: field === "wrap" ? "Wrapper" : id.split("/").at(-1) ?? field })
          if (visible && component(value)) part[field].push({ id, owner, render: value })
          identity.children.push(node(id, owner, order, visible, { position: field, render: "source" }))
        }
        continue
      }
      const target = path + "." + field
      const current = candidates.filter(c => c.active)
      const pin = changes.choose?.[target]
      const chosen = pin ? current.find(c => c.owner === pin) : current.length === 1 ? current[0] : undefined
      choices.push({
        target, candidates: candidates.map(c => ({ owner: c.owner, value: describe(c.value), visible: c.active })),
        selected: chosen?.owner ?? native, conflict: current.length > 1 && !chosen && pin !== native,
      })
      if (!chosen) continue
      const { id, value, owner } = chosen
      identity.displaced[field] = identity.props[field]
      identity.props[field] = describe(value)
      identity.owners[field] = owner
      if (field === "render" && component(value)) {
        identity.owner = owner
        part.render = { id, owner, render: value }
      } else if (field === "action" && isAction(value)) part.action = value
      else if (field === "icon" && isIcon(value)) part.icon = value
      else if (definitions[path].options?.[field] && (typeof value === "boolean" || typeof value === "string")) part.props[field] = value
      else if (field === "compact" && typeof value === "boolean") part.props.compact = value
      else if (field === "visible" && typeof value === "boolean") identity.visible = value
      else if ((field === "title" || field === "label" || field === "placeholder") && typeof value === "string") part.props[field] = value
    }
    plan.set(path, part)
  }
  return plan
}

function orderRoles(parent: PublicNode) {
  const roles = parent.children.filter(child => !child.id.includes("/"))
  if (roles.length) {
    const priority = (id: string) => builtins.has(id) ? -1 : roleOrder.get(id) ?? -1
    roles.sort((left, right) => priority(left.id) - priority(right.id))
    for (const [order, role] of roles.entries()) {
      role.order = order
      orderRoles(role)
    }
    const entries = parent.children.filter(child => child.id.includes("/"))
    const early = (child: PublicNode) => child.props.position === "before" || child.props.position === "wrap"
    parent.children = [...entries.filter(early), ...roles, ...entries.filter(child => !early(child))]
  }
}

/** Materialize configured paths for preview and include unchanged host paths for inspection. */
export function attachParts(tree: PublicNode, plan: PartPlan, includeDefaults = false) {
  for (const path of includeDefaults ? paths : plan.keys()) {
    const segments = path.split(".")
    let parent = tree
    let id = ""
    for (const segment of segments) {
      id = id ? id + "." + segment : segment
      let child = id === "app" ? tree : parent.children.find(n => n.id === id)
      if (!child) {
        child = baseNode(id, parent.children.length)
        parent.children.push(child)
      }
      parent = child
    }
    const change = plan.get(path)?.node
    if (!change) continue
    for (const [key, value] of Object.entries(change.props)) {
      if (change.owners[key] === native && Object.hasOwn(parent.props, key)) continue
      if (key in change.displaced && (parent.owners[key] !== change.owners[key] || !Object.hasOwn(parent.displaced, key))) {
        parent.displaced[key] = parent.props[key] ?? change.displaced[key]
      }
      parent.props[key] = value
      parent.owners[key] = change.owners[key]
    }
    if (change.owner !== native) parent.owner = change.owner
    if (!change.visible) parent.visible = false
    for (const addition of change.children) {
      if (!parent.children.some(n => n.id === addition.id)) parent.children.push(structuredClone(addition))
    }
  }
  if (includeDefaults) orderRoles(tree)
  return tree
}
