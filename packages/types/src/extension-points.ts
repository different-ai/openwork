const kinds = ["view", "action", "policy", "provider", "service"] as const

export type ExtensionPoint = Readonly<{
  id: string
  version: 1
  kind: typeof kinds[number]
}>

export type ExtensionBinding<T> = Readonly<{ version: 1; key: string; value: T }>
export type ExtensionDescription = Readonly<{ point: ExtensionPoint; keys: readonly string[] }>
export type ExtensionBindings<T> = Readonly<{
  get: (key: string) => T | undefined
  describe: () => ExtensionDescription
}>

export type SourceExtension<Points extends object> = Readonly<{
  id: string
  version: 1
  contributes: { readonly [K in keyof Points]?: readonly Points[K][] }
}>

export function createExtensionKit<Points extends object>(points: { readonly [K in keyof Points]: ExtensionPoint["kind"] }) {
  const names = new Set(Object.keys(points))
  for (const [id, kind] of Object.entries<ExtensionPoint["kind"]>(points)) {
    if (!validName(id) || !kinds.includes(kind)) throw new Error("Invalid extension kit")
  }
  function defineExtension(source: SourceExtension<Points>): SourceExtension<Points> {
    const { id, version, contributes } = source
    if (!validName(id) || version !== 1 || !contributes || Array.isArray(contributes) || typeof contributes !== "object") {
      throw new Error("Invalid source extension")
    }
    const snapshot = { ...contributes }
    for (const name of Object.keys(snapshot)) {
      const items: unknown = Reflect.get(snapshot, name)
      if (!names.has(name) || !Array.isArray(items)) throw new Error(`Invalid contribution to ${name}`)
      Object.defineProperty(snapshot, name, { value: Object.freeze([...items]) })
    }
    return Object.freeze({ id, version, contributes: Object.freeze(snapshot) })
  }
  function compose(sources: readonly SourceExtension<Points>[]) {
    const entries = sources.map(defineExtension)
    const ids = new Set(entries.map(entry => entry.id))
    if (ids.size !== entries.length) throw new Error("Duplicate source extension")
    function get<K extends keyof Points>(name: K, extra: readonly Points[K][] = []): readonly Points[K][] {
      if (typeof name !== "string" || !names.has(name)) throw new Error("Unknown extension point")
      const result: Points[K][] = []
      for (const { contributes } of entries) result.push(...(contributes[name] ?? []))
      return Object.freeze([...result, ...extra])
    }
    return Object.freeze({ get, ids: Object.freeze([...ids]) })
  }
  return Object.freeze({ defineExtension, compose })
}

function validName(name: string) {
  return typeof name === "string" && name.length <= 160 && /^[a-z][\w-]*(?:\.[a-z][\w-]*)*$/.test(name)
}

function validKey(key: string) {
  return typeof key === "string" && key.length > 0 && key.length <= 512 && key === key.trim()
}

/** A registry belongs to one host instance. Implementations are trusted references, never serialized. */
export function createExtensionBindings<T>(
  point: ExtensionPoint,
  bindings: readonly ExtensionBinding<T>[] = [],
): ExtensionBindings<T> {
  const { id, version, kind } = point
  if (!validName(id) || version !== 1 || !kinds.includes(kind)) throw new Error("Invalid extension point")
  const entries = new Map<string, T>()
  for (const binding of bindings) {
    const { key, value } = binding
    if (binding.version !== version || !validKey(key) || value == null) throw new Error(`Invalid binding for ${id}`)
    if (entries.has(key)) throw new Error(`Duplicate binding for ${id}`)
    entries.set(key, value)
  }
  const description = Object.freeze({
    point: Object.freeze({ id, kind, version }),
    keys: Object.freeze([...entries.keys()]),
  })
  return Object.freeze({ get: (key: string) => entries.get(key), describe: () => description })
}

export type PolicyDecision = "pass" | "ask" | "deny"
export const attachmentDecisionPath = "/v1/org/extensions/attachments/decision"

export function hasInlineAttachment(body: unknown): boolean {
  const pending = [body]
  while (pending.length) {
    const value = pending.pop()
    if (!value || typeof value !== "object") continue
    if (Array.isArray(value)) {
      for (const item of value) if (item && typeof item === "object") pending.push(item)
      continue
    }
    for (const [key, entry] of Object.entries(value)) {
      if ((key === "type" || key === "kind") && typeof entry === "string"
        && /^(?:file|image|image_url|input_file|input_image)$/i.test(entry)) return true
      if ((key === "files" || key === "images" || key === "attachments" || key === "imagePreviews") && Array.isArray(entry) && entry.length) return true
      if ((key === "image" || key === "image_url" || key === "file") && entry && typeof entry === "string") return true
      if ((key === "url" || key === "uri") && typeof entry === "string" && /^(?:data|file):/i.test(entry)) return true
      if (entry && typeof entry === "object") pending.push(entry)
    }
  }
  return false
}

