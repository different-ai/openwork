import { CodeMode, Tool, toolError } from "@openwork/codemode"
import { Effect, Schema } from "effect"
import { z } from "zod"
import { limitCodemodePatternTime } from "../mcp/codemode-pattern-limit.js"
import type { Primitive } from "./primitives.js"

const limits = { timeoutMs: 30_000, maxToolCalls: 8, maxOutputBytes: 32 * 1024 }
const maxSourceBytes = 64 * 1024
const maxInputBytes = 64 * 1024
const maxArgumentBytes = 64 * 1024
const maxResponseBytes = 128 * 1024
const maxDataDepth = 24
const maxDataNodes = 10_000
const blockedKeys = new Set(["__proto__", "prototype", "constructor"])
const emptyArgs = z.strictObject({})
const jsonObject = z.record(z.string(), z.unknown())
const modelArgs = z.strictObject({ model: z.string(), operation: z.string(), body: jsonObject })
const connectionArgs = z.strictObject({ connectionId: z.string(), tool: z.string(), args: jsonObject })

limitCodemodePatternTime()

function boundedData(value: unknown, maxBytes: number): CodeMode.DataValue {
  let remaining = maxBytes
  let nodes = 0
  const ancestors = new Set<object>()
  const invalid = () => new Error("Module data is not bounded JSON")
  const spend = (bytes: number) => {
    remaining -= bytes
    if (remaining < 0) throw invalid()
  }
  const string = (text: string) => {
    if (text.length > remaining) throw invalid()
    spend(Buffer.byteLength(JSON.stringify(text)))
  }
  const property = (object: object, key: string | number): unknown => {
    const descriptor = Object.getOwnPropertyDescriptor(object, key)
    if (!descriptor || !("value" in descriptor)) throw invalid()
    return descriptor.value
  }
  const copy = (entry: unknown, depth: number): CodeMode.DataValue => {
    if (++nodes > maxDataNodes || depth > maxDataDepth) throw invalid()
    if (typeof entry === "string") {
      string(entry)
      return entry
    }
    if (entry === null || typeof entry === "boolean" || (typeof entry === "number" && Number.isFinite(entry))) {
      spend(JSON.stringify(entry).length)
      return entry
    }
    if (typeof entry !== "object" || entry === null || ancestors.has(entry)) throw invalid()
    ancestors.add(entry)
    spend(2)
    if (Array.isArray(entry)) {
      if (entry.length > maxDataNodes - nodes) throw invalid()
      const result: CodeMode.DataValue[] = []
      for (let i = 0; i < entry.length; i++) {
        if (i > 0) spend(1)
        result.push(copy(property(entry, i), depth + 1))
      }
      ancestors.delete(entry)
      return result
    }
    const proto: unknown = Object.getPrototypeOf(entry)
    if (proto !== null && proto !== Object.prototype) throw invalid()
    const result: Record<string, CodeMode.DataValue> = Object.create(null)
    let first = true
    for (const key in entry) {
      if (!Object.hasOwn(entry, key)) continue
      if (blockedKeys.has(key)) throw invalid()
      spend(first ? 1 : 2)
      first = false
      string(key)
      result[key] = copy(property(entry, key), depth + 1)
    }
    ancestors.delete(entry)
    return result
  }
  return copy(value, 0)
}

export async function runSandbox(
  code: string,
  input: { text: string; action: string },
  invoke: Primitive,
  signal: AbortSignal,
): Promise<string> {
  if (signal.aborted) throw new Error("Module execution canceled")
  if (code.length > maxSourceBytes || Buffer.byteLength(code) > maxSourceBytes) {
    throw new Error("Module source exceeds its size limit")
  }
  const binding = { text: input.text, action: input.action }
  if (Buffer.byteLength(binding.text) + Buffer.byteLength(binding.action) > maxInputBytes) {
    throw new Error("Module input exceeds its size limit")
  }
  const deadline = performance.now() + limits.timeoutMs
  const runSignal = AbortSignal.any([signal, AbortSignal.timeout(limits.timeoutMs)])
  const assertActive = () => {
    if (signal.aborted) throw new Error("Module execution canceled")
    if (runSignal.aborted || performance.now() >= deadline) throw new Error("Module execution timed out")
  }
  const bridge = (name: string, argsSchema: z.ZodType) => Tool.make({
    description: `Request the reviewed ${name} primitive`,
    input: Schema.Unknown,
    run: (args) => Effect.tryPromise({
      try: async (toolSignal) => {
        const guard = () => {
          assertActive()
          toolSignal.throwIfAborted()
        }
        guard()
        const bounded = boundedData(args, maxArgumentBytes)
        if (!argsSchema.safeParse(bounded).success) throw new Error("Invalid module tool input")
        guard()

        const result = await invoke(name, bounded)
        guard()
        return boundedData(result, maxResponseBytes)
      },
      catch: () => toolError("Module primitive failed"),
    }),
  })
  const tools = {
    models: { list: bridge("models.list", emptyArgs), request: bridge("models.request", modelArgs) },
    users: { me: bridge("users.me", emptyArgs) },
    computers: { list: bridge("computers.list", emptyArgs) },
    agents: { list: bridge("agents.list", emptyArgs) },
    connections: { call: bridge("connections.call", connectionArgs) },
  }
  const result = await Effect.runPromise(CodeMode.execute({ code, bindings: { input: binding }, readonlyBindings: true, tools, limits }), {
    signal: runSignal,
  }).catch(() => {
    assertActive()
    throw new Error("Module execution failed")
  })
  assertActive()
  if (!result.ok) throw new Error("Module execution failed")

  if (result.truncated) throw new Error("Module execution exceeded its output limit")
  const text = typeof result.value === "string" ? result.value : JSON.stringify(result.value)
  if (Buffer.byteLength(text) > limits.maxOutputBytes) throw new Error("Module execution exceeded its output limit")
  return text
}
