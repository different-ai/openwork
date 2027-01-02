import {
  Component, Fragment, cloneElement, createContext, createElement, isValidElement, useCallback, useContext, useId, useMemo, useRef, useSyncExternalStore,
  type ReactNode,
} from "react"
import { componentServices, Kit, Services, type ServiceAccess, type Primitives } from "./component-scope"
import { RequiredSlots } from "./required-slots"
import { partDefinitions } from "./parts.generated"
import type { Glyph, Icon } from "./contract"
import type { PartPath, PartProps } from "./part-contract"
import { nativeDisplay, type PartElement, type PartPlan, type ResolvedPart } from "./part-plan"

function equal(left?: ResolvedPart, right?: ResolvedPart) {
  if (!left || !right) return left === right
  if (left.node.owners.icon !== right.node.owners.icon || left.node.owners.action !== right.node.owners.action ||
      left.node.visible !== right.node.visible || left.action !== right.action || left.icon !== right.icon || left.render?.id !== right.render?.id ||
      left.render?.render !== right.render?.render || JSON.stringify(left.props) !== JSON.stringify(right.props)) return false
  for (const key of ["before", "after", "wrap"] as const) {
    if (left[key].length !== right[key].length ||
        left[key].some((p, i) => p.id !== right[key][i].id || p.render !== right[key][i].render)) return false
  }
  return true
}

type Observation = {
  id: string
  active: boolean
  disabled?: boolean
  visibility?: "visible" | "hidden"
  documentOrder?: number
  nativeProps?: Readonly<Record<string, string | boolean>>
}
type Marker = { current: Element | null }
type Subscription = Observation & { element?: Marker; renderer?: Marker }
const PublicElement = createContext<((element: Element | null) => void) | undefined>(undefined)

export function usePartRef() {
  return useContext(PublicElement)
}

const empty: PartPlan = new Map()
let nextHost = 0

export function createPartHost(initial: PartPlan = empty, current: () => boolean = () => true, holdEditing?: () => () => void, access?: ServiceAccess, active?: (source: string) => boolean) {
  let nextMarker = 0
  const subscriptions = new Map<string, Set<() => void>>()
  const observations = new Map<string, Set<Subscription>>()
  const instances = new Map<string, Set<object>>()
  const inactive = new Map<string, Set<object>>()
  const failed = new Map<string, Set<object>>()
  const parts = new Map(initial)
  function observe<T extends object>(target: Map<string, Set<T>>, path: string, identity: T) {
    const existing = target.get(path) ?? new Set<T>()
    existing.add(identity)
    target.set(path, existing)
    return () => {
      existing.delete(identity)
      if (!existing.size) target.delete(path)
    }
  }
  const deferred = new Set<string>()
  const layouts = new Map<string, Set<object>>()
  const leases = new Set<object>()
  let latest = initial
  let frozen = false
  function authorized(part?: ResolvedPart) {
    if (!active || !part) return true
    const owners = [...Object.values(part.node.owners), ...part.before.map(item => item.owner),
      ...part.after.map(item => item.owner), ...part.wrap.map(item => item.owner)]
    return owners.every(owner => owner === "openwork" || active(owner.split("/")[0]))
  }
  function commit(plan: PartPlan, hold = false) {
    latest = plan
    frozen = hold
    deferred.clear()
    const changed: string[] = []
    for (const path of new Set([...parts.keys(), ...plan.keys()])) {
      const previous = parts.get(path)
      const next = plan.get(path)
      if (equal(previous, next)) continue
      if ((hold || leases.size) && layouts.has(path) && authorized(previous) && (previous?.render || next?.render || previous?.wrap.length || next?.wrap.length)) {
        deferred.add(path)
        continue
      }
      if (next) parts.set(path, next)
      else parts.delete(path)
      changed.push(path)
    }
    for (const path of changed) subscriptions.get(path)?.forEach(notify => notify())
  }
  function protect() {
    const lease = {}
    leases.add(lease)
    const release = holdEditing?.()
    return () => {
      if (!leases.delete(lease)) return
      release?.()
      if (!leases.size && deferred.size) queueMicrotask(() => {
        if (!leases.size && !frozen && deferred.size) commit(latest)
      })
    }
  }
  return {
    current, instance: ++nextHost, commit, protect, access,
    deferred: (path: string) => deferred.has(path),
    count: (path: string) => instances.get(path)?.size ?? 0,
    inactive: (path: string) => inactive.get(path)?.size ?? 0,
    errors: (path: string) => failed.get(path)?.size ?? 0,
    mount(path: string, element?: Marker) {
      const unmount = observe(instances, path, {})
      if (!element) return unmount
      const remove = observe(observations, path, { id: "part-" + ++nextMarker, active: true, element })
      return () => { remove(); unmount() }
    },
    fail: (path: string) => observe(failed, path, {}),
    read: (path: string) => parts.get(path),
    samples: (path: string, limit: number, present?: (element: Element, sample: Observation) => boolean) => {
      const rows: Observation[] = []
      for (const item of observations.get(path) ?? []) {
        if (rows.length >= limit) break
        const { element, renderer, ...sample } = item
        const target = renderer?.current ?? element?.current
        if (present && target && typeof Element !== "undefined" && target instanceof Element) {
          sample.visibility = present(target, sample) ? "visible" : "hidden"
        }
        rows.push(sample)
      }
      return rows
    },
    subscribe(path: string, fn: () => void, active = true, layout = false, sample?: Subscription) {
      const listeners = subscriptions.get(path) ?? new Set()
      listeners.add(fn)
      subscriptions.set(path, listeners)
      const unmount = observe(instances, path, {})
      const remove = sample ? observe(observations, path, sample) : undefined
      const unregister = layout ? observe(layouts, path, {}) : undefined
      const resume = active ? undefined : observe(inactive, path, {})
      return () => {
        listeners.delete(fn)
        unmount()
        resume?.()
        unregister?.()
        remove?.()
        if (!listeners.size) subscriptions.delete(path)
      }
    },
  }
}

