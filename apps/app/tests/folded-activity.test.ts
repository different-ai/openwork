import { expect, test } from "bun:test"
import type { DynamicToolUIPart } from "ai"
import { foldedActivity } from "../src/react-app/domains/session/surface/folded-activity"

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
