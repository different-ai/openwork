import { describe, expect, test } from "bun:test"
import { Effect, Schema } from "effect"
import * as StandardCodeMode from "./src/standard.js"
import * as Tool from "./src/tool.js"

const limits = { timeoutMs: 5000, maxToolCalls: 10, maxOutputBytes: 100000 }

const tools = {
  records: {
    lookup: Tool.make({
      description: "Look up a record",
      input: Schema.Struct({ id: Schema.String }),
      output: Schema.Struct({ id: Schema.String }),
      run: ({ id }) => Effect.succeed({ id }),
    }),
    list: Tool.make({
      description: "List records",
      input: Schema.Struct({}),
      run: () => Effect.succeed([]),
    }),
  },
}

describe("standard JavaScript discovery", () => {
  test("finds an exact callable signature and invokes the discovered tool", async () => {
    const result = await Effect.runPromise(StandardCodeMode.execute({
      code: `
        const found = await tools.$codemode.search({ query: "tools.records.lookup" });
        return { found, record: await tools.records.lookup({ id: "example" }) };
      `,
      tools,
      limits,
    }))
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error(result.error.message)
    expect(result.value).toMatchObject({
      found: {
        items: [{ path: "tools.records.lookup", description: "Look up a record" }],
        remaining: 0,
        next: null,
      },
      record: { id: "example" },
    })
    expect(result.toolCalls).toEqual([{ name: "$codemode.search" }, { name: "records.lookup" }])
  })
  test("browses only supplied tools with namespace filtering and pagination", async () => {
    const result = await Effect.runPromise(StandardCodeMode.execute({
      code: `
        const first = await tools.$codemode.search({ query: "", namespace: "records", limit: 1 });
        const second = await tools.$codemode.search({ query: "", namespace: "records", limit: 1, offset: first.next.offset });
        const absent = await tools.$codemode.search({ query: "", namespace: "unavailable" });
        return { first, second, absent };
      `,
      tools,
      limits,
    }))
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error(result.error.message)
    expect(result.value).toMatchObject({
      first: { items: [{ path: "tools.records.list" }], remaining: 1, next: { offset: 1 } },
      second: { items: [{ path: "tools.records.lookup" }], remaining: 0, next: null },
      absent: { items: [], remaining: 0, next: null },
    })
  })

  test("provides empty discovery when no host tools are available", async () => {
    const result = await Effect.runPromise(StandardCodeMode.execute({
      code: 'return await tools.$codemode.search({ query: "" });',
      tools: {},
      limits,
    }))
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error(result.error.message)
    expect(result.value).toEqual({ items: [], remaining: 0, next: null })
  })

  test("reserves the discovery namespace", () => {
    expect(() => StandardCodeMode.execute({ code: "return null", tools: { $codemode: {} }, limits }))
      .toThrow("reserved for CodeMode discovery tools")
  })

  test("counts discovery against the tool call budget", async () => {
    const result = await Effect.runPromise(StandardCodeMode.execute({
      code: 'await tools.$codemode.search({ query: "" }); return await tools.records.list({});',
      tools,
      limits: { ...limits, maxToolCalls: 1 },
    }))
    expect(result.ok).toBe(false)
  })

})