export type PartHost = ReturnType<typeof createPartHost>
type Environment = { host: PartHost; glyph?: (icon: Icon) => Glyph; primitives?: Primitives; observedElements?: ReadonlySet<unknown> }
const Context = createContext<Environment | null>(null)
type HostProps = { environment: Environment | null; plan?: PartPlan; recording?: boolean; children: ReactNode }

export class PublicParts extends Component<HostProps> {
  componentDidMount() { this.props.environment?.host.commit(this.props.plan ?? empty, this.props.recording) }
  componentDidUpdate(previous: HostProps) {
    if (previous.plan !== this.props.plan || previous.environment !== this.props.environment || previous.recording !== this.props.recording) this.componentDidMount()
  }
  render() {
    return <Context.Provider value={this.props.environment}>
      <Kit.Provider value={this.props.environment?.primitives ?? null}>{this.props.children}</Kit.Provider>
    </Context.Provider>
  }
}

type GuardProps = { host: PartHost; id: string; owner: string; children: ReactNode; fallback?: ReactNode; renderer?: Marker }
class Guard extends Component<GuardProps, { failed: boolean }> {
  state = { failed: false }
  private release?: () => void
  private clear?: () => void
  static getDerivedStateFromError() { return { failed: true } }
  private lifetime?: AbortController
  private marker: Marker = this.props.renderer ?? { current: null }
  private measure = (element: Element | null) => { this.marker.current = element }
  private services = this.props.host.access
    ? componentServices(this.props.host.current, this.props.host.access, () => this.lifetime?.signal, this.props.owner)
    : null
  componentDidMount() {
    this.release = this.props.host.mount(this.props.id, this.props.renderer ? undefined : this.marker)
    if (this.services && !this.state.failed) this.lifetime = new AbortController()
  }
  componentDidCatch() {
    this.lifetime?.abort()
    this.clear = this.props.host.fail(this.props.id)
  }
  componentWillUnmount() { this.lifetime?.abort(); this.release?.(); this.clear?.() }
  render() {
    if (this.state.failed) return this.props.fallback ?? null
    return <Services.Provider value={this.services}>
      <PublicElement.Provider value={this.measure}>{this.props.children}</PublicElement.Provider>
    </Services.Provider>
  }
}

const renderers = new WeakMap<object, number>()
let nextRenderer = 0
function renderKey(host: PartHost, { id, render }: PartElement) {
  const known = renderers.get(render) ?? ++nextRenderer
  renderers.set(render, known)
  return [host.instance, id, known].join("|")
}

function isGlyph(value: unknown): value is Glyph {
  return typeof value === "function" || (!!value && typeof value === "object" && "$$typeof" in value)
}

function safeGlyph(env: Environment | null, part: ResolvedPart | undefined, native: unknown): Glyph | undefined {
  if (!env || !part?.icon || !isGlyph(native)) return
  if (typeof part.icon === "string") return env.glyph?.(part.icon)
  const Icon = part.icon
  const owner = part.node.owners.icon
  const id = part.node.id + "/" + owner + "/icon"
  const Native = native
  return function ContributedIcon(props) {
    return <Guard id={id} owner={owner} host={env.host} fallback={<Native {...props} />}><Icon {...props} /></Guard>
  }
}

