import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { test } from "node:test"
import { CodeMode, StandardCodeMode } from "@openwork/codemode"
import { Effect } from "effect"
import { assertWorkflowSourceSafe } from "../src/workflow-authoring-receipts.js"

test("workflow and CodeMode imports defer TypeScript until source inspection or execution", async () => {
  const require = createRequire(import.meta.url)
  const runtime = CodeMode.make()
  const program = runtime.execute("const value: number = 42; return value")
  const standard = await Effect.runPromise(StandardCodeMode.execute({
    code: "return 42", tools: {}, limits: { timeoutMs: 5000, maxToolCalls: 0, maxOutputBytes: 1024 },
  }))
  assert.ok(standard.ok)
  assert.equal(standard.value, 42)
  assert.throws(() => assertWorkflowSourceSafe('const password = "fixture"'), /workflow_source_contains_secret/)
  assert.ok(!require.cache[require.resolve("typescript")], "the compiler loaded before TypeScript parsing was needed")

  assert.deepEqual(await Effect.runPromise(program), { ok: true, value: 42, toolCalls: [] })
  const invalid = await Effect.runPromise(CodeMode.execute({ code: "const value: = 42" }))
  assert.ok(!invalid.ok)
  assert.equal(invalid.error.kind, "ParseError")

  assert.doesNotThrow(() => assertWorkflowSourceSafe("return input.value"))
  assert.throws(() => assertWorkflowSourceSafe('const password = ("fixture")'), /workflow_source_contains_secret/)
})
