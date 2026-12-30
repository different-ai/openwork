import { modulePrimitive, type ModuleManifest, type ModulePrimitive } from "@openwork/types/modules"
import { callConnection } from "./connections.js"
import type { ModuleApproval } from "./read-sequence.js"
import { currentUser, listAgents, listComputers } from "./inventory.js"
import { listModels, requestModel } from "./models.js"
import type { Actor } from "./registry.js"

export type Primitive = (name: string, args: unknown) => Promise<unknown>
type Handler = (actor: Actor, args: unknown, signal: AbortSignal, check: () => Promise<void>, approval?: ModuleApproval) => Promise<unknown>

const MAX_CALLS = 12
const MAX_ARGS_BYTES = 64 * 1024
const MAX_RESPONSE_BYTES = 256 * 1024
const MAX_TOTAL_BYTES = 512 * 1024
const MAX_DEPTH = 32
const MAX_NODES = 16_384
const blockedKeys = new Set(["__proto__", "prototype", "constructor"])

function isRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object") return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function boundedJson(value: unknown, limit: number): { data: unknown; bytes: number } {
  const chunks: string[] = []
  let bytes = 0
  let nodes = 0
  const invalid = () => new Error("Invalid module primitive JSON")
  const tooLarge = () => new Error("Module primitive data limit exceeded")

  function append(chunk: string) {
    bytes += Buffer.byteLength(chunk)
    if (bytes > limit) throw tooLarge()
    chunks.push(chunk)
  }

  function string(value: string) {
    if (value.length > limit - bytes) throw tooLarge()
    append(JSON.stringify(value))
  }

  function property(value: object, key: string | number): unknown {
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    if (!descriptor || !("value" in descriptor)) throw invalid()
    return descriptor.value
  }

  function walk(value: unknown, depth: number) {
    if (++nodes > MAX_NODES || depth > MAX_DEPTH) throw tooLarge()
    if (typeof value === "string") return string(value)
    if (typeof value === "boolean" || value === null || (typeof value === "number" && Number.isFinite(value))) {
      return append(JSON.stringify(value))
    }
    if (Array.isArray(value)) {
      if (value.length > MAX_NODES - nodes) throw tooLarge()
      append("[")
      for (let index = 0; index < value.length; index++) {
        if (index > 0) append(",")
        walk(property(value, index), depth + 1)
      }
      return append("]")
    }
    if (!isRecord(value)) throw invalid()
    append("{")
    let first = true
    for (const key in value) {
      if (!Object.hasOwn(value, key)) continue
      if (blockedKeys.has(key)) throw invalid()
      if (!first) append(",")
      first = false
      string(key)
      append(":")
      walk(property(value, key), depth + 1)
    }
    append("}")
  }

  walk(value, 0)
  return { data: JSON.parse(chunks.join("")), bytes }
}

export function createPrimitive(
  actor: Actor,
  manifest: ModuleManifest,
  signal: AbortSignal,
  check: () => Promise<void>,
  approval?: ModuleApproval,
): Primitive {
  const permissions = new Set(manifest.permissions)
  const models = new Set(manifest.models)
  const handlers: Record<ModulePrimitive, Handler> = {
    "models.list": actor => listModels(actor, models),
    "models.request": requestModel,
    "users.me": currentUser,
    "computers.list": listComputers,
    "agents.list": listAgents,
    "connections.call": callConnection,
  }
  const connections = (manifest.connections ?? []).map(({ connectionId, tool }) => ({ connectionId, tool }))
  let remainingCalls = MAX_CALLS
  let remainingBytes = MAX_TOTAL_BYTES
  let orderedDispatch = Promise.resolve()

  function copy(value: unknown, limit: number) {
    const { data, bytes } = boundedJson(value, Math.min(limit, remainingBytes))
    remainingBytes -= bytes
    return data
  }

  async function requireCurrent() {
    signal.throwIfAborted()
    await check()
    signal.throwIfAborted()
  }

  return async (name, args) => {
    signal.throwIfAborted()
    if (remainingCalls === 0) throw new Error("Module primitive call limit exceeded")
    remainingCalls--
    const primitive = modulePrimitive.safeParse(name)
    if (!primitive.success || !permissions.has(primitive.data)) throw new Error("Module primitive not permitted")

    const input = copy(args, MAX_ARGS_BYTES)
    if (!isRecord(input)) throw new Error("Invalid module primitive arguments")
    const keys = Object.keys(input)
    switch (name) {
      case "models.request":
        if (typeof input.model !== "string" || !models.has(input.model)) throw new Error("Module model not permitted")
        if (keys.length !== 3 || typeof input.operation !== "string" || !isRecord(input.body)) {
          throw new Error("Invalid module model arguments")
        }
        break
      case "connections.call":
        if (!connections.some(({ connectionId, tool }) => connectionId === input.connectionId && tool === input.tool)) {
          throw new Error("Module connection tool not permitted")
        }
        if (keys.length !== 3 || !isRecord(input.args)) throw new Error("Invalid module connection arguments")
        break
      default:
        if (keys.length > 0) throw new Error("Unexpected module primitive arguments")
    }

    const run = async () => {
      await requireCurrent()
      if (name === "models.request") approval = undefined
      const result = await handlers[primitive.data](actor, input, signal, requireCurrent, approval)
      await requireCurrent()
      return copy(result, MAX_RESPONSE_BYTES)
    }
    if (!approval || (name !== "connections.call" && name !== "models.request")) return run()
    const next = orderedDispatch.then(run)
    orderedDispatch = next.then(() => {}, () => {})
    return next
  }
}
