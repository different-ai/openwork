import type { upstreamLifetime } from "./relay.js"

export const persistentHeader = "x-openwork-persistent"
export const persistentRevoked = "persistent_access_revoked"

type JsonObject = Record<string, unknown>
type Pin = { id: string; revision: number; digest: string }

export type PersistentAuthorization = {
  organizationId: string
  orgMembershipId: string
  gatewayProviderId: string
  modelGroupId: string
  credentialSetId: string
  modelId: string
  grantId: string
  endpoint: string
  pin: Pin
}

function object(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function clock(tool: unknown) {
  return object(tool) && tool.type === "clock"
}

function enablesPersistent(value: JsonObject) {
  const reasoning = value.reasoning
  return (object(reasoning) && object(reasoning.experimental) && Object.hasOwn(reasoning.experimental, "persistent"))
    || (Array.isArray(value.tools) && value.tools.some(clock))
}

export function hasPersistentRequest(body: unknown, headers?: Headers) {
  if (headers?.has(persistentHeader)) return true
  if (!object(body)) return false
  return enablesPersistent(body) || Object.hasOwn(body, "openworkPersistent")
    || (Array.isArray(body.input) && body.input.some((item) => object(item)
      && (item.type === "reasoning_deadline" || item.type === "current_time_reminder"
        || item.type === "clock_call" || item.type === "clock_call_output"
        || (item.type === "configuration_update" && enablesPersistent(item)))))
}

function timestamp(value: unknown) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|\+00:00)$/.test(value)) return null
  const time = Date.parse(value)
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 19) === value.slice(0, 19) ? time : null
}

export function inlinePersistentItem(item: JsonObject) {
  if (item.type === "reasoning_deadline") return timestamp(item.deadline) !== null
  if (item.type === "current_time_reminder") return timestamp(item.current_time) !== null
  if (typeof item.call_id !== "string" || !item.call_id) return false
  if (item.type === "clock_call") return true
  if (item.type === "clock_call_output") return timestamp(item.output) !== null
  if (item.type === "custom_tool_call") return typeof item.name === "string" && typeof item.input === "string"
  return (item.type === "function_call_output" || item.type === "custom_tool_call_output")
    && (typeof item.output === "string" || Array.isArray(item.output))
}

function timing(input: unknown) {
  if (typeof input === "string" && input.trim()) return { deadline: null }
  if (!Array.isArray(input) || !input.length) return null
  let deadline: number | null = null
  const clocks = new Set<string>()
  const completed = new Set<string>()
  for (const item of input) {
    if (!object(item) || item.type === "configuration_update") return null
    if (item.type === "reasoning_deadline") {
      const stamp = timestamp(item.deadline)
      if (stamp === null || (deadline !== null && stamp !== deadline)) return null
      deadline = stamp
    }
    if (item.type === "current_time_reminder" && !inlinePersistentItem(item)) return null
    if (item.type === "clock_call" || item.type === "clock_call_output") {
      const id = item.call_id
      if (!inlinePersistentItem(item) || typeof id !== "string" || completed.has(id)) return null
      if (item.type === "clock_call") {
        if (clocks.has(id)) return null
        clocks.add(id)
      } else {
        if (!clocks.delete(id)) return null
        completed.add(id)
      }
    }
  }
  return clocks.size || (completed.size && deadline === null) ? null : { deadline }
}

export function readPersistentRequest(body: JsonObject, headers: Headers) {
  const match = /^([a-z][a-z0-9-]{0,63}):([1-9][0-9]{0,9}):([a-f0-9]{64})$/.exec(headers.get(persistentHeader) ?? "")
  if (!match || Number(match[2]) > 0xffffffff) return null
  if (/multi[_-]?agent/i.test(headers.get("openai-beta") ?? "") || body.store !== false
    || (body.stream !== undefined && typeof body.stream !== "boolean") || !object(body.reasoning) || !object(body.reasoning.experimental)
    || Object.hasOwn(body.reasoning, "effort") || Object.hasOwn(body.reasoning.experimental, "multi_agent")
    || ["type", "effort", "reasoning_effort", "reasoningEffort", "openworkPersistent", "multi_agent", "truncation",
      "conversation", "previous_response_id", "configuration_update"].some(key => Object.hasOwn(body, key))
    || ["background", "async", "deferred"].some(key => Object.hasOwn(body, key) && body[key] !== false)
    || !Array.isArray(body.include) || !body.include.includes("reasoning.encrypted_content")
    || !body.include.every(field => typeof field === "string") || !Array.isArray(body.tools)) return null
  const persistent = body.reasoning.experimental.persistent
  const clocks = body.tools.filter(clock)
  if (!object(persistent) || persistent.deadline !== "24h" || Object.keys(persistent).length !== 1
    || clocks.length !== 1 || Object.keys(clocks[0]).length !== 1) return null
  const history = timing(body.input)
  if (!history) return null
  return { pin: { id: match[1], revision: Number(match[2]), digest: match[3] }, deadline: history.deadline }
}

export function watchPersistentAccess(lifetime: ReturnType<typeof upstreamLifetime>, authorized: () => Promise<boolean>) {
  const policy = new AbortController()
  const signal = AbortSignal.any([lifetime.signal, policy.signal])
  let disposed = false
  let timer: ReturnType<typeof setTimeout>
  function dispose() {
    disposed = true
    clearTimeout(timer)
    signal.removeEventListener("abort", dispose)
    lifetime.dispose()
  }
  function schedule() {
    timer = setTimeout(async () => {
      timer = setTimeout(() => policy.abort(persistentRevoked), 10_000)
      timer.unref?.()
      const allowed = await authorized().catch(() => false)
      if (disposed) return
      clearTimeout(timer)
      if (allowed !== true) policy.abort(persistentRevoked)
      else schedule()
    }, 30_000)
    timer.unref?.()
  }
  if (!signal.aborted) {
    signal.addEventListener("abort", dispose, { once: true })
    schedule()
  }
  return { signal, get timedOut() { return lifetime.timedOut }, abort: lifetime.abort, dispose }
}
