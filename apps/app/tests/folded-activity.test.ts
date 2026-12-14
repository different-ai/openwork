import { expect, test } from "bun:test"
import type { DynamicToolUIPart } from "ai"
import { openWorkNativeSentence } from "../src/lib/openwork-native-activity"
import { currentActionLabel, foldedActivity, thoughtHeading, turnRecap } from "../src/react-app/domains/session/surface/folded-activity"

function call(toolName: string, input: unknown, running = false): DynamicToolUIPart {
  const base = { type: "dynamic-tool" as const, toolName, toolCallId: String(serial++), input }
  return running ? { ...base, state: "input-available" } : { ...base, state: "output-available", output: "ok" }
}
let serial = 0
const shell = (command: string, live = false) => call("bash", { command }, live)
const label = (parts: DynamicToolUIPart[]) => foldedActivity(parts, () => "Looked up information")

test("a final inspection does not erase the rest of the turn", () => {
  const reads = [shell("cat src/products.ts"), shell("sed -n '12,20p' src/navigation.tsx")]
  const searches = Array.from({ length: 6 }, () => shell("rg -n private-query src"))
  expect(label([...reads, ...searches, shell("cat src/page.tsx")])).toBe("Reviewed product pages and navigation, ran 6 code searches")
})

test("an active check names the work being checked, completion keeps both", () => {
  const files = ["one.ts", "one.ts", "two.ts"].map(file => call("edit", { filePath: `src/settings/${file}` }))
  expect(label([...files, shell("pnpm check", true)])).toBe("Running project checks, edited 2 files in settings")
  expect(label([...files, shell("pnpm check"), shell("pwd")])).toBe("Edited 2 files in settings, ran project checks")
})

test("unknown shell calls do not replace useful work or reveal arguments", () => {
  const unknown = shell("custom-program --token example-value")
  expect(label([shell("pnpm --filter @example/cli test"), unknown])).toBe("Ran tests")
  expect(label([unknown, unknown])).toBe("Ran 2 commands")
  expect(label([call("use_private_values", { values: ["EXAMPLE_KEY"] })])).toBe("Private value activity")
})

test("research distinguishes web sources and local searches", () => {
  const pages = Array.from({ length: 5 }, () => call("webfetch", { url: "https://example.org/private" }))
  expect(label([...pages, call("grep", {}), call("grep", {})])).toBe("Read 5 web pages, ran 2 searches")
})

test("browser activity remains visible after a generic shell command", () => {
  const calls = [call("browser_open", { url: "https://example.org/private" }), call("browser_observe", {}), call("browser_act", {})]
  expect(label([...calls, shell("unknown")])).toBe("Used the browser on example.org (3 actions)")
})

const describe: Parameters<typeof currentActionLabel>[1] = part => {
  const running = part.state === "input-available" || part.state === "input-streaming"
  if (part.type === "dynamic-tool" && part.toolName === "skill") return running ? "Loading a skill" : "Used a skill"
  return running ? "Searching messages" : "Searched messages"
}
const recap = (parts: DynamicToolUIPart[]) => turnRecap(parts, describe)

test("no live label between calls, and no recap for an empty turn", () => {
  expect(currentActionLabel([], describe)).toBeUndefined()
  expect(currentActionLabel([shell("pnpm test"), call("edit", {})], describe)).toBeUndefined()
  expect(recap([])).toBeUndefined()
})

test("only the last in-flight call is live, even while its input is streaming", () => {
  const files = ["one.ts", "two.ts", "three.ts"].map(filePath => call("edit", { filePath }))
  const checking: DynamicToolUIPart = { type: "dynamic-tool", toolName: "bash", toolCallId: "check", state: "input-streaming", input: { command: "pnpm check" } }
  expect(currentActionLabel([...files, checking], describe)).toBe("Running project checks")
  expect(currentActionLabel([checking, shell("custom-program --private", true), ...files], describe)).toBe("Running a command")
  expect(currentActionLabel([shell("cat src/navigation.ts", true)], describe)).toBe("Reading files")
})

test("the live file label uses the resolved desktop path and never guesses a partial name", () => {
  const part: DynamicToolUIPart = { type: "dynamic-tool", toolName: "edit", toolCallId: "edit", state: "input-streaming", input: { filePath: "menu" } }
  expect(currentActionLabel([part], describe)).toBe("Editing 1 file")
  const callProviderMetadata = { opencode: { partId: "edit" }, openwork: { workspacePaths: [{ requested: "menu", resolved: "/repo/src/menu.ts" }] } }
  expect(currentActionLabel([{ ...part, callProviderMetadata }], describe)).toBe("Editing menu.ts")
})

test("live actions name only the current object, without earlier counts or private arguments", () => {
  const live = (name: string, input: unknown = {}) => currentActionLabel([call(name, {}), call(name, input, true)], describe)
  expect(live("edit", { filePath: "src/menu.ts" })).toBe("Editing menu.ts")
  expect(live("read", { filePath: "docs/guide.md" })).toBe("Reading guide.md")
  expect(live("grep", { pattern: "private" })).toBe("Running 1 search")
  expect(live("websearch", { query: "private" })).toBe("Searching the web")
  expect(live("webfetch")).toBe("Reading a web page")
  expect(live("browser_open", { url: "https://example.org/private" })).toBe("Using the browser on example.org (1 action)")
  expect(live("task")).toBe("Working with agents")
  expect(live("skill")).toBe("Loading a skill")
  expect(live("connector_search")).toBe("Searching messages")
  expect(live("use_private_values")).toBe("Using private values")
})

