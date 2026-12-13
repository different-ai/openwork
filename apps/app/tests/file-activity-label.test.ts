import { expect, test } from "bun:test"
import type { DynamicToolUIPart } from "ai"
import { fileActivityLabel } from "../src/react-app/domains/session/surface/file-activity-label"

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

test("resolved file destinations take precedence over requested paths", () => {
  const write = tool("write", { filePath: "requested.md" })
  const resolved = { ...write, callProviderMetadata: { openwork: { fileDestination: "/project/actual.md" } } }
  expect(fileActivityLabel([resolved, tool("edit", { filePath: "/project/actual.md" })], false)).toBe("Edited actual.md")
})
