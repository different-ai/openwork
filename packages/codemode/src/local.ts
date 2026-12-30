import { Effect } from "effect"
import { execute } from "./codemode.js"

export async function runLocal(code: string, input: { action: string; text: string }) {
  const result = await Effect.runPromise(execute({
    code, bindings: { input }, readonlyBindings: true, tools: {},
    limits: { timeoutMs: 1_500, maxOutputBytes: 32_768, maxToolCalls: 0 },
  }))
  if (!result.ok || result.truncated || typeof result.value !== "string") throw new Error("Local program failed")
  return result.value
}
