import { expect, test } from "bun:test"
import { Effect, Schema } from "effect"
import { CodeMode, StandardCodeMode, Tool } from "../src/index.js"

const limits = { timeoutMs: 5000, maxToolCalls: 10, maxOutputBytes: 65536 }

test.each(["openwork", "standard"] as const)("%s keeps tool metadata and checks availability before validation or dispatch", async (runtime) => {
  let calls = 0
  const tools = {
    provider: {
      known: Tool.make({
        description: "Known but unavailable",
        input: Schema.Struct({ id: Schema.String }),
        metadata: { liveEligibility: { eligible: false, reason: "external_authority" } },
        unavailableReason: "live_capability_ineligible: external_authority",
        run: () => Effect.sync(() => { calls++; return 1 }),
      }),
    },
  }
  function execute(code: string) {
    const input = { tools, code, limits }
    return runtime === "standard" ? Effect.runPromise(StandardCodeMode.execute(input)) : Effect.runPromise(CodeMode.execute(input))
  }
  const discovery = await execute("return await tools.$codemode.search({})")
  expect(discovery.ok).toBe(true)
  if (discovery.ok) expect(discovery.value).toMatchObject({ items: [
    { path: "tools.provider.known", metadata: { liveEligibility: { eligible: false, reason: "external_authority" } } },
  ] })
  for (const call of ["tools.provider.known()", "tools.provider['known']({ id: 'example' })"]) {
    const result = await execute(`return await ${call}`)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toMatchObject({ kind: "ToolUnavailable", message: "live_capability_ineligible: external_authority" })
    expect(result.toolCalls).toEqual([])
  }
  const unknown = await execute("return await tools.provider.unknown({})")
  expect(unknown.ok).toBe(false)
  if (!unknown.ok) expect(unknown.error.kind).toBe("UnknownTool")
  expect(calls).toBe(0)
})

test("tool metadata through standard JavaScript native search", async () => {
  const tools = {
    records: {
      list: Tool.make({
        description: "List records",
        input: Schema.Struct({}),
        metadata: { scope: "project" },
        run: () => Effect.void,
      }),
    },
  }
  const result = await Effect.runPromise(StandardCodeMode.execute({
    code: 'return (await search({ query: "records.list" })).items[0].metadata',
    tools,
    limits,
  }))
  expect(result).toMatchObject({ ok: true, value: { scope: "project" } })
})
