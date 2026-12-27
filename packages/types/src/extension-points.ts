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