test("tool discovery uses its own description, not the local grep and glob bucket", () => {
  const search = call("search", {}, true)
  expect(currentActionLabel([search], () => "Checking available tools")).toBe("Checking available tools")
  expect(turnRecap([search, call("grep", {})], () => "Checked available tools")).toBe("Checked available tools, ran 1 search")
  expect(label([search, call("grep", {})])).toBe("Running 1 search")
})

test("live descriptions use sentence case and do not echo tool identifiers or JSON", () => {
  const part = call("connector_search", {}, true)
  expect(currentActionLabel([part], () => "searching messages.")).toBe("Searching messages")
  expect(currentActionLabel([part], () => part.toolName)).toBe("Working")
  expect(currentActionLabel([part], () => '{"query":"private"}')).toBe("Working")
})

test("two clauses cover all calls, even repeated edits to a single file", () => {
  const edits = [call("edit", { filePath: "src/menu.ts" }), call("edit", { filePath: "src/menu.ts" })]
  expect(recap([...edits, shell("pnpm test"), shell("pnpm test")])).toBe("Edited menu.ts, ran tests")
})

test("four buckets count distinct calls outside the two highest-ranked clauses", () => {
  const read = call("read", { filePath: "notes.md" })
  const parts = [read, call("grep", {}), call("websearch", {}), call("grep", {}), call("edit", { filePath: "menu.ts" }), read]
  expect(recap(parts)).toBe("Edited menu.ts, searched the web, and 3 more steps")
})

test("different actions behind one native tool each contribute a step", () => {
  const search = call("openwork_query", { id: "session.search", args: { query: "private" } })
  const models = call("openwork_query", { id: "models.list" })
  const native: Parameters<typeof turnRecap>[1] = part => part.type === "dynamic-tool"
    ? openWorkNativeSentence(part, { includeQuery: false })?.past ?? "" : ""
  expect(turnRecap([search, models, shell("ls")], native)).toBe("Looked up available models, listed files, and 1 more step")
  expect(turnRecap([models, search], native)).toBe("Searched your chats and 1 more step")
})

test("a connector description covers one call, while counted skill and agent clauses cover all their calls", () => {
  const connector = [call("connector_search", {}), call("connector_search", {}), call("connector_search", {})]
  const skills = [call("skill", {}), call("skill", {}), call("skill", {})]
  expect(recap([...connector, ...skills])).toBe("Searched messages, used 3 skills, and 2 more steps")
  expect(recap([call("task", {}), call("task", {}), ...skills])).toBe("Called agents 2 times, used 3 skills")
})

test("a single clause counts suppressed commands and private activity", () => {
  const edit = call("edit", { filePath: "src/menu.ts" })
  expect(recap([edit, shell("unknown")])).toBe("Edited menu.ts and 1 more step")
  expect(recap([edit, shell("unknown"), call("use_private_values", {})])).toBe("Edited menu.ts and 2 more steps")
})

test("command coverage is per intent, including inspections and unrecognized calls", () => {
  const parts = [shell("cat src/menu.ts"), shell("cat src/file.ts"), shell("pnpm test"), shell("rg term"), shell("unknown")]
  expect(recap(parts)).toBe("Ran tests, reviewed navigation, and 2 more steps")
  expect(recap([shell("rg a"), shell("rg b"), shell("git status"), shell("ls")])).toBe("Ran 2 code searches, checked repository status, and 1 more step")
})

test("a second clause over the length limit contributes to the remainder", () => {
  const parts = [call("edit", { filePath: "menu.ts" }), call("connector_search", {})]
  const limit = "x".repeat(86 - "Edited menu.ts".length)
  expect(turnRecap(parts, () => limit)).toBe(`Edited menu.ts, ${limit}`)
  expect(turnRecap(parts, () => `${limit}x`)).toBe("Edited menu.ts and 1 more step")
})

test("stale calls neither boost recap rank nor switch built-in or delegated labels to present tense", () => {
  const parts = [call("edit", { filePath: "menu.ts" }), shell("pnpm check", true), call("websearch", {}, true)]
  expect(recap(parts)).toBe("Edited menu.ts, ran project checks, and 1 more step")
  const stale = [call("skill", {}, true), call("connector_search", {}, true)]
  expect(recap(stale)).toBe("Searched messages, used a skill")
  expect(currentActionLabel(stale, describe)).toBe("Searching messages")
})

test("a thought line is the latest short heading or sentence, never raw detail", () => {
  expect(thoughtHeading("**Planning the layout**\n\nI am weighing two options.\n\n**Checking the release dates**\n\nComparing sources.")).toBe("Checking the release dates")
  expect(thoughtHeading("Earlier idea.\n\nnow I'm comparing the two sales figures. Then I will chart them.")).toBe("Now I'm comparing the two sales figures")
  expect(thoughtHeading("")).toBeUndefined()
  expect(thoughtHeading("Ok.")).toBeUndefined()
  expect(thoughtHeading("Reading `src/app/secret.ts` to find the token handler before I change anything else.")).toBeUndefined()
  expect(thoughtHeading("I should open /Users/sam/project/notes.md next.")).toBeUndefined()
  expect(thoughtHeading(`I need to think about ${"many ".repeat(30)}things.`)).toBeUndefined()
})