function buildValues<V extends object>(value: V, part: ResolvedPart, env: Environment, path: PartPath, glyph: Glyph | undefined, live: { active: boolean }): V {
  const resolved = { ...value, ...part.props }
  const fields: readonly string[] = partDefinitions[path].data
  for (const key of Reflect.ownKeys(resolved)) {
    if (typeof key !== "string" || !fields.includes(key)) Reflect.deleteProperty(resolved, key)
  }
  if (glyph) Object.assign(resolved, { Icon: glyph })
  if (fields.includes("invoke") && "invoke" in value && typeof value.invoke === "function") {
    const invoke = value.invoke
    const action = part.action
    Object.assign(resolved, {
      invoke() {
        if (!live.active || !env.host.current() || env.host.read(path) !== part || ("disabled" in value && value.disabled)) return
        let requested = false, open = true
        try {
          if (action) action({ invoke: () => { if (open) requested = true } })
          else requested = true
        } catch { return }
        finally { open = false }
        if (requested && env.host.current() && env.host.read(path) === part) invoke()
      },
    })
  }
  return resolved
}

type BoundaryProps<P extends PartPath> = {
  path: P
  active?: boolean
  anchor?: { readonly current: Element | null }
  required?: PartProps<NoInfer<P>> extends { slots: infer S } ? readonly (keyof S & string)[] : never
  value: PartProps<NoInfer<P>>
  children: ReactNode | ((resolved: PartProps<NoInfer<P>>) => ReactNode)
}
const noop = () => {}
const absent = () => undefined

export function useLayoutProtection(active: boolean) {
  const env = useContext(Context)
  const hold = useCallback(() => active && env ? env.host.protect() : noop, [active, env])
  useSyncExternalStore(hold, absent, absent)
}

function hasSlots(value: object): value is { slots: Record<string, ReactNode> } {
  return "slots" in value && !!value.slots && typeof value.slots === "object"
}

export function PublicPart<P extends PartPath>({ path, value, children, active = true, required, anchor }: BoundaryProps<P>) {
  const env = useContext(Context)
  const invoke = "invoke" in value ? value.invoke : undefined
  const layout = Boolean(required?.length)
  const id = useId()
  const element = useRef<Element | null>(null)
  const renderer = useRef<Element | null>(null)
  const disabled = "disabled" in value && typeof value.disabled === "boolean" ? value.disabled : undefined
  const nativeProps = env ? nativeDisplay(path, value) : undefined
  const live = useMemo(() => ({ active: false }), [env, path, invoke, active, disabled])
  const subscribe = useCallback((fn: () => void) => {
    if (!env) return noop
    const unsubscribe = env.host.subscribe(path, fn, active, layout, { id, active, disabled, element: anchor ?? element, renderer, nativeProps })
    live.active = true
    return () => { live.active = false; unsubscribe() }
  }, [env, path, live, active, layout, id, disabled, anchor, nativeProps])
  const read = useCallback(() => active ? env?.host.read(path) : undefined, [env, path, active])
  const part = useSyncExternalStore(subscribe, read, env ? read : absent)
  const existing = "Icon" in value ? value.Icon : undefined
  const glyph = useMemo(() => safeGlyph(env, part, existing), [env, part, existing])
  if (part && !part.node.visible) return null
  const props = part && env ? buildValues(value, part, env, path, glyph, live) : value
  const fallback = (input: PartProps<P>) => {
    const native = typeof children === "function" ? children(input) : children
    if (anchor || !env?.observedElements || !isValidElement<{ ref?: typeof element }>(native) ||
        (typeof native.type !== "string" && !env.observedElements.has(native.type)) ||
        "ref" in native.props || Object.getOwnPropertyDescriptor(native, "ref")?.value) return native
    return cloneElement(native, { ref: element })
  }
  const render = (input: PartProps<P>) => {
    const native = fallback(input)
    if (!env || !part) return native
    let body: ReactNode = native
    const replacement = part.render
    if (replacement) {
      body = <Guard key={renderKey(env.host, replacement)} host={env.host} id={replacement.id} owner={replacement.owner} renderer={renderer} fallback={native}>
        {createElement(replacement.render, { ...input, native })}
      </Guard>
    }
    for (let i = part.wrap.length - 1; i >= 0; i--) {
      const wrapper = part.wrap[i]
      body = <Guard key={renderKey(env.host, wrapper)} host={env.host} id={wrapper.id} owner={wrapper.owner} fallback={body}>
        {createElement(wrapper.render, { ...input, children: body })}
      </Guard>
    }
    return body
  }
  const insert = (p: PartElement) => {
    if (!env) return null
    const extra = { ...props }
    if ("slots" in extra) Reflect.deleteProperty(extra, "slots")
    return <Guard key={renderKey(env.host, p)} host={env.host} id={p.id} owner={p.owner}>
      {createElement(p.render, extra)}
    </Guard>
  }
  const body = env && required?.length && part && (part.render || part.wrap.length) && hasSlots(props)
    ? <RequiredSlots key={[part.render, ...part.wrap].map(p => p ? renderKey(env.host, p) : "native").join("|")}
        host={env.host} path={path} slots={props.slots} required={required}
        render={slots => render({ ...props, slots })} restore={() => fallback(props)} />
    : render(props)
  return <>{part?.before.map(insert)}<Fragment key="native">{body}</Fragment>{part?.after.map(insert)}</>
}
