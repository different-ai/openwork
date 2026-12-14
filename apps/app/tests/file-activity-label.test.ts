import { expect, test } from "bun:test"
import type { Part } from "@opencode-ai/sdk/v2/client"
import type { DynamicToolUIPart } from "ai"
import { createV2EventTranslationState, translateV2Event } from "../src/app/lib/opencode-v2-adapter"
import { codeModeToolCalls } from "../src/lib/code-mode-tools"
import { fileActivityLabel } from "../src/react-app/domains/session/surface/file-activity-label"
import { parseDynamicToolUIPart } from "../src/react-app/domains/session/sync/parse-tool-parts"

function tool(toolName: string, input: unknown): DynamicToolUIPart {
  return { type: "dynamic-tool", toolName, toolCallId: toolName, state: "output-available", input, output: "private output" }
}

const bash = tool("bash", { command: "private command", workdir: "/private/location" })
const connector = tool("connector_search", { query: "private query" })

test("a mixed group only describes files and local searches", () => {
  const parts = [
    bash,
    connector,
    tool("write", { filePath: "/Users/example/project/notes.md", content: "private content" }),
    tool("read", { filePath: String.raw`C:\Users\example\project\README.md` }),
    tool("grep", { pattern: "private term", path: "/private/location", include: "private-filter" }),
    tool("glob", { pattern: "private-glob" }),
  ] as const
  expect(fileActivityLabel(parts, false)).toBe("Edited notes.md, read README.md, ran 2 searches")
  expect(fileActivityLabel(parts, true)).toBe("Editing notes.md, reading README.md, running 2 searches")
})

test("empty groups, shell calls and unrelated tools produce no file label", () => {
  expect(fileActivityLabel([], false)).toBeNull()
  expect(fileActivityLabel([bash, connector], true)).toBeNull()
})

test("edits and writes deduplicate their targets and name the deepest shared directory", () => {
  const parts = [
    tool("edit", { filePath: "./src/session/compose.ts", oldString: "private before", newString: "private after" }),
    tool("write", { filePath: "src/session/compose.ts" }),
    tool("write", { filePath: "src/session/nested/history.ts" }),
  ]
  expect(fileActivityLabel(parts.slice(0, 2), false)).toBe("Edited compose.ts")
  expect(fileActivityLabel(parts, false)).toBe("Edited 2 files in session")
})

test("unrelated files with equal basenames are counted separately; an account home is not an area", () => {
  expect(fileActivityLabel([
    tool("read", { filePath: "src/config.ts" }),
    tool("read", { filePath: "tests/config.ts" }),
  ], false)).toBe("Read 2 files")
  expect(fileActivityLabel([
    tool("read", { filePath: "/Users/example/Documents/notes.md" }),
    tool("read", { filePath: "/Users/example/Desktop/plan.md" }),
  ], false)).toBe("Read 2 files")
})

test("unknown and unsafe targets use counts, without reading patch bodies or search arguments", () => {
  expect(fileActivityLabel([
    tool("write", { filePath: "https://example.invalid/private", content: "private content" }),
    tool("write", { filePath: "/project/notes.md\nPRIVATE" }),
    tool("write", { filePath: "/project/.env" }),
    tool("apply_patch", { patchText: "*** Update File: private-target.txt\nprivate patch" }),
  ], false)).toBe("Edited 4 files")
  expect(fileActivityLabel([tool("glob", { pattern: "secret" })], true)).toBe("Running 1 search")
})

test("desktop file calls defer partial JSON and name the target once parsed and while running", () => {
  for (const [name, verb] of [["read", "Reading"], ["edit", "Editing"]] as const) {
    const state = createV2EventTranslationState()
    const send = (type: string, extra: Record<string, unknown> = {}) => {
      const data = { sessionID: "session", assistantMessageID: "message", callID: "call", name, ...extra }
      const part = translateV2Event({ type, location: { directory: "/repo" }, data }, state)
        ?.find((event): event is { type: string; properties: { part: Part } } => event.type === "message.part.updated")?.properties.part
      if (part?.type !== "tool") throw new Error("Missing tool update")
      return parseDynamicToolUIPart(part)
    }
    expect(send("session.tool.input.started")).toBeNull()
    expect(send("session.tool.input.delta", { delta: '{"filePath":"src/menu.t' })).toBeNull()
    const pending = send("session.tool.input.delta", { delta: 's"}' })
    const running = send("session.tool.called", { input: { filePath: "src/menu.ts" } })
    for (const part of [pending, running]) {
      if (!part) throw new Error("Missing file call")
      expect(part.state).toBe("input-streaming")
      expect(fileActivityLabel([part], true)).toBe(`${verb} menu.ts`)
    }
  }
})

test("unconfirmed streaming paths and unsafe or missing desktop targets stay generic", () => {
  const read: DynamicToolUIPart = { type: "dynamic-tool", toolName: "read", toolCallId: "read", state: "input-streaming", input: { filePath: "src/menu.t" } }
  expect(fileActivityLabel([read], true)).toBe("Reading 1 file")
  const desktop = { ...read, callProviderMetadata: { opencode: { partId: "read" } } }
  for (const filePath of [undefined, "src/", "src/../menu.ts", "src/.env", "src/menu.ts?private"]) {
    expect(fileActivityLabel([{ ...desktop, input: { filePath } }], true)).toBe("Reading 1 file")
  }
})

test("a started Code Mode call names its file but an unmarked stream does not", () => {
  const calls = [{ tool: "edit", status: "running", input: { filePath: "src/menu.ts" } }]
  const label = (details: { tool: string; startedAt: number }[]) => fileActivityLabel(codeModeToolCalls({
    ...tool("execute", {}), callProviderMetadata: { openwork: { codeMode: { calls, details } } },
  }) ?? [], true)
  expect(label([{ tool: "edit", startedAt: 1 }])).toBe("Editing menu.ts")
  expect(label([])).toBe("Editing 1 file")
})

test("resolved file destinations take precedence over requested paths", () => {
  const write = tool("write", { filePath: "requested.md" })
  const resolved = { ...write, callProviderMetadata: { openwork: { fileDestination: "/project/actual.md" } } }
  expect(fileActivityLabel([resolved, tool("edit", { filePath: "/project/actual.md" })], false)).toBe("Edited actual.md")
})
