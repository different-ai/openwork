import { expect, test } from "bun:test"
import type { AnyToolPart } from "../src/lib/tool-aggregate"
import { browserActivityLabel } from "../src/react-app/domains/session/surface/browser-activity-label"

function call(toolName: string, input: unknown = {}, output: unknown = {}): AnyToolPart {
  return { type: "dynamic-tool", toolName, toolCallId: toolName, state: "output-available", input, output }
}

test("recognizes only browser tool calls, including static parts in mixed groups", () => {
  const read = call("read", { url: "https://ignored.com" })
  expect(browserActivityLabel([], false)).toBeNull()
  expect(browserActivityLabel([read, call("not_browser_open")], true)).toBeNull()
  const open: AnyToolPart = { type: "tool-browser_open", toolCallId: "open", state: "input-available", input: {} }
  expect(browserActivityLabel([open, read], true)).toBe("Using the browser (1 action)")
  expect(browserActivityLabel([open, read, call("browser_tabs"), call("browser_act")], false)).toBe("Used the browser (3 actions)")
})

test("shows just one canonical host and never reveals paths, query strings, hashes or form values", () => {
  const parts: readonly AnyToolPart[] = [
    call("browser_open", { url: "https://EXAMPLE.com./secret-path?token=private#fragment" }),
    call("browser_observe", {}, '{"ok":true,"url":"https://example.com/other-path"}'),
    call("browser_act", { url: "https://ignored.com", actions: [{ type: "fill", text: "secret" }] }),
  ]
  expect(browserActivityLabel(parts, false)).toBe("Used the browser on example.com (3 actions)")
})

test("omits the host when navigation or a browser action reports a different destination", () => {
  const open = call("browser_open", { url: "https://example.com" }, { url: "https://example.org" })
  expect(browserActivityLabel([open], false)).toBe("Used the browser (1 action)")
  const start = call("browser_open", { url: "https://example.com" })
  const act = call("browser_act", {}, { observation: { url: "https://example.org" } })
  expect(browserActivityLabel([start, act], false)).toBe("Used the browser (2 actions)")
})

test.each([
  "about:blank", "file:///tmp/private", "http://localhost", "https://host.localhost",
  "http://127.0.0.1", "http://0x7f000001", "http://192.168.1.1", "http://[::1]",
  "https://portal.internal", "https://portal.corp", "https://portal.local", "https://private.home.arpa",
  "https://user:secret@example.com", "https://example.com:8080", "https://@example.com",
  "https://%65xample.com", "https:///example.com", "https://example.com\\private", "not a URL",
])("does not expose a host hint for %s", url => {
  const unsafe = call("browser_navigate", { url })
  expect(browserActivityLabel([unsafe], false)).toBe("Used the browser (1 action)")
  expect(browserActivityLabel([unsafe, call("browser_open", { url: "https://example.com" })], true))
    .toBe("Using the browser (2 actions)")
})

test("does not mine host hints from browser tab inventories or raw tool arguments", () => {
  const tabs = call("browser_tabs", {}, { tabs: [{ url: "https://example.com" }] })
  const raw = call("browser_open", '{"url":"https://example.com"}')
  expect(browserActivityLabel([tabs, raw], false)).toBe("Used the browser (2 actions)")
})

test("browser work driven through a script counts as browser actions", () => {
  const scripted = call("computer_run", { surface: "browser", code: "return 1" })
  expect(browserActivityLabel([call("browser_open", { url: "https://example.com" }), scripted], false)).toBe("Used the browser on example.com (2 actions)")
  expect(browserActivityLabel([call("computer_run", { surface: "computer", code: "return 1" })], false)).toBeNull()
})

test("a site reads the same with or without its www prefix", () => {
  const parts = [call("browser_open", { url: "https://www.example.com/a" }), call("browser_open", { url: "https://example.com/b" })]
  expect(browserActivityLabel(parts, false)).toBe("Used the browser on example.com (2 actions)")
})