export function attachmentPassed(value: unknown, organizationId: string) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  return Object.keys(value).length === 4 && "point" in value && value.point === "attachments.add"
    && "organizationId" in value && value.organizationId === organizationId && "decision" in value && value.decision === "pass"
    && "revision" in value && Number.isSafeInteger(value.revision) && Number(value.revision) >= 0
}
export type ExtensionPolicy<T> = Readonly<{
  id: string
  version: 1
  priority?: number
  evaluate: (facts: Readonly<T>, signal: AbortSignal) => PolicyDecision | Promise<PolicyDecision>
}>

function orderedPolicies<T>(policies: readonly ExtensionPolicy<T>[]) {
  return policies.map(({ id, version, priority = 0, evaluate }) => {
    if (!validName(id) || !Number.isSafeInteger(priority) || typeof evaluate !== "function") {
      throw new Error("Invalid extension policy")
    }
    return { version, key: id, value: evaluate, priority }
  }).sort((a, b) => a.priority - b.priority || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
}

async function evaluatePolicies<T extends object>(
  checks: readonly ExtensionPolicy<T>["evaluate"][],
  input: T,
  signal: AbortSignal,
  deadline: number,
): Promise<PolicyDecision> {
  const facts = Object.freeze({ ...input })
  for (const value of Object.values(facts)) {
    if (value != null && !["string", "number", "boolean"].includes(typeof value)) return "deny"
  }
  let decision: PolicyDecision = "pass"
  for (const check of checks) {
    if (signal.aborted || performance.now() >= deadline) return "deny"
    const result = await check(facts, signal)
    if (signal.aborted || performance.now() >= deadline) return "deny"
    if (result === "ask") decision = "ask"
    else if (result !== "pass") return "deny"
  }
  return decision
}

/** A pass adds no restriction. It never grants access or replaces the caller's approval flow. */
export function createExtensionPolicy<T extends object>(
  point: ExtensionPoint,
  policies: readonly ExtensionPolicy<T>[] = [],
  options: { timeoutMs?: number } = {},
) {
  const timeout = options.timeoutMs ?? 1000
  if (point.kind !== "policy" || !Number.isSafeInteger(timeout) || timeout < 1 || timeout > 30_000) {
    throw new Error("Invalid extension policy configuration")
  }
  const ordered = orderedPolicies(policies)
  const { describe } = createExtensionBindings(point, ordered)
  const checks = ordered.map(binding => binding.value)
  async function decide(input: T, parent?: AbortSignal): Promise<PolicyDecision> {
    if (parent?.aborted) return "deny"
    if (!checks.length) return "pass"
    const deadline = performance.now() + timeout
    const controller = new AbortController()
    const cancel = () => controller.abort()
    const cancelled = new Promise<"deny">(resolve => {
      controller.signal.addEventListener("abort", () => resolve("deny"), { once: true })
    })
    parent?.addEventListener("abort", cancel, { once: true })
    const timer = setTimeout(cancel, timeout)
    try {
      const outcome = await Promise.race([cancelled, evaluatePolicies(checks, input, controller.signal, deadline)])
      return controller.signal.aborted ? "deny" : outcome
    } catch {
      return "deny"
    } finally {
      clearTimeout(timer)
      parent?.removeEventListener("abort", cancel)
      cancel()
    }
  }
  return Object.freeze({ decide, describe })
}

export type ExtensionAdmission<T extends object> = Readonly<{
  decide: (facts: T, signal?: AbortSignal) => Promise<PolicyDecision>
  confirm?: (facts: Readonly<T>, signal: AbortSignal) => Promise<boolean>
}>

export type ExtensionOutcome<R> =
  | { status: "completed"; result: R }
  | { status: "denied" | "cancelled" | "confirmation-required" }

/** Resolve the target and validate inputs in the host. Only pass flat, non-sensitive metadata to policies. */
export async function dispatchExtensionAction<T extends object, R>(
  admission: ExtensionAdmission<T>,
  request: {
    facts: T
    signal: AbortSignal
    authorized: () => boolean | Promise<boolean>
    execute: (signal: AbortSignal) => R | Promise<R>
  },
): Promise<ExtensionOutcome<R>> {
  const { signal, authorized, execute } = request
  if (signal.aborted) return { status: "cancelled" }
  const facts = Object.freeze({ ...request.facts })
  if (await authorized() !== true) return { status: "denied" }
  if (signal.aborted) return { status: "cancelled" }
  const decision = await admission.decide(facts, signal)
  if (signal.aborted) return { status: "cancelled" }
  if (decision === "ask") {
    if (!admission.confirm) return { status: "confirmation-required" }
    if (await admission.confirm(facts, signal) !== true) return { status: "denied" }
    if (signal.aborted) return { status: "cancelled" }
    const current = await admission.decide(facts, signal)
    if (current !== "ask" && current !== "pass") return { status: "denied" }
  } else if (decision !== "pass") {
    return { status: "denied" }
  }
  if (signal.aborted) return { status: "cancelled" }
  if (await authorized() !== true) return { status: "denied" }
  if (signal.aborted) return { status: "cancelled" }
  return { status: "completed", result: await execute(signal) }
}
