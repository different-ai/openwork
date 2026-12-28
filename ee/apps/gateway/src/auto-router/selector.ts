import { isDenTypeId } from "@openwork-ee/utils/typeid"
import { createExtensionBindings } from "@openwork/types/extension-points"
import type { SharedTurnChoices } from "./decide.js"
import type { RoutedCandidate } from "./handler.js"

type Choice = Readonly<{ routeId: string; inferenceProviderId: string; modelId: string }>
type RequestShape = Readonly<{ promptLength: number; hasTools: boolean; stream: boolean }>

export type SmartSelector = Readonly<{
  version: 1
  organizationId: string
  routerId: string
  revision: string
  select: (facts: RequestShape & { readonly candidates: readonly Choice[] }, signal: AbortSignal) =>
    string | null | Promise<string | null>
}>

export function createSmartSelectors(entries: readonly SmartSelector[]) {
  const organizations = new Set<string>()
  const bindings = createExtensionBindings({ id: "gateway.smartSelector", kind: "provider", version: 1 },
    entries.map(({ version, organizationId, routerId, revision, select }) => {
      if (!isDenTypeId("organization", organizationId) || !isDenTypeId("autoRouter", routerId)
        || typeof revision !== "string" || !/^[a-zA-Z0-9._-]{1,64}$/.test(revision) || typeof select !== "function") {
        throw new Error("Invalid gateway.smartSelector")
      }
      organizations.add(organizationId)
      return { version, key: `${organizationId}:${routerId}`, value: Object.freeze({ revision, select }) }
    }))
  return (organizationId: string) => organizations.has(organizationId)
    ? (routerId: string) => bindings.get(`${organizationId}:${routerId}`) : undefined
}

export type ResolveSmartSelector = ReturnType<ReturnType<typeof createSmartSelectors>>

async function choose(selector: SmartSelector["select"], facts: Parameters<SmartSelector["select"]>[0], parent: AbortSignal) {
  if (parent.aborted) return null
  const controller = new AbortController()
  const abort = () => controller.abort()
  const cancelled = new Promise<null>(resolve => controller.signal.addEventListener("abort", () => resolve(null), { once: true }))
  parent.addEventListener("abort", abort, { once: true })
  const deadline = performance.now() + 1000
  const timer = setTimeout(abort, 1000)
  try {
    const result = await Promise.race([cancelled, selector(facts, controller.signal)])
    return !controller.signal.aborted && performance.now() < deadline && typeof result === "string" ? result : null
  } catch {
    return null
  } finally {
    clearTimeout(timer)
    parent.removeEventListener("abort", abort)
    abort()
  }
}

export async function selectSmartRoute(binding: Pick<SmartSelector, "revision" | "select">, input: {
  candidates: RoutedCandidate[]
  shape: RequestShape
  signal: AbortSignal
  turn: string
  continuation: boolean
  shared: SharedTurnChoices
}) {
  const { candidates, shape, signal, shared, continuation } = input
  const choices = Object.freeze(candidates.map(({ routeId, route }) => Object.freeze({
    routeId, inferenceProviderId: route.providerId, modelId: route.modelId,
  })))
  if (signal.aborted || new Set(choices.map(choice => choice.routeId)).size !== choices.length) return null
  const key = JSON.stringify(["extension", binding.revision, input.turn, choices])
  const id = continuation
    ? (await shared.recall(key).catch(() => null))?.routeId
    : await choose(binding.select, Object.freeze({ ...shape, candidates: choices }), signal)
  const candidate = candidates.find(item => item.routeId === id)
  if (!candidate || signal.aborted) return null
  return {
    candidate, thinkingLevel: "default" as const, reason: continuation ? "turn" : "extension",
    remember: () => shared.remember(key, { routeId: candidate.routeId, thinking: "default" }),
  }
}
